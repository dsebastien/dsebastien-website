import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../../plugin/src/publishing/tool.ts'
import { createWorker, type StaticFiles } from '../../worker/worker.ts'
import { startSiteBuild } from '../test-build.ts'

// The attack review of issue 165 on a built site: one published canvas with a
// hostile stale cleaned canvas, one unpublished canvas, and notes that the
// build does not publish. Invented names only.
const SITE = fileURLToPath(new URL('../..', import.meta.url))
const TIME = '2031-04-01T08:00:00Z'
const PLAN = '10 Garden/Garden plan.md'
const PLAN_IMAGE_KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
const CANVAS = '50 Field guide/Bed layout.canvas'
const CANVAS_ID = 'c0ffee00c0ffee00'
const OLD_ID = 'c0ffee00c0ffee01'
const OLD = '50 Field guide/Old layout.canvas'
const TEXT = 'A text card of the cleaned canvas, invented'
/** The line of the published canvas in `llms.txt`, and the sentence that says that a canvas has a Markdown form (issue 172). */
const LLMS_CANVAS_LINE =
    '\n- [Bed layout](https://notes.dsebastien.net/-/md/50+Field+guide/Bed+layout.canvas.md): The canvas Bed layout: its cards, groups and edges, as a board and as a list. (updated 2031-04-01)\n'
/** The row of the published canvas in a part of the title index (issue 173, D18). */
const TITLE_ROW = '["Bed layout","/50+Field+guide/Bed+layout.canvas","Canvas"]'
/** The line of the published canvas in the sitemap of the notes with no type (issue 173, D20). */
const SITEMAP_LINE =
    '  <url><loc>https://notes.dsebastien.net/50+Field+guide/Bed+layout.canvas</loc><lastmod>2031-04-01T08:00:00Z</lastmod></url>\n'
/** The row of the published canvas in the recent list of the added pages, with its badge (issue 173, D20). */
const RECENT_ROW =
    '<li class="min-w-0" aria-posinset="1" aria-setsize="2"><a class="card-link flex h-full flex-col justify-between gap-2" href="/50+Field+guide/Bed+layout.canvas" data-listed-note><span class="font-semibold break-words">Bed layout</span><span class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted"><span class="badge" data-canvas-badge>Canvas</span><span data-listed-when>Added <time datetime="2031-04-01" data-listed-date>2031-04-01</time></span></span></a></li>'
/** The row of the canvas on the recent page (issue 236). */
const RECENT_PAGE_ROW =
    '<li class="relative any-pointer-coarse:min-h-11"><a class="row-link link wrap-anywhere" href="/50+Field+guide/Bed+layout.canvas">Bed layout</a><span class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted"><span class="badge" data-canvas-badge>Canvas</span><span data-listed-when>Added <time datetime="2031-04-01" data-listed-date>2031-04-01</time></span></span></li>'
/** The row of the canvas in the facts of the graph (issue 23): its title, its path and the day 2031-04-01. */
const FACTS_ROW = '["Bed layout","/50+Field+guide/Bed+layout.canvas",22370]'
/** The row of the canvas in the hub of the canvases (issue 236). */
const CANVAS_HUB_ROW =
    '<li class="min-w-0"><a class="card-link flex h-full flex-col justify-between gap-2" href="/50+Field+guide/Bed+layout.canvas" data-listed-note><span class="font-semibold break-words">Bed layout</span></a></li>'
/**
 * What the full-text index reads of the page of the stale canvas (issue 173,
 * D18): its title and its list, the text card, the label of its edge and the
 * name of the published note of a card; not the start of that note, not the
 * board, and nothing of the withheld cards ("Not published" neither).
 */
const INDEXED_TEXT = `Bed layout. ${TEXT}. (EDGELABEL). Garden plan.`
const LLMS_CANVAS_SENTENCE =
    ' Each canvas has a Markdown form too: `https://notes.dsebastien.net/-/md/<path>.canvas.md`, where `https://notes.dsebastien.net/<path>.canvas` is the address of its page; it says what the page shows. `https://notes.dsebastien.net/<path>.canvas.md` gives it too, as for a note.'

const box = { height: 100, width: 200 }
const STORED = {
    edges: [{ fromNode: 't', id: 'e', label: 'EDGELABEL', toNode: 'x' }],
    nodes: [
        { ...box, id: 't', text: TEXT, type: 'text', x: 0, y: 0 },
        { ...box, file: PLAN, id: 'plan', type: 'file', x: 300, y: 0 },
        // The image of a note that is published, listed for another entry only.
        { ...box, file: 'Attachments/garden-plan.png', id: 'img', type: 'file', x: 600, y: 0 },
        { ...box, file: '10 Garden/Compost basics.md', id: 'x', type: 'file', x: 0, y: 200 },
        { ...box, file: '10 garden/garden plan.md', id: 'case', type: 'file', x: 300, y: 200 },
        { ...box, file: OLD, id: 'old', type: 'file', x: 600, y: 200 }
    ]
}

let stores: TestStores | undefined
let outDir = ''
let exitCode = -1

// The output is read one time: each test searches every file of it.
let read: Promise<{ name: string; text: string }[]> | undefined

function outputFiles(): Promise<{ name: string; text: string }[]> {
    read ??= readOutput()
    return read
}

async function readOutput(): Promise<{ name: string; text: string }[]> {
    const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter(
        (entry) => entry.isFile()
    )
    const result = []
    for (const entry of files) {
        const path = join(entry.parentPath, entry.name)
        const bytes = await Bun.file(path).bytes()
        const decode = (form: Uint8Array): string =>
            new TextDecoder('utf-8', { fatal: false }).decode(form)
        const name = path.slice(outDir.length + 1).replaceAll('\\', '/')
        result.push({ name, text: decode(bytes) })
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
            result.push({ name: `${name} (gunzip)`, text: decode(Bun.gunzipSync(bytes)) })
        }
    }
    return result
}

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const planned = await plan(device, { include: [PLAN] })
    await publish(device, planned.id, { time: TIME, device: 'garden-shed', face: 'plugin' })
    const manifest = join(contentStore, 'manifest')
    const entry = {
        attachments: [],
        cleanedHash: `sha256:${'1'.repeat(64)}`,
        cleaningVersion: 1,
        firstPublished: TIME,
        formerPaths: [],
        id: CANVAS_ID,
        lastPublished: TIME,
        links: [],
        path: CANVAS,
        sourceHash: `sha256:${'2'.repeat(64)}`,
        state: 'published'
    }
    await writeFile(join(manifest, `${CANVAS_ID}.json`), `${JSON.stringify(entry)}\n`)
    await writeFile(
        join(manifest, `${OLD_ID}.json`),
        `${JSON.stringify({ ...entry, id: OLD_ID, path: OLD, state: 'unpublished' })}\n`
    )
    await mkdir(join(contentStore, 'canvases', '50 Field guide'), { recursive: true })
    await writeFile(join(contentStore, 'canvases', CANVAS), JSON.stringify(STORED))
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'canvas-attack-'))
    const child = startSiteBuild(outDir, {
        env: { CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'ignore'
    })
    exitCode = await child.exited
}, 600_000)

afterAll(async () => {
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
    await stores?.remove()
})

describe('a built site with one published canvas', () => {
    test('completes', () => {
        expect(exitCode).toBe(0)
    })

    // Issue 172 changed this test: the Markdown form and `llms.txt` name the
    // canvas too (D17, D20); before it, the page alone. Issue 173 changed it
    // again: the search, the sitemap and the recent list name it too (D18,
    // D20); its folder has no published note, so no list. Issue 236 changed
    // it again: the recent page and the hub of the canvases name it too.
    // Issue 23 changed it again: the facts of the graph, which the MCP server
    // reads, name it.
    test('the canvas is named only by its page, its Markdown form, llms.txt, the search, the sitemap, the recent lists, its hub, the facts of the graph and the resolver map', async () => {
        const naming = (await outputFiles())
            .filter((file) =>
                ['Bed layout', 'Bed+layout', 'Bed%20layout', CANVAS_ID, 'bed layout'].some((mark) =>
                    file.text.includes(mark)
                )
            )
            .map((file) =>
                file.name
                    .replace(/\/fragment\/[^/ ]+\.pf_fragment /u, '/fragment/<page>.pf_fragment ')
                    .replace(
                        /^(-\/search\/titles\/[0-9a-f]+)\.[0-9a-f]{8}\.json$/u,
                        '$1.<hash>.json'
                    )
            )
        expect(naming.filter((name) => !name.startsWith('-/resolver-map')).sort()).toEqual([
            `-/canvas/${CANVAS_ID}.html`,
            // The list of the canvases for the MCP server (issue 23).
            '-/graph/facts.json',
            `-/md/${CANVAS_ID}.md`,
            // The recent page and the hub of the canvases (issue 236).
            '-/recent.html',
            '-/recent/added.html',
            '-/search/pagefind/fragment/<page>.pf_fragment (gunzip)',
            // The parts of the title index of "be" and "la".
            '-/search/titles/6265.<hash>.json',
            '-/search/titles/6c61.<hash>.json',
            '-/types/canvas.html',
            'llms.txt',
            'sitemap-notes.xml'
        ])
    })

    test('llms.txt names the canvas in its one line, by its Markdown form', async () => {
        const llms = (await outputFiles()).find((file) => file.name === 'llms.txt')?.text ?? ''
        const lines = llms.split('\n').filter((line) => line.includes('Bed'))
        expect(lines).toEqual([
            '- [Bed layout](https://notes.dsebastien.net/-/md/50+Field+guide/Bed+layout.canvas.md): The canvas Bed layout: its cards, groups and edges, as a board and as a list. (updated 2031-04-01)'
        ])
        expect(llms).not.toContain('Old')
        expect(llms).not.toContain(OLD_ID)
    })

    test('the Markdown form of the stale canvas shows what the page shows, and nothing of a withheld card', async () => {
        const markdown =
            (await outputFiles()).find((file) => file.name === `-/md/${CANVAS_ID}.md`)?.text ?? ''
        // The header block of the Markdown form (issue 274): a canvas is own
        // text and has no note type.
        expect(markdown).toStartWith(
            [
                '---',
                'note:',
                '  title: "Bed layout"',
                '  url: "https://notes.dsebastien.net/50+Field+guide/Bed+layout.canvas"',
                '  author: "Sébastien Dubois"',
                '  license: "CC-BY-NC-SA-4.0"',
                '  license_url: "https://creativecommons.org/licenses/by-nc-sa/4.0/"',
                '  content_class: "own"',
                '---',
                '# Bed layout',
                ''
            ].join('\n')
        )
        expect(markdown).toContain(`\n${TEXT}\n`)
        expect(markdown).toContain(
            '[Garden plan](https://notes.dsebastien.net/10+Garden/Garden+plan)'
        )
        for (const mark of [
            'Compost',
            'compost',
            'Old layout',
            'garden plan.md',
            '10 garden',
            'garden-plan.png',
            PLAN_IMAGE_KEY
        ]) {
            expect(markdown).not.toContain(mark)
        }
        expect(markdown.match(/^Not published$/gmu)).toHaveLength(4)
        expect(markdown).toEndWith(`## Edges\n\n- ${TEXT} -> Not published: EDGELABEL\n`)
    })

    test('the unpublished canvas and the notes of the hostile cards are named by no output', async () => {
        const marks = ['Old layout', 'Old+layout', OLD_ID, 'Compost basics', 'A heap needs']
        const naming = (await outputFiles())
            .filter((file) => marks.some((mark) => file.text.includes(mark)))
            .map((file) => file.name)
        expect(naming).toEqual([])
    })

    // Issue 173 changed this test: the page is indexed, and its title and its
    // list are the search body (D18, D20); before it, noindex and outside it.
    test('the page of the canvas is indexed, with its title and its list as the search body, with no script', async () => {
        const html =
            (await outputFiles()).find((file) => file.name === `-/canvas/${CANVAS_ID}.html`)
                ?.text ?? ''
        expect(html).not.toContain('noindex')
        expect(
            html.match(/<[a-z0-9]+\b[^>]*\sdata-pagefind-body\b/gu)?.map((tag) => tag.split(' ')[0])
        ).toEqual(['<h1', '<ol'])
        expect(html).toContain('<figure class="cv-board mt-6" data-cv-board data-pagefind-ignore>')
        expect(html).not.toMatch(/\son[a-z]+=/u)
        expect(html).not.toContain('Compost basics')
        // The image of the card of the note is the note's own; the card that names
        // the file alone (listed for another entry) is a chip.
        expect(html.split(PLAN_IMAGE_KEY).length - 1).toBeLessThanOrEqual(2)
        expect(html).toContain('EDGELABEL')
        expect(html.match(/data-canvas-chip/gu)).toHaveLength(4)
    })

    // Issue 172 changed this test: the Markdown form and the line of
    // `llms.txt` name the canvas. Issue 173 changed it again: the sitemap,
    // the recent list and the search name the published canvas, each in its
    // one expected line, row or record (D18, D20); every other output, and
    // every other line of those, still names no canvas. Issue 236: the row of
    // the recent page and of the hub of the canvases too. Issue 23: the row
    // of the facts of the graph too.
    test('every other output, and every other line, names no canvas', async () => {
        let fragments = 0
        for (const file of await outputFiles()) {
            if (file.name.startsWith('-/resolver-map') || file.name.startsWith('_astro/')) continue
            if (file.name.endsWith('.js') || file.name.endsWith('.css')) continue
            if (file.name === `-/canvas/${CANVAS_ID}.html`) continue
            if (file.name === `-/md/${CANVAS_ID}.md`) continue
            let text = file.text
            // Exactly the expected parts are taken out, each one time; nothing
            // else may name a canvas.
            const takeOut = (parts: readonly string[]): void => {
                for (const part of parts) {
                    expect(text.split(part), file.name).toHaveLength(2)
                    text = text.replace(part, '')
                }
            }
            if (file.name === 'llms.txt') takeOut([LLMS_CANVAS_LINE, LLMS_CANVAS_SENTENCE])
            if (file.name === 'sitemap-notes.xml') takeOut([SITEMAP_LINE])
            if (file.name === '-/recent/added.html') takeOut([RECENT_ROW])
            if (file.name === '-/recent.html') takeOut([RECENT_PAGE_ROW])
            if (file.name === '-/graph/facts.json') takeOut([FACTS_ROW])
            if (file.name === '-/types/canvas.html') takeOut([CANVAS_HUB_ROW])
            if (/^-\/search\/titles\/(?:6265|6c61)\./u.test(file.name)) takeOut([TITLE_ROW])
            if (/\.pf_fragment \(gunzip\)$/u.test(file.name) && text.includes('Bed+layout')) {
                // The one record of the page of the canvas in the full-text index.
                fragments += 1
                // A gzip fragment of Pagefind is its signature, then JSON.
                expect(text.startsWith('pagefind_dcd{')).toBe(true)
                const record = JSON.parse(text.slice('pagefind_dcd'.length)) as Record<
                    string,
                    unknown
                >
                expect(record['url']).toBe('/50+Field+guide/Bed+layout.canvas')
                expect(record['content']).toBe(INDEXED_TEXT)
                // No image and no address of an image is metadata (R192).
                expect(record['meta']).toEqual({
                    title: 'Bed layout',
                    type: 'Canvas'
                })
                continue
            }
            for (const mark of [
                '.canvas',
                'Bed layout',
                'Bed+layout',
                'Old layout',
                'Old+layout',
                CANVAS_ID,
                OLD_ID
            ]) {
                expect(text, file.name).not.toContain(mark)
            }
        }
        expect(fragments).toBe(1)
    })
})

describe('the Worker on the address of a canvas', () => {
    async function ask(
        path: string,
        accept?: string
    ): Promise<{
        status: number
        location: string | null
        type: string | null
        vary: string | null
        body: string
    }> {
        const files: StaticFiles = {
            async fetch(request) {
                const name = new URL(request.url).pathname
                    .split('/')
                    .map((part) => decodeURIComponent(part))
                    .join('/')
                const file = Bun.file(join(outDir, name))
                return (await file.exists())
                    ? new Response(file)
                    : new Response(null, { status: 404 })
            }
        }
        const host = createWorker({ report: () => undefined })
        const response = await host.fetch(
            new Request(`https://notes.example.org${path}`, {
                headers: accept === undefined ? {} : { accept }
            }),
            { ASSETS: files }
        )
        return {
            status: response.status,
            location: response.headers.get('location'),
            type: response.headers.get('content-type'),
            vary: response.headers.get('vary'),
            body: await response.text()
        }
    }

    test('the Markdown form answers at its path and at the page for a request that prefers it', async () => {
        const markdown = await ask('/-/md/50+Field+guide/Bed+layout.canvas.md')
        expect(markdown.status).toBe(200)
        expect(markdown.type).toBe('text/markdown; charset=utf-8')
        expect(markdown.vary).toBeNull()
        expect(markdown.body).toContain(TEXT)
        const onRequest = await ask('/50+Field+guide/Bed+layout.canvas', 'text/markdown')
        expect(onRequest.status).toBe(200)
        expect(onRequest.type).toBe('text/markdown; charset=utf-8')
        expect(onRequest.vary).toBe('Accept')
        expect(onRequest.body).toBe(markdown.body)
        const page = await ask('/50+Field+guide/Bed+layout.canvas', 'text/html')
        expect(page.type).toBe('text/html; charset=utf-8')
        expect(page.vary).toBe('Accept')
    })

    test('the unpublished canvas has no Markdown form, in either form', async () => {
        for (const [path, accept] of [
            ['/-/md/50+Field+guide/Old+layout.canvas.md', 'text/markdown'],
            ['/50+Field+guide/Old+layout.canvas', 'text/markdown'],
            ['/-/md/50+Field+guide/Never+was.canvas.md', 'text/markdown']
        ] as const) {
            const answer = await ask(path, accept)
            expect([404, 410], path).toContain(answer.status)
            expect(answer.body, path).not.toContain('Old layout')
            expect(answer.body, path).not.toContain('Compost')
        }
        expect((await ask('/-/md/50+Field+guide/Old+layout.canvas.md')).status).toBe(410)
    })

    test('the page answers 200 with the headers of a page, no store file answers', async () => {
        const page = await ask('/50+Field+guide/Bed+layout.canvas')
        expect(page.status).toBe(200)
        for (const path of [
            '/50+Field+guide/Bed+layout.canvas.md/',
            '/-/md/50+Field+guide/Bed+layout.canvas',
            '/canvases/50+Field+guide/Bed+layout.canvas',
            '/50+Field+guide/Bed+layout.canvas.json',
            '/50+Field+guide/..%2F..%2Fcanvases%2F50+Field+guide/Bed+layout.canvas',
            '/50+Field+guide/%2e%2e/50+Field+guide/Bed+layout.canvas%00'
        ]) {
            const answer = await ask(path)
            expect(answer.status, path).not.toBe(200)
            expect(answer.body, path).not.toContain('EDGELABEL')
            expect(answer.body, path).not.toContain('"nodes"')
        }
        // The address with `.md` (issue 217) gives the Markdown form for a request that does not
        // ask for HTML first, never the file of the canvas, and leads a browser to the page.
        const suffix = await ask('/50+Field+guide/Bed+layout.canvas.md')
        expect(suffix.status).toBe(200)
        expect(suffix.type).toBe('text/markdown; charset=utf-8')
        expect(suffix.body).not.toContain('"nodes"')
        expect(suffix.body).toBe(
            (await ask('/50+Field+guide/Bed+layout.canvas', 'text/markdown')).body
        )
        const browser = await ask('/50+Field+guide/Bed+layout.canvas.md', 'text/html')
        expect(browser.status).toBe(301)
        expect(browser.location).toBe('/50+Field+guide/Bed+layout.canvas')
    })

    test('a variant of the address is one redirect to the canonical address', async () => {
        for (const path of [
            '/50+FIELD+GUIDE/BED+LAYOUT.CANVAS',
            '/50+Field+guide/Bed+layout.canvas/',
            '/Bed+layout.canvas'
        ]) {
            const answer = await ask(path)
            expect([301, 308, 200], path).toContain(answer.status)
            if (answer.status !== 200) {
                expect(answer.location, path).toBe('/50+Field+guide/Bed+layout.canvas')
            }
        }
    })

    test('an unpublished canvas and a canvas that never was differ by 410 and 404 only, as notes do', async () => {
        const gone = await ask('/50+Field+guide/Old+layout.canvas')
        const never = await ask('/50+Field+guide/Never+was.canvas')
        expect(gone.status).toBe(410)
        expect(never.status).toBe(404)
        expect(gone.body).not.toContain('Old layout')
        expect(gone.body).not.toContain('Old+layout')
    })
})
