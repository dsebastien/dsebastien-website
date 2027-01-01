import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../plugin/src/publishing/tool.ts'
import { startServer, type Server } from '../server/serve.ts'
import { agentSearch } from '../worker/agent-search.ts'
import { folderListFrom, folderNotesFrom } from './folders/folder-format.ts'
import { graphDataFrom, graphPathsOf } from './graph/graph-format.ts'
import { INDEXNOW_KEY_PATH } from './indexnow.ts'
import { modeScript, modeSwitchScript } from './mode.ts'
import { propertiesScript } from './properties-panel.ts'
import { noteSheetsScript } from './note-sheets.ts'
import { oldAnchorScript } from './rendering/anchors.ts'
import { hashSource } from './page-policy.ts'
import { startSiteBuild } from './test-build.ts'

// The first slice (issue 31), from the content store to a served page: the
// build makes one page from a published note, and a plain local server serves
// it under its canonical URL through the resolver (SEAM-04 and SEAM-05 of the
// spec).
//
// The note is published by the publishing tool into a content store made for
// the test, so the build reads what a real publication writes.
const SITE = fileURLToPath(new URL('..', import.meta.url))

const NOTE = '10 Garden/Frost dates explained.md'
const NOTE_ID = '203d446940c02032'
const NOTE_URL = '/10+Garden/Frost+dates+explained'
const NOTE_FILE = `-/note/${NOTE_ID}.html`

let stores: TestStores | undefined
let outDir: string | undefined
let server: Server | undefined
let exitCode = -1

function outputPath(): string {
    if (outDir === undefined) {
        throw new Error('the output folder does not exist')
    }
    return outDir
}

function serverUrl(): string {
    if (server === undefined) {
        throw new Error('the server does not run')
    }
    return server.url
}

async function readOutput(path: string): Promise<string> {
    return await Bun.file(join(outputPath(), path)).text()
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
    const planned = await plan(device, { include: [NOTE] })
    await publish(device, planned.id, {
        time: '2031-04-01T08:00:00Z',
        device: 'garden-shed',
        face: 'plugin'
    })
    // The build reads the content store and never the vault (BUILD-01): after
    // the publication the note of the vault says something else.
    await Bun.write(
        join(vault, NOTE),
        '# Frost dates explained\n\nA text that was never published.\n'
    )

    // The output folder is inside the site, in a folder that git ignores: Astro
    // moves files into it, and a move to another file system fails.
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'note-page-spec-'))
    const child = startSiteBuild(outDir, {
        env: { CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'ignore'
    })
    exitCode = await child.exited
    if (exitCode === 0) {
        server = await startServer({ dist: outDir, port: 0 })
    }
}, 180_000)

afterAll(async () => {
    await server?.stop()
    // Remove only the folders that this test made.
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    await stores?.remove()
})

describe('build of a content store with one published note', () => {
    test('completes', () => {
        expect(exitCode).toBe(0)
    })

    test('makes one page that holds the text of the note', async () => {
        const html = await readOutput(NOTE_FILE)
        // The title of the page: the display title, the type word and the site name (IDX-01, R61).
        expect(html).toContain(
            '<title>Frost dates explained · Permanent note · Sébastien’s Notes</title>'
        )
        expect(html).toMatch(/<h1[^>]*>Frost dates explained<\/h1>/)
        expect(html).toContain(
            '<p>The last frost date is the average day of the last frost in spring. Tender plants go out after it.</p>'
        )
    })

    // The title band of variant B (issue 47, R58): the H1 at the top of the
    // note becomes the title of the band, with its id, so the page has one H1.
    test('shows the title in the band, as the only H1 of the page, with the id of the heading', async () => {
        const html = await readOutput(NOTE_FILE)
        expect(html.match(/<h1\b/gu)).toHaveLength(1)
        expect(html).toMatch(
            /<h1 id="frost-dates-explained" data-note-title data-heading="Frost dates explained"[^>]*>Frost dates explained<\/h1>/u
        )
        expect(html.indexOf('data-note-title')).toBeLessThan(html.indexOf('data-note-body'))
    })

    test('shows the type badge and the created and updated dates of the properties of the note', async () => {
        const html = await readOutput(NOTE_FILE)
        // The label of the note type that the Starter Kit gives the note, a link to its hub (R61).
        expect(html).toContain(
            '<a class="badge-link" href="/-/types/permanent-notes" aria-label="Permanent note, all notes of this type" data-type-badge data-pagefind-meta="type"><span class="badge" data-type-family="knowledge">Permanent note</span></a>'
        )
        expect(html).toContain(
            '<span class="sr-only">Created</span> <time datetime="2031-03-07">2031-03-07</time>'
        )
        expect(html).toContain(
            '<span class="sr-only">Updated</span> <time datetime="2031-03-07">2031-03-07</time>'
        )
    })

    // A late font moves the text (CLS 0.18 on mobile in issue 25): the head
    // preloads the one font file that the style sheet uses for Latin text.
    test('preloads the Latin font file that the style sheet uses', async () => {
        const html = await readOutput(NOTE_FILE)
        const preloads = [
            ...html.matchAll(
                /<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin\b[^>]*>/gu
            )
        ].map((match) => match[1] ?? '')
        expect(preloads).toHaveLength(1)
        const font = preloads[0] ?? ''
        expect(font).toMatch(/noto-sans-latin-wght-normal\.[\w-]+\.woff2$/u)
        const style = /<link rel="stylesheet" href="([^"]+)"/u.exec(html)?.[1] ?? ''
        expect(await readOutput(style)).toContain(font)
    })

    test('does not read the vault: a change after the publication is not on the page', async () => {
        expect(await readOutput(NOTE_FILE)).not.toContain('never published')
    })

    // The page works without JavaScript (PAGE-01): its only inline scripts are
    // the two of the first paint, the mode (MODE-01) and the reader mode
    // (issue 4), with no attribute. The other scripts are parts of the shared
    // script file (issue 232, R141), deferred, which the page names once: the
    // properties panel, a folding block without it (PAGE-02), the old heading
    // anchors (URL-14), the controls of the title band and the switches. Its
    // module files load after the page: the loader of the command palette
    // (SRCH-08), whose control leads to the search page without it, and the
    // newsletter bar (NEWS-01), which is hidden without it.
    test('makes a page without JavaScript, but for the mode, the reader mode and the shared script', async () => {
        const html = await readOutput(NOTE_FILE)
        const tags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gu)]
        // A data block is no script: its only one is the BreadcrumbList data (NAV-08).
        const isData = ([, attributes = '']: RegExpMatchArray): boolean =>
            /\btype="application\/ld\+json"/u.test(attributes)
        const data = tags
            .filter(isData)
            .map(([, , text = '']) => JSON.parse(text) as { '@type'?: string })
        expect(data.map((block) => block['@type'])).toEqual(['BreadcrumbList'])
        const all = tags.filter((tag) => !isData(tag))
        // The loader of the command palette (R93) is a module file: without
        // JavaScript its control stays a link to the search page (SRCH-08).
        const modules = all.filter(([, attributes = '']) => /\btype="module"/u.test(attributes))
        // The loader of the folder drawer (issue 211) is another one: without JavaScript its
        // button stays a link to the folders page. The history of the sheets of a phone (issue
        // 253) is another one: without JavaScript there is no sheet.
        expect(modules).toHaveLength(4)
        // The newsletter bar (NEWS-01) is one too, and it is hidden without it.
        expect(html).toMatch(/<aside class="newsletter-bar"[^>]* hidden>/u)
        const scripts = all
            .filter((match) => !modules.includes(match))
            .map(([whole, attributes = '', text = '']) => (attributes.trim() === '' ? text : whole))
        const [head = '', readerHead = '', shared = '', ...rest] = scripts
        expect(rest).toEqual([])
        // The shared script: a file of the build, kept for a year, named once,
        // deferred, before the modules, with the parts of this page.
        const sharedTag =
            /^<script defer src="(\/_astro\/page\.[\w-]{8}\.js)" data-parts="([^"]*)"><\/script>$/u.exec(
                shared
            )
        expect(sharedTag?.[2]).toBe(
            'properties old-anchor reader note-sheets cta share random mode-switch'
        )
        expect(html.split(sharedTag?.[1] ?? '-')).toHaveLength(2)
        expect(html.indexOf(shared)).toBeLessThan(html.indexOf('type="module"'))
        const file = await readOutput(sharedTag?.[1] ?? '-')
        // The parts as the build wrote them (their runs are tested in
        // properties-panel.spec.ts, reader.spec.ts, note-sheets.spec.ts and
        // build.spec.ts).
        expect(file).toContain(propertiesScript)
        expect(file).toContain(noteSheetsScript)
        expect(file).toContain(modeSwitchScript)
        expect(file).toContain('[data-reader-toggle]')
        // The reader mode (issue 4): the script of the head as the build wrote
        // it shows the stored mode (its run is tested in reader.spec.ts).
        const dataset: Record<string, string> = {}
        runInNewContext(readerHead, {
            localStorage: {
                getItem: (key: string) =>
                    key === 'reader' ? 'on' : key === 'reader-settings' ? '{"size":99}' : null
            },
            document: { documentElement: { dataset } }
        })
        expect(dataset).toMatchObject({ reader: 'on', readerSize: '24', readerFont: 'sans' })
        // The script of the old anchors holds a function as the build writes it
        // (its run is tested in rendering/page.spec.ts).
        expect(file).toContain('function headingFor(headings, path)')
        expect(oldAnchorScript).toContain('function headingFor(headings, path)')
        // The file as the build wrote it runs the part that the page names, and
        // that part reads an old hash.
        let scrolled = ''
        const heading = {
            tagName: 'H2',
            textContent: 'Panels: a review',
            id: 'panels-a-review',
            scrollIntoView: () => {
                scrolled = heading.id
            }
        }
        runInNewContext(file, {
            location: { hash: '#panels+a+review' },
            document: {
                currentScript: { dataset: { parts: 'old-anchor' } },
                getElementById: (id: string) => (id === heading.id ? heading : null),
                querySelectorAll: () => [heading],
                getElementsByName: () => []
            },
            history: { replaceState: () => undefined },
            addEventListener: () => undefined
        })
        expect(scrolled).toBe('panels-a-review')
        // The head script holds the function as the build writes it (its run is tested in build.spec.ts).
        expect(head).toContain('localStorage.getItem("mode")')
        expect(modeScript).toContain('localStorage.getItem("mode")')
    })

    // SEC-01, issue 232: the page policy lists the hashes of the inline
    // scripts that stay (the mode, the reader mode, and the field of the
    // "not found" page), and none of the scripts of the shared file.
    test('lists in the page policy only the hashes of the inline scripts that stay', async () => {
        const html = await readOutput(NOTE_FILE)
        const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map(
            ([, text = '']) => text
        )
        expect(inline).toHaveLength(2)
        const policy = await readOutput('-/page-policy.txt')
        const hashes = (/script-src([^;]*)/u.exec(policy)?.[1] ?? '')
            .trim()
            .split(' ')
            .filter((source) => source.startsWith("'sha256-"))
        expect(hashes).toHaveLength(3)
        for (const text of inline) expect(hashes).toContain(hashSource(text))
        for (const text of [modeSwitchScript, propertiesScript, noteSheetsScript]) {
            expect(hashes).not.toContain(hashSource(text))
        }
    })

    // The properties are in the panel of the page (issue 48), never in the text of the note.
    test('does not write the properties of the note as text of the note', async () => {
        const html = await readOutput(NOTE_FILE)
        const text = /<article\b[^>]*data-note-body[^>]*>([\s\S]*?)<\/article>/u.exec(html)?.[1]
        expect(text).toContain('The last frost date')
        expect(text).not.toContain('ai_generated')
        expect(text).not.toContain('type/note')
    })

    // The notes that the note links to are not published (PAGE-10, R116).
    test('has no related notes section when no other published note is related', async () => {
        const html = await readOutput(NOTE_FILE)
        expect(html).not.toContain('data-related')
        expect(html).not.toContain('Related notes')
    })

    // The vault has more than 40 files. Only what the content store holds is built.
    test('makes no page for a note that is not published', async () => {
        expect(await readdir(join(outputPath(), '-', 'note'))).toEqual([`${NOTE_ID}.html`])
    })

    test('writes the resolver map: the canonical path of the note leads to its page', async () => {
        const map: unknown = JSON.parse(await readOutput('-/resolver-map.json'))
        // The folder of the note has no folder note, so it gets a generated
        // list. The name of its file is the SHA-256 of "10 Garden", computed
        // with sha256sum. The library, the type hub of the note and the pages
        // of its tag and of the parent level of the tag are generated pages
        // (issue 49); the names of the files of the tags are the SHA-256 of
        // "type" and of "type/note", computed with sha256sum. The recent lists
        // and the filter of the type of the note are generated pages too (issue 50),
        // and so are the search page (issue 51), the graph (issue 52), the
        // offline page (issue 109) and the folder tree (issue 205).
        expect(map).toEqual({
            pages: {
                '/': 'index.html',
                [NOTE_URL]: NOTE_FILE,
                '/10+Garden': '-/folder/e824100b642854a7.html',
                '/-/library': '-/library.html',
                '/-/search': '-/search.html',
                '/-/graph': '-/graph.html',
                '/-/folders': '-/folders.html',
                '/-/offline': '-/offline.html',
                // The parents of the lists (issue 236): the tags of the note
                // start with T, the first letter of the tag index.
                '/-/types': '-/types.html',
                '/-/tags': '-/tags.html',
                '/-/recent': '-/recent.html',
                '/-/recent/added': '-/recent/added.html',
                '/-/recent/added/permanent-notes': '-/recent/added.permanent-notes.html',
                '/-/recent/updated': '-/recent/updated.html',
                '/-/recent/updated/permanent-notes': '-/recent/updated.permanent-notes.html',
                '/-/tags/type': '-/tags/1303c06b0b014d0c.html',
                '/-/tags/type/note': '-/tags/8cf4e21b748bf742.html',
                '/-/types/permanent-notes': '-/types/permanent-notes.html'
            },
            files: {
                '/robots.txt': { file: 'robots.txt', type: 'text' },
                '/favicon.ico': { file: 'favicon.ico', type: 'icon' },
                // The sitemaps and the IndexNow key file (issue 54).
                '/sitemap.xml': { file: 'sitemap.xml', type: 'xml' },
                '/sitemap-permanent.xml': { file: 'sitemap-permanent.xml', type: 'xml' },
                '/sitemap-generated.xml': { file: 'sitemap-generated.xml', type: 'xml' },
                [INDEXNOW_KEY_PATH]: { file: INDEXNOW_KEY_PATH.slice(1), type: 'text' },
                // The files for agents (issue 10).
                '/llms.txt': { file: 'llms.txt', type: 'text' },
                // The files by which an agent finds the MCP server (issue 23).
                '/.well-known/ai-catalog.json': { file: '-/ai-catalog.json', type: 'ai-catalog' },
                '/-/mcp/server-card': { file: '-/mcp-server-card.json', type: 'server-card' },
                '/-/llms/types/permanent-notes.txt': {
                    file: '-/llms/types/permanent-notes.txt',
                    type: 'text'
                },
                [`/-/md${NOTE_URL}.md`]: { file: `-/md/${NOTE_ID}.md`, type: 'markdown' },
                // The Markdown form of the home page (issue 215).
                '/-/md/-/index.md': { file: '-/home.md', type: 'markdown' },
                // The files of the PWA (issue 109).
                '/-/sw.js': { file: '-/sw.js', type: 'worker' },
                // The ownership file of Bing Webmaster Tools, from public/.
                '/BingSiteAuth.xml': { file: 'BingSiteAuth.xml', type: 'xml' },
                '/-/manifest.webmanifest': { file: '-/manifest.webmanifest', type: 'manifest' }
            },
            attachments: {},
            folded: { '10 garden/frost dates explained': NOTE_URL, '10 garden': '/10+Garden' },
            names: { 'frost dates explained': [NOTE_URL] },
            aliases: {},
            choices: {},
            notFound: '404.html',
            // No note was unpublished (URL-27, R64).
            gone: { file: '410.html', longest: 0, paths: {}, folded: {}, names: {}, aliases: {} },
            // No note moved (URL-21, R66).
            former: { folded: {}, names: {}, markdown: {} },
            // The content store has no redirect list (issue 44).
            redirects: {
                longest: 0,
                folded: {},
                prefixes: {},
                prefixLengths: [],
                temporary: {},
                counts: {
                    hidesNameOrAlias: 0,
                    loop: 0,
                    prefixFallback: 0,
                    prefixOnLiveFolder: 0,
                    rowFallback: 0,
                    shadowed: 0
                }
            },
            // The home page names its Markdown form (issue 215), and the
            // list of the folder is marked: it has one form (issue 216).
            forms: { '/': '/-/md/-/index.md' },
            folderLists: { '/10+Garden': true }
        })
    })
})

describe('the Markdown form of a page (issue 212)', () => {
    const alternates = (html: string): string[] =>
        [...html.matchAll(/<link\b[^>]*\brel="alternate"[^>]*>/gu)]
            .map(([tag]) => tag)
            .filter((tag) => tag.includes('type="text/markdown"'))
            .map((tag) => /\bhref="([^"]*)"/u.exec(tag)?.[1] ?? '')

    test('a note page names its Markdown file in its head, once', async () => {
        const html = await readOutput(NOTE_FILE)
        const head = html.slice(0, html.indexOf('</head>'))
        expect(alternates(head)).toEqual(['/-/md/10+Garden/Frost+dates+explained.md'])
    })

    test('a generated page has none', async () => {
        expect(alternates(await readOutput('-/search.html'))).toEqual([])
    })
})

describe('the search endpoint for agents in the head (issue 218)', () => {
    const endpoints = (html: string): string[] =>
        [...html.matchAll(/<meta[^>]*agent:endpoint[^>]*>/gu)].map(
            ([tag]) => /content="?([^"\s>]*)/u.exec(tag)?.[1] ?? ''
        )
    const headOf = (html: string): string => html.slice(0, html.indexOf('</head>'))

    test('a note page and a generated page name it once, on the origin of their canonical link', async () => {
        for (const file of [NOTE_FILE, '-/types.html', 'index.html']) {
            const head = headOf(await readOutput(file))
            const canonical = /<link rel="canonical" href="([^"]*)"/u.exec(head)?.[1] ?? ''
            expect(canonical).not.toBe('')
            expect(endpoints(head)).toEqual([
                `${new URL(canonical).origin}/.well-known/search?q={query}`
            ])
        }
    })

    test('the server error page, which has no script, has none', async () => {
        expect(endpoints(await readOutput('500.html'))).toEqual([])
    })
})

describe('the AI Catalog in the head (issue 23)', () => {
    const LINK = '<link rel="ai-catalog" href="/.well-known/ai-catalog.json">'

    test('a note page, a generated page and the home page name it once', async () => {
        for (const file of [NOTE_FILE, '-/types.html', 'index.html']) {
            const html = await readOutput(file)
            expect(html.slice(0, html.indexOf('</head>')).split(LINK), file).toHaveLength(2)
            expect(html.split('ai-catalog'), file).toHaveLength(3)
        }
    })

    test('the server error page, which has no other file, has none', async () => {
        expect(await readOutput('500.html')).not.toContain('ai-catalog')
    })
})

describe('the search endpoint for agents on the built site (issue 218)', () => {
    /** The files of the build as the static files of the Worker, with the bytes that it reads. */
    function built(): {
        fetch(request: Request): Promise<Response>
        asked: string[]
        bytes: number
    } {
        const state = {
            asked: [] as string[],
            bytes: 0,
            async fetch(request: Request): Promise<Response> {
                const path = new URL(request.url).pathname
                state.asked.push(path)
                const file = Bun.file(join(outputPath(), decodeURIComponent(path)))
                if (!(await file.exists())) return new Response('', { status: 404 })
                state.bytes += file.size
                return new Response(file)
            }
        }
        return state
    }

    test('finds a note of the fixture by its title, and reads the keys file and one part only', async () => {
        const files = built()
        const started = performance.now()
        const response = await agentSearch(
            new Request('https://notes.example/.well-known/search?q=frost'),
            { ASSETS: files },
            (error) => {
                throw error instanceof Error ? error : new Error(String(error))
            }
        )
        const milliseconds = performance.now() - started
        expect(response.status).toBe(200)
        const text = await response.text()
        expect(text.startsWith('# Search results for: frost\n')).toBe(true)
        expect(text).toContain(
            '- [Frost dates explained](https://notes.dsebastien.net/10+Garden/Frost+dates+explained)'
        )
        expect(files.asked).toHaveLength(2)
        expect(files.asked[0]).toBe('/-/search/titles.json')
        // The bytes are the two files that it asked for, never the other parts.
        const sizes = files.asked.map((path) => Bun.file(join(outputPath(), path)).size)
        expect(files.bytes).toBe(sizes.reduce((sum, size) => sum + size, 0))
        expect(milliseconds).toBeGreaterThanOrEqual(0)
    })
})

describe('plain local server', () => {
    test('answers 200 with the page for the canonical URL of the note', async () => {
        const response = await fetch(`${serverUrl()}${NOTE_URL}`)

        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(await response.text()).toContain('The last frost date is the average day')
    })

    test('answers 404 for a path that no note has', async () => {
        const response = await fetch(`${serverUrl()}/10+Garden/No+such+note`)

        expect(response.status).toBe(404)
    })

    // The file of a page is not a second URL of the note.
    test('answers 404 for the file of the page', async () => {
        const response = await fetch(`${serverUrl()}/${NOTE_FILE}`)

        expect(response.status).toBe(404)
    })

    test('answers 404 for a path that tries to leave the output of the build', async () => {
        const response = await fetch(`${serverUrl()}/..%2F..%2Fpackage.json`)

        expect(response.status).toBe(404)
    })

    // The page must not point to a file that the server does not give.
    test('answers 200 for each style sheet of the page', async () => {
        const html = await readOutput(NOTE_FILE)
        const sheets = [...html.matchAll(/<link[^>]+href="([^"]+\.css)"/g)].map(
            (match) => match[1] ?? ''
        )
        expect(sheets.length).toBeGreaterThan(0)

        for (const sheet of sheets) {
            const response = await fetch(`${serverUrl()}${sheet}`)
            expect(response.status, sheet).toBe(200)
            expect(response.headers.get('content-type'), sheet).toBe('text/css; charset=utf-8')
        }
    })

    test('answers 404 for a file of the assets folder that the build did not write', async () => {
        for (const path of ['/_astro/none.css', '/_astro/..%2F-%2Fresolver-map.json', '/_astro/']) {
            const response = await fetch(`${serverUrl()}${path}`)
            expect(response.status, path).toBe(404)
        }
    })

    // Issue 52 (GRAPH-01): the global graph and its data file, with the one published note.
    test('answers 200 for the graph page and its data file', async () => {
        const page = await fetch(`${serverUrl()}/-/graph`)
        expect(page.status).toBe(200)
        expect(await page.text()).toContain('<meta name="robots" content="noindex, follow">')
        const data = await fetch(`${serverUrl()}/-/graph/data.json`)
        expect(data.status).toBe(200)
        expect(data.headers.get('content-type')).toBe('application/json; charset=utf-8')
        expect(graphPathsOf(graphDataFrom(await data.json()))).toEqual([NOTE_URL])
    })

    // Issue 205 (NAV-15, PERF-26): the folder tree and its folder list, with the
    // one published note, and the notes of its folder (issue 211); the files
    // have the cache rule of the files of the pages.
    test('answers 200 for the folder tree, its folder list and the notes of a folder', async () => {
        const page = await fetch(`${serverUrl()}/-/folders`)
        expect(page.status).toBe(200)
        expect(await page.text()).toContain('<meta name="robots" content="noindex, follow">')
        const data = await fetch(`${serverUrl()}/-/folders/data.json`)
        expect(data.status).toBe(200)
        expect(data.headers.get('content-type')).toBe('application/json; charset=utf-8')
        expect(data.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        const list = folderListFrom(await data.json())
        expect(list.notes).toBe(1)
        const notes = await fetch(`${serverUrl()}/-/folders/1.json`)
        expect(notes.status).toBe(200)
        expect(notes.headers.get('content-type')).toBe('application/json; charset=utf-8')
        expect(notes.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        expect(folderNotesFrom(await notes.json()).key).toBe(list.key)
    })

    test('answers 200 for the home page', async () => {
        const response = await fetch(`${serverUrl()}/`)

        expect(response.status).toBe(200)
        expect(await response.text()).toContain('<h1')
    })
})
