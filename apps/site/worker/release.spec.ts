import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    EncoderUnavailableError,
    imageKeyOf,
    TooManyPixelsError,
    VARIANT_GENERATION,
    variantKey,
    variantKeysOf
} from '@dsebastien-website/resolver'
import { rejectionOf } from '@dsebastien-website/testing'
import type { AttachmentStorage } from '../../plugin/src/publishing/ports.ts'
import {
    deployRelease,
    earlierPendingUrls,
    INDEXNOW_PENDING_KEY,
    isPendingName,
    makeVariants,
    recordOfHost,
    VARIANT_TIME_LIMIT,
    readHostRecord,
    resultLine,
    pendingUrls,
    revertRelease,
    SHARED_PREVIEWS_KEY,
    searchHostOf,
    stoppedResult,
    uploadAhead,
    type AheadRun,
    type DeployResult,
    type DeployRun,
    type RevertRun,
    type StateStorage
} from './release.ts'
import sharp from 'sharp'
import type { ReleaseImage } from './deployment.ts'
import { encodeVariants } from './image-variants.ts'
import { CLAIM_PREFIX } from './shared-lock.ts'
import { INDEXNOW_KEY, type IndexNowBatch } from '../src/indexnow.ts'
import { sitemapIndexXml, sitemapXml } from '../src/sitemaps.ts'

// The run of a deployment (issue 32, BUILD-07, BUILD-08, STORE-08, PUB-42):
// the attachments go to the object storage before the build, the build
// gets its deployment record and its limits, the release goes live, and the
// storage loses the files that no published note uses. The object storage,
// the build, wrangler and the host are fakes: nothing reaches a host.

const CACHE = fileURLToPath(new URL('../../../.cache', import.meta.url))
const CONTENT = 'c'.repeat(40)
const SITE = 'd'.repeat(40)
const TIME = new Date('2031-04-01T08:00:00.250Z')

/** The bytes of an invented attachment, and its key. */
function file(text: string): { key: string; bytes: Uint8Array } {
    const bytes = new TextEncoder().encode(text)
    return { key: createHash('sha256').update(bytes).digest('hex'), bytes }
}

/** The removed keys of a copy whose removals the live release does not hold. */
const removedNotLive = (keys: string[]) => (): Promise<{ notLive: string[]; inLive: string[] }> =>
    Promise.resolve({ notLive: keys, inLive: [] })

const PHOTO = file('photo')
const PLAN = file('plan')
const OLD = file('old')

let folders: string[] = []

afterEach(async () => {
    // Remove only the folders that this test made.
    for (const folder of folders) {
        await rm(folder, { recursive: true, force: true })
    }
    folders = []
})

/** An object storage in memory that writes what it does into the events. */
function memoryStorage(
    names: string[],
    events: string[]
): AttachmentStorage & { names: Set<string> } {
    const stored = new Set(names)
    return {
        names: stored,
        list: () => {
            events.push('list')
            return Promise.resolve([...stored])
        },
        put: (key) => {
            events.push(`put ${key}`)
            stored.add(key)
            return Promise.resolve()
        },
        remove: (name) => {
            events.push(`remove ${name}`)
            return Promise.resolve(stored.delete(name))
        }
    }
}

/** The storage of the list of IndexNow in memory: one object, or none. */
function memoryState(options: { stored?: string; failRead?: boolean; failPut?: boolean }): {
    storage: StateStorage
    text: () => string | undefined
    puts: string[]
} {
    let text = options.stored
    const puts: string[] = []
    return {
        puts,
        text: () => text,
        storage: {
            read: () =>
                options.failRead === true
                    ? Promise.reject(new Error('the storage is away'))
                    : Promise.resolve(text),
            put: (key, bytes) => {
                if (options.failPut === true) {
                    return Promise.reject(new Error('the storage is full'))
                }
                puts.push(key)
                text = new TextDecoder().decode(bytes)
                return Promise.resolve()
            }
        }
    }
}

interface Fixture {
    readonly run: DeployRun
    readonly events: string[]
    /** The keys of the files of the folder that the run read. */
    readonly reads: string[]
    readonly storage: AttachmentStorage & { names: Set<string> }
    /** The output of the fake build, once it ran. */
    dist(): string
}

/**
 * A run with an object storage that holds these names, an attachment folder
 * with these files, and a build that writes a small output.
 */
function fixture(
    options: {
        stored?: string[]
        folder?: { key: string; bytes: Uint8Array }[]
        used?: string[]
        /** The sizes of files of the folder that are not the sizes of their bytes. */
        sizes?: Record<string, number>
        overrides?: Partial<DeployRun>
    } = {}
): Fixture {
    const events: string[] = []
    const storage = memoryStorage(options.stored ?? [], events)
    const local = new Map((options.folder ?? []).map((item) => [item.key, item.bytes]))
    const reads: string[] = []
    let dist: string | undefined
    let deployed: unknown
    const run: DeployRun = {
        url: 'https://preview.notes.example/',
        contentRevision: CONTENT,
        siteRevision: SITE,
        now: () => TIME,
        usedKeys: options.used ?? [PHOTO.key, PLAN.key],
        storage,
        attachments: {
            exists: (key) => Promise.resolve(local.has(key)),
            size: (key) => Promise.resolve(options.sizes?.[key] ?? local.get(key)?.length ?? 0),
            read: (key) => {
                reads.push(key)
                const bytes = local.get(key)
                return bytes === undefined
                    ? Promise.reject(new Error(`no file ${key}`))
                    : Promise.resolve(bytes)
            }
        },
        takedown: false,
        descendsFrom: () => Promise.resolve(true),
        headers: '/*\n  X-Robots-Tag: noindex\n',
        build: async () => {
            events.push('build')
            await mkdir(CACHE, { recursive: true })
            dist = await mkdtemp(join(CACHE, 'release-spec-'))
            folders.push(dist)
            await mkdir(join(dist, '-', 'resolver-map'), { recursive: true })
            await writeFile(join(dist, '-', 'resolver-map.json'), '{}')
            await writeFile(
                join(dist, '-', 'resolver-map', 'head.json'),
                JSON.stringify({ version: 1, parts: 1, records: ['pages'], map: {} })
            )
            await writeFile(join(dist, '-', 'resolver-map', '0.json'), '{}')
            await writeFile(join(dist, 'index.html'), 'home')
            return dist
        },
        limits: { files: 10, fileSize: 1000 },
        deploy: async (output) => {
            events.push('deploy')
            deployed = JSON.parse(await readFile(join(output, '-', 'deployment.json'), 'utf8'))
        },
        live: {
            read: () => {
                events.push('live?')
                return Promise.resolve(deployed)
            },
            checks: 5,
            pause: 1000,
            inARow: 3
        },
        wait: (milliseconds) => {
            events.push(`wait ${String(milliseconds)}`)
            return Promise.resolve()
        },
        log: () => undefined,
        ...options.overrides
    }
    return {
        run,
        events,
        reads,
        storage,
        dist: () => {
            if (dist === undefined) {
                throw new Error('the build did not run')
            }
            return dist
        }
    }
}

const OK: Omit<DeployResult, 'uploaded' | 'deleted' | 'warnings'> = {
    build: 'ok',
    deploy: 'ok',
    live: true,
    url: 'https://preview.notes.example/',
    contentRevision: CONTENT,
    error: null
}

describe('a deployment that stops before its first step', () => {
    test('says why, with the host when it is known', () => {
        expect(
            stoppedResult(
                new Error('the copy has changes'),
                'https://preview.notes.example/',
                false
            )
        ).toEqual({
            build: 'skipped',
            deploy: 'skipped',
            live: false,
            url: 'https://preview.notes.example/',
            contentRevision: null,
            uploaded: 0,
            deleted: 0,
            warnings: [],
            error: 'the copy has changes'
        })
    })

    // The takedown of the tool says it too: the files of the takedown stay.
    test('after a takedown, warns that a file can still be public', () => {
        expect(
            stoppedResult(new Error('the copy is behind origin/main'), '', true).warnings
        ).toEqual([
            'a file can still be public: the deployment stopped before its first step, so no file of the takedown was deleted'
        ])
    })
})

/** A progress that records the steps of the run, and stops it at the checkpoint of a chosen step (issue 231). */
function recordedProgress(stopAfter?: string): {
    progress: NonNullable<DeployRun['progress']>
    steps: string[]
    counts: string[]
} {
    const steps: string[] = []
    const counts: string[] = []
    const progress: NonNullable<DeployRun['progress']> = {
        start: (step) => {
            steps.push(`start ${step}`)
        },
        end: (step) => {
            steps.push(`end ${step}`)
        },
        within: async (step, work) => {
            steps.push(`within ${step}`)
            return await work()
        },
        count: (step, done, total) => {
            counts.push(`${step} ${String(done)}/${String(total)}`)
        },
        checkpoint: () => {
            steps.push('checkpoint')
            return steps.includes(`end ${stopAfter ?? ''}`)
                ? Promise.reject(new Error('the deploy was stopped by the author'))
                : Promise.resolve()
        },
        markTakedown: () => {
            steps.push('takedown')
        }
    }
    return { progress, steps, counts }
}

describe('the steps of a deployment (issue 231)', () => {
    test('tells each step with its count, in order, and stops nowhere after the switch', async () => {
        const site = fixture({ stored: [PHOTO.key, OLD.key], folder: [PHOTO, PLAN] })
        const seen = recordedProgress()
        const result = await deployRelease({ ...site.run, progress: seen.progress })
        expect(result.deploy).toBe('ok')
        expect(
            seen.steps.filter((one) => one !== 'checkpoint' && !one.startsWith('within'))
        ).toEqual([
            'start check',
            'end check',
            'start upload',
            'end upload',
            'start images',
            'end images',
            'start build',
            'end build',
            'start switch',
            'end switch',
            'start live',
            'end live',
            'start cleanup',
            'end cleanup'
        ])
        expect(seen.counts).toEqual(['upload 1/1', 'cleanup 1/1'])
        expect(seen.steps.indexOf('start switch')).toBeLessThan(
            seen.steps.lastIndexOf('end cleanup')
        )
        expect(seen.steps.slice(seen.steps.indexOf('start switch')).includes('checkpoint')).toBe(
            false
        )
    })

    test('a stop at the checkpoint after the build ends the run before the switch, with its reason', async () => {
        const site = fixture({ stored: [PHOTO.key, OLD.key], folder: [PHOTO, PLAN] })
        const seen = recordedProgress('build')
        const result = await deployRelease({ ...site.run, progress: seen.progress })
        expect(result.deploy).toBe('skipped')
        expect(result.live).toBe(false)
        expect(result.error).toBe('the deploy was stopped by the author')
        expect(site.events).not.toContain('deploy')
    })

    test('a stop at the checkpoint after the check uploads nothing', async () => {
        const site = fixture({ stored: [PHOTO.key, OLD.key], folder: [PHOTO, PLAN] })
        const seen = recordedProgress('check')
        const result = await deployRelease({ ...site.run, progress: seen.progress })
        expect(result.uploaded).toBe(0)
        expect(site.events).not.toContain(`put ${PLAN.key}`)
        expect(result.error).toBe('the deploy was stopped by the author')
    })
})

describe('a deployment', () => {
    // Issue 56: the build reports a catalog that it could not use in the result line.
    test('gives the warnings of the build in its result', async () => {
        const site = fixture({
            stored: [PHOTO.key, OLD.key],
            folder: [PHOTO, PLAN],
            overrides: {
                buildWarnings: () =>
                    Promise.resolve(['[store-catalog] the store catalog answers 503'])
            }
        })
        const result = await deployRelease(site.run)
        expect(result.warnings).toEqual(['[store-catalog] the store catalog answers 503'])
        expect(result.deploy).toBe('ok')
    })

    test('uploads the used files that the storage lacks before the build, then cleans the storage once live', async () => {
        const site = fixture({ stored: [PHOTO.key, OLD.key], folder: [PHOTO, PLAN] })
        const result = await deployRelease(site.run)
        expect(result).toEqual({ ...OK, uploaded: 1, deleted: 1, warnings: [] })
        expect(site.events).toEqual([
            'live?',
            'list',
            `put ${PLAN.key}`,
            'build',
            'live?',
            'deploy',
            'live?',
            'wait 1000',
            'live?',
            'wait 1000',
            'live?',
            `remove ${OLD.key}`
        ])
        expect([...site.storage.names].sort()).toEqual([PHOTO.key, PLAN.key].sort())
    })

    test('writes the deployment record and the headers file into the output', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key] })
        await deployRelease(site.run)
        expect(
            JSON.parse(await readFile(join(site.dist(), '-', 'deployment.json'), 'utf8'))
        ).toEqual({
            contentRevision: CONTENT,
            siteRevision: SITE,
            builtAt: '2031-04-01T08:00:00Z',
            previous: null,
            // The generation of the image variants that its pages name (R92).
            variants: VARIANT_GENERATION,
            // The page, the two parts of the map, `_headers` and the record itself (issue 232).
            files: 5
        })
        expect(await readFile(join(site.dist(), '_headers'), 'utf8')).toBe(
            '/*\n  X-Robots-Tag: noindex\n'
        )
        // Issue 121: the whole resolver map stays on the machine.
        expect(await readFile(join(site.dist(), '.assetsignore'), 'utf8')).toBe(
            '/-/resolver-map.json\n'
        )
    })

    test('records the time when the build ended', async () => {
        let time = new Date('2031-04-01T08:00:00Z')
        const site = fixture({ stored: [PHOTO.key, PLAN.key] })
        const build = site.run.build
        await deployRelease({
            ...site.run,
            now: () => time,
            build: async () => {
                const dist = await build(undefined)
                time = new Date('2031-04-01T08:04:30Z')
                return dist
            }
        })
        const record: unknown = JSON.parse(
            await readFile(join(site.dist(), '-', 'deployment.json'), 'utf8')
        )
        expect(record).toMatchObject({ builtAt: '2031-04-01T08:04:30Z' })
    })

    test('gives the build the revisions of its deployment record', async () => {
        const site = fixture({ stored: [OLD.key], folder: [PHOTO, PLAN] })
        const { build } = site.run
        const given: unknown[] = []
        const deploy = (contentRevision: string | null): Promise<DeployResult> =>
            deployRelease({
                ...site.run,
                contentRevision,
                build: (release) => {
                    given.push(release)
                    return build(release)
                }
            })
        await deploy(site.run.contentRevision)
        const record = JSON.parse(
            await readFile(join(site.dist(), '-', 'deployment.json'), 'utf8')
        ) as { contentRevision: string; siteRevision: string }
        expect(record.contentRevision).not.toBe(record.siteRevision)
        expect(given).toEqual([{ content: record.contentRevision, site: record.siteRevision }])
    })

    test('stops before the build when a used file is in neither place, and names its key', async () => {
        const site = fixture({ stored: [OLD.key], folder: [PHOTO] })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', live: false })
        expect(result.uploaded).toBe(0)
        expect(result.deleted).toBe(0)
        expect(result.error).toContain(PLAN.key)
        expect(result.error).not.toContain(PHOTO.key)
        expect(site.events).toEqual(['live?', 'list'])
    })

    // A file of the folder must be the file of its key: a wrong one would be
    // given under the hashed URL of another for a year.
    test('stops before the build when a file of the folder is not the file of its key', async () => {
        const site = fixture({ folder: [PHOTO, { key: PLAN.key, bytes: OLD.bytes }] })
        const result = await deployRelease(site.run)
        expect(result.build).toBe('skipped')
        expect(result.error).toContain(PLAN.key)
        expect(site.events).not.toContain(`put ${PLAN.key}`)
        expect(site.events).not.toContain('build')
    })

    // Issue 72: a file above the size limit of an attachment is never read.
    test('stops before the build when a file of the folder is above the size limit, and reads none', async () => {
        const site = fixture({ folder: [PHOTO, PLAN], sizes: { [PLAN.key]: 101 * 1024 * 1024 } })
        const result = await deployRelease(site.run)
        expect(result.build).toBe('skipped')
        expect(result.uploaded).toBe(0)
        expect(result.error).toContain(PLAN.key)
        expect(result.error).toContain('above the size limit')
        expect(site.reads).toEqual([])
        expect(site.events.filter((event) => event.startsWith('put '))).toEqual([])
    })

    test('stops before the build when an upload fails, after the uploads that run end, and counts them', async () => {
        const site = fixture({ folder: [PHOTO, PLAN] })
        let running = 0
        const result = await deployRelease({
            ...site.run,
            storage: {
                ...site.storage,
                put: async (key, bytes) => {
                    running += 1
                    if (key === PHOTO.key) {
                        running -= 1
                        throw new Error('the object storage refused to store it')
                    }
                    await Bun.sleep(5)
                    await site.storage.put(key, bytes)
                    running -= 1
                }
            }
        })
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', uploaded: 1 })
        expect(result.error).toContain('refused')
        expect(running).toBe(0)
        expect(site.events).not.toContain('build')
    })

    // A wrong folder (an empty `--dist` is the working folder) gets no file of the deployment.
    test('writes nothing into a folder that is not the output of a build', async () => {
        await mkdir(CACHE, { recursive: true })
        const folder = await mkdtemp(join(CACHE, 'release-spec-'))
        folders.push(folder)
        await writeFile(join(folder, 'package.json'), '{}')
        const site = fixture({
            stored: [PHOTO.key, PLAN.key],
            overrides: { build: () => Promise.resolve(folder) }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'failed', deploy: 'skipped' })
        expect(result.error).toContain('resolver map')
        expect(await readdir(folder)).toEqual(['package.json'])
    })

    // BUILD-08.
    test('stops a release above a limit of the host before the deployment, and deletes nothing', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key],
            overrides: { limits: { files: 2, fileSize: 1000 } }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({
            build: 'failed',
            deploy: 'skipped',
            live: false,
            deleted: 0
        })
        expect(result.error).toContain('the host takes 2 at most')
        expect(site.events).toEqual(['live?', 'list', 'build'])
    })

    test('deletes nothing when the build fails', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key],
            overrides: { build: () => Promise.reject(new Error('the build ended with the code 1')) }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'failed', deploy: 'skipped', deleted: 0 })
        expect(result.error).toContain('the build ended')
        expect(site.storage.names.has(OLD.key)).toBe(true)
    })

    test('deletes nothing when the deployment fails', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key],
            overrides: { deploy: () => Promise.reject(new Error('wrangler ended with the code 1')) }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'ok', deploy: 'failed', live: false, deleted: 0 })
        expect(site.storage.names.has(OLD.key)).toBe(true)
    })

    // Decision 4 of the comment of 2026-11-25 on issue 32: the files of a takedown
    // leave the storage also when the release fails. Only those (issue 120, F4).
    test.each([
        ['build', { build: () => Promise.reject(new Error('the build failed')) }],
        ['deployment', { deploy: () => Promise.reject(new Error('wrangler failed')) }]
    ])(
        'after a takedown, deletes the files of the takedown when the %s fails, then fails',
        async (_step, failure) => {
            const site = fixture({
                stored: [PHOTO.key, PLAN.key, OLD.key],
                overrides: { takedown: true, removedKeys: removedNotLive([OLD.key]), ...failure }
            })
            const result = await deployRelease(site.run)
            expect(result.deleted).toBe(1)
            expect(result.live).toBe(false)
            expect(result.error).toContain('failed')
            expect(site.storage.names.has(OLD.key)).toBe(false)
        }
    )

    // Two machines that deploy one target: a newer release can go live during
    // a takedown deploy that fails (issue 125 holds the lock on the host). The
    // failure deletes no file but the forced ones (issue 120, F4).
    test('after a takedown whose deployment failed, deletes no file that is not forced when another release went live meanwhile', async () => {
        const newer = {
            contentRevision: 'e'.repeat(40),
            siteRevision: SITE,
            builtAt: '2031-04-01T09:00:00Z'
        }
        let reads = 0
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key],
            overrides: {
                takedown: true,
                deploy: () => Promise.reject(new Error('wrangler failed')),
                live: {
                    read: () => {
                        reads += 1
                        // No release at the start and before the switch; then a newer one.
                        return Promise.resolve(reads <= 2 ? undefined : newer)
                    },
                    checks: 5,
                    pause: 1000,
                    inARow: 3
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ deploy: 'failed', deleted: 0 })
        expect(site.storage.names.has(OLD.key)).toBe(true)
    })

    test('after a takedown, deletes the files of the takedown also when a used file is missing', async () => {
        const site = fixture({
            stored: [PHOTO.key, OLD.key],
            overrides: { takedown: true, removedKeys: removedNotLive([OLD.key]) }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deleted: 1 })
        expect(result.error).toContain(PLAN.key)
        expect(site.events).toEqual(['live?', 'list', `remove ${OLD.key}`])
    })

    test('waits a bounded time for the host to give its record, then warns and still succeeds', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key],
            overrides: {
                live: {
                    read: () => Promise.resolve(undefined),
                    checks: 3,
                    pause: 1000,
                    inARow: 3
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'ok', deploy: 'ok', live: false, error: null })
        expect(result.warnings.join('\n')).toContain(
            'https://preview.notes.example/-/deployment.json'
        )
        expect(site.events.filter((event) => event.startsWith('wait'))).toEqual([
            'wait 1000',
            'wait 1000'
        ])
    })

    // The release before can still be live: it may use the files that the new one does not.
    test('deletes nothing when the host does not give the record of this build, but after a takedown', async () => {
        const notLive = {
            read: () => Promise.resolve(undefined),
            checks: 2,
            pause: 1000,
            inARow: 3
        }
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key],
            overrides: { live: notLive }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ deploy: 'ok', live: false, deleted: 0, error: null })
        expect(result.warnings.join('\n')).toContain('no file that a release uses was deleted')
        expect(site.storage.names.has(OLD.key)).toBe(true)

        const takedown = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key],
            overrides: { live: notLive, takedown: true, removedKeys: removedNotLive([OLD.key]) }
        })
        const removed = await deployRelease(takedown.run)
        // A takedown that is not seen live is a failure: its files still left.
        expect(removed).toMatchObject({ deploy: 'ok', live: false, deleted: 1 })
        expect(removed.error).toBe(
            'the release of the takedown was not seen live, so the takedown waits for a deploy that is seen live'
        )
        expect(takedown.storage.names.has(OLD.key)).toBe(false)
    })

    test('counts only the files that the storage still had', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key, OLD.key] })
        const result = await deployRelease({
            ...site.run,
            storage: { ...site.storage, remove: () => Promise.resolve(false) }
        })
        expect(result.deleted).toBe(0)
    })

    // After a switch, the old and the new release answer in turn for some seconds.
    test('is live once the host gives the record of this build three times in a row', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key] })
        const read = site.run.live?.read
        const OLD_RECORD = {
            contentRevision: 'e'.repeat(40),
            siteRevision: SITE,
            builtAt: '2031-03-01T08:00:00Z'
        }
        // The two checks before the deployment, then: old, a failure, new, old, new, new, new.
        const plan = ['none', 'none', 'old', 'fail', 'new', 'old', 'new', 'new', 'new']
        let calls = 0
        const result = await deployRelease({
            ...site.run,
            live: {
                read: () => {
                    const step = plan[calls] ?? 'new'
                    calls += 1
                    if (step === 'fail' || read === undefined) {
                        return Promise.reject(new Error('offline'))
                    }
                    if (step === 'none') {
                        return Promise.resolve(undefined)
                    }
                    return step === 'old' ? Promise.resolve(OLD_RECORD) : read()
                },
                checks: 8,
                pause: 1000,
                inARow: 3
            }
        })
        expect(result.live).toBe(true)
        expect(result.warnings).toEqual([])
        expect(calls).toBe(9)
    })

    test('is not live while the old and the new release answer in turn', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key, OLD.key] })
        const read = site.run.live?.read
        let calls = 0
        const result = await deployRelease({
            ...site.run,
            live: {
                read: () => {
                    calls += 1
                    return calls % 2 === 0 || read === undefined
                        ? Promise.resolve(undefined)
                        : read()
                },
                checks: 6,
                pause: 1000,
                inARow: 3
            }
        })
        expect(result).toMatchObject({ live: false, deleted: 0, error: null })
    })

    test('leaves a name of the storage that is not a key, with a warning', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key, 'notes/readme.txt'] })
        const result = await deployRelease(site.run)
        expect(result.deleted).toBe(0)
        // The name can be a path of the vault: only the count goes into the result.
        expect(result.warnings).toEqual([
            'the attachment storage has 1 file(s) that are not keys, left as they are'
        ])
        expect(site.storage.names.has('notes/readme.txt')).toBe(true)
    })

    // The claims of the shared lock are objects of the same bucket (issue 290, R191).
    test('never deletes, counts or reports a claim of the shared lock', async () => {
        const claim = `${CLAIM_PREFIX}1-2-machine-abc`
        const site = fixture({ stored: [PHOTO.key, PLAN.key, OLD.key, claim] })
        const result = await deployRelease(site.run)
        expect(result.deleted).toBe(1)
        expect(result.warnings).toEqual([])
        expect(site.storage.names.has(claim)).toBe(true)
    })

    test('after a takedown, a claim of the shared lock is not a name that is not a key', async () => {
        const claim = `${CLAIM_PREFIX}1-2-cloud-abc`
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key, claim],
            overrides: { takedown: true }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ deploy: 'ok', live: true, deleted: 1, error: null })
        expect(site.storage.names.has(claim)).toBe(true)
    })

    // The list of the URLs that wait for IndexNow is an object of the same bucket (issue 290, R195).
    // So are the link previews that the places share (R197).
    test('never deletes, counts or reports the state of the deployments, also after a takedown', async () => {
        expect(imageKeyOf(INDEXNOW_PENDING_KEY)).toBeUndefined()
        expect(imageKeyOf(SHARED_PREVIEWS_KEY)).toBeUndefined()
        expect(isPendingName(PHOTO.key)).toBe(false)
        expect(isPendingName(`${INDEXNOW_PENDING_KEY}.old`)).toBe(false)
        for (const takedown of [false, true]) {
            const site = fixture({
                stored: [PHOTO.key, PLAN.key, OLD.key, INDEXNOW_PENDING_KEY, SHARED_PREVIEWS_KEY],
                overrides: { takedown }
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ live: true, deleted: 1, error: null, warnings: [] })
            expect(site.storage.names.has(INDEXNOW_PENDING_KEY)).toBe(true)
            expect(site.storage.names.has(SHARED_PREVIEWS_KEY)).toBe(true)
        }
    })

    // Issue 290, R197: the link previews are a cache, so they never stop a release.
    describe('with the shared link previews', () => {
        /** The port, which writes its steps into the events of the run. */
        const port = (events: string[], fail = false): NonNullable<DeployRun['previews']> => {
            const step = (name: string) => (): Promise<readonly string[]> => {
                events.push(name)
                return fail ? Promise.reject(new Error('away')) : Promise.resolve([`${name} said`])
            }
            return { join: step('join'), share: step('share') }
        }

        test('joins them right before the build, and shares them once the release is live', async () => {
            for (const takedown of [false, true]) {
                const site = fixture({
                    stored: [PHOTO.key, PLAN.key, OLD.key],
                    overrides: { takedown }
                })
                const result = await deployRelease({ ...site.run, previews: port(site.events) })
                expect(result).toMatchObject({ live: true, error: null })
                expect(result.warnings).toEqual(['join said', 'share said'])
                expect(site.events.indexOf('build')).toBe(site.events.indexOf('join') + 1)
                expect(site.events.at(-1)).toBe('share')
                expect(site.events).toContain(`remove ${OLD.key}`)
            }
        })

        test('a failure is a warning of a release that is live', async () => {
            const site = fixture({ stored: [PHOTO.key, PLAN.key] })
            const result = await deployRelease({ ...site.run, previews: port(site.events, true) })
            expect(result).toMatchObject({ build: 'ok', deploy: 'ok', live: true, error: null })
            expect(result.warnings).toHaveLength(2)
            expect(result.warnings.join('\n')).toContain('away')
        })

        test('shares nothing when the build fails or the release is not seen live', async () => {
            const broken = fixture({ stored: [PHOTO.key, PLAN.key] })
            await deployRelease({
                ...broken.run,
                previews: port(broken.events),
                build: () => Promise.reject(new Error('broken'))
            })
            expect(broken.events).toContain('join')
            expect(broken.events).not.toContain('share')
            const unseen = fixture({ stored: [PHOTO.key, PLAN.key] })
            const result = await deployRelease({
                ...unseen.run,
                previews: port(unseen.events),
                live: { read: () => Promise.resolve(undefined), checks: 2, pause: 1, inARow: 1 }
            })
            expect(result).toMatchObject({ deploy: 'ok', live: false })
            expect(unseen.events).not.toContain('share')
        })

        test('a dry run touches them neither before nor after the build', async () => {
            const site = fixture()
            const { storage: _storage, live: _live, ...run } = site.run
            await deployRelease({ ...run, dryRun: true, previews: port(site.events) })
            expect(site.events).toEqual(['build', 'deploy'])
        })
    })

    // As the takedown of the tool: a name that is not a key can be a file of the takedown.
    test('after a takedown, fails on a name of the storage that is not a key, after the cleanup', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, OLD.key, 'notes/readme.txt'],
            overrides: { takedown: true }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ deploy: 'ok', live: true, deleted: 1 })
        expect(result.error).toBe(
            'after a takedown, the attachment storage has 1 file(s) that are not keys'
        )
        expect(JSON.stringify(result)).not.toContain('notes/readme.txt')
        expect(result.warnings.join('\n')).toContain('can still be public')
        expect(site.storage.names.has('notes/readme.txt')).toBe(true)
    })

    test('after a takedown, fails with a warning when the storage cannot be listed', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key], overrides: { takedown: true } })
        const result = await deployRelease({
            ...site.run,
            storage: { ...site.storage, list: () => Promise.reject(new Error('offline')) }
        })
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', deleted: 0 })
        expect(result.error).toContain('offline')
        expect(result.warnings.join('\n')).toContain('can still be public')
    })

    test('warns when the cleanup fails after a deployment that succeeded', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key, OLD.key] })
        const result = await deployRelease({
            ...site.run,
            storage: { ...site.storage, remove: () => Promise.reject(new Error('refused')) }
        })
        expect(result).toMatchObject({ deploy: 'ok', live: true, deleted: 0, error: null })
        expect(result.warnings.join('\n')).toContain('refused')
    })

    test('fails when the cleanup of a takedown fails', async () => {
        const site = fixture({ stored: [PHOTO.key, PLAN.key, OLD.key] })
        const result = await deployRelease({
            ...site.run,
            takedown: true,
            storage: { ...site.storage, remove: () => Promise.reject(new Error('refused')) }
        })
        expect(result).toMatchObject({ deploy: 'ok', live: true })
        expect(result.error).toContain('refused')
    })

    // A dry run never counts as a deployment.
    test('in a dry run, builds and checks the bundle, touches no storage and deploys nothing', async () => {
        const site = fixture()
        const { storage: _storage, live: _live, ...run } = site.run
        const result = await deployRelease({ ...run, dryRun: true })
        expect(result).toMatchObject({ build: 'ok', deploy: 'skipped', live: false, error: null })
        expect(site.events).toEqual(['build', 'deploy'])
    })
})

// Issue 54 (IDX-35, AI-06): after a release that is seen live, the deploy
// command compares the live robots.txt with the build output, and sends the
// URLs that changed since the live sitemaps to IndexNow. Both are fakes.
describe('the search engines after a deployment', () => {
    const HOST = 'https://preview.notes.example'
    const ROBOTS = 'User-agent: *\nAllow: /\n'
    const index = (...groups: string[]): string =>
        sitemapIndexXml(new Map(groups.map((group) => [group, []])), HOST)

    /** A run whose build writes these files, and a host that answers these files before and after the deployment. */
    function searchSite(options: {
        built: Record<string, string>
        before: Record<string, string>
        after?: Record<string, string>
        submit?: (batch: IndexNowBatch) => Promise<void>
        failRead?: boolean
        pending?: string[]
    }): {
        run: DeployRun
        sent: IndexNowBatch[]
        reads: string[]
        pending: { urls: string[] }
        events: string[]
    } {
        const sent: IndexNowBatch[] = []
        const reads: string[] = []
        const pending = { urls: options.pending ?? [] }
        let deployed = false
        const site = fixture({ stored: [PHOTO.key, PLAN.key, OLD.key] })
        const build = site.run.build
        const deploy = site.run.deploy
        const run: DeployRun = {
            ...site.run,
            build: async () => {
                const dist = await build(undefined)
                for (const [name, text] of Object.entries(options.built)) {
                    await writeFile(join(dist, name), text)
                }
                return dist
            },
            limits: { files: 20, fileSize: 1000 },
            deploy: async (output) => {
                await deploy(output)
                deployed = true
            },
            search: {
                read: (path) => {
                    reads.push(path)
                    if (options.failRead === true) {
                        return Promise.reject(new Error('the host cannot be reached'))
                    }
                    const files = deployed ? (options.after ?? options.built) : options.before
                    return Promise.resolve(files[path.slice(1)] ?? null)
                },
                submit: (batch) => {
                    site.events.push('indexnow')
                    if (options.submit !== undefined) {
                        return options.submit(batch)
                    }
                    sent.push(batch)
                    return Promise.resolve()
                },
                pending: {
                    read: () => Promise.resolve(pending.urls),
                    write: (urls) => {
                        pending.urls = [...urls]
                        return Promise.resolve()
                    }
                }
            }
        }
        return { run, sent, reads, pending, events: site.events }
    }

    const BUILT = {
        'robots.txt': ROBOTS,
        'sitemap.xml': index('notes'),
        'sitemap-notes.xml': sitemapXml(
            [
                { path: '/Same', lastmod: '2031-01-01T00:00:00Z' },
                { path: '/Edited', lastmod: '2031-02-01T00:00:00Z' },
                { path: '/New', lastmod: '2031-02-01T00:00:00Z' }
            ],
            HOST
        )
    }
    const BEFORE = {
        'sitemap.xml': index('notes'),
        'sitemap-notes.xml': sitemapXml(
            [
                { path: '/Same', lastmod: '2031-01-01T00:00:00Z' },
                { path: '/Edited', lastmod: '2031-01-01T00:00:00Z' },
                { path: '/Removed', lastmod: '2031-01-01T00:00:00Z' }
            ],
            HOST
        )
    }

    test('sends the new, the changed and the removed URLs once the release is live', async () => {
        const { run, sent } = searchSite({ built: BUILT, before: BEFORE })
        const result = await deployRelease(run)
        expect(result).toMatchObject({ ...OK, warnings: [] })
        expect(sent).toEqual([
            {
                host: 'preview.notes.example',
                key: INDEXNOW_KEY,
                keyLocation: `${HOST}/${INDEXNOW_KEY}.txt`,
                urlList: [`${HOST}/Edited`, `${HOST}/New`, `${HOST}/Removed`]
            }
        ])
    })

    test('sends every URL when the host had no sitemap (the switch)', async () => {
        const { run, sent } = searchSite({ built: BUILT, before: {} })
        await deployRelease(run)
        expect(sent.flatMap((batch) => batch.urlList)).toEqual([
            `${HOST}/Edited`,
            `${HOST}/New`,
            `${HOST}/Same`
        ])
    })

    test('sends nothing when no URL changed', async () => {
        const { run, sent } = searchSite({ built: BUILT, before: BUILT })
        expect((await deployRelease(run)).warnings).toEqual([])
        expect(sent).toEqual([])
    })

    test('reads no sitemap and sends nothing without the port to IndexNow (a host marked noindex)', async () => {
        const { run, reads } = searchSite({ built: BUILT, before: BEFORE })
        const search = run.search
        const result = await deployRelease({
            ...run,
            search: { read: (path) => search?.read(path) ?? Promise.resolve(null) }
        })
        expect(result).toMatchObject({ ...OK, warnings: [] })
        expect(reads).toEqual(['/robots.txt'])
    })

    test('sends nothing when the release is not seen live', async () => {
        const { run, sent } = searchSite({ built: BUILT, before: BEFORE })
        const result = await deployRelease({
            ...run,
            live: { read: () => Promise.resolve(null), checks: 2, pause: 1, inARow: 1 }
        })
        expect(result.live).toBe(false)
        expect(sent).toEqual([])
    })

    test('reads nothing and sends nothing in a dry run', async () => {
        const { run: full, sent, reads } = searchSite({ built: BUILT, before: BEFORE })
        const { storage: _storage, live: _live, ...run } = full
        await deployRelease({ ...run, dryRun: true })
        expect(sent).toEqual([])
        expect(reads).toEqual([])
    })

    test('warns, and stays a success, when IndexNow refuses a batch or the host cannot be read', async () => {
        const refused = searchSite({
            built: BUILT,
            before: BEFORE,
            submit: () => Promise.reject(new Error('IndexNow answers 429'))
        })
        const result = await deployRelease(refused.run)
        expect(result).toMatchObject({ ...OK, error: null })
        expect(result.warnings).toEqual([
            'IndexNow did not take 3 URL(s): they wait for the next deployment'
        ])
        // Review of issue 54: the URLs that IndexNow did not take are kept.
        expect(refused.pending.urls).toEqual([`${HOST}/Edited`, `${HOST}/New`, `${HOST}/Removed`])
        // A host that cannot be read: every URL of the sitemaps goes.
        const unread = searchSite({ built: BUILT, before: BEFORE, failRead: true })
        const second = await deployRelease(unread.run)
        expect(second).toMatchObject({ ...OK, error: null })
        expect(second.warnings).toEqual([
            'the live sitemaps cannot be read (the host cannot be reached), so every URL of the sitemaps went to IndexNow',
            'the live robots.txt cannot be read (the host cannot be reached)'
        ])
        expect(unread.sent.flatMap((batch) => batch.urlList)).toEqual([
            `${HOST}/Edited`,
            `${HOST}/New`,
            `${HOST}/Same`
        ])
    })

    test('sends the URLs that a deployment before kept first, then forgets them', async () => {
        const { run, sent, pending } = searchSite({
            built: BUILT,
            before: BUILT,
            pending: [`${HOST}/Waiting`, `${HOST}/New`]
        })
        expect((await deployRelease(run)).warnings).toEqual([])
        expect(sent.flatMap((batch) => batch.urlList)).toEqual([`${HOST}/Waiting`, `${HOST}/New`])
        expect(pending.urls).toEqual([])
    })

    // Review of issue 54: an old host can give a plain sitemap at /sitemap.xml.
    test('reads a plain sitemap at /sitemap.xml as the sitemap, not as an index', async () => {
        const { run, sent, reads } = searchSite({
            built: BUILT,
            before: { 'sitemap.xml': BEFORE['sitemap-notes.xml'] }
        })
        await deployRelease(run)
        expect(reads.slice(0, 1)).toEqual(['/sitemap.xml'])
        expect(reads).toHaveLength(2)
        expect(sent.flatMap((batch) => batch.urlList)).toEqual([
            `${HOST}/Edited`,
            `${HOST}/New`,
            `${HOST}/Removed`
        ])
    })

    // Decision R85: the switch sends every URL, whatever the old host lists.
    test('at the switch, reads no live sitemap and sends every URL', async () => {
        const { run, sent, reads } = searchSite({ built: BUILT, before: BUILT })
        await deployRelease({ ...run, atSwitch: true })
        expect(reads).toEqual(['/robots.txt'])
        expect(sent.flatMap((batch) => batch.urlList)).toHaveLength(3)
    })

    // Review of issue 54: a slow search engine never holds back a cleanup.
    test('tells the search engines after the cleanup of the storage', async () => {
        const { run, events } = searchSite({ built: BUILT, before: BEFORE })
        await deployRelease(run)
        expect(events.indexOf(`remove ${OLD.key}`)).toBeGreaterThan(-1)
        expect(events.indexOf('indexnow')).toBeGreaterThan(events.indexOf(`remove ${OLD.key}`))
    })

    // Issue 290, point 3 (R195): the list is an object of the bucket of the target.
    describe('with the shared list', () => {
        const REFUSED = (): Promise<void> => Promise.reject(new Error('IndexNow answers 429'))
        const CHANGED = [`${HOST}/Edited`, `${HOST}/New`, `${HOST}/Removed`]

        /** A run with the list in a storage in memory, and with the old file of the machine. */
        async function sharedSite(options: {
            stored?: string
            file?: string
            submit?: (batch: IndexNowBatch) => Promise<void>
            failRead?: boolean
            failPut?: boolean
            unchanged?: boolean
        }): Promise<{
            result: DeployResult
            sent: string[]
            object: () => unknown
            text: () => string | undefined
            puts: () => number
            file: () => Promise<string | null>
        }> {
            await mkdir(CACHE, { recursive: true })
            const folder = await mkdtemp(join(CACHE, 'pending-spec-'))
            folders.push(folder)
            const file = join(folder, 'indexnow-pending.json')
            if (options.file !== undefined) {
                await writeFile(file, options.file)
            }
            const state = memoryState(options)
            const { run, sent } = searchSite({
                built: BUILT,
                before: options.unchanged === true ? BUILT : BEFORE,
                ...(options.submit === undefined ? {} : { submit: options.submit })
            })
            if (run.search === undefined) {
                throw new Error('the run has no search engines')
            }
            const result = await deployRelease({
                ...run,
                search: {
                    ...run.search,
                    pending: pendingUrls(state.storage),
                    earlier: earlierPendingUrls(file)
                }
            })
            return {
                result,
                sent: sent.flatMap((batch) => batch.urlList),
                object: () => JSON.parse(state.text() ?? 'null') as unknown,
                text: state.text,
                puts: () => state.puts.length,
                file: () => readFile(file, 'utf8').catch(() => null)
            }
        }

        test('keeps the URLs that IndexNow did not take in the storage, and no file', async () => {
            const site = await sharedSite({ submit: REFUSED })
            expect(site.result).toMatchObject({ ...OK, error: null })
            expect(site.result.warnings).toEqual([
                'IndexNow did not take 3 URL(s): they wait for the next deployment'
            ])
            expect(site.object()).toEqual(CHANGED)
            expect(await site.file()).toBeNull()
        })

        test('sends the shared list first, then empties it', async () => {
            const site = await sharedSite({ stored: JSON.stringify([`${HOST}/Waiting`]) })
            expect(site.result.warnings).toEqual([])
            expect(site.sent).toEqual([`${HOST}/Waiting`, ...CHANGED])
            expect(site.object()).toEqual([])
        })

        test('writes nothing when no URL waits', async () => {
            const site = await sharedSite({})
            expect(site.result.warnings).toEqual([])
            expect(site.puts()).toBe(0)
        })

        test('joins the URLs of the old file with no duplicate, then removes the file', async () => {
            const site = await sharedSite({
                stored: JSON.stringify([`${HOST}/A`, `${HOST}/B`]),
                file: JSON.stringify([`${HOST}/B`, `${HOST}/C`, `${HOST}/New`]),
                submit: REFUSED
            })
            expect(site.object()).toEqual([
                `${HOST}/A`,
                `${HOST}/B`,
                `${HOST}/C`,
                `${HOST}/New`,
                `${HOST}/Edited`,
                `${HOST}/Removed`
            ])
            expect(await site.file()).toBeNull()
        })

        test('sends the URLs of the old file, then removes it', async () => {
            const site = await sharedSite({
                file: JSON.stringify([`${HOST}/C`]),
                unchanged: true
            })
            expect(site.result.warnings).toEqual([])
            expect(site.sent).toEqual([`${HOST}/C`])
            expect(site.object()).toEqual([])
            expect(await site.file()).toBeNull()
        })

        test('removes an empty old file, also when the list cannot be read', async () => {
            for (const failRead of [false, true]) {
                const site = await sharedSite({ file: '[]\n', failRead })
                expect(await site.file()).toBeNull()
                expect(site.puts()).toBe(0)
            }
        })

        test('leaves an old file that is not a list of URLs, with a warning', async () => {
            for (const file of ['{"urls": 3}', 'no JSON', '["no address"]']) {
                const site = await sharedSite({ file, submit: REFUSED })
                expect(site.result).toMatchObject({ ...OK, error: null })
                expect(site.result.warnings).toHaveLength(2)
                expect(site.result.warnings[0]).toStartWith(
                    'the URLs kept for IndexNow cannot be read ('
                )
                expect(await site.file()).toBe(file)
                expect(site.object()).toEqual(CHANGED)
            }
        })

        test('never writes over an object that is not a list of URLs, and counts what is lost', async () => {
            for (const stored of ['{"urls": 3}', 'no JSON', '', '["no address"]']) {
                const site = await sharedSite({ stored, submit: REFUSED })
                expect(site.result).toMatchObject({ ...OK, error: null })
                expect(site.result.warnings).toEqual([
                    'IndexNow did not take 3 URL(s)',
                    'the list of the URLs that wait for IndexNow cannot be read (it is not a list of URLs: delete the object -/deploy-state/indexnow-pending.json of the bucket of the target, and the next deployment starts a new list) and stays as it is: 3 URL(s) could not be saved'
                ])
                expect(site.text()).toBe(stored)
                expect(site.puts()).toBe(0)
            }
        })

        test('never writes a list that it could not read, and keeps the old file', async () => {
            const stored = JSON.stringify([`${HOST}/A`])
            const file = JSON.stringify([`${HOST}/C`])
            const site = await sharedSite({ stored, file, failRead: true, submit: REFUSED })
            expect(site.result).toMatchObject({ ...OK, error: null })
            // The URL of the old file is still in that file: it is not lost.
            expect(site.result.warnings).toEqual([
                'IndexNow did not take 4 URL(s)',
                'the list of the URLs that wait for IndexNow cannot be read (the storage is away) and stays as it is: 3 URL(s) could not be saved'
            ])
            expect(site.text()).toBe(stored)
            expect(site.puts()).toBe(0)
            expect(await site.file()).toBe(file)
        })

        test('warns with the count, and keeps the old file, when the list cannot be written', async () => {
            const stored = JSON.stringify([`${HOST}/A`])
            const file = JSON.stringify([`${HOST}/C`])
            const site = await sharedSite({ stored, file, failPut: true, submit: REFUSED })
            expect(site.result).toMatchObject({ ...OK, error: null })
            expect(site.result.warnings).toEqual([
                'IndexNow did not take 5 URL(s)',
                'the list of the URLs that wait for IndexNow cannot be written (the storage is full): 3 URL(s) could not be saved'
            ])
            expect(site.text()).toBe(stored)
            expect(await site.file()).toBe(file)
        })

        test('says that no URL is lost when a list that was sent cannot be emptied', async () => {
            const site = await sharedSite({
                stored: JSON.stringify([`${HOST}/A`]),
                failPut: true
            })
            expect(site.result.warnings).toEqual([
                'the list of the URLs that wait for IndexNow cannot be written (the storage is full): the next deployment sends its URLs again'
            ])
        })
    })

    // AI-06: the managed robots.txt of the host stays off.
    test('warns when the live robots.txt is not the one of the build', async () => {
        const { run } = searchSite({
            built: BUILT,
            before: BEFORE,
            after: { ...BUILT, 'robots.txt': `User-agent: GPTBot\nDisallow: /\n\n${ROBOTS}` }
        })
        const result = await deployRelease(run)
        expect(result).toMatchObject({ ...OK, error: null })
        expect(result.warnings).toEqual([
            'the live robots.txt is not the one of the build: check that the managed robots.txt of the host is off (AI-06)'
        ])
    })
})

describe('the search engines of a target', () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fake =
        (answers: Record<string, number>) =>
        (url: URL, init: RequestInit): Promise<Response> => {
            calls.push({ url: url.href, init })
            const status = answers[url.href] ?? 404
            return Promise.resolve(
                new Response(status === 200 ? `text of ${url.pathname}` : null, { status })
            )
        }
    const batch = {
        host: 'notes.dsebastien.net',
        key: INDEXNOW_KEY,
        keyLocation: 'x',
        urlList: ['u']
    }

    test('read the files of the host of the target, and say null for a 404', async () => {
        const search = searchHostOf(
            { host: 'preview.notes.example', noindex: true },
            fake({ 'https://preview.notes.example/robots.txt': 200 })
        )
        expect(await search.read('/robots.txt')).toBe('text of /robots.txt')
        // Review of issue 54: every call has a time limit.
        expect(calls.at(-1)?.init.signal).toBeInstanceOf(AbortSignal)
        expect(await search.read('/sitemap.xml')).toBeNull()
        const failing = searchHostOf(
            { host: 'preview.notes.example', noindex: true },
            fake({ 'https://preview.notes.example/sitemap.xml': 503 })
        )
        expect(await rejectionOf(failing.read('/sitemap.xml'))).toContain('503')
    })

    // IDX-26: nothing goes to IndexNow from a preview host, or another host.
    test('send to IndexNow only from the canonical host when it is not marked noindex', async () => {
        expect(searchHostOf({ host: 'notes.dsebastien.net', noindex: true }).submit).toBeUndefined()
        expect(
            searchHostOf({ host: 'preview.notes.example', noindex: false }).submit
        ).toBeUndefined()
        calls.length = 0
        const search = searchHostOf(
            { host: 'notes.dsebastien.net', noindex: false },
            fake({ 'https://api.indexnow.org/indexnow': 202 })
        )
        await search.submit?.(batch)
        expect(calls).toHaveLength(1)
        expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
        expect(calls[0]?.url).toBe('https://api.indexnow.org/indexnow')
        expect(calls[0]?.init.method).toBe('POST')
        expect(JSON.parse(calls[0]?.init.body as string)).toEqual(batch)
        const refused = searchHostOf(
            { host: 'notes.dsebastien.net', noindex: false },
            fake({ 'https://api.indexnow.org/indexnow': 422 })
        )
        expect(await rejectionOf(refused.submit?.(batch) ?? Promise.resolve())).toContain('422')
    })
})

describe('the URLs kept for IndexNow', () => {
    const LIST = ['https://notes.example/A', 'https://notes.example/B']

    test('are none without an object, and the list that the last write gave', async () => {
        const state = memoryState({})
        const pending = pendingUrls(state.storage)
        expect(await pending.read()).toEqual([])
        await pending.write(LIST)
        expect(await pending.read()).toEqual(LIST)
        await pending.write([])
        expect(await pending.read()).toEqual([])
        expect(state.puts).toEqual([INDEXNOW_PENDING_KEY, INDEXNOW_PENDING_KEY])
        expect(INDEXNOW_PENDING_KEY).toStartWith('-/')
    })

    test('of the old file are nothing without a file, and its list until it is removed', async () => {
        await mkdir(CACHE, { recursive: true })
        const folder = await mkdtemp(join(CACHE, 'pending-spec-'))
        folders.push(folder)
        const file = join(folder, 'indexnow-pending.json')
        const earlier = earlierPendingUrls(file)
        expect(await earlier.read()).toBeUndefined()
        await writeFile(file, JSON.stringify(LIST))
        expect(await earlier.read()).toEqual(LIST)
        await earlier.remove()
        expect(await readdir(folder)).toEqual([])
        await writeFile(file, '{"urls": 3}')
        expect(await rejectionOf(earlier.read())).toContain('is not a list of URLs')
    })

    // IDX-26: a preview host has no list, so nothing reads or writes one.
    test('belong only to the canonical host that is not marked noindex', () => {
        const kept = { storage: memoryState({}).storage, file: 'indexnow-pending.json' }
        const hosts = [
            { host: 'notes.dsebastien.net', noindex: true },
            { host: 'preview.notes.example', noindex: false }
        ]
        for (const target of hosts) {
            const search = searchHostOf(target, undefined, kept)
            expect(search.pending).toBeUndefined()
            expect(search.earlier).toBeUndefined()
        }
        const real = searchHostOf({ host: 'notes.dsebastien.net', noindex: false }, undefined, kept)
        expect(real.pending).toBeDefined()
        expect(real.earlier).toBeDefined()
    })
})

// BUILD-07: one command goes back to the release before.
describe('a revert', () => {
    const BEFORE = {
        contentRevision: 'b'.repeat(40),
        siteRevision: SITE,
        builtAt: '2031-04-01T08:00:00Z'
    }
    const LIVE = {
        contentRevision: 'a'.repeat(40),
        siteRevision: SITE,
        builtAt: '2031-04-02T08:00:00Z',
        previous: BEFORE
    }

    /** A host that gives the live record, then these records once rolled back. */
    function host(
        live: unknown,
        after: unknown[]
    ): { events: string[]; run: Omit<RevertRun, 'removalsBetween'> } {
        const events: string[] = []
        return {
            events,
            run: {
                rollback: () => {
                    events.push('rollback')
                    return Promise.resolve()
                },
                live: {
                    checks: 5,
                    pause: 1000,
                    inARow: 2,
                    read: () => {
                        events.push('live?')
                        return Promise.resolve(
                            events.includes('rollback') ? (after.shift() ?? BEFORE) : live
                        )
                    }
                },
                wait: (milliseconds) => {
                    events.push(`wait ${String(milliseconds)}`)
                    return Promise.resolve()
                }
            }
        }
    }

    // Issue 127: the release before came from another content store.
    test('refuses to go back across a move to another content store', async () => {
        const site = host({ ...LIVE, newContentStore: true }, [])
        const error = await rejectionOf(
            revertRelease({ ...site.run, removalsBetween: () => Promise.resolve([]) })
        )
        expect(error).toContain('another content store')
        expect(site.events).not.toContain('rollback')
    })

    test('rolls back, then gives the record of the release before once the host gives it in a row', async () => {
        const site = host(LIVE, [LIVE, BEFORE, BEFORE])
        const asked: string[] = []
        const result = await revertRelease({
            ...site.run,
            removalsBetween: (from, to) => {
                asked.push(`${from}..${to}`)
                return Promise.resolve([])
            }
        })
        expect(result).toEqual({ before: LIVE, after: BEFORE, changed: true })
        expect(asked).toEqual([`${BEFORE.contentRevision}..${LIVE.contentRevision}`])
        expect(site.events).toEqual([
            'live?',
            'rollback',
            'live?',
            'wait 1000',
            'live?',
            'wait 1000',
            'live?'
        ])
    })

    // The takedown would come back.
    test('refuses when a takedown lies between the release before and the live one', async () => {
        const site = host(LIVE, [])
        const message = await rejectionOf(
            revertRelease({
                ...site.run,
                removalsBetween: () => Promise.resolve(['Takedown: 1 note'])
            })
        )
        expect(message).toContain('Takedown: 1 note')
        expect(message).toContain('deploy a new release instead')
        expect(site.events).not.toContain('rollback')
    })

    // Decision 3 of the author on issue 120: a forced removal is like a takedown.
    test('refuses when a forced removal lies between the release before and the live one', async () => {
        const site = host(LIVE, [])
        const subject = 'Publish: 0 new, 0 updated, 0 removed, 1 forced, 0 skipped, 0 moved'
        const message = await rejectionOf(
            revertRelease({ ...site.run, removalsBetween: () => Promise.resolve([subject]) })
        )
        expect(message).toContain('a forced removal')
        expect(message).toContain(subject)
        expect(site.events).not.toContain('rollback')
    })

    test('refuses a history with a merge commit', async () => {
        const site = host(LIVE, [])
        const message = await rejectionOf(
            revertRelease({
                ...site.run,
                removalsBetween: () =>
                    Promise.reject(new Error('the history of the copy has a merge commit'))
            })
        )
        expect(message).toContain('merge commit')
        expect(site.events).not.toContain('rollback')
    })

    test('refuses when the copy does not know the two revisions', async () => {
        const site = host(LIVE, [])
        const message = await rejectionOf(
            revertRelease({ ...site.run, removalsBetween: () => Promise.resolve(undefined) })
        )
        expect(message).toContain('does not know')
        expect(site.events).not.toContain('rollback')
    })

    test.each([
        ['no record', undefined],
        ['no release before it', { ...LIVE, previous: null }],
        ['a record from before the release before was named', { ...BEFORE }]
    ])('refuses when the host gives %s', async (_case, live) => {
        const site = host(live, [])
        const message = await rejectionOf(
            revertRelease({ ...site.run, removalsBetween: () => Promise.resolve([]) })
        )
        expect(message).toContain('deploy a new release instead')
        expect(site.events).not.toContain('rollback')
    })

    test('says that the host does not give the release before after a bounded wait', async () => {
        const site = host(LIVE, [LIVE, LIVE, LIVE, LIVE, LIVE])
        const result = await revertRelease({
            ...site.run,
            removalsBetween: () => Promise.resolve([])
        })
        expect(result).toEqual({ before: LIVE, after: LIVE, changed: false })
    })
})

// Issue 32: a takedown must never come back with
// older content. A release whose content is not a descendant of the live
// one is refused, before anything and again right before the deployment.
describe('the release that is live', () => {
    const LIVE = {
        contentRevision: 'a'.repeat(40),
        siteRevision: SITE,
        builtAt: '2031-03-01T08:00:00Z'
    }

    /** A run whose host gives these answers in turn before the deployment. */
    function liveAnswers(answers: unknown[], overrides: Partial<DeployRun> = {}): Fixture {
        const site = fixture({ stored: [PHOTO.key, PLAN.key, OLD.key], overrides })
        const read = site.run.live?.read
        let calls = 0
        return {
            ...site,
            run: {
                ...site.run,
                live: {
                    checks: 5,
                    pause: 1000,
                    inARow: 1,
                    read: () => {
                        site.events.push('live?')
                        calls += 1
                        if (calls > answers.length) {
                            return read === undefined ? Promise.resolve(undefined) : read()
                        }
                        const answer = answers[calls - 1]
                        return answer instanceof Error
                            ? Promise.reject(answer)
                            : Promise.resolve(answer)
                    }
                }
            }
        }
    }

    test('is replaced by a release of a copy that holds its content revision', async () => {
        const asked: string[] = []
        const site = liveAnswers([LIVE, LIVE], {
            descendsFrom: (revision) => {
                asked.push(revision)
                return Promise.resolve(true)
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ deploy: 'ok', live: true, error: null })
        expect(asked).toEqual([LIVE.contentRevision])
    })

    // R104: a takedown on a state that is not sealed builds the trusted
    // sealed state without the notes that it removes. Its record names both
    // revisions, and the sealed one must not be older than the live one.
    describe('with a release built from a sealed state', () => {
        const SEALED = 'b'.repeat(40)
        const SOURCE = 'e'.repeat(40)

        test('names the sealed revision in the record of a takedown', async () => {
            const asked: string[] = []
            const site = liveAnswers([LIVE, LIVE], {
                takedown: true,
                builtFrom: SEALED,
                builtFromDescendsFrom: (revision) => {
                    asked.push(revision)
                    return Promise.resolve(true)
                }
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ deploy: 'ok', live: true, error: null })
            expect(asked).toEqual([LIVE.contentRevision])
            const record: unknown = JSON.parse(
                await readFile(join(site.dist(), '-', 'deployment.json'), 'utf8')
            )
            expect(record).toMatchObject({ contentRevision: CONTENT, builtFrom: SEALED })
        })

        test('is refused when the sealed state is older than the source of the live release', async () => {
            const asked: string[] = []
            const site = liveAnswers([{ ...LIVE, builtFrom: SOURCE }], {
                takedown: true,
                builtFrom: SEALED,
                builtFromDescendsFrom: (revision) => {
                    asked.push(revision)
                    return Promise.resolve(false)
                }
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
            expect(result.error).toContain(`the live release was built from ${SOURCE}`)
            expect(asked).toEqual([SOURCE])
        })

        test('is refused when the copy cannot say whether the sealed state holds the live one', async () => {
            const site = liveAnswers([LIVE], { takedown: true, builtFrom: SEALED })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
            expect(result.error).toContain('older content would go live')
        })

        // After the confirmation of the author, the next deploy builds the
        // confirmed commit, which descends from the takedown.
        test('is replaced by a release of a copy that holds its content revision', async () => {
            const asked: string[] = []
            const live = { ...LIVE, builtFrom: SOURCE }
            const site = liveAnswers([live, live], {
                descendsFrom: (revision) => {
                    asked.push(revision)
                    return Promise.resolve(true)
                }
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ deploy: 'ok', live: true, error: null })
            expect(asked).toEqual([LIVE.contentRevision])
        })
    })

    // A revert goes back to it.
    test('is named in the record of the release that replaces it', async () => {
        const site = liveAnswers([{ ...LIVE, previous: null }, LIVE])
        await deployRelease(site.run)
        const record: unknown = JSON.parse(
            await readFile(join(site.dist(), '-', 'deployment.json'), 'utf8')
        )
        expect(record).toMatchObject({ previous: LIVE })
    })

    test('refuses right before the deployment when another release went live during the build', async () => {
        const site = liveAnswers([undefined, LIVE])
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'ok', deploy: 'skipped' })
        expect(result.error).toContain('during the build')
    })

    test('is never replaced by older content, and nothing is touched, also after a takedown', async () => {
        const site = liveAnswers([LIVE], {
            takedown: true,
            descendsFrom: () => Promise.resolve(false)
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({
            build: 'skipped',
            deploy: 'skipped',
            live: false,
            deleted: 0
        })
        expect(result.error).toContain(LIVE.contentRevision)
        expect(result.error).toContain('not in the history')
        expect(site.events.filter((event) => event !== 'live?')).toEqual([])
    })

    test('refuses a live revision that the copy does not know', async () => {
        const site = liveAnswers([LIVE], { descendsFrom: () => Promise.resolve(undefined) })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
        expect(result.error).toContain('does not know')
    })

    test('refuses when the record of the live release cannot be read', async () => {
        const site = liveAnswers([new Error('the host answers 503')])
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
        expect(result.error).toContain('503')
    })

    test('refuses a record of the live release that is not a record', async () => {
        const site = liveAnswers([{ contentRevision: 'latest' }])
        expect((await deployRelease(site.run)).error).toContain('cannot be read')
    })

    test('refuses right before the deployment when a newer release went live during the build', async () => {
        const NEWER = { ...LIVE, contentRevision: 'b'.repeat(40) }
        const site = liveAnswers([LIVE, NEWER], {
            takedown: true,
            descendsFrom: (revision) => Promise.resolve(revision === LIVE.contentRevision)
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'ok', deploy: 'skipped', live: false, deleted: 0 })
        expect(result.error).toContain(NEWER.contentRevision)
        // The list of the storage came before the build: the forced files left then.
        expect(result.warnings.join('\n')).not.toContain('no file of the takedown was deleted')
        expect(site.events).not.toContain('deploy')
        expect(site.storage.names.has(OLD.key)).toBe(true)
    })

    test('refuses right before the deployment when the copy changed during the build', async () => {
        const site = liveAnswers([], {
            takedown: true,
            beforeDeploy: () =>
                Promise.reject(new Error('the copy of the content store has changes'))
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'ok', deploy: 'skipped', deleted: 0 })
        expect(result.error).toContain('has changes')
        expect(site.events).not.toContain('deploy')
    })

    test('lets an output built elsewhere replace no release of the content store', async () => {
        const dist = liveAnswers([LIVE], { contentRevision: null })
        const refused = await deployRelease(dist.run)
        expect(refused).toMatchObject({ build: 'skipped', deploy: 'skipped' })
        expect(refused.error).toContain('--dist')

        const first = liveAnswers([undefined, undefined], { contentRevision: null })
        expect(await deployRelease(first.run)).toMatchObject({ deploy: 'ok', error: null })

        const over = liveAnswers(
            [
                { ...LIVE, contentRevision: null },
                { ...LIVE, contentRevision: null }
            ],
            {
                contentRevision: null
            }
        )
        expect(await deployRelease(over.run)).toMatchObject({ deploy: 'ok', error: null })
    })

    // Issue 127: a host moves to another content store only when the author
    // asks for it, and the record says so.
    test('moves to another content store when the run asks for it, and the record names the move', async () => {
        const lines: string[] = []
        const site = liveAnswers([LIVE, LIVE], {
            newContentStore: true,
            descendsFrom: () => Promise.resolve(undefined),
            contentStoreHas: () => Promise.resolve(false),
            log: (line) => lines.push(line)
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ deploy: 'ok', live: true, error: null })
        const record: unknown = JSON.parse(
            await readFile(join(site.dist(), '-', 'deployment.json'), 'utf8')
        )
        expect(record).toMatchObject({ newContentStore: true, previous: LIVE })
        expect(lines.join('\n')).toContain(
            `replaces the live content revision ${LIVE.contentRevision}`
        )
    })

    test('names no move in the record of a release of the same content store', async () => {
        const site = liveAnswers([LIVE, LIVE])
        await deployRelease(site.run)
        const record: unknown = JSON.parse(
            await readFile(join(site.dist(), '-', 'deployment.json'), 'utf8')
        )
        expect(record).not.toHaveProperty('newContentStore')
    })

    test('refuses a move when the copy knows the live content revision', async () => {
        const same = liveAnswers([LIVE], {
            newContentStore: true,
            descendsFrom: () => Promise.resolve(true)
        })
        const result = await deployRelease(same.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
        expect(result.error).toContain('same content store')

        const diverged = liveAnswers([LIVE], {
            newContentStore: true,
            descendsFrom: () => Promise.resolve(false)
        })
        const refused = await deployRelease(diverged.run)
        expect(refused).toMatchObject({ build: 'skipped', deploy: 'skipped' })
        expect(refused.error).toContain('not in the history')
    })

    // A copy that is only behind does not know the live revision either.
    test('refuses a move when the content store of the copy has the live revision', async () => {
        const asked: string[] = []
        const site = liveAnswers([LIVE], {
            newContentStore: true,
            descendsFrom: () => Promise.resolve(undefined),
            contentStoreHas: (revision) => {
                asked.push(revision)
                return Promise.resolve(true)
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
        expect(result.error).toContain('fetch the copy')
        expect(asked).toEqual([LIVE.contentRevision])
    })

    test('refuses a move when nothing can say that the content store lacks the live revision', async () => {
        for (const contentStoreHas of [
            undefined,
            () => Promise.reject(new Error('the content store cannot be reached'))
        ]) {
            const site = liveAnswers([LIVE], {
                newContentStore: true,
                descendsFrom: () => Promise.resolve(undefined),
                ...(contentStoreHas === undefined ? {} : { contentStoreHas })
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
            expect(result.error).toContain('cannot')
        }
    })

    test('refuses a move when another release went live during the build', async () => {
        const NEWER = { ...LIVE, contentRevision: 'b'.repeat(40) }
        const site = liveAnswers([LIVE, NEWER], {
            newContentStore: true,
            descendsFrom: () => Promise.resolve(undefined),
            contentStoreHas: () => Promise.resolve(false)
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'ok', deploy: 'skipped' })
        expect(result.error).toContain('during the build')
    })

    test('refuses a move when the host has no release of a content store', async () => {
        for (const live of [undefined, { ...LIVE, contentRevision: null }]) {
            const site = liveAnswers([live], {
                newContentStore: true,
                descendsFrom: () => Promise.resolve(undefined)
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped' })
            expect(result.error).toContain('no release of a content store')
        }
    })

    test('refuses a move with --dist and with a takedown, and touches nothing', async () => {
        const dist = liveAnswers([LIVE], { newContentStore: true, contentRevision: null })
        expect((await deployRelease(dist.run)).error).toContain('--dist')
        const takedown = liveAnswers([LIVE], {
            newContentStore: true,
            takedown: true,
            descendsFrom: () => Promise.resolve(undefined)
        })
        const result = await deployRelease(takedown.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', deleted: 0 })
        expect(result.error).toContain('takedown')
        expect(takedown.events.filter((event) => event !== 'live?')).toEqual([])
    })
})

describe('the record that a host gives', () => {
    test('is read at its path, never from a cache', async () => {
        const asked: string[] = []
        const record = await readHostRecord('https://preview.notes.example/', (url, init) => {
            asked.push(`${url.href} ${String(init.cache)}`)
            return Promise.resolve(Response.json({ contentRevision: CONTENT }))
        })
        expect(record).toEqual({ contentRevision: CONTENT })
        expect(asked).toEqual(['https://preview.notes.example/-/deployment.json no-store'])
    })

    test('fails when the host fails', async () => {
        expect(
            await rejectionOf(
                readHostRecord('https://preview.notes.example/', () =>
                    Promise.resolve(new Response('upstream', { status: 503 }))
                )
            )
        ).toContain('503')
    })

    test('is none when the host answers no record', async () => {
        expect(
            await readHostRecord('https://preview.notes.example/', () =>
                Promise.resolve(new Response('Not found', { status: 404 }))
            )
        ).toBeUndefined()
    })
})

describe('the result line of a deployment', () => {
    test('is one line of JSON after its mark', () => {
        const line = resultLine({ ...OK, uploaded: 2, deleted: 1, warnings: ['a\nb'] })
        expect(line.startsWith('DEPLOY-RESULT {')).toBe(true)
        expect(line).not.toContain('\n')
        expect(JSON.parse(line.slice('DEPLOY-RESULT '.length))).toEqual({
            ...OK,
            uploaded: 2,
            deleted: 1,
            warnings: ['a\nb']
        })
    })
})

// Issue 120 (decisions of the author of 2026-11-25): the deployment keeps the
// files of the new release and of the release before it, so one revert keeps
// its files. The files of a takedown, of a forced removal and the files that
// the guards withdrew leave at once, also when the release fails, and a
// failure deletes no other file (F4).
describe('the cleanup of the object storage', () => {
    const A_OLD = file('the old image of note A')
    const A_NEW = file('the new image of note A')
    const B = file('the image of note B')
    const SHARED = file('an image of note B and of note C')
    const GONE = file('an image that no release uses')
    const LIVE_RELEASE = {
        contentRevision: 'a'.repeat(40),
        siteRevision: SITE,
        builtAt: '2031-03-01T08:00:00Z'
    }

    /** A run whose host gives the live release until this run deploys its own. */
    function overLive(
        options: Parameters<typeof fixture>[0],
        live: unknown = LIVE_RELEASE
    ): Fixture {
        const site = fixture(options)
        const checks = site.run.live
        if (checks === undefined) {
            throw new Error('the fixture has a host')
        }
        return {
            ...site,
            run: {
                ...site.run,
                live: { ...checks, read: async () => (await checks.read()) ?? live }
            }
        }
    }

    /** The keys that the live release uses, by its content revision. */
    const liveUses =
        (keys: string[]) =>
        (revision: string): Promise<string[] | undefined> =>
            Promise.resolve(revision === LIVE_RELEASE.contentRevision ? keys : undefined)

    // The acceptance test of F4.
    test.each([
        ['the build fails', { build: () => Promise.reject(new Error('the build failed')) }],
        ['the deployment fails', { deploy: () => Promise.reject(new Error('wrangler failed')) }],
        [
            'the release is not seen live',
            {
                live: {
                    read: () => Promise.resolve(LIVE_RELEASE),
                    checks: 2,
                    pause: 1000,
                    inARow: 3
                }
            }
        ]
    ])(
        'after a takedown, when %s, deletes the file of the taken-down note and keeps the old file of another note',
        async (_case, failure: Partial<DeployRun>) => {
            const site = overLive({
                stored: [A_OLD.key, A_NEW.key, B.key],
                used: [A_NEW.key],
                overrides: {
                    takedown: true,
                    removedKeys: removedNotLive([B.key]),
                    releaseKeys: liveUses([A_OLD.key, B.key]),
                    ...failure
                }
            })
            const result = await deployRelease(site.run)
            expect(result.error).not.toBeNull()
            expect(result.deleted).toBe(1)
            expect([...site.storage.names].sort()).toEqual([A_OLD.key, A_NEW.key].sort())
        }
    )

    // Business rule 16 wins (decision 4 of the author).
    test('after a takedown whose build failed, deletes a file that the taken-down note shared with a note of the live release only', async () => {
        const site = overLive({
            stored: [SHARED.key, A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                takedown: true,
                removedKeys: removedNotLive([SHARED.key]),
                releaseKeys: liveUses([SHARED.key]),
                build: () => Promise.reject(new Error('the build failed'))
            }
        })
        await deployRelease(site.run)
        expect([...site.storage.names]).toEqual([A_NEW.key])
    })

    test('never deletes a file of a takedown that the new release uses', async () => {
        const site = overLive({
            stored: [B.key, A_NEW.key],
            used: [A_NEW.key, B.key],
            overrides: {
                takedown: true,
                removedKeys: removedNotLive([B.key]),
                releaseKeys: liveUses([B.key]),
                build: () => Promise.reject(new Error('the build failed'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result.deleted).toBe(0)
        expect(site.storage.names.has(B.key)).toBe(true)
    })

    // Decision 3 of the author: a forced removal is like a takedown, also in
    // a deployment that a publication started.
    test('without a takedown, still deletes the files of a forced removal when the build fails, and no other file', async () => {
        const site = overLive({
            stored: [A_OLD.key, A_NEW.key, B.key, GONE.key],
            used: [A_NEW.key],
            overrides: {
                removedKeys: removedNotLive([B.key]),
                releaseKeys: liveUses([A_OLD.key, B.key]),
                build: () => Promise.reject(new Error('the build failed'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'failed', deleted: 1 })
        expect([...site.storage.names].sort()).toEqual([A_OLD.key, A_NEW.key, GONE.key].sort())
    })

    // The files of a takedown leave before the build: at once.
    test('deletes the forced files before the uploads and the build', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key],
            folder: [PHOTO],
            used: [A_NEW.key, PHOTO.key],
            overrides: {
                takedown: true,
                removedKeys: removedNotLive([B.key]),
                releaseKeys: liveUses([B.key])
            }
        })
        await deployRelease(site.run)
        expect(site.events.slice(0, 4)).toEqual([
            'live?',
            'list',
            `remove ${B.key}`,
            `put ${PHOTO.key}`
        ])
    })

    test('after a deployment that succeeded, keeps the files of the release before it, and deletes them after the next one', async () => {
        const first = overLive({
            stored: [A_OLD.key, A_NEW.key, GONE.key],
            used: [A_NEW.key],
            overrides: { releaseKeys: liveUses([A_OLD.key]) }
        })
        const result = await deployRelease(first.run)
        expect(result).toMatchObject({ live: true, deleted: 1, error: null })
        expect(result.warnings).toEqual([])
        expect([...first.storage.names].sort()).toEqual([A_OLD.key, A_NEW.key].sort())

        // The next deployment replaces the release of the first one, which uses A_NEW only.
        const record: unknown = JSON.parse(
            await readFile(join(first.dist(), '-', 'deployment.json'), 'utf8')
        )
        const second = overLive(
            {
                stored: [...first.storage.names],
                used: [A_NEW.key],
                overrides: { releaseKeys: () => Promise.resolve([A_NEW.key]) }
            },
            record
        )
        await deployRelease(second.run)
        expect([...second.storage.names]).toEqual([A_NEW.key])
    })

    test('never keeps a file of a takedown or of a forced removal for the release before', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key],
            used: [A_NEW.key],
            overrides: { removedKeys: removedNotLive([B.key]), releaseKeys: liveUses([B.key]) }
        })
        await deployRelease(site.run)
        expect([...site.storage.names]).toEqual([A_NEW.key])
    })

    // Decision 2 of the author: the files that the guards withdrew.
    test('deletes the withdrawn files first, also when the build fails, and never counts them as missing', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key, A_OLD.key],
            used: [A_NEW.key, B.key, PLAN.key],
            overrides: {
                withdrawnKeys: [B.key, PLAN.key],
                releaseKeys: liveUses([A_OLD.key, B.key]),
                build: () => Promise.reject(new Error('the build failed'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'failed', deleted: 1 })
        expect(result.error).toContain('the build failed')
        expect([...site.storage.names].sort()).toEqual([A_NEW.key, A_OLD.key].sort())
    })

    test('never uploads a withdrawn file, and never keeps it for the release before', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key],
            folder: [PLAN],
            used: [A_NEW.key, B.key, PLAN.key],
            overrides: { withdrawnKeys: [PLAN.key, B.key], releaseKeys: liveUses([B.key]) }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, uploaded: 0, error: null })
        expect(site.events).not.toContain(`put ${PLAN.key}`)
        expect([...site.storage.names]).toEqual([A_NEW.key])
    })

    test('fails, and goes on with the release, when a forced file cannot be deleted', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key],
            used: [A_NEW.key],
            overrides: { removedKeys: removedNotLive([B.key]), releaseKeys: liveUses([]) }
        })
        const result = await deployRelease({
            ...site.run,
            storage: {
                ...site.storage,
                remove: (name) =>
                    name === B.key
                        ? Promise.reject(new Error('refused'))
                        : site.storage.remove(name)
            }
        })
        expect(result).toMatchObject({ deploy: 'ok', live: true })
        expect(result.error).toContain('refused')
        expect(result.warnings.join('\n')).toContain('can still be public')
    })

    // The edge cases of item 19 of the plan, decision 5 of the author.
    test.each([
        ['the live release came from --dist', { ...LIVE_RELEASE, contentRevision: null }, {}],
        [
            'git cannot read the content revision of the live release',
            LIVE_RELEASE,
            { releaseKeys: () => Promise.resolve(undefined) }
        ],
        [
            'git fails on the content revision of the live release',
            LIVE_RELEASE,
            { releaseKeys: () => Promise.reject(new Error('git failed')) }
        ]
    ])('when %s, deletes only the forced files, with a warning', async (_case, live, overrides) => {
        const site = overLive(
            {
                stored: [A_OLD.key, A_NEW.key, B.key],
                used: [A_NEW.key],
                overrides: { removedKeys: removedNotLive([B.key]), ...overrides }
            },
            live
        )
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, deleted: 1, error: null })
        expect(result.warnings.join('\n')).toContain('the release before')
        expect([...site.storage.names].sort()).toEqual([A_OLD.key, A_NEW.key].sort())
    })

    test('on a first deployment, keeps only the files of the new release', async () => {
        const site = fixture({ stored: [A_OLD.key, A_NEW.key], used: [A_NEW.key] })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, deleted: 1, error: null, warnings: [] })
        expect([...site.storage.names]).toEqual([A_NEW.key])
    })

    // Review round 1, A1: a takedown or a forced removal between the live
    // release and the copy makes the run a takedown, from any machine and
    // any tool: its pages must go.
    const FORCED = 'Publish: 0 new, 0 updated, 0 removed, 1 forced, 0 skipped, 0 moved'

    test('counts as a takedown when a forced removal lies between the live release and the copy: not seen live is a failure', async () => {
        const asked: string[] = []
        const site = overLive({
            stored: [A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                releaseKeys: liveUses([A_NEW.key]),
                removalsBetween: (from, to) => {
                    asked.push(`${from}..${to}`)
                    return Promise.resolve([FORCED])
                },
                live: {
                    read: () => Promise.resolve(LIVE_RELEASE),
                    checks: 2,
                    pause: 1000,
                    inARow: 3
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(asked).toEqual([`${LIVE_RELEASE.contentRevision}..${CONTENT}`])
        expect(result).toMatchObject({ deploy: 'ok', live: false })
        expect(result.error).toContain('was not seen live')
        expect(result.warnings.join('\n')).toContain(FORCED)
    })

    // The review of issue 290: others can read the log of a build at Cloudflare.
    test('in the cloud, the result has counts only: no subject, no manifest file and no removed key', async () => {
        const site = overLive({
            stored: [A_NEW.key, GONE.key],
            used: [A_NEW.key],
            overrides: {
                place: 'cloud',
                releaseKeys: liveUses([A_NEW.key]),
                removedKeys: () =>
                    Promise.resolve({
                        notLive: [GONE.key],
                        inLive: [],
                        warnings: ['manifest/secret.json at abc is not a manifest entry']
                    }),
                removalsBetween: () => Promise.resolve(['Takedown: Secret note'])
            }
        })
        const result = await deployRelease({
            ...site.run,
            storage: {
                ...site.storage,
                remove: (key) => Promise.reject(new Error(`refused ${key}`))
            }
        })
        const text = JSON.stringify(result).toLowerCase()
        expect(text).not.toContain('secret')
        expect(text).not.toContain(GONE.key)
        expect(result.warnings.join('\n')).toContain('the live release and this one (1 commit(s))')
        expect(result.warnings.join('\n')).toContain('1 warning(s) of the history')
        expect(result.error).toContain('1 file(s)')
    })

    test('counts as a takedown when a forced removal lies between: a failed cleanup fails it', async () => {
        const site = overLive({
            stored: [A_NEW.key, GONE.key],
            used: [A_NEW.key],
            overrides: {
                releaseKeys: liveUses([A_NEW.key]),
                removalsBetween: () => Promise.resolve([FORCED])
            }
        })
        const result = await deployRelease({
            ...site.run,
            storage: { ...site.storage, remove: () => Promise.reject(new Error('refused')) }
        })
        expect(result).toMatchObject({ deploy: 'ok', live: true })
        expect(result.error).toContain('refused')
    })

    test('counts as a takedown when the copy cannot say what lies between', async () => {
        const site = overLive({
            stored: [A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                releaseKeys: liveUses([A_NEW.key]),
                removalsBetween: () => Promise.reject(new Error('git failed')),
                live: {
                    read: () => Promise.resolve(LIVE_RELEASE),
                    checks: 2,
                    pause: 1000,
                    inARow: 3
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result.error).toContain('was not seen live')
    })

    test('is no takedown when nothing lies between the live release and the copy', async () => {
        const site = overLive({
            stored: [A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                releaseKeys: liveUses([A_NEW.key]),
                removalsBetween: () => Promise.resolve([]),
                live: {
                    read: () => Promise.resolve(LIVE_RELEASE),
                    checks: 2,
                    pause: 1000,
                    inARow: 3
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ deploy: 'ok', live: false, error: null })
    })

    // Review round 1, A2, and round 2, R4: the withdrawn files leave also
    // when the release is refused, once the copy knows the live revision.
    test('deletes the withdrawn files before the check of the live release, so a refusal still deletes them', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key, GONE.key],
            used: [A_NEW.key],
            overrides: {
                withdrawnKeys: [B.key],
                removedKeys: removedNotLive([GONE.key]),
                descendsFrom: () => Promise.resolve(false)
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deleted: 1 })
        expect(result.error).toContain('is not in the history of this copy')
        expect(site.events.slice(0, 2)).toEqual(['live?', `remove ${B.key}`])
        // The files of a takedown wait for the check of the live release.
        expect([...site.storage.names].sort()).toEqual([A_NEW.key, GONE.key].sort())
    })

    // Review round 2, R2: a read of the copy that fails still lets the
    // withdrawn files leave.
    // Last look, L1: the keys of the new release cannot be read (a broken
    // manifest at the commit of the copy). The files of the removals leave
    // all the same, then the run stops.
    test('when the keys of the release cannot be read, deletes the files of every removal, then stops', async () => {
        const site = overLive({
            stored: [A_NEW.key, A_OLD.key, B.key, GONE.key],
            used: [A_NEW.key],
            overrides: {
                usedKeys: () => Promise.reject(new Error('the manifest is not valid')),
                removedKeys: () => Promise.resolve({ notLive: [B.key], inLive: [A_OLD.key] }),
                releaseKeys: liveUses([A_OLD.key])
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', deleted: 2 })
        expect(result.error).toContain('not valid')
        expect([...site.storage.names].sort()).toEqual([A_NEW.key, GONE.key].sort())
        expect(result.warnings.join('\n')).toContain('can still be public')
        expect(site.events).not.toContain('build')
    })

    test('when the keys of the release and the history cannot be read, deletes every file that the live release does not use, then stops', async () => {
        const site = overLive({
            stored: [A_NEW.key, A_OLD.key, B.key, GONE.key],
            used: [A_NEW.key],
            overrides: {
                usedKeys: () => Promise.reject(new Error('the manifest is not valid')),
                removedKeys: () => Promise.reject(new Error('the copy is shallow')),
                releaseKeys: liveUses([A_OLD.key, A_NEW.key])
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', deleted: 2 })
        expect([...site.storage.names].sort()).toEqual([A_NEW.key, A_OLD.key].sort())
        expect(result.warnings.join('\n')).toContain('can still be public')
        expect(result.warnings.join('\n')).toContain('the copy is shallow')
    })

    test('when the keys of the release cannot be read, deletes the withdrawn files, then stops', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key, GONE.key],
            used: [A_NEW.key],
            overrides: {
                withdrawnKeys: [B.key],
                takedown: true,
                usedKeys: () => Promise.reject(new Error('the manifest is not valid'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', deleted: 1 })
        expect(result.error).toContain('not valid')
        expect([...site.storage.names].sort()).toEqual([A_NEW.key, GONE.key].sort())
        expect(site.events).not.toContain('build')
        // Review round 3, T7: the warning names the real cause.
        expect(result.warnings.join('\n')).not.toContain('could not be listed')
        expect(result.warnings.join('\n')).toContain('the manifest is not valid')
    })

    // Review round 3, decision of the author of 2026-11-26: a history that
    // cannot be read fails closed, and never stops the run before its forced step.
    test.each([
        ['a deployment', false],
        ['a takedown', true]
    ])(
        'when the history of the copy cannot be read, %s deletes every file that the new release does not use, with the cause, and goes on',
        async (_case, takedown) => {
            const site = overLive({
                stored: [A_NEW.key, A_OLD.key, B.key, GONE.key],
                used: [A_NEW.key],
                overrides: {
                    takedown,
                    withdrawnKeys: [B.key],
                    releaseKeys: liveUses([A_OLD.key]),
                    removedKeys: () =>
                        Promise.reject(new Error('the copy of the content store is shallow'))
                }
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ build: 'ok', deploy: 'ok', live: true, error: null })
            expect([...site.storage.names]).toEqual([A_NEW.key])
            expect(result.warnings.join('\n')).toContain('the copy of the content store is shallow')
            // At once, before the build.
            expect(site.events.indexOf(`remove ${A_OLD.key}`)).toBeLessThan(
                site.events.indexOf('build')
            )
        }
    )

    test('gives the warnings of the read of the history', async () => {
        const site = overLive({
            stored: [A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                releaseKeys: liveUses([]),
                removedKeys: () =>
                    Promise.resolve({
                        notLive: [],
                        inLive: [],
                        warnings: ['manifest/x.json of the commit c is not a manifest entry']
                    })
            }
        })
        const result = await deployRelease(site.run)
        expect(result.warnings).toContain('manifest/x.json of the commit c is not a manifest entry')
    })

    // Review round 3, T4: a copy that is not clean or behind is refused, after
    // the withdrawn files left when that is safe.
    test.each([
        ['has changes, at the main of the content store', true, true, 1],
        ['is behind, and knows the live revision', false, true, 1],
        ['is behind, and does not know the live revision', false, undefined, 0],
        // Last look, L2: a newer release is live, and the fetch brought its commit.
        ['is behind a newer live release that it knows', false, false, 0]
    ])(
        'refuses a copy that %s, and deletes the withdrawn files as it may',
        async (_case, atMain, known, deleted) => {
            const site = overLive({
                stored: [A_NEW.key, B.key],
                used: [A_NEW.key],
                overrides: {
                    withdrawnKeys: [B.key],
                    copyRefusal: 'the copy of the content store has changes',
                    copyAtMain: atMain,
                    descendsFrom: () => Promise.resolve(known)
                }
            })
            const result = await deployRelease(site.run)
            expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', deleted })
            expect(result.error).toContain('has changes')
            expect(site.storage.names.has(B.key)).toBe(deleted === 0)
            expect(site.events).not.toContain('list')
        }
    )

    // Review round 3, T2: a merge in the range of a revert stays a refusal,
    // and makes a deployment count as a takedown.
    test('the deployment counts as a takedown on a merge commit', async () => {
        const site = overLive({
            stored: [A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                releaseKeys: liveUses([A_NEW.key]),
                removalsBetween: () => Promise.reject(new Error('a merge commit')),
                live: {
                    read: () => Promise.resolve(LIVE_RELEASE),
                    checks: 2,
                    pause: 1000,
                    inARow: 3
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result.error).toContain('was not seen live')
        expect(result.warnings.join('\n')).toContain('counts as a takedown')
    })

    // Review round 2, R4: a copy that does not know the live revision can be
    // older than a release of another machine.
    test('refuses without deleting the withdrawn files when the copy does not know the live revision', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key],
            used: [A_NEW.key],
            overrides: { withdrawnKeys: [B.key], descendsFrom: () => Promise.resolve(undefined) }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deleted: 0 })
        expect(result.error).toContain('does not know the live content revision')
        expect(site.storage.names.has(B.key)).toBe(true)
    })

    test('deletes the withdrawn files when the record of the live release cannot be read, then refuses', async () => {
        const site = overLive({
            stored: [A_NEW.key, B.key],
            used: [A_NEW.key],
            overrides: {
                withdrawnKeys: [B.key],
                live: {
                    read: () => Promise.reject(new Error('offline')),
                    checks: 2,
                    pause: 1000,
                    inARow: 3
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'skipped', deleted: 1 })
        expect(result.error).toContain('cannot be read')
        expect(site.storage.names.has(B.key)).toBe(false)
    })

    // Review round 2, R3: a removal that the live release holds no longer
    // beats a note that uses its file openly.
    test('keeps a file of an old takedown that a note of the live release uses openly, when the build fails', async () => {
        const site = overLive({
            stored: [A_OLD.key, A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                removedKeys: () => Promise.resolve({ notLive: [], inLive: [A_OLD.key] }),
                releaseKeys: liveUses([A_OLD.key]),
                build: () => Promise.reject(new Error('the build failed'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'failed', deleted: 0 })
        expect(site.storage.names.has(A_OLD.key)).toBe(true)
    })

    test('keeps it after a deployment that is live too, for the release before', async () => {
        const site = overLive({
            stored: [A_OLD.key, A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                removedKeys: () => Promise.resolve({ notLive: [], inLive: [A_OLD.key] }),
                releaseKeys: liveUses([A_OLD.key])
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, deleted: 0, error: null })
        expect(site.storage.names.has(A_OLD.key)).toBe(true)
    })

    // The file of a takedown whose cleanup failed before: neither the new nor
    // the live release uses it.
    test.each([
        ['the build fails', { build: () => Promise.reject(new Error('the build failed')) }],
        ['the release is live', {}]
    ])(
        'deletes a file of an old takedown that neither the new nor the live release uses, when %s',
        async (_case, overrides: Partial<DeployRun>) => {
            const site = overLive({
                stored: [B.key, A_NEW.key, A_OLD.key],
                used: [A_NEW.key],
                overrides: {
                    removedKeys: () => Promise.resolve({ notLive: [], inLive: [B.key] }),
                    releaseKeys: liveUses([A_OLD.key]),
                    ...overrides
                }
            })
            const result = await deployRelease(site.run)
            expect(result.deleted).toBe(1)
            expect([...site.storage.names].sort()).toEqual([A_NEW.key, A_OLD.key].sort())
        }
    )

    test('asks the history with the live content revision', async () => {
        const asked: (string | null)[] = []
        const site = overLive({
            stored: [A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                removedKeys: (live) => {
                    asked.push(live)
                    return Promise.resolve({ notLive: [], inLive: [] })
                },
                releaseKeys: liveUses([])
            }
        })
        await deployRelease(site.run)
        expect(asked).toEqual([LIVE_RELEASE.contentRevision])
    })

    // A revert across a move is refused: the release before cannot come back.
    test('after a move to another content store, keeps only the files of the new release', async () => {
        const site = overLive({
            stored: [A_OLD.key, A_NEW.key],
            used: [A_NEW.key],
            overrides: {
                newContentStore: true,
                descendsFrom: () => Promise.resolve(undefined),
                contentStoreHas: () => Promise.resolve(false),
                releaseKeys: () => Promise.resolve(undefined)
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, deleted: 1, error: null })
        expect([...site.storage.names]).toEqual([A_NEW.key])
    })
})

// Issue 87, PERF-25: the variants of an image are files derived from it, so
// they follow every rule of its file.
describe('the variants of the images of a release', () => {
    const COVER = file('the cover of a book')
    const LIVE_RELEASE = {
        contentRevision: 'a'.repeat(40),
        siteRevision: SITE,
        builtAt: '2031-03-01T08:00:00Z'
    }
    const VARIANTS = [
        { step: 480, width: 480, height: 720 },
        { step: 800, width: 800, height: 1200 }
    ] as const
    const imageOf = (key: string): ReleaseImage => ({
        key,
        name: 'cover.jpg',
        width: 1000,
        height: 1500,
        variants: VARIANTS
    })
    const variantsOf = (key: string): string[] => [variantKey(key, 480), variantKey(key, 800)]
    /** An encoder that writes the step into each variant. */
    const encode = (bytes: Uint8Array, image: ReleaseImage): Promise<Uint8Array[]> =>
        Promise.resolve(
            image.variants.map((variant) =>
                new TextEncoder().encode(`${String(variant.step)} ${String(bytes.length)}`)
            )
        )

    /** A run whose host gives the live release until this run deploys its own. */
    function overLive(
        options: Parameters<typeof fixture>[0],
        live: object = LIVE_RELEASE
    ): Fixture {
        const site = fixture(options)
        const checks = site.run.live
        if (checks === undefined) {
            throw new Error('the fixture has a host')
        }
        return {
            ...site,
            run: {
                ...site.run,
                live: { ...checks, read: async () => (await checks.read()) ?? live }
            }
        }
    }

    test('are made from the file of the folder and uploaded before the build, when the storage lacks them', async () => {
        const encoded: string[] = []
        const site = fixture({
            stored: [PHOTO.key, variantKey(PHOTO.key, 480)],
            folder: [PHOTO, COVER],
            used: [PHOTO.key, COVER.key],
            overrides: {
                images: () => Promise.resolve([imageOf(PHOTO.key), imageOf(COVER.key)]),
                encode: (bytes, image) => {
                    encoded.push(image.key)
                    return encode(bytes, image)
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 4, deleted: 0, warnings: [] })
        expect(encoded.sort()).toEqual([PHOTO.key, COVER.key].sort())
        const puts = site.events.filter((event) => event.startsWith('put '))
        expect(puts.sort()).toEqual(
            [COVER.key, variantKey(PHOTO.key, 800), ...variantsOf(COVER.key)]
                .map((name) => `put ${name}`)
                .sort()
        )
        expect(site.events.indexOf('build')).toBeGreaterThan(
            Math.max(...puts.map((put) => site.events.indexOf(put)))
        )
    })

    test('are never made again when the storage has them all', async () => {
        const site = fixture({
            stored: [COVER.key, ...variantsOf(COVER.key)],
            used: [COVER.key],
            overrides: {
                images: [imageOf(COVER.key)],
                encode: () => Promise.reject(new Error('no encode'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0, deleted: 0, warnings: [] })
        expect(site.reads).toEqual([])
    })

    // Review round 1 of issue 87 (R92): a variant never blocks a deployment.
    // A page that names a missing variant gets the file of its image.
    test('that cannot be made give a warning that names the image, and the release goes on', async () => {
        const site = fixture({
            stored: [COVER.key],
            folder: [COVER],
            used: [COVER.key],
            overrides: {
                images: [imageOf(COVER.key)],
                encode: () => Promise.reject(new Error('the file is not an image'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0 })
        expect(result.warnings).toEqual([
            `the variants of the image cover.jpg (${COVER.key}) were not made, so its pages give its file: the file is not an image`
        ])
    })

    test('of a cut JPEG and a cut PNG give a warning each, with the encoder of the deploy', async () => {
        const photo = new Uint8Array(
            await sharp({
                create: {
                    width: 1000,
                    height: 1500,
                    channels: 3,
                    background: '#000',
                    noise: { type: 'gaussian', mean: 128, sigma: 30 }
                }
            })
                .jpeg()
                .toBuffer()
        )
        const plan = new Uint8Array(
            await sharp({
                create: { width: 1000, height: 1500, channels: 3, background: '#335' }
            })
                .png()
                .toBuffer()
        )
        const cut = (bytes: Uint8Array): { key: string; bytes: Uint8Array } => {
            const part = bytes.subarray(0, bytes.length >> 1)
            return { key: createHash('sha256').update(part).digest('hex'), bytes: part }
        }
        const jpeg = cut(photo)
        const png = cut(plan)
        const site = fixture({
            stored: [jpeg.key, png.key],
            folder: [jpeg, png],
            used: [jpeg.key, png.key],
            overrides: {
                images: [imageOf(jpeg.key), { ...imageOf(png.key), name: 'plan.png' }],
                encode: encodeVariants
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0, error: null })
        expect(result.warnings).toHaveLength(2)
        expect(result.warnings.join('\n')).toContain(`cover.jpg (${jpeg.key})`)
        expect(result.warnings.join('\n')).toContain(`plan.png (${png.key})`)
    })

    test('whose image is not in the folder give a warning, and the release goes on', async () => {
        const site = fixture({
            stored: [COVER.key],
            used: [COVER.key],
            overrides: { images: [imageOf(COVER.key)], encode }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0 })
        expect(result.warnings).toEqual([
            `the variants of the image cover.jpg (${COVER.key}) were not made, so its pages give its file: its file is not in the attachment folder`
        ])
    })

    test('give a warning when the images of the release cannot be read, and the release goes on', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key],
            overrides: {
                images: () => Promise.reject(new Error('the manifest is not valid')),
                encode
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK })
        expect(result.warnings).toEqual([
            'no variant of an image was made, so the pages give the files of the images: the manifest is not valid'
        ])
    })

    test('give a warning when one cannot be uploaded, and the release goes on', async () => {
        const site = fixture({
            stored: [COVER.key],
            folder: [COVER],
            used: [COVER.key],
            overrides: { images: [imageOf(COVER.key)], encode }
        })
        const put = site.storage.put.bind(site.storage)
        site.storage.put = (key, bytes) =>
            key === variantKey(COVER.key, 800)
                ? Promise.reject(new Error('the storage refused it'))
                : put(key, bytes)
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 1 })
        expect(result.warnings.join('\n')).toContain('the storage refused it')
    })

    test('of an image whose frames have more than 50 megapixels are none, with the same warning', async () => {
        const site = fixture({
            stored: [COVER.key],
            folder: [COVER],
            used: [COVER.key],
            overrides: {
                images: [imageOf(COVER.key)],
                encode: () => Promise.reject(new TooManyPixelsError())
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0 })
        expect(result.warnings).toEqual([
            `the image cover.jpg (${COVER.key}) has more than 50 million pixels, so it has no variant and its pages give its file`
        ])
    })

    test('of an image of more than 50 megapixels are none, with a warning', async () => {
        const site = fixture({
            stored: [COVER.key],
            folder: [COVER],
            used: [COVER.key],
            overrides: {
                images: [{ ...imageOf(COVER.key), width: 10_000, height: 6_000, variants: [] }],
                encode: () => Promise.reject(new Error('no encode'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0 })
        expect(result.warnings).toEqual([
            `the image cover.jpg (${COVER.key}) has more than 50 million pixels, so it has no variant and its pages give its file`
        ])
        expect(site.reads).toEqual([])
    })

    test('of large images are made one at a time, and the others together', async () => {
        const many = [file('one'), file('two'), file('three'), file('four')]
        let running = 0
        const peaks: Record<string, number> = {}
        const site = fixture({
            stored: many.map((item) => item.key),
            folder: many,
            used: many.map((item) => item.key),
            overrides: {
                images: many.map((item, index) => ({
                    ...imageOf(item.key),
                    ...(index < 2 ? { width: 6_000, height: 4_000 } : {})
                })),
                encode: async (bytes, image) => {
                    running += 1
                    peaks[image.key] = running
                    await Bun.sleep(5)
                    running -= 1
                    return await encode(bytes, image)
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 8, warnings: [] })
        const [first, second, third, fourth] = many.map((item) => peaks[item.key])
        expect([first, second]).toEqual([1, 1])
        expect(Math.max(third ?? 0, fourth ?? 0)).toBe(2)
    })

    // `bun run variants`: the warm-up before a deployment, with no build.
    test('are made apart from a deployment: only the missing ones, and nothing is deleted', async () => {
        const site = fixture({ stored: [PHOTO.key, variantKey(PHOTO.key, 480)], folder: [PHOTO] })
        const result = await makeVariants(
            { ...site.run, encode },
            [imageOf(PHOTO.key), imageOf(COVER.key)],
            site.storage,
            new Set(site.storage.names)
        )
        expect(result.uploaded).toBe(1)
        expect(result.warnings).toEqual([
            `the variants of the image cover.jpg (${COVER.key}) were not made, so its pages give its file: its file is not in the attachment folder`
        ])
        expect(site.events).toEqual([`put ${variantKey(PHOTO.key, 800)}`])
    })

    // Review round 1, point 2: a takedown never waits for an encoder.
    test('are not made by a takedown', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key],
            folder: [PHOTO, PLAN],
            overrides: {
                takedown: true,
                images: [imageOf(PHOTO.key)],
                encode: () => Promise.reject(new Error('no encode'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0, warnings: [] })
        expect(site.reads).toEqual([])
    })

    // Review round 1, point 5: a newer encoder gives new names, and the old ones
    // stay only while the release before names them.
    test('of another generation stay only while the release before uses that generation', async () => {
        const other = `${PHOTO.key}-w800-${String(VARIANT_GENERATION + 1)}.webp`
        const before = (record: object): Fixture =>
            overLive(
                {
                    stored: [PHOTO.key, PLAN.key, other],
                    overrides: {
                        images: [],
                        releaseKeys: () => Promise.resolve([PHOTO.key, PLAN.key])
                    }
                },
                record
            )
        const without = before(LIVE_RELEASE)
        expect(await deployRelease(without.run)).toMatchObject({ live: true, deleted: 1 })
        expect(without.storage.names.has(other)).toBe(false)

        const using = before({ ...LIVE_RELEASE, variants: VARIANT_GENERATION + 1 })
        expect(await deployRelease(using.run)).toMatchObject({ live: true, deleted: 0 })
        expect(using.storage.names.has(other)).toBe(true)
    })

    // Review round 3: a move takes no file of the content store before it.
    test('of another generation leave on a move to another content store, whatever the live record names', async () => {
        const other = `${PHOTO.key}-w800-${String(VARIANT_GENERATION + 1)}.webp`
        const site = overLive(
            {
                stored: [PHOTO.key, PLAN.key, other, variantKey(PHOTO.key, 480)],
                overrides: {
                    images: [],
                    newContentStore: true,
                    descendsFrom: () => Promise.resolve(undefined),
                    contentStoreHas: () => Promise.resolve(false),
                    releaseKeys: () => Promise.resolve(undefined)
                }
            },
            { ...LIVE_RELEASE, variants: VARIANT_GENERATION + 1 }
        )
        expect(await deployRelease(site.run)).toMatchObject({ live: true, deleted: 1 })
        expect([...site.storage.names].sort()).toEqual(
            [PHOTO.key, PLAN.key, variantKey(PHOTO.key, 480)].sort()
        )
    })

    // The last look: a machine where sharp cannot load stops after the first
    // failure, with one warning for every image.
    test('stop to be made after sharp cannot load, with one warning', async () => {
        const many = ['one', 'two', 'three', 'four', 'five', 'six'].map(file)
        let calls = 0
        const site = fixture({
            stored: many.map((item) => item.key),
            folder: many,
            used: many.map((item) => item.key),
            overrides: {
                images: many.map((item) => imageOf(item.key)),
                encode: () => {
                    calls += 1
                    return Promise.reject(new EncoderUnavailableError(new Error('no binary')))
                }
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0 })
        expect(result.warnings).toEqual([
            'the variants of 6 images were not made, so their pages give their files: sharp cannot load on this machine (no binary)'
        ])
        expect(calls).toBeLessThan(6)
    })

    // Review round 3: a deployment encodes for 10 minutes at most.
    test('stop to be made after the time limit of a run, with a warning, and the rest wait', async () => {
        const many = [file('one'), file('two'), file('three')]
        let minutes = 0
        const site = fixture({
            stored: many.map((item) => item.key),
            folder: many,
            used: many.map((item) => item.key),
            overrides: {
                images: many.map((item) => imageOf(item.key)),
                encode,
                // Each read of the clock is six minutes later.
                now: () => new Date(Date.UTC(2031, 3, 1, 8, (minutes += 6)))
            }
        })
        const result = await makeVariants(
            { ...site.run, encodeTimeLimit: 10 * 60_000 },
            many.map((item) => imageOf(item.key)),
            site.storage,
            new Set(site.storage.names)
        )
        expect(result.uploaded).toBe(2)
        expect(result.warnings).toEqual([
            'the variants of 2 images were not made in the time limit of 10 minutes of this run, so their pages give their files: the next deployment or bun run variants makes them'
        ])
        expect(VARIANT_TIME_LIMIT).toBe(10 * 60_000)
    })

    test('are names of the storage that belong to their image: no warning, and no failure after a takedown', async () => {
        const site = fixture({
            stored: [PHOTO.key, PLAN.key, ...variantsOf(PHOTO.key)],
            overrides: { takedown: true, images: [imageOf(PHOTO.key)], encode }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0, deleted: 0, warnings: [] })
    })

    test('leave the storage with their image when no release uses it, and stay for the release before', async () => {
        const site = overLive({
            stored: [
                PHOTO.key,
                ...variantsOf(PHOTO.key),
                OLD.key,
                ...variantsOf(OLD.key),
                COVER.key,
                ...variantsOf(COVER.key)
            ],
            used: [PHOTO.key],
            overrides: {
                images: [imageOf(PHOTO.key)],
                encode,
                releaseKeys: (revision) =>
                    Promise.resolve(
                        revision === LIVE_RELEASE.contentRevision ? [OLD.key] : undefined
                    )
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, deleted: 3, error: null })
        expect([...site.storage.names].sort()).toEqual(
            [PHOTO.key, ...variantsOf(PHOTO.key), OLD.key, ...variantsOf(OLD.key)].sort()
        )
    })

    test('of a takedown leave at once with their image, also when the build fails', async () => {
        const site = overLive({
            stored: [PHOTO.key, COVER.key, ...variantsOf(COVER.key)],
            used: [PHOTO.key],
            overrides: {
                takedown: true,
                images: [],
                removedKeys: removedNotLive([COVER.key]),
                releaseKeys: () => Promise.resolve([COVER.key]),
                build: () => Promise.reject(new Error('the build failed'))
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ build: 'failed', deleted: 3 })
        expect([...site.storage.names]).toEqual([PHOTO.key])
    })

    test('of a withdrawn file leave first with it, also when the run is refused, and are never made', async () => {
        const site = overLive({
            stored: [PHOTO.key, COVER.key, ...variantsOf(COVER.key)],
            folder: [COVER],
            used: [PHOTO.key, COVER.key],
            overrides: {
                withdrawnKeys: [COVER.key],
                images: [imageOf(COVER.key)],
                encode: () => Promise.reject(new Error('no encode')),
                releaseKeys: () => Promise.resolve([COVER.key])
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, uploaded: 0, deleted: 3, error: null })
        expect([...site.storage.names]).toEqual([PHOTO.key])
        // Before the check of the live release, without a list of the storage.
        expect(site.events.slice(0, 2 + variantKeysOf(COVER.key).length)).toEqual([
            'live?',
            ...[COVER.key, ...variantKeysOf(COVER.key)].map((name) => `remove ${name}`)
        ])

        const refused = overLive({
            stored: [COVER.key, ...variantsOf(COVER.key)],
            overrides: {
                withdrawnKeys: [COVER.key],
                copyRefusal: 'the copy has changes',
                copyAtMain: true
            }
        })
        const answer = await deployRelease(refused.run)
        expect(answer.error).toBe('the copy has changes')
        expect([...refused.storage.names]).toEqual([])
    })

    test('of an older generation follow their image too, and leave with a forced file after the list', async () => {
        const older = `${COVER.key}-w1000-1.webp`
        const site = overLive({
            stored: [PHOTO.key, COVER.key, older],
            used: [PHOTO.key],
            overrides: {
                withdrawnKeys: [COVER.key],
                images: [],
                releaseKeys: () => Promise.resolve([COVER.key])
            }
        })
        const result = await deployRelease(site.run)
        expect(result).toMatchObject({ live: true, deleted: 2, error: null, warnings: [] })
        expect([...site.storage.names]).toEqual([PHOTO.key])
    })

    test('when the keys of the release cannot be read, leave with the files of every removal', async () => {
        const site = overLive({
            stored: [PHOTO.key, COVER.key, ...variantsOf(COVER.key)],
            overrides: {
                usedKeys: () => Promise.reject(new Error('the manifest is not valid')),
                removedKeys: () => Promise.resolve({ notLive: [COVER.key], inLive: [] })
            }
        })
        const result = await deployRelease(site.run)
        expect(result.deleted).toBe(3)
        expect([...site.storage.names]).toEqual([PHOTO.key])

        const blind = overLive({
            stored: [PHOTO.key, COVER.key, ...variantsOf(COVER.key)],
            overrides: {
                usedKeys: () => Promise.reject(new Error('the manifest is not valid')),
                removedKeys: () => Promise.reject(new Error('the copy is shallow')),
                releaseKeys: () => Promise.resolve([PHOTO.key])
            }
        })
        const answer = await deployRelease(blind.run)
        expect(answer.deleted).toBe(3)
        expect([...blind.storage.names]).toEqual([PHOTO.key])
    })
})

// Issue 290, point 4 (R196): a build at Cloudflare has no attachment folder, so
// a machine uploads the attachments and their variants before it
// (`bun run variants`), with no build and no deployment.
describe('the upload ahead of a build', () => {
    const COVER = file('the cover of a book')
    const LIVE_RELEASE = {
        contentRevision: 'a'.repeat(40),
        siteRevision: SITE,
        builtAt: '2031-03-01T08:00:00Z'
    }
    const CLOUD_ADVICE =
        'run `bun run variants` on the machine that has the attachment folder, then start the build again'
    const imageOf = (key: string): ReleaseImage => ({
        key,
        name: 'cover.jpg',
        width: 700,
        height: 900,
        variants: [{ step: 480, width: 480, height: 617 }]
    })
    const encode = (): Promise<Uint8Array[]> => Promise.resolve([new Uint8Array([1])])
    const small = (key: string): string => variantKey(key, 480)

    /** An upload ahead with the storage and the folder of a fixture. */
    function ahead(
        options: Parameters<typeof fixture>[0],
        overrides: Partial<AheadRun> = {}
    ): Fixture & { ahead: AheadRun } {
        const site = fixture(options)
        const step = (name: string) => (): Promise<void> => {
            site.events.push(name)
            return Promise.resolve()
        }
        return {
            ...site,
            ahead: {
                attachments: site.run.attachments,
                log: () => undefined,
                now: () => TIME,
                encode,
                storage: site.storage,
                guard: step('guard'),
                unmoved: step('unmoved'),
                usedKeys: () => Promise.resolve(options?.used ?? []),
                withdrawnKeys: () => Promise.resolve([]),
                images: () => Promise.resolve([]),
                ...overrides
            }
        }
    }

    /** A later deployment over the live release, with the storage that the upload ahead left. */
    function later(names: Iterable<string>, options: Parameters<typeof fixture>[0]): Fixture {
        const site = fixture({ ...options, stored: [...names] })
        const checks = site.run.live
        if (checks === undefined) {
            throw new Error('the fixture has a host')
        }
        return {
            ...site,
            run: {
                ...site.run,
                releaseKeys: () => Promise.resolve([OLD.key]),
                live: { ...checks, read: async () => (await checks.read()) ?? LIVE_RELEASE },
                ...options?.overrides
            }
        }
    }

    test('uploads each attachment that the storage lacks, then the variants, and deletes nothing', async () => {
        const site = ahead(
            { stored: [PHOTO.key, OLD.key], folder: [PLAN, COVER], used: [PHOTO.key, COVER.key] },
            { images: () => Promise.resolve([imageOf(COVER.key)]) }
        )
        expect(await uploadAhead(site.ahead)).toEqual({
            attachments: 1,
            images: 1,
            variants: 1,
            warnings: []
        })
        expect(site.events).toEqual([
            'guard',
            'unmoved',
            'list',
            'unmoved',
            `put ${COVER.key}`,
            'unmoved',
            `put ${small(COVER.key)}`
        ])
        // The file of no public entry (PLAN) is never read.
        expect(new Set(site.reads)).toEqual(new Set([COVER.key]))
    })

    test.each(['guard', 'unmoved'] as const)(
        'reaches neither the storage nor a file when the check "%s" of the copy refuses',
        async (check) => {
            const site = ahead(
                { folder: [COVER], used: [COVER.key] },
                { [check]: () => Promise.reject(new Error('the state is not sealed')) }
            )
            expect(await rejectionOf(uploadAhead(site.ahead))).toContain('not sealed')
            expect(site.events.filter((event) => event !== 'guard')).toEqual([])
            expect(site.reads).toEqual([])
        }
    )

    test('never uploads nor reads a withdrawn file, nor its variants', async () => {
        const site = ahead(
            { folder: [PHOTO, COVER], used: [PHOTO.key, COVER.key] },
            {
                withdrawnKeys: () => Promise.resolve([COVER.key]),
                images: () => Promise.resolve([imageOf(COVER.key)])
            }
        )
        expect(await uploadAhead(site.ahead)).toMatchObject({ attachments: 1, variants: 0 })
        expect([...site.storage.names]).toEqual([PHOTO.key])
        expect(site.reads).toEqual([PHOTO.key])
    })

    // The review of issue 290: a key withdrawn during the run left the machine after that.
    describe('when a key is withdrawn during the run', () => {
        const files = Array.from({ length: 60 }, (_, index) => file(`file ${String(index)}`))
        const last =
            files
                .map(({ key }) => key)
                .sort()
                .at(-1) ?? ''

        test('the later batches leave it on the machine', async () => {
            let withdrawn: string[] = []
            const site = ahead(
                { folder: files, used: files.map(({ key }) => key) },
                { withdrawnKeys: () => Promise.resolve(withdrawn) }
            )
            const put = site.storage.put.bind(site.storage)
            site.storage.put = async (key, bytes) => {
                await put(key, bytes)
                withdrawn = [last]
            }
            expect(await uploadAhead(site.ahead)).toMatchObject({ attachments: 59 })
            expect(site.storage.names.has(last)).toBe(false)
            expect(site.reads).not.toContain(last)
            // The checks are for a batch, not for each file.
            expect(site.events.filter((event) => event === 'unmoved').length).toBeLessThan(6)
        })

        test('a copy that moved stops the run', async () => {
            let checks = 0
            const site = ahead(
                { folder: files, used: files.map(({ key }) => key) },
                {
                    unmoved: () => {
                        checks += 1
                        return checks > 2
                            ? Promise.reject(new Error('the copy moved'))
                            : Promise.resolve()
                    }
                }
            )
            expect(await rejectionOf(uploadAhead(site.ahead))).toContain('the copy moved')
            expect(site.storage.names.size).toBeLessThan(files.length)
        })

        test('its variants stay on the machine too', async () => {
            let withdrawn: string[] = []
            const site = ahead(
                { folder: [COVER], used: [COVER.key] },
                {
                    withdrawnKeys: () => Promise.resolve(withdrawn),
                    images: () => Promise.resolve([imageOf(COVER.key)])
                }
            )
            const put = site.storage.put.bind(site.storage)
            site.storage.put = async (key, bytes) => {
                await put(key, bytes)
                withdrawn = [COVER.key]
            }
            expect(await uploadAhead(site.ahead)).toMatchObject({ variants: 0, warnings: [] })
            expect([...site.storage.names]).toEqual([COVER.key])
        })
    })

    test('stops on a key in neither place, a wrong file and a file above the limit', async () => {
        const missing = ahead({ folder: [PHOTO], used: [PHOTO.key, COVER.key] })
        expect(await rejectionOf(uploadAhead(missing.ahead))).toContain(COVER.key)
        const wrong = ahead({
            folder: [{ key: COVER.key, bytes: PHOTO.bytes }],
            used: [COVER.key]
        })
        expect(await rejectionOf(uploadAhead(wrong.ahead))).toContain('not the file of its key')
        const large = ahead({
            folder: [COVER],
            used: [COVER.key],
            sizes: { [COVER.key]: 101 * 1024 * 1024 }
        })
        expect(await rejectionOf(uploadAhead(large.ahead))).toContain('above the size limit')
        for (const site of [missing, wrong, large]) {
            expect([...site.storage.names]).toEqual([])
        }
    })

    test('stops when an upload fails, and a variant that cannot be made is a warning', async () => {
        const failed = ahead({ folder: [COVER], used: [COVER.key] })
        failed.storage.put = () => Promise.reject(new Error('the storage refused it'))
        expect(await rejectionOf(uploadAhead(failed.ahead))).toContain('refused')

        const site = ahead(
            { folder: [COVER], used: [COVER.key] },
            {
                images: () => Promise.resolve([imageOf(COVER.key)]),
                encode: () => Promise.reject(new Error('the file is not an image'))
            }
        )
        const result = await uploadAhead(site.ahead)
        expect(result).toMatchObject({ attachments: 1, variants: 0 })
        expect(result.warnings.join()).toContain('the file is not an image')
    })

    test('lets a build with no attachment folder go live, with no warning', async () => {
        const site = ahead(
            { stored: [OLD.key], folder: [COVER], used: [OLD.key, COVER.key] },
            { images: () => Promise.resolve([imageOf(COVER.key)]) }
        )
        await uploadAhead(site.ahead)
        const cloud = later(site.storage.names, {
            used: [OLD.key, COVER.key],
            overrides: { place: 'cloud', images: [imageOf(COVER.key)] }
        })
        expect(await deployRelease(cloud.run)).toMatchObject({ ...OK, uploaded: 0, warnings: [] })
    })

    // Design point 3a: the cleanup of an older revision takes the early files away.
    test('is undone by the cleanup of an older revision: the build at Cloudflare stops first, and the live files stay', async () => {
        const site = ahead(
            { stored: [OLD.key], folder: [COVER], used: [OLD.key, COVER.key] },
            { images: () => Promise.resolve([imageOf(COVER.key)]) }
        )
        await uploadAhead(site.ahead)
        const older = later(site.storage.names, { used: [OLD.key] })
        expect(await deployRelease(older.run)).toMatchObject({ ...OK, deleted: 2 })
        expect([...older.storage.names]).toEqual([OLD.key])

        const cloud = later(older.storage.names, {
            used: [OLD.key, COVER.key],
            overrides: { place: 'cloud', images: [imageOf(COVER.key)] }
        })
        const result = await deployRelease(cloud.run)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', deleted: 0 })
        expect(result.error).toContain(CLOUD_ADVICE)
        expect(result.error).toContain(COVER.key)
        expect(cloud.events).not.toContain('build')
        expect([...cloud.storage.names]).toEqual([OLD.key])
    })

    // Design point 3b: they leave at once, also when the build then fails.
    test.each([
        ['a takedown', { takedown: true, removedKeys: removedNotLive([COVER.key]) }],
        ['a takedown of another device', { removedKeys: removedNotLive([COVER.key]) }],
        ['a guard', { withdrawnKeys: [COVER.key] }]
    ])(
        'loses the early file and its variant to %s before the build',
        async (_case, overrides: Partial<DeployRun>) => {
            const site = ahead(
                { stored: [OLD.key], folder: [COVER], used: [OLD.key, COVER.key] },
                { images: () => Promise.resolve([imageOf(COVER.key)]) }
            )
            await uploadAhead(site.ahead)
            expect(site.storage.names.has(small(COVER.key))).toBe(true)
            const cloud = later(site.storage.names, {
                used: [OLD.key],
                overrides: {
                    place: 'cloud',
                    build: () => Promise.reject(new Error('the build failed')),
                    ...overrides
                }
            })
            expect(await deployRelease(cloud.run)).toMatchObject({ build: 'failed', deleted: 2 })
            expect([...cloud.storage.names]).toEqual([OLD.key])
        }
    )

    test('is asked for by one warning of a build at Cloudflare that lacks variants, with keys and no name', async () => {
        const images = [imageOf(PHOTO.key), imageOf(COVER.key)]
        const cloud = later([PHOTO.key, COVER.key], {
            used: [PHOTO.key, COVER.key],
            overrides: {
                place: 'cloud',
                encode,
                images: [...images, { ...imageOf(PLAN.key), variants: [] }],
                usedKeys: [PHOTO.key, COVER.key, PLAN.key]
            }
        })
        cloud.storage.names.add(PLAN.key)
        const result = await deployRelease(cloud.run)
        expect(result).toMatchObject({ ...OK, uploaded: 0 })
        expect(result.warnings).toHaveLength(2)
        const text = result.warnings.join('\n')
        expect(text).toContain(CLOUD_ADVICE)
        for (const item of [PHOTO, COVER, PLAN]) {
            expect(text).toContain(item.key)
        }
        expect(text).not.toContain('cover.jpg')
    })
})

// The lower bound of the seal (R104): an upload never goes on without knowing it.
describe('the record of the live release for an upload ahead', () => {
    const url = 'https://preview.notes.example/'

    test('is null for a host with no release, and refuses a record that cannot be read', async () => {
        const answer = (status: number, body: string) => (): Promise<Response> =>
            Promise.resolve(new Response(body, { status }))
        expect(await recordOfHost(url, answer(404, ''))).toBeNull()
        expect(await rejectionOf(recordOfHost(url, answer(503, '')))).toContain('503')
        expect(await rejectionOf(recordOfHost(url, answer(200, '{}')))).toContain('cannot be read')
    })
})
