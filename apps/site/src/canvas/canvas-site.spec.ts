import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
    FIXTURE_CANVASES,
    FIXTURE_NOTE_TYPES,
    FIXTURE_VAULT,
    copyFixtureVault,
    jsonCanvasFindings,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { folderPath, recentPath, typeHubPath, type ResolverMap } from '@dsebastien-website/resolver'
import { fileNoteTypes, nodeDevice } from '../../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../../plugin/src/publishing/tool.ts'
import { createSearch } from '../search/engine.ts'
import { pagefindEngine } from '../search/full-text.ts'
import { partFileName, type TitleRow } from '../search/titles.ts'
import { startSiteBuild } from '../test-build.ts'

// A published canvas is found and listed as a page of the site (issue 173,
// D18, D20, R103): the title index and the full-text index, the sitemaps,
// the recent lists and the list of its folder with a badge, and a canvas in
// a noindex folder. The tool publishes the fixture vault with the fixture
// canvas and an invented canvas in the noindex folder, the site is built,
// and the tests search its indexes with the code of the page. Invented names
// only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const TIME = '2031-05-01T00:00:00Z'
const BOARD = FIXTURE_CANVASES[0] ?? ''
const BOARD_PATH = '/50+Field+guide/Garden+board.canvas'
/** The noindex folder of the configuration (R103), and a canvas in it, written into the copy of the vault. */
const NOINDEX_FOLDER = '20 Library/20.01 Films'
const FILM_BOARD = `${NOINDEX_FOLDER}/Reel board.canvas`
const FILM_BOARD_PATH = '/20+Library/20.01+Films/Reel+board.canvas'
const FILM_BOARD_TEXT = 'Splicing the orchard reels'
/**
 * A canvas with no page (issue 165, point 4 of "The build"): a published
 * note `X.canvas.md` keeps the address of the canvas `X.canvas`. The tool
 * holds such a canvas; a store of another state can hold both, so the test
 * writes its entry and its cleaned canvas into the store.
 */
const SHADOW_NOTE = '10 Garden/Shadow board.canvas.md'
const SHADOW = '10 Garden/Shadow board.canvas'
const SHADOW_ID = 'c0ffee00c0ffee0a'
const SHADOW_PATH = '/10+Garden/Shadow+board.canvas'
const SHADOW_TEXT = 'Quenchbeam lanterns of the cellar'
/** A canvas of the fixture vault that the author did not select. */
const NOT_SELECTED = '50 Field guide/Bed layout.canvas'
/** The note of a card of the fixture canvas that is under a guard (the deny list). */
const SHED = '90 Locked Shed/Shed inventory.md'

let stores: TestStores | undefined
let outDir = ''
let exitCode = -1
let map: ResolverMap | undefined

function built(): { dir: string; map: ResolverMap } {
    if (outDir === '' || map === undefined) throw new Error('the site was not built')
    return { dir: outDir, map }
}

async function output(file: string): Promise<string> {
    return readFile(join(built().dir, file), 'utf8')
}

/** The search of the page, over the files of the output. */
function search(): ReturnType<typeof createSearch> {
    const dir = built().dir
    const json = async (file: string): Promise<unknown> => JSON.parse(await output(file)) as unknown
    return createSearch({
        keys: async () =>
            ((await json('-/search/titles.json')) as { keys: Record<string, boolean> }).keys,
        part: async (key) => {
            const { parts } = (await json('-/search/titles.json')) as {
                parts: Record<string, string>
            }
            const hash = parts[key]
            return hash === undefined
                ? undefined
                : ((await json(`-/search/titles/${partFileName(key, hash)}.json`)) as TitleRow[])
        },
        fullText: pagefindEngine(`${pathToFileURL(join(dir, '-', 'search', 'pagefind')).href}/`)
    })
}

/** What Pagefind finds for a word: each page with the number of places of the word in it. */
async function places(word: string): Promise<Record<string, number>> {
    const module = (await import(
        `${pathToFileURL(join(built().dir, '-', 'search', 'pagefind')).href}/pagefind.js`
    )) as {
        options(options: { basePath: string; baseUrl: string }): Promise<void>
        search(query: string): Promise<{
            results: { data(): Promise<{ url: string; locations: number[] }> }[]
        }>
    }
    await module.options({
        basePath: `${pathToFileURL(join(built().dir, '-', 'search', 'pagefind')).href}/`,
        baseUrl: '/'
    })
    const found: Record<string, number> = {}
    for (const result of (await module.search(word)).results) {
        const data = await result.data()
        found[data.url] = data.locations.length
    }
    return found
}

// The output is read one time: two tests search every file of it.
let read: Promise<{ name: string; text: string }[]> | undefined

/** Every file of the output as text, a gzip file also decoded. */
function outputFiles(): Promise<{ name: string; text: string }[]> {
    read ??= readOutput()
    return read
}

async function readOutput(): Promise<{ name: string; text: string }[]> {
    const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter(
        (entry) => entry.isFile()
    )
    const result: { name: string; text: string }[] = []
    for (const entry of files) {
        const path = join(entry.parentPath, entry.name)
        const bytes = await Bun.file(path).bytes()
        const name = path.slice(outDir.length + 1).replaceAll('\\', '/')
        const decode = (form: Uint8Array): string =>
            new TextDecoder('utf-8', { fatal: false }).decode(form)
        result.push({ name, text: decode(bytes) })
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
            result.push({ name: `${name} (gunzip)`, text: decode(Bun.gunzipSync(bytes)) })
        }
    }
    return result
}

/** The file of a page of the resolver map. */
function pageFile(path: string): string {
    const file = built().map.pages[path]
    if (file === undefined) throw new Error(`no page at ${path}`)
    return file
}

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    await writeFile(
        join(vault, ...FILM_BOARD.split('/')),
        JSON.stringify({
            nodes: [
                {
                    id: 'a',
                    type: 'text',
                    text: FILM_BOARD_TEXT,
                    x: 0,
                    y: 0,
                    width: 300,
                    height: 100
                }
            ],
            edges: []
        })
    )
    await writeFile(join(vault, ...SHADOW_NOTE.split('/')), '# Shadow board\n\nA note.\n')
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    // The canvases by their paths: the queue lists no canvas (issue 164).
    const planned = await plan(device, { include: [...queue.new, BOARD, FILM_BOARD] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'command-line' })
    expect(queue.new).toContain(SHADOW_NOTE)
    expect(queue.new).not.toContain(NOT_SELECTED)
    await writeFile(
        join(contentStore, 'manifest', `${SHADOW_ID}.json`),
        `${JSON.stringify({
            attachments: [],
            cleanedHash: `sha256:${'1'.repeat(64)}`,
            cleaningVersion: 1,
            firstPublished: TIME,
            formerPaths: [],
            id: SHADOW_ID,
            lastPublished: TIME,
            links: [],
            path: SHADOW,
            sourceHash: `sha256:${'2'.repeat(64)}`,
            state: 'published'
        })}\n`
    )
    await mkdir(join(contentStore, 'canvases', '10 Garden'), { recursive: true })
    await writeFile(
        join(contentStore, 'canvases', ...SHADOW.split('/')),
        JSON.stringify({
            edges: [],
            nodes: [
                { height: 100, id: 't', text: SHADOW_TEXT, type: 'text', width: 300, x: 0, y: 0 }
            ]
        })
    )
    const configuration = JSON.parse(
        await readFile(join(contentStore, 'configuration.json'), 'utf8')
    ) as Record<string, unknown>
    await writeFile(
        join(contentStore, 'configuration.json'),
        JSON.stringify({ ...configuration, noindexFolders: [NOINDEX_FOLDER] })
    )
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'canvas-site-'))
    const child = startSiteBuild(outDir, {
        env: { CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'pipe'
    })
    process.stderr.write(await new Response(child.stderr).text())
    exitCode = await child.exited
    if (exitCode !== 0) return
    map = JSON.parse(await readFile(join(outDir, '-', 'resolver-map.json'), 'utf8')) as ResolverMap
}, 600_000)

afterAll(async () => {
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

describe('a built site with a published canvas', () => {
    test('completes', () => {
        expect(exitCode).toBe(0)
    })
})

// Issue 189: the file of each canvas with a page, JSON Canvas 1.0: one file
// per published canvas with a page, and none for a canvas with no page.
describe('the files of the canvases to download', () => {
    test('one per canvas with a page, each JSON Canvas 1.0, each in the resolver map', async () => {
        const files = await readdir(join(outDir, '-', 'canvas-file'))
        const mapped = Object.entries(built().map.files ?? {}).filter(
            ([, file]) => file.type === 'canvas'
        )
        expect(mapped.map(([path]) => path).sort()).toEqual(
            [`/-/canvas-file${BOARD_PATH}`, `/-/canvas-file${FILM_BOARD_PATH}`].sort()
        )
        expect(files.map((name) => `-/canvas-file/${name}`).sort()).toEqual(
            mapped.map(([, file]) => file.file).sort()
        )
        for (const name of files) {
            const text = await readFile(join(outDir, '-', 'canvas-file', name), 'utf8')
            expect(jsonCanvasFindings(text), name).toEqual([])
        }
        process.stdout.write(`files of the canvases to download: ${String(files.length)}
`)
    })
})

describe('the search finds a published canvas (D18)', () => {
    test('by its title, with the label "Canvas"', async () => {
        expect(await search().titles('garden board')).toEqual([
            { text: 'Garden board', path: BOARD_PATH, type: 'Canvas' }
        ])
        // A canvas in a noindex folder too, as a noindex note is (R85, R103).
        expect(await search().titles('reel board')).toEqual([
            { text: 'Reel board', path: FILM_BOARD_PATH, type: 'Canvas' }
        ])
    })

    test('by a word of a text card, one time: the board is not read', async () => {
        const results = await search().fullText('corner')
        const hits = await results.hits(0, results.total)
        const board = hits.find((hit) => hit.path === BOARD_PATH)
        expect(board?.title).toBe('Garden board')
        expect(board?.type).toBe('Canvas')
        expect(board?.excerpt.some((part) => part.marked && /corner/iu.test(part.text))).toBe(true)
        expect((await places('corner'))[BOARD_PATH]).toBe(1)
        // The label of a group, one time.
        expect((await places('beds'))[BOARD_PATH]).toBe(1)
    })

    test('by the name of the note of a card, not by its text: the page of the note has it', async () => {
        expect((await places('compost'))[BOARD_PATH]).toBeGreaterThan(0)
        // A word of the start of the note on its card finds the note, not the canvas.
        const wrung = await places('wrung')
        expect(wrung).toHaveProperty(['/10+Garden/Compost+basics'])
        expect(wrung).not.toHaveProperty([BOARD_PATH])
    })

    test('a card of a note that is not published adds no word and no title to an index', async () => {
        const source = await readFile(join(FIXTURE_VAULT, SHED), 'utf8')
        expect(source).toContain('Two spades, one fork')
        for (const word of ['spades', 'fork', 'watering', 'inventory', 'shed']) {
            expect(await places(word), word).not.toHaveProperty([BOARD_PATH])
        }
        expect(await places('spades')).toEqual({})
        expect(await search().titles('shed inventory')).toEqual([])
        // "Not published", the words of the chip of a withheld card, are no
        // words of a canvas: the page of every canvas with such a card would
        // answer them.
        expect(await places('published')).not.toHaveProperty([BOARD_PATH])
    })

    test('the random note opens a note, never a canvas (R219)', async () => {
        const files = await readdir(join(outDir, '-', 'search', 'random'))
        const listed: string[] = []
        for (const file of files) {
            listed.push(...(JSON.parse(await output(`-/search/random/${file}`)) as string[]))
        }
        expect(listed.length).toBeGreaterThan(0)
        expect(listed.filter((path) => path.endsWith('.canvas'))).toEqual([])
    })
})

describe('the sitemaps and the noindex folders (D20, R103)', () => {
    test('the sitemap of the notes with no type has the canvas, and only it of the canvases', async () => {
        const names = (await readdir(outDir)).filter((name) => /^sitemap.*\.xml$/u.test(name))
        const lines: string[] = []
        for (const name of names) {
            for (const line of (await output(name)).split('\n')) {
                if (line.includes('.canvas')) lines.push(`${name}: ${line}`)
            }
        }
        expect(names).toContain('sitemap-notes.xml')
        expect(lines).toEqual([
            // The note `Shadow board.canvas.md`, which keeps its address (no canvas).
            `sitemap-notes.xml:   <url><loc>https://notes.dsebastien.net${SHADOW_PATH}</loc><lastmod>${TIME}</lastmod></url>`,
            `sitemap-notes.xml:   <url><loc>https://notes.dsebastien.net${BOARD_PATH}</loc><lastmod>${TIME}</lastmod></url>`
        ])
    })

    test('the page of a canvas is indexed, and in a noindex folder says noindex', async () => {
        const board = await output(pageFile(BOARD_PATH))
        expect(board).not.toContain('name="robots"')
        expect(board).toContain(
            `<link rel="canonical" href="https://notes.dsebastien.net${BOARD_PATH}">`
        )
        const film = await output(pageFile(FILM_BOARD_PATH))
        expect(film).toContain('<meta name="robots" content="noindex, follow">')
        // It is still found: the full text reads it as it reads a noindex note.
        expect(Object.keys(await places('splicing'))).toEqual([FILM_BOARD_PATH])
    })
})

describe('the lists (D20)', () => {
    /** The rows of a list page that name a canvas, as HTML. */
    async function canvasRows(file: string): Promise<string[]> {
        const html = await output(file)
        return [...html.matchAll(/<li\b[^>]*>(?:(?!<\/li>)[\s\S])*?<\/li>/gu)]
            .map(([row]) => row)
            .filter((row) => row.includes('.canvas'))
    }

    test('the recent list of the added pages shows each canvas with its badge', async () => {
        const rows = await canvasRows(pageFile(recentPath('added', 1)))
        // The place of a row in the list is the order of the dates and titles.
        expect(
            rows.map((row) =>
                row.replace(/^<li class="min-w-0" aria-posinset="\d+" aria-setsize="\d+">/u, '<li>')
            )
        ).toEqual(
            [
                [BOARD_PATH, 'Garden board'],
                [FILM_BOARD_PATH, 'Reel board']
            ]
                .map(
                    ([path = '', title = '']) =>
                        `<li><a class="card-link flex h-full flex-col justify-between gap-2" href="${path}" data-listed-note><span class="font-semibold break-words">${title}</span><span class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted"><span class="badge" data-canvas-badge>Canvas</span><span data-listed-when>Added <time datetime="2031-05-01" data-listed-date>2031-05-01</time></span></span></a></li>`
                )
                .concat(
                    // The note that keeps the address of the canvas with no page: no badge.
                    `<li><a class="card-link flex h-full flex-col justify-between gap-2" href="${SHADOW_PATH}" data-listed-note><span class="font-semibold break-words">Shadow board</span></a></li>`
                )
        )
        // A canvas that never changed after its first publication is not in
        // "updated"; the note of the import is.
        expect(
            (await canvasRows(pageFile(recentPath('updated', 1)))).filter((row) =>
                row.includes('data-canvas-badge')
            )
        ).toEqual([])
    })

    test('a recent list that holds a canvas counts pages', async () => {
        const page = await output(pageFile(recentPath('added', 1)))
        expect(/<p class="mt-2 text-muted" data-list-count>([^<]*)<\/p>/u.exec(page)?.[1]).toMatch(
            /^\d+ pages, newest first\.$/u
        )
        expect(page).toMatch(/<meta name="description" content="The \d+ pages of /u)
    })

    test('the list of its folder shows the canvas with its badge', async () => {
        for (const [folder, path, title] of [
            ['50 Field guide', BOARD_PATH, 'Garden board'],
            [NOINDEX_FOLDER, FILM_BOARD_PATH, 'Reel board']
        ] as const) {
            expect(await canvasRows(pageFile(folderPath(folder)))).toEqual([
                `<li><a class="block px-4 py-3 break-words hover:bg-surface-elevated" href="${path}"><span>${title}</span> <span class="badge" data-canvas-badge>Canvas</span></a></li>`
            ])
        }
    })

    test('a canvas with no page and a canvas that is not selected are named by no output', async () => {
        // The note `Embed of a canvas` writes the name of the canvas that is
        // not selected as plain text (issue 160): its address and its card are the marks.
        const marks = [SHADOW_TEXT, 'Quenchbeam', SHADOW_ID, 'Bed+layout', 'Bed%20layout']
        const naming = (await outputFiles())
            .filter((file) => marks.some((mark) => file.text.includes(mark)))
            .map((file) => file.name)
        expect(naming).toEqual([])
        // The note keeps the address: its row has no badge, and the title index has it as a note.
        expect(await search().titles('shadow board')).toEqual([
            { text: 'Shadow board', path: SHADOW_PATH }
        ])
        expect(
            (await canvasRows(pageFile(recentPath('added', 1)))).filter((row) =>
                row.includes('data-canvas-badge')
            )
        ).toHaveLength(2)
        expect(Object.keys(await places('quenchbeam'))).toEqual([])
    }, 120_000)

    // Issue 177 (point 14 of "The build"): the address of a card is a fragment of the page
    // of its canvas; no other output (the sitemaps, the search index, the Markdown form,
    // `llms.txt`, an embed in a note) names one.
    test('the address of a card is on the page of its canvas only', async () => {
        const address =
            /card-(?:beds|reading|plan|compost|sisters|photo|label|catalog|shed|seeds|meet|frost)\b/u
        const naming = (await outputFiles())
            .filter((file) => address.test(file.text))
            .map((file) =>
                file.name.replace(/^-\/canvas\/[0-9a-f]{16}\.html$/u, '-/canvas/<id>.html')
            )
        expect(naming.length).toBeGreaterThan(0)
        expect([...new Set(naming)]).toEqual(['-/canvas/<id>.html'])
    }, 120_000)

    test('no other list, hub or output names a canvas', async () => {
        const naming = new Map<string, string[]>()
        for (const file of await outputFiles()) {
            for (const mark of ['Garden board', 'Garden+board', 'Reel board', 'Reel+board']) {
                if (file.text.includes(mark)) {
                    naming.set(file.name, [...(naming.get(file.name) ?? []), mark])
                }
            }
        }
        const named = [...naming.keys()]
            .map((name) =>
                name
                    .replace(/^-\/canvas\/[0-9a-f]{16}\.html$/u, '-/canvas/<id>.html')
                    .replace(/^-\/md\/[0-9a-f]{16}\.md$/u, '-/md/<id>.md')
                    .replace(/^-\/resolver-map\/.*$/u, '-/resolver-map/<part>')
                    .replace(/^-\/search\/titles\/.*$/u, '-/search/titles/<part>')
                    .replace(/^-\/search\/pagefind\/.*$/u, '-/search/pagefind/<file>')
            )
            .filter((name, index, all) => all.indexOf(name) === index)
            .sort()
        expect(named).toEqual(
            [
                '-/canvas/<id>.html',
                pageFile(folderPath('50 Field guide')),
                pageFile(folderPath(NOINDEX_FOLDER)),
                // The list of the canvases for the MCP server (issue 23).
                '-/graph/facts.json',
                '-/md/<id>.md',
                pageFile(recentPath('added', 1)),
                // The recent page and the hub of the canvases (issue 236).
                '-/recent.html',
                pageFile(typeHubPath('canvas', 1)),
                '-/resolver-map.json',
                '-/resolver-map/<part>',
                '-/search/pagefind/<file>',
                '-/search/titles/<part>',
                'llms.txt',
                'sitemap-notes.xml'
            ].sort()
        )
    }, 120_000)
})

// Decision of the author of 2026-12-10 (issue 236): the canvases have a hub,
// as a note type, and the page of a canvas goes through it in its breadcrumb.
describe('the hub of the canvases (issue 236)', () => {
    /** The items of the visible breadcrumb of a page, as `name path`. */
    function trailOf(html: string): string[] {
        const nav = /<nav aria-label="Breadcrumb">([\s\S]*?)<\/nav>/u.exec(html)?.[1] ?? ''
        return [...nav.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gu)].map(([, item = '']) => {
            const href = /href="([^"]*)"/u.exec(item)?.[1]
            const name = item
                .replace(/<[^>]*>/gu, '')
                .replace('/', '')
                .trim()
            return href === undefined ? name : `${name} ${href}`
        })
    }

    test('lists every canvas with a page from A to Z, as a type hub with its count', async () => {
        const hub = await output(pageFile(typeHubPath('canvas', 1)))
        const rows = [
            ...hub.matchAll(/<a class="card-link[^"]*" href="([^"]*)" data-listed-note>/gu)
        ]
        expect(rows.map(([, href]) => href)).toEqual([BOARD_PATH, FILM_BOARD_PATH])
        expect(/data-list-count>([^<]*)</u.exec(hub)?.[1]).toBe('2 canvases, from A to Z.')
        expect(hub).toContain('<title>Canvases · Sébastien’s Notes</title>')
        // The switch of the view of a list page (issue 227).
        expect(hub).toContain('data-list-view-switch')
        // Fewer than 5 canvases: not indexed, in no sitemap (IDX-22).
        expect(hub).toContain('<meta name="robots" content="noindex, follow">')
        const sitemaps = (await outputFiles()).filter((file) => /^sitemap.*\.xml$/u.test(file.name))
        expect(sitemaps.some((file) => file.text.includes('/-/types/canvas<'))).toBe(false)
        expect(trailOf(hub)).toEqual(['Home /', 'Types /-/types', 'Canvases'])
    })

    test('the type index shows it with its count', async () => {
        const types = await output(pageFile('/-/types'))
        // The hub is no note type: the count of the types leaves it out.
        expect(/data-index-count>([^<]*)</u.exec(types)?.[1]).toMatch(
            /^\d+ note types and the canvases, from A to Z\.$/u
        )
        expect(types).toMatch(
            /<a class="card-link[^"]*" href="\/-\/types\/canvas" data-listed-note><span[^>]*>Canvases<\/span><span[^>]*>2 canvases<\/span><\/a>/u
        )
    })

    test('the page of a canvas goes through the type index and the hub', async () => {
        const page = await output(pageFile(BOARD_PATH))
        expect(trailOf(page)).toEqual([
            'Home /',
            'Types /-/types',
            'Canvases /-/types/canvas',
            'Garden board'
        ])
        const data = /<script type="application\/ld\+json">([^<]*)<\/script>/u.exec(page)?.[1]
        const items = (
            JSON.parse(data ?? '{}') as { itemListElement?: { name: string; item: string }[] }
        ).itemListElement
        expect(items?.map((item) => [item.name, item.item])).toEqual([
            ['Home', 'https://notes.dsebastien.net/'],
            ['Types', 'https://notes.dsebastien.net/-/types'],
            ['Canvases', 'https://notes.dsebastien.net/-/types/canvas'],
            ['Garden board', `https://notes.dsebastien.net${BOARD_PATH}`]
        ])
    })
})
