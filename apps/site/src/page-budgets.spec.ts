import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import type { Element, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { select, selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import {
    FIXTURE_NOTE_TYPES,
    BUDGET_SAMPLE,
    BUDGET_SAMPLE_CANVAS,
    FIXTURE_CANVASES,
    FOLDER_NOTE_CANVASES,
    BUDGET_SAMPLE_BACKLINKS,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    TEST_ANALYTICS,
    writeBudgetSample,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../plugin/src/publishing/tool.ts'
import {
    brotliSize,
    checkNotePage,
    CANVAS_BUDGET,
    GRAPH_BUDGET,
    LIST_PARENT_BUDGET,
    MOTION_BUDGET,
    PAGE_BUDGET,
    pageBudgetReport,
    type PageCheck
} from './budgets.ts'
import { writePreviewSample } from './link-previews/preview-sample.ts'
import { FRAME_IDS } from './rendering/anchors.ts'
import { listPageFile } from './site-files.ts'
import { startSiteBuild } from './test-build.ts'

// The budgets of the note page in CI (issue 47, PERF-20, PERF-22, R57): the
// tool publishes every note of a copy of the fixture vault, which holds a
// note of each note type, and the budget sample (a long note, a media note
// and a hub note at the 99th percentile of the published notes), the site is
// built, and every note page must pass the byte and request budgets. They
// give the same result at each run, so they block at once. The times of
// Lighthouse run in their own job (`scripts/page-budgets.ts`).
//
// The same build checks the ids of every page (issue 124): no page has two
// elements with one id, and the frame of a note page has only the ids of
// `FRAME_IDS`, which no id of a note takes, and each link and label of a note
// body leads to the element that the build meant (a footnote reference to its
// footnote, a back link to its reference, a label of a diagram into its
// diagram). A note of traps writes ids of the frame, repeated ids, and the ids
// that the build writes for a footnote and a diagram, in its raw HTML.
const SITE = fileURLToPath(new URL('..', import.meta.url))

let stores: TestStores | undefined
let outDir: string | undefined
let previews: string | undefined
let exitCode = -1
const checks = new Map<string, PageCheck>()
/** The checks of the pages of the canvases (issue 165), by their file names. */
const canvasChecks = new Map<string, PageCheck>()
let sampleFiles: Record<string, string> = {}
/** The parsed pages of the build, by their path in the output folder. */
const pages = new Map<string, Root>()

/**
 * The note of traps of the ids (issue 124): ids of the frame, repeated ids,
 * and raw HTML with the ids that the build writes for a footnote and a
 * diagram, before them.
 */
const ID_TRAPS = '96 Id traps/Ids of the frame.md'
const ID_TRAPS_TEXT = [
    '# Content',
    '',
    '<p id="user-content-fn-1">Raw HTML with the id of a footnote.</p>',
    '',
    '<section data-footnotes><p id="content">Raw footnotes with the id of the main element.</p></section>',
    '',
    '<section data-footnotes><p id="user-content-fn-1">Raw footnotes with the id of a footnote.</p></section>',
    '',
    '<p id="user-content-fnref-1">Raw HTML with the id of a footnote reference.</p>',
    '',
    '<p id="footnote-label">Raw HTML with the id of the title of the footnotes.</p>',
    '',
    '<p id="diagram-1-title">Raw HTML with the id of the title of a diagram.</p>',
    '',
    'A text with a footnote.[^1]',
    '',
    '```mermaid',
    'graph TD',
    '  accTitle: Garden',
    '  A --> B',
    '```',
    '',
    'A block named as the main element. ^content',
    '',
    'A block with a repeated name. ^twice',
    '',
    'Another block with the same name. ^twice',
    '',
    '<div id="content">Raw HTML with the id of the main element.</div>',
    '',
    '<p id="notes">Raw HTML with an id.</p>',
    '',
    '<p id="notes">Raw HTML with the same id.</p>',
    '',
    '## Notes',
    '',
    '[^1]: The footnote.',
    ''
].join('\n')

/**
 * The note of the tag sample (issue 236): 450 invented tags that start with
 * S, about the busiest first letter of the tags of the real site, so that the
 * page of that letter of the tag index is measured at its size. A tag has two
 * to four invented syllables, and one in five a nested level.
 */
const TAG_SAMPLE = '97 Tag sample/Tags of one letter.md'
const TAG_SAMPLE_COUNT = 450
const SYLLABLES = ['sa', 'le', 'mor', 'ti', 'ven', 'ka', 'lu', 'rin', 'do', 'pel', 'stra', 'qui']

/**
 * The list sample (issue 300): notes of one tag, more than a page of a list
 * holds. Each writes a description longer than a card shows, and links to four
 * of the first twelve, so the tag page has every part of a long list at its size.
 */
const LIST_SAMPLE = '98 List sample'
const LIST_SAMPLE_COUNT = 104
const LIST_SAMPLE_LETTERS = 'abcdefghijklmnopqrstuvwxyz'

/** The title of a note of the list sample: its first letters go from A to Z. */
function listSampleTitle(index: number): string {
    const letter = LIST_SAMPLE_LETTERS.charAt(Math.floor(index / 4))
    return `${letter.toUpperCase()}${SYLLABLES[index % SYLLABLES.length] ?? ''} list sample ${String(index)}`
}

/** The text of a note of the list sample. */
function listSampleText(index: number): string {
    const words = Array.from(
        { length: 45 },
        (_item, word) => SYLLABLES[(index * 5 + word * word) % SYLLABLES.length]
    )
    const links = [0, 1, 2, 3].map((step) => `[[${listSampleTitle((index + step) % 12)}]]`)
    return `---\ntags:\n  - list_sample\ndescription: ${words.join(' ')} ${String(index)}\n---\n${links.join(', ')}\n`
}

/** The invented tags of the tag sample: all start with S, all different. */
function sampleTags(): string[] {
    return Array.from({ length: TAG_SAMPLE_COUNT }, (_item, index) => {
        const parts = [
            SYLLABLES[index % SYLLABLES.length],
            SYLLABLES[Math.floor(index / SYLLABLES.length) % SYLLABLES.length],
            ...(index % 3 === 0 ? [SYLLABLES[(index * 7) % SYLLABLES.length]] : [])
        ].join('')
        const tag = `s${parts}-${String(index)}`
        return index % 5 === 0 ? `${tag}/sub${parts}` : tag
    })
}

/** Every element of a tree, with the elements above it. */
function* elementsOf(
    node: Root | Element,
    above: readonly Element[] = []
): Generator<{ element: Element; above: readonly Element[] }> {
    for (const child of node.children) {
        if (child.type !== 'element') continue
        yield { element: child, above }
        yield* elementsOf(child, [...above, child])
        if (child.content !== undefined) yield* elementsOf(child.content, [...above, child])
    }
}

/** The ids of a page that more than one element has. */
function repeatedIds(page: Root): string[] {
    const seen = new Set<string>()
    const repeated = new Set<string>()
    for (const { element } of elementsOf(page)) {
        const id = element.properties['id']
        if (typeof id !== 'string') continue
        if (seen.has(id)) repeated.add(id)
        seen.add(id)
    }
    return [...repeated]
}

/**
 * The longest set-up of the file: publish, build, check and parse every page.
 * A set-up that runs past it fails with one message that names the step that
 * it was at, a few seconds before the limit of its hook, and stops at its next
 * step once the end of the file removed its folders.
 */
const SET_UP_LIMIT_MS = 300_000
/** The pages that the set-up checks at once. */
const CHECKS_AT_ONCE = 8
const SET_UP_MESSAGE_MS = SET_UP_LIMIT_MS - 5_000
/** The step of the set-up that runs, for the message of a late set-up. */
let step = 'the stores and the publication'
/** True once the end of the file ran: a late set-up then stops quietly. */
let ended = false

/** Starts the next step of the set-up, unless the end of the file ran. */
function startStep(name: string): void {
    if (ended) throw new Error('the file ended')
    step = name
}

/**
 * The checks of the pages of a folder, in the order of `readdir()`. Several
 * at once: the check compresses the HTML of a page with Brotli at quality 11
 * on the thread pool, about 20 s for the note pages one after the other on
 * Windows, and 3 s eight at a time.
 */
async function checkPages(
    folder: string,
    read: (address: string) => Promise<Uint8Array>
): Promise<[string, PageCheck][]> {
    const names = await readdir(folder)
    const found: [string, PageCheck][] = []
    let next = 0
    const work = async (): Promise<void> => {
        while (next < names.length) {
            const index = next
            next += 1
            const name = names[index] ?? ''
            const html = await readFile(join(folder, name), 'utf8')
            found[index] = [name, await checkNotePage(html, read, { analytics: TEST_ANALYTICS })]
        }
    }
    await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, work))
    return found
}

/** Publishes the fixture vault with the samples, builds the site, and checks and parses its pages. */
async function setUp(): Promise<void> {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    await writeBudgetSample(vault)
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    await mkdir(join(vault, '96 Id traps'), { recursive: true })
    await Bun.write(join(vault, ID_TRAPS), ID_TRAPS_TEXT)
    for (let index = 0; index < LIST_SAMPLE_COUNT; index += 1) {
        await Bun.write(
            join(vault, LIST_SAMPLE, `${listSampleTitle(index)}.md`),
            listSampleText(index)
        )
    }
    await mkdir(join(vault, '97 Tag sample'), { recursive: true })
    await Bun.write(
        join(vault, TAG_SAMPLE),
        [
            '---',
            'tags:',
            ...sampleTags().map((tag) => `  - ${tag}`),
            '---',
            '# Tags of one letter',
            '',
            'An invented note with many tags.',
            ''
        ].join('\n')
    )
    const queue = await status(device)
    // The canvases by their paths: the queue lists no canvas (issue 164). A
    // canvas of the folder of a folder note: its page lists it (issue 241).
    const planned = await plan(device, {
        include: [
            ...queue.new,
            ...FIXTURE_CANVASES,
            BUDGET_SAMPLE_CANVAS,
            FOLDER_NOTE_CANVASES.inFolder
        ]
    })
    await publish(device, planned.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    startStep('the build of the site')
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'page-budgets-spec-'))
    // The previews of the link cards (issue 86): the images of the cards count.
    previews = `${outDir}-previews`
    await writePreviewSample(previews)
    const child = startSiteBuild(outDir, {
        // The analytics of a target (AN-01): the budgets measure the page as it ships.
        env: {
            CONTENT_STORE: contentStore,
            SITE_ANALYTICS: JSON.stringify(TEST_ANALYTICS),
            LINK_PREVIEWS: 'cache',
            LINK_PREVIEWS_CACHE: previews
        },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode !== 0) return
    startStep('the checks of the note pages')
    const dist = outDir
    const read = async (address: string): Promise<Uint8Array> =>
        new Uint8Array(await readFile(join(dist, decodeURIComponent(address))))
    for (const [name, check] of await checkPages(join(dist, '-', 'note'), read)) {
        checks.set(name, check)
    }
    startStep('the checks of the canvas pages')
    // The page of a canvas (issue 165): a new kind of page, measured as a note page.
    for (const [name, check] of await checkPages(join(dist, '-', 'canvas'), read)) {
        canvasChecks.set(name, check)
    }
    startStep('the parse of every page')
    for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.html')) continue
        const file = join(entry.parentPath, entry.name)
        pages.set(relative(dist, file), fromHtml(await readFile(file, 'utf8')))
    }
    startStep('the manifest')
    const manifest = join(contentStore, 'manifest')
    for (const name of await readdir(manifest)) {
        const entry = JSON.parse(await readFile(join(manifest, name), 'utf8')) as {
            id: string
            path: string
        }
        sampleFiles = { ...sampleFiles, [entry.path]: `${entry.id}.html` }
    }
}

beforeAll(async () => {
    // A late set-up goes on after the failure: once the end of the file
    // removed its folders, its errors (ENOENT) say nothing more.
    const running = setUp().catch((error: unknown) => {
        if (!ended) throw error
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            reject(
                new Error(
                    `the set-up of the page budgets did not end in ${String(SET_UP_MESSAGE_MS / 1000)} s: it was at ${step}`
                )
            )
        }, SET_UP_MESSAGE_MS)
    })
    try {
        await Promise.race([running, late])
    } finally {
        clearTimeout(timer)
    }
}, SET_UP_LIMIT_MS)

afterAll(async () => {
    ended = true
    // Remove only the folders that this test made.
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    if (previews !== undefined) {
        await rm(previews, { recursive: true, force: true })
    }
    await stores?.remove()
})

describe('budgets of the page of a canvas (issue 165)', () => {
    // The design note recommends the budgets of the default note page
    // (section 3.7): the measure is printed, for the author to set the
    // budget of this kind of page.
    test('the page of the canvas of the budget sample is measured, and passes the budgets of the note page', () => {
        const sample = canvasChecks.get(sampleFiles[BUDGET_SAMPLE_CANVAS] ?? '')
        for (const [name, check] of canvasChecks) {
            console.warn(
                `canvas page ${name}: HTML ${String(check.measure.html)} B, CSS ${String(check.measure.css)} B in ${String(check.measure.stylesheets)} file(s), script ${String(check.measure.script)} B, ${String(check.measure.requests.length)} requests before the page shows (with Brotli)`
            )
        }

        expect(canvasChecks.size).toBe(3)
        expect(sample?.measure.html).toBeGreaterThan(5_000)
        expect(
            Object.fromEntries([...canvasChecks].map(([name, check]) => [name, check.failures]))
        ).toEqual(Object.fromEntries([...canvasChecks].map(([name]) => [name, []])))
    })

    // Issue 167 (R57, D28): the page loads a small script that shows the bar
    // of the board; the zoom and the pan load at the first use of the board,
    // after the page shows, within their budget (R134).
    test('the zoom and the pan of a board load after the page shows', async () => {
        const dist = outDir ?? ''
        const read = async (address: string): Promise<Uint8Array> =>
            new Uint8Array(await readFile(join(dist, decodeURIComponent(address))))
        const chunk = (await readdir(join(dist, '_astro'))).find((name) =>
            /^board\.[\w-]+\.js$/u.test(name)
        )
        expect(chunk).toBeDefined()
        const check = await checkNotePage(
            `<script type="module" src="/_astro/${chunk ?? ''}"></script>`,
            read
        )
        console.warn(
            `the zoom and the pan of a board, at its first use: ${String(check.measure.script)} B of script with Brotli (${check.measure.scriptFiles.join(', ')})`
        )
        expect(check.measure.script).toBeGreaterThan(0)
        expect(check.measure.script).toBeLessThanOrEqual(CANVAS_BUDGET.boardBrotli)
        for (const [name, page] of canvasChecks) {
            expect(
                page.measure.scriptFiles.filter((file) => file.includes(chunk ?? '-')),
                name
            ).toEqual([])
        }
        // The page loads it with one dynamic import.
        const pageScripts = await Promise.all(
            (canvasChecks.values().next().value?.measure.scriptFiles ?? [])
                // The files of the site: the analytics script is on another host.
                .filter((file) => file.startsWith('/_astro/'))
                .map((file) => readFile(join(dist, decodeURIComponent(file)), 'utf8'))
        )
        expect(pageScripts.some((text) => text.includes(`./${chunk ?? '-'}`))).toBe(true)
    })

    // Issue 170 (D29 point 6): the script of the pictures loads at the first
    // press of its button, after the page shows, within its own budget.
    test('the script of the pictures of a canvas loads at the first press of its button', async () => {
        const dist = outDir ?? ''
        const read = async (address: string): Promise<Uint8Array> =>
            new Uint8Array(await readFile(join(dist, decodeURIComponent(address))))
        const chunk = (await readdir(join(dist, '_astro'))).find((name) =>
            /^export\.[\w-]+\.js$/u.test(name)
        )
        expect(chunk).toBeDefined()
        const check = await checkNotePage(
            `<script type="module" src="/_astro/${chunk ?? ''}"></script>`,
            read
        )
        console.warn(
            `the pictures of a canvas, at the first press of their button: ${String(check.measure.script)} B of script with Brotli (${check.measure.scriptFiles.join(', ')})`
        )
        expect(check.measure.script).toBeGreaterThan(0)
        expect(check.measure.script).toBeLessThanOrEqual(CANVAS_BUDGET.exportBrotli)
        for (const [name, page] of canvasChecks) {
            expect(
                page.measure.scriptFiles.filter((file) => file.includes(chunk ?? '-')),
                name
            ).toEqual([])
        }
        const pageScripts = await Promise.all(
            (canvasChecks.values().next().value?.measure.scriptFiles ?? [])
                .filter((file) => file.startsWith('/_astro/'))
                .map((file) => readFile(join(dist, decodeURIComponent(file)), 'utf8'))
        )
        expect(pageScripts.some((text) => text.includes(`./${chunk ?? '-'}`))).toBe(true)
    })

    // Issue 176 (R134 as it counts): what a reader loads at the first use of a
    // board, the module of the board with every file that it imports, static
    // or dynamic, and the count of its requests. The selection of a card is a
    // part of the module of the board: no file of its own.
    test('the first use of a board: the module of the board with all its imports, within its budget', async () => {
        const dist = outDir ?? ''
        const files = await readdir(join(dist, '_astro'))
        const board = files.find((name) => /^board\.[\w-]+\.js$/u.test(name))
        expect(board).toBeDefined()
        const sizes = new Map<string, number>()
        const queue = [board ?? '-']
        while (queue.length > 0) {
            const name = queue.shift() ?? ''
            if (sizes.has(name)) continue
            const body = await readFile(join(dist, '_astro', name))
            sizes.set(name, brotliSize(body))
            // Every import of the board; of the files that it imports, the static ones only
            // (the pictures of issue 170 load at the press of their button, not here).
            const imports =
                name === board
                    ? /["'`]\.\/([\w.-]+\.js)["'`]/gu
                    : /\bfrom\s*["'`]\.\/([\w.-]+\.js)["'`]/gu
            for (const match of body.toString('utf8').matchAll(imports)) {
                queue.push(match[1] ?? '')
            }
        }
        const sum = [...sizes.values()].reduce((total, size) => total + size, 0)
        // The files that the page loaded already are no new request.
        const loaded = new Set(
            (canvasChecks.values().next().value?.measure.scriptFiles ?? []).map((file) =>
                file.replace(/^\/_astro\//u, '')
            )
        )
        const requests = [...sizes.keys()].filter((name) => !loaded.has(name))
        console.warn(
            `the first use of a board (R134 as it counts): ${String(sum)} B with Brotli in ${String(sizes.size)} files, ${String(requests.length)} new requests (${[
                ...sizes
            ]
                .map(([name, size]) => `${name} ${String(size)}`)
                .join(', ')})`
        )
        expect(sum).toBeGreaterThan(0)
        expect(sum).toBeLessThanOrEqual(CANVAS_BUDGET.boardBrotli)
        expect(files.filter((name) => /^lit\./u.test(name))).toEqual([])
    })
})

describe('budgets of the note page', () => {
    test('the build completes', () => {
        expect(exitCode).toBe(0)
    })

    test('every note page passes its byte and request budgets', () => {
        const failures = Object.fromEntries(
            [...checks]
                .filter(([, check]) => check.failures.length > 0)
                .map(([name, check]) => [name, check.failures])
        )

        expect(checks.size).toBeGreaterThan(500)
        expect(failures).toEqual({})
    })

    // Issue 241: the canvases of its folder, with the switch of the view,
    // under the text of a folder note.
    test('the page of a folder note with the canvases of its folder is measured, and passes', () => {
        const file = sampleFiles[FOLDER_NOTE_CANVASES.folderNote] ?? ''
        const check = checks.get(file)
        const page = pages.get(join('-', 'note', file))
        const sections = [...elementsOf(page ?? { type: 'root', children: [] })]
            .map(({ element }) => element)
            .filter((element) => element.properties['dataFolderCanvases'] !== undefined)
        console.warn(
            `the folder note with its canvases: HTML ${String(check?.measure.html)} B, ${String(check?.measure.requests.length)} requests before the page shows (with Brotli)`
        )

        expect(sections).toHaveLength(1)
        expect(check?.failures).toEqual([])
    })

    // Issue 232, R141: the scripts that need not run before the first paint
    // are one shared file, the same for every page, named once by each; a
    // note page keeps only the two inline scripts of the first paint.
    test('every note page names the one shared script file once, and keeps two inline scripts', () => {
        const shared = new Set(
            [...checks.values()].flatMap((check) => check.measure.sharedScriptFiles)
        )
        const counts = [...pages]
            .filter(([file]) => file.startsWith(join('-', 'note')))
            .map(([, page]) => {
                const scripts = [...elementsOf(page)]
                    .map(({ element }) => element)
                    .filter((element) => element.tagName === 'script')
                return {
                    shared: scripts.filter((script) => script.properties['dataParts'] !== undefined)
                        .length,
                    inline: scripts.filter(
                        (script) =>
                            script.properties['src'] === undefined &&
                            script.properties['type'] === undefined
                    ).length
                }
            })
        const [one] = checks.values()
        console.warn(
            `note pages: inline script ${String(one?.measure.inlineScript)} B, shared script ${String(one?.measure.sharedScript)} B, other script files ${String(one?.measure.script)} B (with Brotli)`
        )

        expect([...shared]).toHaveLength(1)
        expect([...shared][0]).toMatch(/^\/_astro\/page\.[\w-]{8}\.js$/u)
        expect(counts.length).toBe(checks.size)
        expect(counts.filter((count) => count.shared !== 1 || count.inline !== 2)).toEqual([])
    })

    // Issue 202: the build does not check the HTML budget; the command does,
    // with the cheap bound and every core. Its list is the list of the plain
    // rule (quality 11 on every note page), here on the fixture site.
    test('the command of the HTML budget gives the list of the plain rule, and exits with 0', async () => {
        // The sizes of the pages above the budget, in the order of their files.
        const plain = [...checks]
            .sort(([one], [two]) => (one < two ? -1 : one > two ? 1 : 0))
            .map(([, check]) => check.measure.html)
            .filter((bytes) => bytes > PAGE_BUDGET.htmlBrotli)
        const report = await pageBudgetReport(outDir ?? '')
        const child = Bun.spawn(
            [
                'bun',
                join(SITE, '..', '..', 'scripts', 'note-page-budget.ts'),
                '--dist',
                outDir ?? ''
            ],
            { stdout: 'pipe', stderr: 'inherit' }
        )
        const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()])
        const lines = out.split('\n').filter((line) => line !== '')

        expect(report.notePages).toBe(checks.size)
        expect(report.oversized.map((page) => page.bytes)).toEqual(plain)
        expect(code).toBe(0)
        expect(lines).toHaveLength(plain.length + 1)
        expect(lines.at(-1)).toStartWith(
            `${String(plain.length)} note ${plain.length === 1 ? 'page' : 'pages'} of ${String(checks.size)} above the HTML budget of 30000 bytes with Brotli (R57)`
        )
    }, 60_000)

    test('the pages of the sample are measured: a long note, a media note with its cover first, a hub note', () => {
        const long = checks.get(sampleFiles[BUDGET_SAMPLE.long] ?? '')
        const media = checks.get(sampleFiles[BUDGET_SAMPLE.media] ?? '')
        const hub = checks.get(sampleFiles[BUDGET_SAMPLE.hub] ?? '')

        expect(long?.measure.html).toBeGreaterThan(5_000)
        expect(long?.measure.requests).toHaveLength(3)
        // The images are on the pages, so the check of the first image is not empty.
        expect(long?.measure.images.count).toBe(4)
        expect(long?.measure.images.first).toEndWith('/long-1.jpg')
        expect(media?.measure.images.count).toBe(4)
        expect(media?.measure.images.first).toEndWith('/cover.jpg')
        expect(hub?.measure.html).toBeGreaterThan(0)
    })

    // Issue 89, R113: a font file that the text needs besides the preloaded
    // one is a measure, never a failure. The output names each such page.
    test('the note with other letters shows its second font file in the measure, and passes', () => {
        const extra = [...checks]
            .map(
                ([name, check]) =>
                    [name, check.measure.textFonts.filter((font) => !font.preloaded)] as const
            )
            .filter(([, fonts]) => fonts.length > 0)
        for (const [name, fonts] of extra) {
            console.warn(
                `${name}: the text needs ${fonts.map((font) => `${font.href} (${String(font.bytes)} bytes)`).join(', ')} besides the preloaded font`
            )
        }
        const letters = checks.get(sampleFiles[BUDGET_SAMPLE.letters] ?? '')

        expect(letters?.failures).toEqual([])
        expect(letters?.measure.textFonts.filter((font) => font.preloaded)).toHaveLength(1)
        const second = letters?.measure.textFonts.filter((font) => !font.preloaded) ?? []
        expect(second).toHaveLength(1)
        expect(second[0]?.href).toMatch(/\/noto-sans-latin-ext-wght-normal\.[^/]+\.woff2$/u)
        expect(second[0]?.bytes).toBeGreaterThan(PAGE_BUDGET.fontBytes)
        const long = checks.get(sampleFiles[BUDGET_SAMPLE.long] ?? '')
        expect(long?.measure.textFonts.map((font) => font.preloaded)).toEqual([true])
    })

    // Issue 86, CARD-06: a note page with link cards and their stored images
    // is in the budgets too; its first image is the image of a card.
    test('the pages with the images of their cards are measured', () => {
        const withCards = [...checks.values()].filter((check) =>
            check.measure.images.first?.startsWith('/-/link-previews/')
        )
        expect(withCards.length).toBeGreaterThanOrEqual(2)
        expect(withCards.flatMap((check) => check.failures)).toEqual([])
    })

    // Issue 87, PERF-25: the cover is the largest paint of a media note on a phone.
    test('the cover of the media note offers its variants in WebP, first and with a high priority', async () => {
        const file = sampleFiles[BUDGET_SAMPLE.media] ?? ''
        const page = fromHtml(await readFile(join(outDir ?? '', '-', 'note', file), 'utf8'))
        const images = [...elementsOf(page)]
            .map(({ element }) => element)
            .filter((element) => element.tagName === 'img')
        const cover = images[0]

        expect(cover?.properties['fetchPriority']).toBe('high')
        expect(cover?.properties['loading']).toBeUndefined()
        expect([cover?.properties['width'], cover?.properties['height']]).toEqual([1000, 1500])
        expect(String(cover?.properties['srcSet'])).toMatch(
            /^\/-\/attachments\/[0-9a-f]{64}\/w480-1\/cover\.jpg\.webp 480w,/u
        )
        expect(cover?.properties['sizes']).toBe('(min-width: 688px) 656px, calc(100vw - 2rem)')
        expect(images.slice(1).map((image) => image.properties['loading'])).toEqual([
            'lazy',
            'lazy',
            'lazy'
        ])
        expect(images.slice(1).every((image) => image.properties['srcSet'] !== undefined)).toBe(
            true
        )
    })

    // PAGE-03, PERF-20, PERF-26 (issue 48): the page of a note with very many
    // backlinks holds the number of its budget, and a page of its own holds
    // them all, so the large link data is not in the HTML of the note page.
    test('the hub note holds the backlinks of its budget, and a page of its own holds them all', async () => {
        const file = sampleFiles[BUDGET_SAMPLE.hub] ?? ''
        const id = file.replace(/\.html$/u, '')
        const dist = outDir ?? ''
        const count = (html: string): number =>
            html.match(/<li\b[^>]*\sdata-backlink\b/gu)?.length ?? 0

        expect(checks.get(file)?.measure.backlinks).toBe(PAGE_BUDGET.backlinks)
        const page = await readFile(join(dist, '-', 'note', file), 'utf8')
        expect(count(page)).toBe(50)
        // Ten show, and the 40 others are in a fold of the browser: in the
        // HTML, with no script (issue 299, R213). The link to all of them is
        // outside it.
        const section = select('[data-backlinks]', fromHtml(page))
        expect(selectAll(':scope > ul > [data-backlink]', section)).toHaveLength(10)
        const fold = select(':scope > details[data-backlinks-fold]', section)
        expect(fold?.properties['open']).toBeUndefined()
        expect(selectAll('[data-backlink]', fold)).toHaveLength(40)
        expect(select('a[href^="/-/backlinks/"]', fold)).toBeUndefined()
        expect(select('script', section)).toBeUndefined()
        expect(page).toContain(
            `Notes that link here <span class="ml-1">${String(BUDGET_SAMPLE_BACKLINKS)}</span>`
        )
        expect(page).toMatch(
            new RegExp(
                `<a class="link-control" href="/-/backlinks/${id}"[^>]*>\\s*All ${String(BUDGET_SAMPLE_BACKLINKS)} notes that link here\\s*</a>`,
                'u'
            )
        )

        // Only the hub note has more backlinks than a note page holds.
        expect(await readdir(join(dist, '-', 'backlinks'))).toEqual([file])
        const all = await readFile(join(dist, '-', 'backlinks', file), 'utf8')
        expect(count(all)).toBe(BUDGET_SAMPLE_BACKLINKS)
        expect(all).not.toContain('data-backlinks-fold')
        expect(all).toContain('<meta name="robots" content="noindex, follow">')
        expect(all).not.toContain('rel="canonical"')
        expect(all).toMatch(
            /<a class="link" href="\/95\+Budget\+sample\/Hub\+note"[^>]*>Hub note<\/a>/u
        )
        const map = JSON.parse(await readFile(join(dist, '-', 'resolver-map.json'), 'utf8')) as {
            pages: Record<string, string>
        }
        expect(map.pages[`/-/backlinks/${id}`]).toBe(`-/backlinks/${file}`)
    })
})

// The sample makes a recent list of more than one page (NAV-05, issue 99).
// The site removes the markers of a list, so a screen reader takes the place
// of a row from its position in the page: each row says its place in the
// whole list, and note 101 is not "1 of 100".
// Issue 52 (R57, PERF-21): the code of the graph loads after the page shows,
// on the graph page and when the local graph of a note opens; the note page
// itself loads only the small loader of the local graph.
describe('budgets of the graph', () => {
    const dist = (): string => outDir ?? ''

    // Issue 228: the host gives the bytes that the budgets count.
    test('the build writes the Brotli copy of the data of the graph', async () => {
        const data = await readFile(join(dist(), '-', 'graph', 'data.json'))
        const copy = await readFile(join(dist(), '-', 'br', '-', 'graph', 'data.json.br'))
        expect(brotliDecompressSync(copy).equals(data)).toBe(true)
        expect(copy.byteLength).toBe(brotliSize(data))
    })
    const read = async (address: string): Promise<Uint8Array> =>
        new Uint8Array(await readFile(join(dist(), decodeURIComponent(address))))

    test('the graph page loads at most the budget of the graph library', async () => {
        const html = await readFile(join(dist(), '-', 'graph.html'), 'utf8')
        const check = await checkNotePage(html, read)
        process.stdout.write(
            `graph page: ${String(check.measure.script)} bytes of script with Brotli\n`
        )
        expect(check.measure.scriptFiles.some((file) => file.includes('view'))).toBe(true)
        expect(check.measure.script).toBeLessThanOrEqual(GRAPH_BUDGET.libraryBrotli)
    })

    test('the picture of the local graph loads at most the budget of the graph library', async () => {
        const chunk = (await readdir(join(dist(), '_astro'))).find((name) =>
            /^local-graph\.[\w-]+\.js$/u.test(name)
        )
        expect(chunk).toBeDefined()
        const check = await checkNotePage(
            `<script type="module" src="/_astro/${chunk ?? ''}"></script>`,
            read
        )
        expect(check.measure.script).toBeLessThanOrEqual(GRAPH_BUDGET.libraryBrotli)
        // A note page does not load it with the page.
        for (const [name, page] of checks) {
            expect(
                page.measure.scriptFiles.filter((file) => file.includes(chunk ?? '-')),
                name
            ).toEqual([])
        }
    })
})

// Issue 153 (R127): the motion of the site loads after the page shows. The
// loader of every page imports its script at `load`, and the script links the
// late style sheet: no page names either file, so the style sheet and the
// requests of a page keep their budgets (R57), and both have their own.
describe('budgets of the motion', () => {
    const dist = (): string => outDir ?? ''

    /** The file of the output whose name matches, in `_astro/`. */
    async function built(pattern: RegExp): Promise<string> {
        const name = (await readdir(join(dist(), '_astro'))).find((file) => pattern.test(file))
        expect(name, String(pattern)).toBeDefined()
        return name ?? ''
    }

    test('the late style sheet and the script of the motion keep their budgets', async () => {
        const sheet = await built(/^motion\.[\w-]+\.css$/u)
        const script = await built(/^motion-bundle\.[\w-]+\.js$/u)
        const css = brotliSize(await readFile(join(dist(), '_astro', sheet)))
        const code = brotliSize(await readFile(join(dist(), '_astro', script)))
        process.stdout.write(
            `motion: ${String(css)} bytes of CSS and ${String(code)} bytes of script with Brotli
`
        )
        expect(css).toBeLessThanOrEqual(MOTION_BUDGET.cssBrotli)
        expect(code).toBeLessThanOrEqual(MOTION_BUDGET.scriptBrotli)
        // The script links the style sheet: it names it, with its hash.
        expect(await readFile(join(dist(), '_astro', script), 'utf8')).toContain(`/_astro/${sheet}`)
    })

    test('no page names them: the loader imports the script after the page shows', async () => {
        const sheet = await built(/^motion\.[\w-]+\.css$/u)
        const script = await built(/^motion-bundle\.[\w-]+\.js$/u)
        for (const [name, page] of pages) {
            const html = JSON.stringify(page)
            expect(html.includes(sheet) || html.includes(script), name).toBe(false)
        }
        for (const [name, check] of checks) {
            expect(
                check.measure.scriptFiles.filter((file) => file.includes(script)),
                name
            ).toEqual([])
        }
        // A dynamic import of the loader of every page, the one way to it.
        const loader = await built(/^PaletteLoader\.astro.*\.js$/u)
        expect(await readFile(join(dist(), '_astro', loader), 'utf8')).toContain(
            `import(\`./${script}\`)`
        )
    })
})

// Issue 236: the parents of the lists, each with the budgets of a page and
// an HTML budget of its own. The page of the letter S of the tag index holds
// the 450 tags of the tag sample.
describe('budgets of the parents of the lists', () => {
    const PARENTS = [
        { file: join('-', 'types.html'), budget: LIST_PARENT_BUDGET.typesHtmlBrotli },
        { file: join('-', 'tags.html'), budget: LIST_PARENT_BUDGET.tagsHtmlBrotli },
        { file: join('-', 'tags', 'letter', 's.html'), budget: LIST_PARENT_BUDGET.tagsHtmlBrotli },
        { file: join('-', 'recent.html'), budget: LIST_PARENT_BUDGET.recentHtmlBrotli },
        // A long tag page with every part of its start (issue 300) has the budgets of a page.
        {
            file: listPageFile({ kind: 'tag', key: 'list_sample' }, 1),
            budget: PAGE_BUDGET.htmlBrotli
        },
        // The hub of the canvases has the budgets of a type hub: the ones of a page.
        { file: join('-', 'types', 'canvas.html'), budget: PAGE_BUDGET.htmlBrotli }
    ]

    test('each passes the budgets of a page and its own HTML budget', async () => {
        const dist = outDir ?? ''
        const read = async (address: string): Promise<Uint8Array> =>
            new Uint8Array(await readFile(join(dist, decodeURIComponent(address))))
        for (const { file, budget } of PARENTS) {
            const html = await readFile(join(dist, file), 'utf8')
            const check = await checkNotePage(html, read, { analytics: TEST_ANALYTICS })
            console.warn(
                `${file}: HTML ${String(check.measure.html)} B (budget ${String(budget)}), CSS ${String(check.measure.css)} B, script ${String(check.measure.script)} B, ${String(check.measure.requests.length)} requests (with Brotli)`
            )
            expect(check.failures, file).toEqual([])
            expect(check.measure.html, file).toBeLessThanOrEqual(budget)
        }
        expect(LIST_PARENT_BUDGET.tagsHtmlBrotli).toBeLessThanOrEqual(PAGE_BUDGET.htmlBrotli)
    })

    test('the page of the letter S holds every tag of the tag sample', async () => {
        const html = await readFile(join(outDir ?? '', '-', 'tags', 'letter', 's.html'), 'utf8')
        const links = html.match(/<a class="chip" href="\/-\/tags\/s[a-z]+-\d+/gu) ?? []
        // The 450 tags, and the parent level of each nested one.
        expect(links.length).toBeGreaterThanOrEqual(TAG_SAMPLE_COUNT)
    })
})

describe('the start of a long list (issue 300)', () => {
    const pageOf = async (number: number): Promise<Root> =>
        fromHtml(
            await readFile(
                join(outDir ?? '', listPageFile({ kind: 'tag', key: 'list_sample' }, number)),
                'utf8'
            )
        )
    const textOf = (node: Element | undefined): string =>
        node === undefined ? '' : toText(node).replace(/\s+/gu, ' ').trim()

    test('shows the most linked notes on page 1 only, each with its links and its description', async () => {
        const first = await pageOf(1)
        const cards = selectAll('[data-most-linked] [data-listed-note]', first)
        expect(cards).toHaveLength(12)
        for (const card of cards) {
            expect(textOf(select('[data-listed-links]', card) ?? undefined)).toMatch(
                /^3\d notes link here$/u
            )
            const description = textOf(select('[data-listed-description]', card) ?? undefined)
            expect(description.endsWith('…')).toBe(true)
            expect(description.length).toBeLessThanOrEqual(120)
        }
        // One switch for the two lists.
        expect(selectAll('[data-list-view-switch]', first)).toHaveLength(1)
        const second = await pageOf(2)
        expect(selectAll('[data-most-linked]', second)).toHaveLength(0)
        expect(selectAll('[data-list-view-switch]', second)).toHaveLength(1)
    })

    test('leads each letter to its first note, on every page', async () => {
        const pages = [await pageOf(1), await pageOf(2)]
        for (const page of pages) {
            const letters = selectAll('[data-list-letters] li', page)
            expect(letters).toHaveLength(27)
            expect(selectAll('[data-list-letters] a', page)).toHaveLength(26)
            expect(selectAll('[data-list-letters] [data-empty-letter]', page)).toHaveLength(1)
        }
        for (const link of selectAll('[data-list-letters] a', pages[1])) {
            const [path, id] = String(link.properties['href']).split('#')
            const target = pages[path?.endsWith('/page/2') === true ? 1 : 0]
            const place = select(`[data-list] > #${id ?? ''}`, target)
            expect(textOf(place ?? undefined).charAt(0)).toBe(textOf(link))
        }
    })
})

describe('the later pages of a recent list', () => {
    test('give each row its place in the whole list', async () => {
        const file = listPageFile({ kind: 'recent', key: 'added' }, 2)
        const page = await readFile(join(outDir ?? '', file), 'utf8')
        const list = /<ol\b[^>]*\sdata-list\b[^>]*>/u.exec(page)?.[0] ?? ''
        expect(list).toContain('role="list"')
        const start = page.indexOf(list)
        const rows = page.slice(start, page.indexOf('</ol>', start)).match(/<li\b[^>]*>/gu) ?? []
        // Issue 173 changed this count: the notes and the canvases with a page
        // (D20); before it, the notes only.
        const total = Object.keys(sampleFiles).filter(
            (path) => path.endsWith('.md') || path.endsWith('.canvas')
        ).length
        expect(rows).toHaveLength(100)
        expect(rows[0]).toContain('aria-posinset="101"')
        expect(rows[0]).toContain(`aria-setsize="${String(total)}"`)
        expect(rows.at(-1)).toContain('aria-posinset="200"')
    })
})

describe('ids of the built pages (issue 124)', () => {
    test('no page has two elements with one id', () => {
        const repeated = Object.fromEntries(
            [...pages]
                .map(([path, page]) => [path, repeatedIds(page)] as const)
                .filter(([, ids]) => ids.length > 0)
        )

        expect(pages.size).toBeGreaterThan(checks.size)
        expect(repeated).toEqual({})
    })

    test('the note of traps gives each id that it names to its first element, and a number to a repeat', () => {
        const page = pages.get(join('-', 'note', sampleFiles[ID_TRAPS] ?? ''))
        const ids = [...elementsOf(page ?? { type: 'root', children: [] })]
            .map(({ element }) => element.properties['id'])
            .filter((id) => typeof id === 'string')

        for (const id of [
            'content',
            'content-2',
            'content-3',
            '^content',
            '^twice',
            '^twice-2',
            'notes',
            'notes-2',
            'user-content-fn-1-2',
            'user-content-fnref-1-2',
            'footnote-label-2',
            'diagram-1-title-2',
            'content-4',
            'user-content-fn-1-3'
        ]) {
            expect(ids).toContain(id)
        }
        expect(ids.filter((id) => id === 'content')).toHaveLength(1)
    })

    test('each link and label of a note body leads to the element that the build meant', () => {
        const wrong: string[] = []
        const inFootnotes = (above: readonly Element[]): boolean =>
            above.some((node) => node.properties['dataFootnotes'] !== undefined)
        const figureOf = (above: readonly Element[]): Element | undefined =>
            above.findLast((node) => node.tagName === 'figure')
        for (const [path, page] of pages) {
            if (!path.startsWith(join('-', 'note'))) continue
            const byId = new Map<string, { element: Element; above: readonly Element[] }>()
            for (const found of elementsOf(page)) {
                const id = found.element.properties['id']
                if (typeof id === 'string') byId.set(id, found)
            }
            for (const { element, above } of elementsOf(page)) {
                if (!above.some((node) => node.properties['dataNoteBody'] !== undefined)) continue
                const href = element.properties['href']
                if (element.tagName === 'a' && typeof href === 'string' && href.startsWith('#')) {
                    // A footnote reference leads to its footnote, a back link to its reference.
                    const target = byId.get(decodeURIComponent(href.slice(1)))
                    const ok =
                        target !== undefined &&
                        (element.properties['dataFootnoteRef'] === undefined ||
                            (target.element.tagName === 'li' && inFootnotes(target.above))) &&
                        (element.properties['dataFootnoteBackref'] === undefined ||
                            target.element.properties['dataFootnoteRef'] !== undefined)
                    if (!ok) wrong.push(`${path}: ${href}`)
                }
                // A label of a diagram is in its diagram; a footnote reference is described by the footnotes.
                for (const name of ['ariaLabelledBy', 'ariaDescribedBy']) {
                    const value = element.properties[name]
                    const list = Array.isArray(value) ? value : value === undefined ? [] : [value]
                    for (const id of list.map(String)) {
                        const target = byId.get(id)
                        const ok =
                            target !== undefined &&
                            (element.properties['dataFootnoteRef'] === undefined
                                ? figureOf([...above, element]) === figureOf(target.above)
                                : inFootnotes([...target.above, target.element]))
                        if (!ok) wrong.push(`${path}: ${name} ${id}`)
                    }
                }
            }
        }

        expect(wrong).toEqual([])
    })

    // `FRAME_IDS` is one set for every page; this check reads the note pages
    // only, the one kind of page that shows the text of a note.
    test('the frame of every note page has only the ids of FRAME_IDS, which no id of a note takes', () => {
        const outside = new Set<string>()
        for (const [path, page] of pages) {
            if (!path.startsWith(join('-', 'note'))) continue
            for (const { element, above } of elementsOf(page)) {
                const id = element.properties['id']
                const inNote =
                    element.properties['dataNoteTitle'] !== undefined ||
                    [element, ...above].some(
                        (node) => node.properties['dataNoteBody'] !== undefined
                    )
                if (typeof id === 'string' && !inNote) outside.add(id)
            }
        }

        expect(outside.size).toBeGreaterThan(0)
        expect([...outside].filter((id) => !FRAME_IDS.has(id))).toEqual([])
    })
})
