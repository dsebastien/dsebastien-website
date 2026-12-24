import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { buildPreviews, LINK_PREVIEWS_USED } from '../src/link-previews/build-previews.ts'
import {
    LINK_PREVIEW_RETRY_DAYS,
    previewKey,
    readLinkPreviews,
    type FetchPort,
    type LinkPreview,
    type PreviewTarget
} from '../src/link-previews/previews.ts'
import { SHARED_PREVIEWS_KEY, type StateStorage } from './release.ts'
import type { Place } from './shared-lock.ts'
import { sharedPreviews, sharedPreviewsFor } from './shared-previews.ts'

// The link previews that every place that deploys shares (issue 290, R197):
// one object of the storage joins the cache of the place before its build,
// and holds only what the release uses once it is live. The storage and the
// web are fakes, and the addresses are invented.

const PARENT = fileURLToPath(new URL('../.cache', import.meta.url))
const DAY = 86_400_000
const NOW = new Date('2031-05-01T08:00:00Z')
const LATER = new Date(NOW.getTime() + DAY)
const SOIL = { url: 'https://garden.example/soil', video: false }
const SEEDS = { url: 'https://garden.example/seeds', video: false }
const TOUR = { url: 'https://www.youtube.com/watch?v=GardenTour1', video: true }
const BARE = { url: 'https://garden.example/bare', video: false }

let work = ''

beforeEach(async () => {
    await mkdir(PARENT, { recursive: true })
    work = await mkdtemp(join(PARENT, 'shared-previews-spec-'))
})

afterEach(async () => {
    await rm(work, { recursive: true, force: true })
})

/** A web where each page but `bare` has an image of its own; `shade` changes every image. */
function web(shade = 0): { fetch: FetchPort; asked: string[] } {
    const asked: string[] = []
    return {
        asked,
        fetch: async (url) => {
            asked.push(url)
            if (url.includes('/oembed')) return Response.json({ title: 'A garden tour' })
            if (url.endsWith('.jpg') || url.endsWith('.png')) {
                const red = (createHash('sha256').update(url).digest()[0] ?? 0) ^ shade
                const bytes = await sharp({
                    create: {
                        width: 64,
                        height: 36,
                        channels: 3,
                        background: { r: red, g: 90, b: shade }
                    }
                })
                    .png()
                    .toBuffer()
                return new Response(new Uint8Array(bytes), {
                    headers: { 'content-type': 'image/png' }
                })
            }
            const head = url.endsWith('/bare')
                ? ''
                : `<meta property="og:image" content="${url}.png">`
            return new Response(head, { headers: { 'content-type': 'text/html' } })
        }
    }
}

interface Memory {
    storage: StateStorage
    text: string | undefined
    puts: number
    reads: number
    failRead: boolean
    failPut: boolean
}

/** The storage of the object in memory. */
function memory(text?: string): Memory {
    const state: Memory = {
        text,
        puts: 0,
        reads: 0,
        failRead: false,
        failPut: false,
        storage: {
            read: (key) => {
                expect(key).toBe(SHARED_PREVIEWS_KEY)
                state.reads += 1
                return state.failRead
                    ? Promise.reject(new Error('the storage is away'))
                    : Promise.resolve(state.text)
            },
            put: (key, bytes) => {
                expect(key).toBe(SHARED_PREVIEWS_KEY)
                if (state.failPut) return Promise.reject(new Error('the storage is full'))
                state.puts += 1
                state.text = new TextDecoder().decode(bytes)
                return Promise.resolve()
            }
        }
    }
    return state
}

interface Deploy {
    previews: ReadonlyMap<string, LinkPreview>
    warnings: string[]
    lines: string[]
    asked: string[]
}

/** A deploy of a place, with a cache folder of its own: the join, the build, then the release is live. */
async function deploy(
    place: string,
    state: Memory,
    targets: readonly PreviewTarget[],
    options: {
        now?: Date
        shade?: number
        limit?: number
        report?: boolean
        place?: Place
    } = {}
): Promise<Deploy> {
    const now = options.now ?? NOW
    const cache = join(work, place)
    const used = join(work, `${place}-used.txt`)
    const lines: string[] = []
    const shared = sharedPreviews({
        storage: state.storage,
        cache,
        used,
        now: () => now,
        log: (line) => lines.push(line),
        ...(options.place === undefined ? {} : { place: options.place }),
        ...(options.limit === undefined ? {} : { limit: options.limit })
    })
    const warnings = [...(await shared.join())]
    const { fetch, asked } = web(options.shade)
    const previews = await readLinkPreviews(targets, { cache, now, fetch, warn: () => undefined })
    if (options.report !== false) {
        await writeFile(
            used,
            targets.map((target) => `${JSON.stringify(previewKey(target))}\n`).join('')
        )
    }
    warnings.push(...(await shared.share()))
    return { previews, warnings, lines, asked }
}

interface Content {
    generation: number
    entries: Record<string, Record<string, unknown>>
    images: Record<string, string>
}

const contentOf = (state: Memory): Content => JSON.parse(state.text ?? 'null') as Content

const imagesOf = async (place: string): Promise<string[]> =>
    (await readdir(join(work, place, 'images')).catch(() => [])).sort()

/** The bytes of every image of a place, by name. */
async function filesOf(place: string): Promise<Record<string, string>> {
    const files: Record<string, string> = {}
    for (const name of await imagesOf(place)) {
        files[name] = (await readFile(join(work, place, 'images', name))).toString('base64')
    }
    return files
}

/** An object that a deploy of these targets wrote, changed by the test. */
async function changed(change: (content: Content) => void): Promise<Memory> {
    const state = memory()
    await deploy('source', state, [SOIL, SEEDS])
    const content = contentOf(state)
    change(content)
    return memory(JSON.stringify(content))
}

describe('the shared link previews (issue 290, R197)', () => {
    test('give a place with no cache the same previews and files, with no request to a site', async () => {
        const state = memory()
        const targets = [SOIL, SEEDS, TOUR, BARE]
        const first = await deploy('machine', state, targets)
        expect(first.warnings).toEqual([])
        // The other place would get other images from the web.
        const second = await deploy('cloud', state, targets, { now: LATER, shade: 99 })
        expect(second.asked).toEqual([])
        expect(second.previews).toEqual(first.previews)
        expect(await filesOf('cloud')).toEqual(await filesOf('machine'))
        expect(await imagesOf('cloud')).toHaveLength(3)
        // One request to read and one to write; nothing changed, so no second write.
        expect(state.reads).toBe(2)
        expect(state.puts).toBe(1)
        expect(second.warnings).toEqual([])
    })

    test('join by target: the newer fetch wins, and what one side has is kept', async () => {
        const state = memory()
        await deploy('machine', state, [SOIL, SEEDS])
        const old = contentOf(state)
        // Another place with a newer image of one target, and a target of its own.
        await readLinkPreviews([SOIL, TOUR], {
            cache: join(work, 'cloud'),
            now: LATER,
            fetch: web(99).fetch
        })
        const result = await deploy('cloud', state, [SOIL, SEEDS, TOUR], { now: LATER })
        expect(result.asked).toEqual([])
        const { entries } = contentOf(state)
        expect(Object.keys(entries).sort()).toEqual(
            [SOIL, SEEDS, TOUR].map((target) => previewKey(target) ?? '').sort()
        )
        expect(entries[SOIL.url]?.['fetchedAt']).toBe(LATER.toISOString())
        expect(entries[SEEDS.url]).toEqual(old.entries[SEEDS.url] ?? {})
        // The first place takes the newer one back.
        const back = await deploy('machine', state, [SOIL, SEEDS, TOUR], { now: LATER })
        expect(back.previews).toEqual(result.previews)
        expect(back.asked).toEqual([])
    })

    // An entry with an image is never fetched again, so a site that refuses one place must not remove it.
    for (const refusal of ['a failed fetch', 'a page with no image']) {
        /** A cache of a place that asked at this time and got no image. */
        const refused = async (place: string, now: Date): Promise<void> => {
            await readLinkPreviews([SOIL], {
                cache: join(work, place),
                now,
                fetch: () =>
                    Promise.resolve(
                        refusal === 'a failed fetch'
                            ? new Response('no', { status: 403 })
                            : new Response('', { headers: { 'content-type': 'text/html' } })
                    ),
                warn: () => undefined
            })
        }

        test(`a shared image wins over ${refusal} of the place that is newer`, async () => {
            const state = memory()
            const first = await deploy('machine', state, [SOIL])
            const text = state.text
            await refused('cloud', LATER)
            const second = await deploy('cloud', state, [SOIL], { now: LATER })
            expect(second.previews).toEqual(first.previews)
            expect(second.asked).toEqual([])
            expect(state.text).toBe(text)
        })

        test(`an image of the place wins over ${refusal} of the object that is newer`, async () => {
            const state = memory()
            await refused('cloud', LATER)
            await deploy('cloud', state, [SOIL], { now: LATER })
            expect(contentOf(state).images).toEqual({})
            await readLinkPreviews([SOIL], {
                cache: join(work, 'machine'),
                now: NOW,
                fetch: web().fetch
            })
            const result = await deploy('machine', state, [SOIL], { now: LATER })
            expect(result.previews.get(SOIL.url)?.image).toBeDefined()
            expect(result.asked).toEqual([])
            expect(contentOf(state).entries[SOIL.url]?.['image']).toBeDefined()
        })
    }

    test('at the same time of fetch, the shared entry wins, so two places agree', async () => {
        const state = memory()
        const first = await deploy('machine', state, [SOIL])
        await readLinkPreviews([SOIL], {
            cache: join(work, 'cloud'),
            now: NOW,
            fetch: web(99).fetch
        })
        const second = await deploy('cloud', state, [SOIL])
        expect(second.previews).toEqual(first.previews)
        expect(state.puts).toBe(1)
    })

    test('forget a target that the release does not name; the cache of the place keeps it', async () => {
        const state = memory()
        await deploy('machine', state, [SOIL, SEEDS])
        const gone = contentOf(state).entries[SEEDS.url]?.['image'] as { file: string }
        const result = await deploy('machine', state, [SOIL])
        expect(result.warnings).toEqual([])
        expect(state.text).not.toContain(SEEDS.url)
        expect(state.text).not.toContain(gone.file)
        expect(Object.keys(contentOf(state).images)).toHaveLength(1)
        expect(await readFile(join(work, 'machine', 'previews.json'), 'utf8')).toContain(SEEDS.url)
        // Also when the release has no card at all.
        await deploy('machine', state, [])
        expect(contentOf(state)).toEqual({ generation: 1, entries: {}, images: {} })
    })

    test('write nothing when there is no object and no preview', async () => {
        const state = memory()
        expect((await deploy('machine', state, [])).warnings).toEqual([])
        expect(state.puts).toBe(0)
    })

    describe('a failed entry of the object', () => {
        const refused = (): Memory =>
            memory(
                JSON.stringify({
                    generation: 1,
                    entries: { [SOIL.url]: { fetchedAt: NOW.toISOString(), failed: true } },
                    images: {}
                })
            )

        test('never delays the try of a machine: no entry', async () => {
            const result = await deploy('machine', refused(), [SOIL], { now: LATER })
            expect(result.asked).toContain(SOIL.url)
            expect(result.warnings).toEqual([])
        })

        test('never delays the try of a machine: an entry that is due, or that is due soon', async () => {
            for (const days of [LINK_PREVIEW_RETRY_DAYS + 1, LINK_PREVIEW_RETRY_DAYS - 1]) {
                const place = `machine-${String(days)}`
                const cache = join(work, place)
                await mkdir(cache, { recursive: true })
                const fetchedAt = new Date(LATER.getTime() - days * DAY).toISOString()
                await writeFile(
                    join(cache, 'previews.json'),
                    JSON.stringify({ generation: 1, entries: { [SOIL.url]: { fetchedAt } } })
                )
                const now = new Date(LATER.getTime() + 2 * DAY)
                const result = await deploy(place, refused(), [SOIL], { now })
                expect(result.asked).toContain(SOIL.url)
            }
        })

        test('counts in the cloud, which waits for the retry delay', async () => {
            const result = await deploy('cloud', refused(), [SOIL], { now: LATER, place: 'cloud' })
            expect(result.asked).toEqual([])
        })
    })

    test('keep the retry rule on the joined cache', async () => {
        const state = memory()
        await deploy('machine', state, [BARE])
        const soon = await deploy('cloud', state, [BARE], { now: LATER })
        expect(soon.asked).toEqual([])
        const due = new Date(NOW.getTime() + (LINK_PREVIEW_RETRY_DAYS + 1) * DAY)
        const late = await deploy('cloud', state, [BARE], { now: due })
        expect(late.asked).toEqual([BARE.url])
        expect(contentOf(state).entries[BARE.url]?.['fetchedAt']).toBe(due.toISOString())
    })

    describe('do not trust the object', () => {
        const INVALID: Record<string, string> = {
            'a text that is not JSON': 'not JSON',
            'no object': 'null',
            'a list': '[]',
            'another generation': JSON.stringify({ generation: 2, entries: {}, images: {} }),
            'no images': JSON.stringify({ generation: 1, entries: {} }),
            'entries that are a list': JSON.stringify({ generation: 1, entries: [], images: {} })
        }
        for (const [name, text] of Object.entries(INVALID)) {
            test(`${name}: the build goes on, and a valid object replaces it`, async () => {
                const state = memory(text)
                const result = await deploy('machine', state, [SOIL])
                expect(result.warnings).toHaveLength(1)
                expect(result.warnings[0]).toContain('not valid')
                expect(result.asked).not.toEqual([])
                expect(Object.keys(contentOf(state).entries)).toEqual([SOIL.url])
            })
        }

        test('an object over the size limit is not read, and the entries go without the images', async () => {
            const state = memory('x'.repeat(301))
            const result = await deploy('machine', state, [SOIL], { limit: 300 })
            expect(result.warnings).toHaveLength(2)
            expect(result.warnings[0]).toContain('not valid')
            expect(result.warnings[1]).toContain('without the images')
            expect(Object.keys(contentOf(state).entries)).toEqual([SOIL.url])
            expect(contentOf(state).images).toEqual({})
            // A place that has the image keeps its card; another one fetches it.
            expect((await deploy('machine', state, [SOIL], { limit: 300 })).asked).toEqual([])
            expect((await deploy('cloud', state, [SOIL], { limit: 300 })).asked).not.toEqual([])
        })

        // The review of issue 290: a removed address stayed when the new text was too large.
        test.each([300, 100])(
            'the address of a removed note leaves the object above a limit of %d',
            async (limit) => {
                const state = memory()
                await deploy('machine', state, [BARE])
                expect(state.text).toContain(BARE.url)
                const targets = limit === 300 ? [SOIL] : [SOIL, SEEDS]
                const result = await deploy('machine', state, targets, { limit })
                expect(state.text).not.toContain(BARE.url)
                expect(result.warnings.at(-1)).toContain('too large')
                expect(Object.keys(contentOf(state).entries)).toHaveLength(limit === 300 ? 1 : 0)
            }
        )

        const image = (content: Content): { file: string } =>
            content.entries[SOIL.url]?.['image'] as { file: string }
        const BAD: Record<string, (content: Content) => void> = {
            'an image that is not the one of its name': (content) => {
                // A whole image, under the name of another one.
                const other = content.entries[SEEDS.url]?.['image'] as { file: string }
                content.images[image(content).file] = content.images[other.file] ?? ''
            },
            'an image that is not there': (content) => {
                content.images = Object.fromEntries(
                    Object.entries(content.images).filter(([name]) => name !== image(content).file)
                )
            },
            'an image that is no text': (content) => {
                Object.assign(content.images, { [image(content).file]: 3 })
            },
            'a file that is no WebP image': (content) => {
                const bytes = Buffer.from('<script>alert(1)</script>')
                const file = `${createHash('sha256').update(bytes).digest('hex')}.webp`
                content.images[file] = bytes.toString('base64')
                image(content).file = file
            },
            'a name that leaves the folder': (content) => {
                const bytes = content.images[image(content).file] ?? ''
                content.images['../../escaped.webp'] = bytes
                image(content).file = '../../escaped.webp'
            },
            'a size that no card has': (content) => {
                Object.assign(image(content), { width: 100_000 })
            },
            'a time in the future': (content) => {
                Object.assign(content.entries[SOIL.url] ?? {}, {
                    fetchedAt: '2099-01-01T00:00:00Z'
                })
            },
            'no time': (content) => {
                Object.assign(content.entries[SOIL.url] ?? {}, { fetchedAt: 3 })
            },
            'a title that is too long': (content) => {
                Object.assign(content.entries[SOIL.url] ?? {}, { title: 'x'.repeat(5000) })
            }
        }
        for (const [name, change] of Object.entries(BAD)) {
            test(`${name}: only that entry is dropped`, async () => {
                const state = await changed(change)
                const result = await deploy('cloud', state, [SOIL, SEEDS])
                // The dropped one is fetched again; the other one comes from the object.
                expect(result.asked).toEqual([SOIL.url, `${SOIL.url}.png`])
                expect(result.warnings).toEqual([
                    'the shared link previews have 1 entries that are not valid: they are left out'
                ])
                expect(await imagesOf('cloud')).toHaveLength(2)
                expect((await readdir(work)).sort()).toEqual([
                    'cloud',
                    'cloud-used.txt',
                    'source',
                    'source-used.txt'
                ])
                expect(Object.keys(contentOf(state).entries)).toHaveLength(2)
            })
        }

        test('a key that is not the key of a target is dropped', async () => {
            const state = await changed((content) => {
                const entry = { fetchedAt: NOW.toISOString() }
                for (const key of [
                    'file:///etc/passwd',
                    'youtube:short',
                    `${SOIL.url}#part`,
                    'a text'
                ]) {
                    content.entries[key] = entry
                }
            })
            const result = await deploy('cloud', state, [SOIL, SEEDS])
            expect(result.warnings.join('\n')).toContain('have 4 entries')
            const index = await readFile(join(work, 'cloud', 'previews.json'), 'utf8')
            expect(index).not.toContain('passwd')
        })

        test('an image that no entry names is not written', async () => {
            const state = await changed((content) => {
                content.entries = Object.fromEntries(
                    Object.entries(content.entries).filter(([key]) => key === SEEDS.url)
                )
            })
            await deploy('cloud', state, [SEEDS])
            expect(await imagesOf('cloud')).toHaveLength(1)
        })
    })

    test('replace an image of the place that is damaged', async () => {
        const state = memory()
        const first = await deploy('machine', state, [SOIL])
        const [name = ''] = await imagesOf('machine')
        await writeFile(join(work, 'machine', 'images', name), 'cut')
        const again = await deploy('machine', state, [SOIL])
        expect(again.asked).toEqual([])
        expect(again.previews).toEqual(first.previews)
        expect(await filesOf('machine')).toEqual(contentOf(state).images)
    })

    test('an object that cannot be read is a warning, and is never written over', async () => {
        const state = memory('what the storage holds')
        state.failRead = true
        const result = await deploy('machine', state, [SOIL])
        expect(result.previews.size).toBe(1)
        expect(result.warnings).toHaveLength(1)
        expect(result.warnings[0]).toContain('cannot be read (the storage is away)')
        expect(state.text).toBe('what the storage holds')
        expect(state.puts).toBe(0)
    })

    test('a write that fails is a warning', async () => {
        const state = memory()
        state.failPut = true
        const result = await deploy('machine', state, [SOIL])
        expect(result.warnings).toHaveLength(1)
        expect(result.warnings[0]).toContain('cannot be written (the storage is full)')
    })

    test('a build that does not say what it used writes nothing', async () => {
        const state = memory()
        await writeFile(join(work, 'machine-used.txt'), `${JSON.stringify(SEEDS.url)}\n`)
        const result = await deploy('machine', state, [SOIL], { report: false })
        expect(result.warnings).toHaveLength(1)
        expect(state.puts).toBe(0)
    })

    test('a cache folder that cannot be written does not empty the object', async () => {
        const state = memory()
        await deploy('machine', state, [SOIL])
        const text = state.text
        await writeFile(join(work, 'blocked'), 'a file at the place of the folder')
        const used = join(work, 'blocked-used.txt')
        const shared = sharedPreviews({
            storage: state.storage,
            cache: join(work, 'blocked'),
            used,
            now: () => NOW,
            log: () => undefined
        })
        // The run makes a warning of it (`release.spec.ts`).
        expect(
            await shared.join().then(
                () => 'joined',
                () => 'failed'
            )
        ).toBe('failed')
        await writeFile(used, `${JSON.stringify(SOIL.url)}\n`)
        expect(await shared.share()).toEqual([])
        expect(state.text).toBe(text)
    })

    test('a report that is cut shares nothing and names no address', async () => {
        const state = memory()
        const shared = sharedPreviews({
            storage: state.storage,
            cache: join(work, 'machine'),
            used: join(work, 'used.txt'),
            now: () => NOW,
            log: () => undefined
        })
        await shared.join()
        await writeFile(join(work, 'used.txt'), `${JSON.stringify(SOIL.url)}\n"https://gard`)
        const warnings = await shared.share()
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).not.toContain('gard')
        expect(state.puts).toBe(0)
    })

    test('a run that did not join shares nothing', async () => {
        const state = memory()
        const shared = sharedPreviews({
            storage: state.storage,
            cache: join(work, 'machine'),
            used: join(work, 'used.txt'),
            now: () => NOW,
            log: () => undefined
        })
        expect(await shared.share()).toEqual([])
        expect(state.puts).toBe(0)
    })

    test('no line and no warning names an address', async () => {
        const state = await changed((content) => {
            Object.assign(content.entries[SOIL.url] ?? {}, { fetchedAt: 3 })
        })
        const ended = [await deploy('cloud', state, [SOIL, SEEDS])]
        state.failPut = true
        ended.push(await deploy('cloud', state, [SOIL]))
        state.text = `{"${SOIL.url}"`
        ended.push(await deploy('cloud', state, [SOIL]))
        await writeFile(join(work, 'cloud', 'previews.json'), `{"${SOIL.url}"`)
        ended.push(await deploy('cloud', state, [SOIL]))
        const said = ended.flatMap((one) => [...one.warnings, ...one.lines]).join('\n')
        expect(said).not.toBe('')
        expect(said).not.toContain('garden')
    })

    test('are off in a dry run, with --dist and with no token', () => {
        const asked: string[] = []
        const make = (token: string): Parameters<typeof sharedPreviews>[0] => {
            asked.push(token)
            return {
                storage: memory().storage,
                cache: work,
                used: join(work, 'used.txt'),
                now: () => NOW,
                log: () => undefined
            }
        }
        const full = { dryRun: false, token: 'token', contentStore: 'store' }
        expect(sharedPreviewsFor({ ...full, dryRun: true }, make)).toBeUndefined()
        expect(sharedPreviewsFor({ ...full, token: undefined }, make)).toBeUndefined()
        expect(sharedPreviewsFor({ ...full, contentStore: undefined }, make)).toBeUndefined()
        expect(asked).toEqual([])
        expect(sharedPreviewsFor(full, make)).toBeDefined()
        expect(asked).toEqual(['token'])
    })
})

describe('the report of the targets of a build (issue 290, R197)', () => {
    const NAMES = ['LINK_PREVIEWS', 'LINK_PREVIEWS_CACHE', LINK_PREVIEWS_USED]
    const before = new Map(NAMES.map((name) => [name, process.env[name]]))

    afterEach(() => {
        for (const [name, value] of before) {
            if (value === undefined) Reflect.deleteProperty(process.env, name)
            else process.env[name] = value
        }
    })

    test('has the key of each target of each call, and exists for a build with no card', async () => {
        const used = join(work, 'deploy', 'used.txt')
        process.env['LINK_PREVIEWS'] = 'cache'
        process.env['LINK_PREVIEWS_CACHE'] = join(work, 'cache')
        process.env[LINK_PREVIEWS_USED] = used
        await buildPreviews([])
        expect(await readFile(used, 'utf8')).toBe('')
        await buildPreviews([SOIL, { url: 'no address', video: false }])
        await buildPreviews([TOUR])
        const lines = (await readFile(used, 'utf8')).trimEnd().split('\n')
        expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
            SOIL.url,
            'youtube:GardenTour1'
        ])
        // Without the variable (a dry run), a build writes no report.
        await rm(used)
        process.env[LINK_PREVIEWS_USED] = ''
        await buildPreviews([SOIL])
        expect(await readdir(join(work, 'deploy'))).toEqual([])
    })
})
