import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { select, selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import { createHash } from 'node:crypto'
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as pagefind from 'pagefind'
import {
    FIXTURE_NOTE_TYPES,
    FIXTURE_VAULT,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import {
    canonicalPath,
    markdownDownloadPath,
    markdownPath,
    pageFileOf,
    resolve,
    type ResolverMap
} from '@dsebastien-website/resolver'
import { fileMainSite, fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../plugin/src/publishing/tool.ts'
import { brotliSize, FIRST_PALETTE_BROTLI, PAGE_BUDGET, withFixedHashes } from './budgets.ts'
import { RANDOM_FILES } from './random-note.ts'
import { createSearch } from './search/engine.ts'
import { indexedHtml } from './search/index-text.ts'
import { pagefindEngine } from './search/full-text.ts'
import { FULL_TEXT_BASE, TITLES_FOLDER } from './search/paths.ts'
import { indexedPagesOf, writeFullTextIndex } from './search/search-index.ts'
import { siteSources } from './search/site-sources.ts'
import { foldedWords, isTitleRow, partFileName, type PartRow } from './search/titles.ts'
import { startServer } from '../server/serve.ts'
import { startSiteBuild } from './test-build.ts'

// The search on the built site (issue 51, SRCH-01, SRCH-02, decision R63):
// the search page, the links and the forms that lead to it, the title index
// and the full-text index. The tool publishes the fixture vault but one note,
// the site is built, and the tests read the output and search its indexes
// with the code of the page. Only published notes are in an index.
const SITE = fileURLToPath(new URL('..', import.meta.url))

/** The note that the author did not select: it stays in the vault. */
const NOT_SELECTED = '10 Garden/Winter plan (draft).md'
/** The notes that a guard keeps in the vault (the deny list, `publish_ignore`). */
const GUARDED = [
    '10 Garden/Neighbour dispute.md',
    '90 Locked Shed/Greenhouse alarm code.md',
    '90 Locked Shed/Shed inventory.md'
]
const BARREL = '10 Garden/Rain barrel.md'
/** A recipe: its type is on the list of all rights reserved in the second build (R182). */
const SOURDOUGH = '20 Library/20.02 Recipes/Sourdough v2.1 notes.md'
const FILM = '20 Library/20.01 Films/The Lantern Keeper (2019).md'
/** The note with `publish_noindex: true` (IDX-20). */
const NOINDEX = '10 Garden/Seed swap draft.md'
/** The notes of the noindex folder of the configuration (R103). */
const NOINDEX_FOLDER = '20 Library/20.01 Films'
const IN_NOINDEX_FOLDER = [FILM, '20 Library/20.01 Films/The Quiet Orchard (2021).md']
/** A noindex folder that covers no note: a part of a folder name is no folder (R103). */
const UNUSED_FOLDER = '20 Library/20.0'
/** A noindex folder in another letter case: the warning names the folder that it means. */
const OTHER_CASE_FOLDER = '20 library/20.04 BOOKS'
/** The notes that also exist on the main site: it answers for none, so none has a verified original (IDX-13). */
const NOT_VERIFIED = [
    '40 Writing/Garden news, week 12.md',
    '40 Writing/Le potager en hiver.md',
    '40 Writing/Letters/Garden letter 1 (Newsletter).md',
    '40 Writing/Letters/Garden letter 2 (Newsletter).md',
    '40 Writing/The vegetable garden in winter.md',
    '40 Writing/Why I keep a garden journal.md'
]

let stores: TestStores | undefined
let outDir: string | undefined
let exitCode = -1
/** The error output of the build. */
let buildErrors = ''
let map: ResolverMap | undefined
/** The map of a second build, after a change of configuration.json alone (R179). */
let classedMap: ResolverMap | undefined
let classedDir: string | undefined
let classedExit = -1
/** The vault paths of the published notes. */
const published = new Set<string>()
/** The notes of the publication whose original is not verified. */
let notVerified: string[] = []

function built(): { dir: string; map: ResolverMap } {
    if (outDir === undefined || map === undefined) {
        throw new Error('the site was not built')
    }
    return { dir: outDir, map }
}

/** The page that the resolver serves for a path of the site. */
async function served(path: string): Promise<Root> {
    const { dir, map: resolver } = built()
    const resolution = resolve(path, resolver)
    if (resolution.kind !== 'page' && resolution.kind !== 'not-found') {
        throw new Error(`"${path}" is no page: ${resolution.kind}`)
    }
    if (resolution.file === undefined) {
        throw new Error(`"${path}" has no file`)
    }
    return fromHtml(await readFile(join(dir, resolution.file), 'utf8'))
}

/** A file of the output, as JSON. */
async function json(file: string): Promise<unknown> {
    return JSON.parse(await readFile(join(built().dir, file), 'utf8')) as unknown
}

/** The search of the page, over the files of the output. */
function searchOfOutput(): ReturnType<typeof createSearch> {
    const dir = built().dir
    return createSearch({
        keys: async () => {
            const index = (await json('-/search/titles.json')) as { keys: Record<string, boolean> }
            return index.keys
        },
        part: async (key) => {
            const { parts } = (await json('-/search/titles.json')) as {
                parts: Record<string, string>
            }
            const hash = parts[key]
            return hash === undefined
                ? undefined
                : ((await json(`-/search/titles/${partFileName(key, hash)}.json`)) as PartRow[])
        },
        fullText: pagefindEngine(pathToFileURL(join(dir, '-', 'search', 'pagefind')).href + '/')
    })
}

/** The answer of the server to a request line sent as it is, with no URL parser between. */
async function rawGet(base: string, path: string): Promise<string> {
    const { hostname, port } = new URL(base)
    return new Promise((resolveAnswer, reject) => {
        let answer = ''
        const socket = connect({ host: hostname, port: Number(port) }, () => {
            socket.write(`GET ${path} HTTP/1.1\r\nHost: ${hostname}\r\nConnection: close\r\n\r\n`)
        })
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => {
            answer += chunk
        })
        socket.on('end', () => {
            resolveAnswer(answer)
        })
        socket.on('error', reject)
    })
}

/** The copy of the fixture vault of these tests. */
let vault = ''

/** The words of the notes that stay in the vault and of no published note. */
async function wordsOfNotesInTheVault(): Promise<string[]> {
    const publishedWords = new Set<string>()
    for (const path of published) {
        for (const word of foldedWords(await readFile(join(vault, path), 'utf8'))) {
            publishedWords.add(word)
        }
    }
    const words = new Set<string>()
    for (const path of [NOT_SELECTED, ...GUARDED]) {
        for (const word of foldedWords(await readFile(join(FIXTURE_VAULT, path), 'utf8'))) {
            if (!publishedWords.has(word) && /^\p{L}{4,}$/u.test(word)) words.add(word)
        }
    }
    return [...words]
}

/** Invented notes of the random note: one word under its floor, and at it. */
const TOO_SHORT = '10 Garden/Plinth short.md'
const LONG_ENOUGH = '10 Garden/Plinth long.md'
/** Notes that say noindex, each for another reason, which get a long text. */
const LONG_AND_HIDDEN = [NOINDEX, ...NOT_VERIFIED.slice(0, 1), ...IN_NOINDEX_FOLDER.slice(1)]

beforeAll(async () => {
    stores = await makeTestStores()
    vault = await copyFixtureVault(stores)
    const contentStore = await makeContentStoreCopy(stores)
    // The random note (R219): a note one word under its floor and one at it, and a long text in the
    // notes that it must never open.
    const words = (count: number): string => `${Array(count).fill('plinth').join(' ')}.\n`
    await writeFile(join(vault, TOO_SHORT), words(49))
    await writeFile(join(vault, LONG_ENOUGH), words(50))
    for (const path of LONG_AND_HIDDEN) {
        await appendFile(join(vault, path), `\n${words(60)}`)
    }
    // The main site of the test answers for no post: the check of the
    // originals opens no connection, and its result is the same on each machine.
    const posts = join(stores.root, 'main-site.json')
    await writeFile(posts, JSON.stringify({ answers: {} }))
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage,
        mainSite: fileMainSite(posts)
    })
    const queue = await status(device)
    const include = queue.new.filter((path) => path !== NOT_SELECTED)
    for (const path of include) published.add(path)
    const planned = await plan(device, { include })
    const run = await publish(device, planned.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    notVerified = run.originalsNotVerified.map((entry) => entry.path)
    // The author adds the noindex folders by hand (R103): the build reads them.
    const configuration = JSON.parse(
        await readFile(join(contentStore, 'configuration.json'), 'utf8')
    ) as Record<string, unknown>
    await writeFile(
        join(contentStore, 'configuration.json'),
        JSON.stringify({
            ...configuration,
            noindexFolders: [NOINDEX_FOLDER, UNUSED_FOLDER, OTHER_CASE_FOLDER]
        })
    )
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'search-spec-'))
    const child = startSiteBuild(outDir, {
        env: { CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'pipe'
    })
    buildErrors = await new Response(child.stderr).text()
    process.stderr.write(buildErrors)
    exitCode = await child.exited
    if (exitCode !== 0) return
    map = JSON.parse(await readFile(join(outDir, '-', 'resolver-map.json'), 'utf8')) as ResolverMap
    // R179: the author ticks the note types of other people, and nothing else
    // changes in the content store: a new build reads the new list. R182: he
    // ticks the recipes as all rights reserved, and the films too, which the
    // first list also names: the content of other people wins.
    const types = (await Bun.file(FIXTURE_NOTE_TYPES).json()) as { noteTypes: { name: string }[] }
    const first = JSON.parse(
        await readFile(join(contentStore, 'configuration.json'), 'utf8')
    ) as Record<string, unknown>
    await writeFile(
        join(contentStore, 'configuration.json'),
        JSON.stringify({
            ...first,
            thirdPartyNoteTypes: types.noteTypes
                .map((type) => type.name)
                .filter((name) => name !== 'recipes'),
            allRightsReservedNoteTypes: ['recipes', 'movies']
        })
    )
    // R212 (issue 297): the author also chooses the "start here" notes; one of
    // them is under a guard, so it is not published.
    await writeFile(
        join(contentStore, 'home.json'),
        JSON.stringify({
            startHere: [
                '40 Writing/Reading list.md',
                '90 Locked Shed/Key.md',
                '10 Garden/Compost basics.md'
            ]
        })
    )
    classedDir = await mkdtemp(join(cache, 'search-spec-classed-'))
    const second = startSiteBuild(classedDir, {
        env: { CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'ignore'
    })
    classedExit = await second.exited
    if (classedExit === 0) {
        classedMap = JSON.parse(
            await readFile(join(classedDir, '-', 'resolver-map.json'), 'utf8')
        ) as ResolverMap
    }
}, 600_000)

afterAll(async () => {
    // Remove only the folders that this test made.
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    if (classedDir !== undefined) {
        await rm(classedDir, { recursive: true, force: true })
    }
    await stores?.remove()
})

describe('build of the fixture vault with the search', () => {
    test('completes, and the vault holds notes that are not published', () => {
        expect(exitCode).toBe(0)
        expect(published.has(NOT_SELECTED)).toBe(false)
        for (const path of GUARDED) expect(published.has(path)).toBe(false)
    })
})

// R179, issue 273: "live at the next deploy". A deploy builds the site from the
// content store as it is then, with no skip when no note changed: a build after
// a change of configuration.json alone reads the new list.
describe('a build after a change of configuration.json alone (R179)', () => {
    test('picks up the lists of the content classes: only the class of the pages changes', () => {
        expect(classedExit).toBe(0)
        const before = map?.pages ?? {}
        const after = classedMap?.pages ?? {}
        expect(Object.values(before).some((file) => file.startsWith('./'))).toBe(false)
        const marked = Object.entries(after).filter(([, file]) => file.startsWith('./'))
        expect(marked.length).toBeGreaterThan(0)
        // Every page keeps its file: the mark is the only change.
        expect(Object.keys(after)).toEqual(Object.keys(before))
        for (const [path, file] of Object.entries(after)) {
            expect(pageFileOf(file), path).toBe(before[path] ?? '')
        }
        const entries = Object.values(classedMap?.files ?? {}).filter(
            (file) => file.contentClass !== undefined
        )
        expect(entries).toHaveLength(marked.length)
        expect(
            Object.values(map?.files ?? {}).some((file) => file.contentClass !== undefined)
        ).toBe(false)
        // R182: the recipes are all rights reserved; the films stay third-party.
        const classOf = (vaultPath: string): string | undefined => {
            const resolution = resolve(canonicalPath(vaultPath), classedMap ?? { pages: {} })
            return resolution.kind === 'page' ? (resolution.contentClass ?? 'own') : undefined
        }
        expect(classOf(SOURDOUGH)).toBe('all-rights-reserved')
        expect(classOf(FILM)).toBe('third-party')
        expect(classOf(BARREL)).toBe('third-party')
    })
})

// Issue 274 (AGENT-02, LIC-05): the header block of the Markdown form and the
// license line, in each class. The first build has no list: every note is own
// text; the second lists every note type but the recipes as third-party, and
// the recipes as all rights reserved (R182).
describe('the header block and the license line (issue 274)', () => {
    const LICENSE_URL = 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
    const BARREL_URL = 'https://notes.dsebastien.net/10+Garden/Rain+barrel'

    function dirOf(classed: boolean): { dir: string; map: ResolverMap } {
        if (!classed) return built()
        if (classedDir === undefined || classedMap === undefined) {
            throw new Error('the second site was not built')
        }
        return { dir: classedDir, map: classedMap }
    }

    async function markdownForm(vaultPath: string, classed: boolean): Promise<string> {
        const { dir, map: resolver } = dirOf(classed)
        const resolution = resolve(markdownPath(vaultPath), resolver)
        if (resolution.kind !== 'file') throw new Error(`no Markdown form of ${vaultPath}`)
        return await readFile(join(dir, resolution.file), 'utf8')
    }

    async function page(path: string, classed: boolean): Promise<Root> {
        const { dir, map: resolver } = dirOf(classed)
        const resolution = resolve(path, resolver)
        if (resolution.kind !== 'page') throw new Error(`"${path}" is no page`)
        return fromHtml(await readFile(join(dir, pageFileOf(resolution.file)), 'utf8'))
    }

    const licenseLine = (root: Root): string =>
        toText(select('footer [data-license-line]', root) ?? root, { whitespace: 'normal' })

    test('the Markdown form of a note of own text starts with its block', async () => {
        expect(
            (await markdownForm(BARREL, false)).startsWith(
                [
                    '---',
                    'note:',
                    '  title: "Rain barrel"',
                    `  url: "${BARREL_URL}"`,
                    '  author: "Sébastien Dubois"',
                    '  type: "permanent-notes"',
                    '  license: "CC-BY-NC-SA-4.0"',
                    `  license_url: "${LICENSE_URL}"`,
                    '  content_class: "own"',
                    'tags:',
                    '  - type/note',
                    ''
                ].join('\n')
            )
        ).toBe(true)
    })

    test('the Markdown form of a third-party note starts with its block', async () => {
        expect(
            (await markdownForm(BARREL, true)).startsWith(
                [
                    '---',
                    'note:',
                    '  title: "Rain barrel"',
                    `  url: "${BARREL_URL}"`,
                    '  author: "Sébastien Dubois"',
                    '  type: "permanent-notes"',
                    '  license: "none"',
                    '  content_class: "third-party"',
                    'tags:',
                    '  - type/note',
                    ''
                ].join('\n')
            )
        ).toBe(true)
    })

    // R182: the first bytes of a note of the third class.
    test('the Markdown form of an all-rights-reserved note starts with its block', async () => {
        expect(
            (await markdownForm(SOURDOUGH, true)).startsWith(
                [
                    '---',
                    'note:',
                    '  title: "Sourdough v2.1 notes"',
                    '  url: "https://notes.dsebastien.net/20+Library/20.02+Recipes/Sourdough+v2.1+notes"',
                    '  author: "Sébastien Dubois"',
                    '  type: "recipes"',
                    '  license: "all-rights-reserved"',
                    '  content_class: "all-rights-reserved"',
                    'tags:',
                    '  - type/recipe',
                    ''
                ].join('\n')
            )
        ).toBe(true)
    })

    test('the Content-Signal header of an all-rights-reserved note forbids training on both forms (R182)', async () => {
        const { dir } = dirOf(true)
        const server = await startServer({ dist: dir, port: 0 })
        try {
            for (const path of [canonicalPath(SOURDOUGH), markdownPath(SOURDOUGH)]) {
                const response = await fetch(`${server.url}${path}`)
                expect(response.status, path).toBe(200)
                expect(response.headers.get('content-signal'), path).toBe(
                    'search=yes, ai-input=yes, ai-train=no'
                )
            }
        } finally {
            await server.stop()
        }
    })

    test('the download form serves the same bytes as the Markdown form', async () => {
        const { dir } = built()
        const server = await startServer({ dist: dir, port: 0 })
        try {
            const plain = await fetch(`${server.url}${markdownPath(BARREL)}`)
            const download = await fetch(
                `${server.url}${markdownDownloadPath(BARREL, 'Rain barrel')}`
            )
            expect(download.headers.get('content-disposition')).toContain('attachment')
            const bytes = await download.text()
            expect(bytes).toBe(await plain.text())
            expect(bytes).toBe(await markdownForm(BARREL, false))
        } finally {
            await server.stop()
        }
    })

    test('a note page of own text links to its license, in the footer and in the head', async () => {
        const root = await page(canonicalPath(BARREL), false)
        expect(licenseLine(root)).toMatch(
            /^© \d{4} Sébastien Dubois\. Text under CC BY-NC-SA 4\.0\.$/u
        )
        expect(select('footer [data-license-line] a', root)?.properties['href']).toBe(LICENSE_URL)
        expect(
            selectAll('link[rel="license"]', root).map((link) => link.properties['href'])
        ).toEqual([LICENSE_URL])
    })

    // The decision of the author of 2026-12-18: no copyright of the author on it.
    test('a third-party note page says that it has no license from the author, with no copyright', async () => {
        const root = await page(canonicalPath(BARREL), true)
        expect(licenseLine(root)).toBe(
            'This note is about the work of other people: no license from the author.'
        )
        expect(select('footer [data-license-line] a', root)).toBeUndefined()
        expect(select('link[rel="license"]', root)).toBeUndefined()
    })

    test('an all-rights-reserved note page keeps the copyright and says all rights reserved (R182)', async () => {
        const root = await page(canonicalPath(SOURDOUGH), true)
        expect(licenseLine(root)).toMatch(/^© \d{4} Sébastien Dubois\. All rights reserved\.$/u)
        expect(select('footer [data-license-line] a', root)).toBeUndefined()
        expect(select('link[rel="license"]', root)).toBeUndefined()
    })

    test('a page that is no note keeps the line of the site', async () => {
        for (const classed of [false, true]) {
            const root = await page('/-/search', classed)
            expect(licenseLine(root)).toMatch(
                /^© \d{4} Sébastien Dubois\. Text under CC BY-NC-SA 4\.0, unless a note says otherwise\.$/u
            )
            expect(select('link[rel="license"]', root)).toBeUndefined()
        }
    })
})

describe('the search page (SRCH-01)', () => {
    test('is under the reserved prefix, with its title, and search engines do not index it', async () => {
        const page = await served('/-/search')
        expect(toText(select('title', page) ?? page)).toBe('Search · Sébastien’s Notes')
        expect(select('meta[name="robots"]', page)?.properties['content']).toBe('noindex, follow')
        expect(select('h1', page)).toBeDefined()
    })

    test('has a search field that works with the query of its address', async () => {
        const page = await served('/-/search')
        const form = select('form[role="search"]', page)
        expect(form?.properties['action']).toBe('/-/search')
        const field = select('input[type="search"][name="q"]', form ?? page)
        expect(field).toBeDefined()
        // The field has a label.
        const id = field?.properties['id'] ?? ''
        expect(select(`label[for="${id}"]`, page)).toBeDefined()
        // The counts show in a line that is no live region, and a hidden polite
        // live region says them, so a reader hears each count one time.
        expect(select('[data-search-status]', page)?.properties['ariaLive']).toBeUndefined()
        const announcer = select('[data-search-announce][aria-live="polite"]', page)
        expect(announcer?.properties['className']).toContain('sr-only')
    })

    test('loads its own script and the loaders of the palette and of the folders only, within the script budget of a page', async () => {
        const { dir } = built()
        const page = await served('/-/search')
        // The shared script of the pages (issue 232) has a budget of its own (R141).
        const scripts = selectAll('script[src]:not([data-parts])', page).map((script) =>
            String(script.properties['src'])
        )
        const shared = selectAll('script[data-parts]', page).map((script) =>
            String(script.properties['src'])
        )
        expect(shared).toHaveLength(1)
        expect(brotliSize(await readFile(join(dir, shared[0] ?? '-')))).toBeLessThanOrEqual(
            PAGE_BUDGET.sharedScriptBrotli
        )
        expect(scripts).toHaveLength(3)
        expect(scripts.filter((src) => src.includes('PaletteLoader'))).toHaveLength(1)
        // The loader of the folder drawer (issue 211) is the third: its code loads at its first opening.
        expect(scripts.filter((src) => src.includes('FoldersLoader'))).toHaveLength(1)
        let bytes = 0
        for (const src of scripts) {
            bytes += brotliSize(await readFile(join(dir, src)))
        }
        expect(bytes).toBeLessThanOrEqual(PAGE_BUDGET.scriptBrotli)
    })
})

describe('the ways to the search page', () => {
    test('the header of every page links to it', async () => {
        for (const path of ['/', canonicalPath(BARREL), '/-/search', '/no/such/page']) {
            const page = await served(path)
            expect(select('header a[href="/-/search"]', page), path).toBeDefined()
        }
    })

    test('the link of the header does not move when the Appearance button shows (CLS, R57)', async () => {
        // The Appearance button is hidden until its script runs at the end of the page:
        // nothing may stand after it in the row that it widens.
        const page = await served(canonicalPath(BARREL))
        const link = select('header [data-search-link]', page)
        const row = selectAll('header div', page).find((element) =>
            element.children.some((child) => child === link)
        )
        const items = (row?.children ?? []).filter((child) => child.type === 'element')
        // The Appearance button (issue 138, R219) comes first. On a note
        // page the toggle of the reader mode of a phone comes before it: the
        // style sheet gives it its place before the first paint, from the mode
        // that the head sets, and it is only invisible until its script runs (issue 4).
        // The folders button (issue 205) and the graph button (issue 52) are
        // plain links that always show, after them: the row grows to the
        // left, so they move no more than the link.
        expect(items.map((item) => item.tagName)).toEqual(['button', 'div', 'a', 'a', 'a'])
        expect(items.at(-3)?.properties['dataFoldersLink']).toBeDefined()
        expect(items.at(-3)?.properties['hidden']).toBeUndefined()
        expect(items.at(-2)?.properties['dataGraphLink']).toBeDefined()
        expect(items.at(-2)?.properties['hidden']).toBeUndefined()
        expect(items.at(-1)).toBe(link)
        const toggle = select('header [data-reader-toggle="header"]', page)
        expect(toggle?.properties['hidden']).toBeUndefined()
        expect(toggle?.properties['className']).toContain('invisible')
        // The button keeps its place from the first paint, invisible until its script runs (R57).
        const appearance = select('header [data-appearance]', page)
        expect(appearance?.properties['hidden']).toBeUndefined()
        expect(appearance?.properties['className']).toContain('invisible')
    })

    // R219: the words follow the site name, as plain links, from the small breakpoint.
    test('the header links to the maps of content and to the page about the author', async () => {
        for (const path of ['/', canonicalPath(BARREL), '/no/such/page']) {
            const words = select('header nav[aria-label="Site"]', await served(path))
            const links = selectAll('a', words ?? fromHtml('')).map((link) => [
                toText(link),
                link.properties['href'],
                link.properties['ariaCurrent']
            ])
            expect(links, path).toEqual([
                ['Maps', '/-/types/maps-of-content', undefined],
                ['About', 'https://www.dsebastien.net/about/', undefined]
            ])
        }
        const hub = await served('/-/types/maps-of-content')
        expect(select('header nav[aria-label="Site"] a', hub)?.properties['ariaCurrent']).toBe(
            'page'
        )
    })

    // Issue 138 and R219: one Appearance button holds the theme and the mode, at every width.
    test('the header has one Appearance button with a panel of the theme and the mode', async () => {
        const page = await served(canonicalPath(BARREL))
        const classes = (selector: string): string[] => {
            const value = select(selector, page)?.properties['className']
            return Array.isArray(value) ? value.map(String) : []
        }
        expect(classes('header [data-appearance]')).not.toContain('sm:hidden')
        expect(select('header select, header [data-mode-switch]', page)).toBeUndefined()

        const button = select('header [data-appearance-button]', page)
        expect(button?.tagName).toBe('button')
        expect(button?.properties['type']).toBe('button')
        expect(button?.properties['ariaLabel']).toBe('Appearance')
        expect(button?.properties['ariaExpanded']).toBe('false')
        expect(classes('header [data-appearance-button]')).toContain('h-11')
        expect(classes('header [data-appearance-button]')).toContain('w-11')
        expect(select('header [data-appearance-button] svg', page)).toBeDefined()

        const panel = select('header [data-appearance-panel]', page)
        expect(panel?.properties['hidden']).toBe(true)
        expect(button?.properties['ariaControls']).toEqual([String(panel?.properties['id'])])
        const group = (legend: string): string[][] => {
            const fieldset = selectAll('header [data-appearance-panel] fieldset', page).find(
                (element) =>
                    select('legend', element)?.children.some(
                        (child) => child.type === 'text' && child.value === legend
                    )
            )
            return selectAll('input', fieldset ?? page).map((input) => [
                String(input.properties['type']),
                String(input.properties['name']),
                String(input.properties['value'])
            ])
        }
        expect(group('Theme')).toEqual([
            ['radio', 'appearance-design', 'aurora'],
            ['radio', 'appearance-design', 'signal']
        ])
        expect(group('Mode')).toEqual([
            ['radio', 'appearance-mode', 'dark'],
            ['radio', 'appearance-mode', 'light']
        ])
        expect(selectAll('header [data-design-choice]', page)).toHaveLength(2)
        expect(selectAll('header [data-mode-choice]', page)).toHaveLength(2)
    })

    test('the style sheet keeps the space of the scroll bar from the first paint (CLS, R57)', async () => {
        const page = await served(canonicalPath(BARREL))
        const sheet = String(select('link[rel="stylesheet"]', page)?.properties['href'])
        const css = await readFile(join(built().dir, sheet), 'utf8')
        expect(css).toMatch(/html\{[^}]*scrollbar-gutter:stable/u)
    })

    test('the home page and the "not found" page have a search form that opens it', async () => {
        for (const path of ['/', '/no/such/page']) {
            const form = select('main form[role="search"]', await served(path))
            expect(form?.properties['action'], path).toBe('/-/search')
            expect(form?.properties['method'], path).toBe('get')
            expect(select('input[name="q"]', form ?? fromHtml('')), path).toBeDefined()
        }
    })

    test('only the form of the home page opens the palette, and it stays a plain form (R101)', async () => {
        const home = select('main form[role="search"]', await served('/'))
        expect(home?.properties['dataPaletteForm']).toBe('')
        // With no script: a GET of the search page with `q`, a label, a submit button.
        expect(home?.properties['action']).toBe('/-/search')
        expect(home?.properties['method']).toBe('get')
        const field = select('input[type="search"][name="q"]', home ?? fromHtml(''))
        expect(
            select(`label[for="${String(field?.properties['id'])}"]`, home ?? fromHtml(''))
        ).toBeDefined()
        expect(select('button[type="submit"]', home ?? fromHtml(''))).toBeDefined()
        const notFound = select('main form[role="search"]', await served('/no/such/page'))
        expect(notFound?.properties['dataPaletteForm']).toBeUndefined()
    })

    test('the "not found" page fills its field with the words of the missing address', async () => {
        const page = await served('/no/such/page')
        expect(select('#not-found-search', page)?.properties['value']).toBeUndefined()
        // The raw text of the script: a text of the page folds its line ends.
        const scripts = selectAll('main script:not([src])', page).map((script) =>
            script.children.map((child) => (child.type === 'text' ? child.value : '')).join('')
        )
        expect(scripts).toHaveLength(1)
        // The script of the page, run alone with a field and an address.
        const field = { value: '' }
        const run = (document: unknown, location: unknown): void => {
            runInNewContext(scripts[0] ?? '', { document, location })
        }
        run(
            { getElementById: (id: string) => (id === 'not-found-search' ? field : null) },
            { pathname: '/10+Garden/Compost+basics.md' }
        )
        expect(field.value).toBe('Compost basics')
        // A query of the reader stays.
        field.value = 'tomato'
        run({ getElementById: () => field }, { pathname: '/x' })
        expect(field.value).toBe('tomato')
    })

    test('a note page loads nothing of the search (R57)', async () => {
        const { dir } = built()
        const page = await served(canonicalPath(BARREL))
        const loads = [
            ...selectAll('script[src]', page).map((element) => element.properties['src']),
            ...selectAll('link[href]', page).map((element) => element.properties['href'])
        ].map(String)
        expect(loads.filter((url) => url.includes('search') || url.includes('pagefind'))).toEqual(
            []
        )
        // Nor does any script of the page name the search, inline or in a file of a shared name.
        const texts = selectAll('script:not([src])', page).map((script) => toText(script))
        for (const src of selectAll('script[src]', page).map((script) =>
            String(script.properties['src'])
        )) {
            texts.push(await readFile(join(dir, src), 'utf8'))
        }
        for (const text of texts) {
            expect(text).not.toContain('pagefind')
            expect(text).not.toContain('data-search')
            // The files of the random note (R219) are no part of the search: one loads at a click.
            expect(text.replaceAll('/-/search/random/', '')).not.toContain('/-/search')
        }
    })
})

/** The files that a module file imports with a static import: they load with it. */
function staticImports(code: string): string[] {
    return [...code.matchAll(/\b(?:from|import)\s*"\.\/([^"]+\.js)"/gu)].map(
        ([, file = '']) => file
    )
}

// The command palette (issue 122, SRCH-05 to SRCH-08, R93): a page holds its
// loader only; the palette, its style and the code of the search load at the
// first opening, within their budget, and the indexes after.
describe('the command palette', () => {
    test('a note page loads its loader alone, with a link to the search page for a reader with no script', async () => {
        const { dir } = built()
        const page = await served(canonicalPath(BARREL))
        const control = select('header a[data-palette]', page)
        expect(control?.properties['href']).toBe('/-/search')
        const loaders = selectAll('script[src]', page)
            .map((script) => String(script.properties['src']))
            .filter((src) => src.includes('PaletteLoader'))
        expect(loaders).toHaveLength(1)
        const loader = await readFile(join(dir, loaders[0] ?? ''), 'utf8')
        // What loads with the loader holds nothing of the palette or of the search.
        for (const file of staticImports(loader)) {
            const code = await readFile(join(dir, '_astro', file), 'utf8')
            expect(code, file).not.toContain('combobox')
            expect(code, file).not.toContain('pagefind')
        }
        expect(loader).not.toContain('combobox')
        // The loader, and the start of the PWA that goes with it (issue 109):
        // the registration of the worker, the catcher of the offer and the
        // import of the motion of the site at `load` (issue 153, R127) only.
        expect(brotliSize(new TextEncoder().encode(loader))).toBeLessThan(1_650)
    })

    test('loads at its first opening, within its budget, and the indexes only after', async () => {
        const { dir } = built()
        const page = await served(canonicalPath(BARREL))
        const src = selectAll('script[src]', page)
            .map((script) => String(script.properties['src']))
            .find((file) => file.includes('PaletteLoader'))
        const loader = await readFile(join(dir, src ?? ''), 'utf8')
        // The files of the dynamic import, as the build lists them for the first opening.
        const listed = /m\.f=\[([^\]]*)\]/u.exec(loader)?.[1] ?? ''
        const withPage = new Set(staticImports(loader).map((file) => `_astro/${file}`))
        const files = [...listed.matchAll(/"([^"]+)"/gu)]
            .map(([, file = '']) => file)
            .filter((file) => !withPage.has(file))
        const palette = files.find((file) => file.includes('palette-bundle')) ?? ''
        // The style of the palette is in its module: no page links a style sheet of it.
        expect(files.filter((file) => file.endsWith('.css'))).toEqual([])
        expect(await readFile(join(dir, palette), 'utf8')).toContain('.palette-option')
        expect(selectAll('link[rel="stylesheet"]', page)).toHaveLength(1)
        // The measure: the files with the hash of each chunk name set to a
        // text fixed per name that looks like a hash (`withFixedHashes`), so
        // that it does not move with the hashes of a build and stays within a
        // few bytes of the real transfer (R93).
        const chunks = new Set(await readdir(join(dir, '_astro')))
        let bytes = 0
        let replaced = 0
        for (const file of files) {
            expect(file, file).not.toContain('pagefind')
            expect(file, file).not.toContain('titles')
            const stable = withFixedHashes(await readFile(join(dir, file), 'utf8'), chunks)
            replaced += stable.replaced.length
            bytes += brotliSize(new TextEncoder().encode(stable.text))
        }
        expect(replaced).toBeGreaterThan(0)
        expect(bytes).toBeGreaterThan(2_000)
        process.stdout.write(`palette: ${String(bytes)} bytes at its first opening with Brotli\n`)
        expect(bytes).toBeLessThanOrEqual(FIRST_PALETTE_BROTLI)
    })

    test('measures the first opening the same with any hashes of the chunk names', () => {
        const one = 'import{a}from"./type-labels.Nl3Csvy2.js";import("./part.AbCd-_12.js")'
        const two = 'import{a}from"./type-labels.Zz9y8X7w.js";import("./part.q-_QQq11.js")'
        const chunks = (text: string): Set<string> =>
            new Set([...text.matchAll(/"\.\/([^"]+)"/gu)].map(([, name = '']) => name))
        const first = withFixedHashes(one, chunks(one))
        expect(first.text).toBe(withFixedHashes(two, chunks(two)).text)
        expect(first.replaced).toEqual(['type-labels.Nl3Csvy2.js', 'part.AbCd-_12.js'])
        // Each name has its own text, of the same length and in the alphabet of
        // a hash, so that it compresses as a real hash does.
        const fixed = [...first.text.matchAll(/\.\/([\w-]+)\.([\w-]+)\.js/gu)]
        expect(fixed.map(([, name = '']) => name)).toEqual(['type-labels', 'part'])
        const [labels = '', part = ''] = fixed.map(([, , hash = '']) => hash)
        expect(labels).toMatch(/^[\w-]{8}$/u)
        expect(part).toMatch(/^[\w-]{8}$/u)
        expect(labels).not.toBe(part)
        expect(labels).not.toBe('Nl3Csvy2')
        // A text that only looks like a chunk name, and is no file of the build, stays.
        const other = 'const name="config.settings.js";const word="abc.defghijk.css"'
        expect(withFixedHashes(other, new Set()).text).toBe(other)
        expect(withFixedHashes(one, new Set()).replaced).toEqual([])
    })

    test('the server error page has no loader: it runs no script (NAV-20)', async () => {
        const html = await readFile(join(built().dir, '500.html'), 'utf8')
        expect(html).not.toContain('<script')
        expect(html).toContain('href="/-/search"')
    })
})

// R219: a note of 50 words or more that is not noindex, whatever the reason.
describe('the files of the random note (SRCH-05)', () => {
    const all = async (): Promise<string[]> => {
        const files: string[][] = []
        for (let file = 0; file < RANDOM_FILES; file += 1) {
            files.push((await json(`-/search/random/${String(file)}.json`)) as string[])
        }
        return files.flat()
    }

    test('hold the notes of 50 words or more, and no shorter one', async () => {
        const listed = new Set(await all())
        expect(listed).toContain(canonicalPath(LONG_ENOUGH))
        expect(listed).toContain(canonicalPath('40 Writing/Reading list.md'))
        expect(listed).not.toContain(canonicalPath(TOO_SHORT))
        expect(listed).not.toContain(canonicalPath('10 Garden/Seed swap day.md'))
        const notes = new Set([...published].map(canonicalPath))
        expect([...listed].filter((path) => !notes.has(path))).toEqual([])
    })

    // A note with publish_noindex (R85), a note on the main site without a verified original
    // (IDX-13, R90) and a note of a noindex folder (R103).
    test('hold no note that search engines must not index, for any reason', async () => {
        expect([...notVerified].sort()).toEqual(NOT_VERIFIED)
        const listed = await all()
        for (const path of [NOINDEX, ...NOT_VERIFIED, ...IN_NOINDEX_FOLDER]) {
            expect(listed, path).not.toContain(canonicalPath(path))
        }
    })
})

describe('the title index (SRCH-02)', () => {
    // The random note reads files of its own (R219), so the first search carries nothing of it.
    test('holds no list of the notes that search engines must not index', async () => {
        expect(Object.keys((await json('-/search/titles.json')) as object)).not.toContain('noindex')
        expect(await readdir(join(outDir ?? '', '-', 'search'))).not.toContain('noindex.json')
    })

    test('answers with the display title, the type and an alias', async () => {
        const search = searchOfOutput()
        expect(await search.titles('lantern keep')).toEqual([
            { text: 'The Lantern Keeper (2019)', path: canonicalPath(FILM), type: 'Movie' }
        ])
        expect(await search.titles('water butt')).toEqual([
            {
                text: 'Water butt',
                path: canonicalPath(BARREL),
                type: 'Permanent note',
                aliasOf: 'Rain barrel'
            }
        ])
    })

    test('holds published notes only', async () => {
        const { dir, map: resolver } = built()
        const parts = await readdir(join(dir, '-', 'search', 'titles'))
        expect(parts.length).toBeGreaterThan(10)
        const paths = new Set<string>()
        const texts = new Set<string>()
        for (const part of parts) {
            for (const row of (await json(`-/search/titles/${part}`)) as PartRow[]) {
                // The description of a note (issue 300) is a row of its own.
                paths.add(isTitleRow(row) ? row[1] : row[0])
                texts.add(isTitleRow(row) ? row[0] : row[1])
            }
        }
        expect([...paths].sort()).toEqual([...published].map(canonicalPath).sort())
        for (const path of paths) expect(resolver.pages[path], path).toBeDefined()
        for (const text of ['Winter plan', 'Neighbour dispute', 'Shed inventory']) {
            expect(
                [...texts].some((one) => one.includes(text)),
                text
            ).toBe(false)
        }
    })

    // Issue 100, point 8: the keys file names each part by a hash, so an open
    // page of an older build never reads a part of a newer one.
    test('names each part by its key and a hash, as the keys file says, and no other file', async () => {
        const { dir } = built()
        const index = (await json('-/search/titles.json')) as {
            v: number
            keys: Record<string, boolean>
            parts: Record<string, string>
        }
        expect(index.v).toBe(2)
        expect(Object.keys(index.parts).sort()).toEqual(Object.keys(index.keys).sort())
        const named = Object.entries(index.parts).map(
            ([key, hash]) => `${partFileName(key, hash)}.json`
        )
        expect((await readdir(join(dir, '-', 'search', 'titles'))).sort()).toEqual(named.sort())
        for (const name of named) expect(name).toMatch(/^[0-9a-f]+\.[0-9a-f]{8}\.json$/u)
    })

    test('reads its parts over the plain server with the code of the page', async () => {
        const { dir } = built()
        const server = await startServer({ dist: dir, port: 0 })
        try {
            const search = createSearch(
                siteSources(`${server.url}${TITLES_FOLDER}`, `${server.url}${FULL_TEXT_BASE}`)
            )
            expect((await search.titles('water butt')).map((match) => match.aliasOf)).toEqual([
                'Rain barrel'
            ])
        } finally {
            await server.stop()
        }
    })
})

describe('the full-text index (SRCH-01)', () => {
    test('finds a word of the text of a note, with its display title and its type', async () => {
        const results = await searchOfOutput().fullText('gutter')
        const hits = await results.hits(0, 10)
        expect(hits.map((hit) => hit.path)).toContain(canonicalPath(BARREL))
        const barrel = hits.find((hit) => hit.path === canonicalPath(BARREL))
        expect(barrel?.title).toBe('Rain barrel')
        expect(barrel?.type).toBe('Permanent note')
        expect(barrel?.excerpt.some((part) => part.marked && /gutter/iu.test(part.text))).toBe(true)
    })

    test('holds published notes only', async () => {
        const entry = (await json('-/search/pagefind/pagefind-entry.json')) as {
            languages: Record<string, { page_count: number }>
        }
        expect(Object.values(entry.languages).map((language) => language.page_count)).toEqual([
            published.size
        ])
        // The words of the notes that stay in the vault: a result is a
        // published note with a word of the same start, never one of them.
        const words = await wordsOfNotesInTheVault()
        expect(words).toContain('spades')
        const search = searchOfOutput()
        const found = new Set<string>()
        for (const word of [...words, 'the', 'garden', 'water', 'notes']) {
            const results = await search.fullText(word)
            for (const hit of await results.hits(0, results.total)) found.add(hit.path)
        }
        const publishedPaths = new Set([...published].map(canonicalPath))
        expect(found.size).toBeGreaterThan(20)
        expect([...found].filter((path) => !publishedPaths.has(path))).toEqual([])
    })

    test('holds no file of the interface of Pagefind, which the page does not use', async () => {
        const files = await readdir(join(built().dir, '-', 'search', 'pagefind'))
        expect(files).toContain('pagefind.js')
        expect(files).toContain('pagefind-worker.js')
        expect(files.filter((file) => /-ui\.|highlight/u.test(file))).toEqual([])
    })

    test('indexes the title, the values of the properties and the text of a note page only', async () => {
        const dir = join(built().dir, '-', 'search', 'pagefind')
        const pagefind = (await import(join(dir, 'pagefind.js'))) as {
            options(options: { basePath: string; baseUrl: string }): Promise<void>
            search(query: string): Promise<{ results: { data(): Promise<unknown> }[] }>
        }
        await pagefind.options({ basePath: pathToFileURL(dir).href + '/', baseUrl: '/' })
        const { results } = await pagefind.search('gutter')
        const pages = (await Promise.all(results.map((result) => result.data()))) as {
            url: string
            content: string
        }[]
        const barrel = pages.find((page) => page.url === canonicalPath(BARREL))
        const content = barrel?.content ?? ''
        // The page shows the parts that the index leaves out.
        const page = await served(canonicalPath(BARREL))
        expect(select('[data-backlinks]', page)).toBeDefined()
        expect(select('[data-properties]', page)).toBeDefined()
        expect(content).toStartWith('Rain barrel.')
        expect(content).toContain('A barrel of 200 liters under the gutter of the shed.')
        // A value of a property: the alias.
        expect(content).toContain('Water butt')
        for (const text of [
            '#type/',
            'Notes that link here',
            'On this page',
            'Sébastien',
            'Properties',
            'Aliases',
            'Skip to'
        ]) {
            expect(content, text).not.toContain(text)
        }
    })
})

// Issue 232: the step adds several pages at once. Its index and its first
// failure stay the ones of the pages added one at a time.
describe('the step of the full-text index', () => {
    /** A folder with the resolver map and the indexed pages of the build. */
    async function copyOfPages(): Promise<string> {
        const { dir, map: resolver } = built()
        const copy = await mkdtemp(join(SITE, '.cache', 'search-index-spec-'))
        await mkdir(join(copy, '-'))
        await cp(join(dir, '-', 'resolver-map.json'), join(copy, '-', 'resolver-map.json'))
        for (const [, file] of indexedPagesOf(resolver)) {
            await mkdir(dirname(join(copy, file)), { recursive: true })
            await cp(join(dir, file), join(copy, file))
        }
        return copy
    }

    /** The hash of the bytes of each file of a folder, by its name. */
    async function bytesOf(folder: string): Promise<Map<string, string>> {
        const files = new Map<string, string>()
        for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue
            const file = join(entry.parentPath, entry.name)
            files.set(
                file.slice(folder.length + 1).replaceAll('\\', '/'),
                createHash('sha256')
                    .update(await readFile(file))
                    .digest('hex')
            )
        }
        return files
    }

    test('writes the index of the pages added one at a time, byte for byte', async () => {
        const copy = await copyOfPages()
        try {
            const pages = indexedPagesOf(built().map)
            expect(pages.length).toBeGreaterThan(8)
            expect(await writeFullTextIndex(copy)).toBe(pages.length)
            const one = join(copy, 'one-at-a-time')
            const { index } = await pagefind.createIndex({ forceLanguage: 'en' })
            try {
                if (index === undefined) throw new Error('Pagefind does not start')
                for (const [path, file] of pages) {
                    await index.addHTMLFile({
                        url: path,
                        content: indexedHtml(await readFile(join(copy, file), 'utf8'))
                    })
                }
                await index.writeFiles({ outputPath: one })
            } finally {
                await pagefind.close()
            }
            const expected = await bytesOf(one)
            for (const file of expected.keys()) {
                if (/^pagefind-(?:ui|component-ui|modular-ui|highlight)\./u.test(file)) {
                    expected.delete(file)
                }
            }
            expect(expected.size).toBeGreaterThan(10)
            expect(await bytesOf(join(copy, '-', 'search', 'pagefind'))).toEqual(expected)
        } finally {
            await rm(copy, { recursive: true, force: true })
        }
    }, 120_000)

    test('stops at the first page in page order that it cannot read', async () => {
        const copy = await copyOfPages()
        try {
            const pages = indexedPagesOf(built().map)
            const [second, fifth] = [pages[1]?.[1] ?? '', pages[4]?.[1] ?? '']
            await rm(join(copy, second))
            await rm(join(copy, fifth))
            const failure = await writeFullTextIndex(copy).then(
                () => 'no failure',
                (error: unknown) => String(error)
            )
            expect(failure).toContain(join(copy, second))
        } finally {
            await rm(copy, { recursive: true, force: true })
        }
    }, 120_000)
})

describe('the files of the search on the plain server', () => {
    test('are served with their types, and nothing else of the folder', async () => {
        const { dir } = built()
        const server = await startServer({ dist: dir, port: 0 })
        try {
            const keys = await fetch(`${server.url}/-/search/titles.json`)
            expect(keys.status).toBe(200)
            expect(keys.headers.get('content-type')).toStartWith('application/json')
            const script = await fetch(`${server.url}/-/search/pagefind/pagefind.js`)
            expect(script.status).toBe(200)
            expect(script.headers.get('content-type')).toStartWith('text/javascript')
            expect((await fetch(`${server.url}/-/search/titles/zz.json`)).status).toBe(404)
            // A folder and a way out of the folder are no files of it. The way
            // out goes as a raw request line: a URL parser would remove the dots.
            expect((await fetch(`${server.url}/-/search/titles`)).status).toBe(404)
            for (const path of [
                '/-/search/../resolver-map.json',
                '/-/search/%2E%2E/resolver-map.json',
                '/-/search/titles/..%2F..%2Fresolver-map.json'
            ]) {
                const answer = await rawGet(server.url, path)
                expect(answer.split('\r\n')[0], path).toBe('HTTP/1.1 404 Not Found')
                expect(answer, path).not.toContain('"pages"')
            }
        } finally {
            await server.stop()
        }
    })
})

// R103: a note under a noindex folder of the configuration is noindex as a
// note with publish_noindex is, and stays on the site.
describe('the noindex folders of the configuration', () => {
    test('a note under one says noindex, and stays on the site', async () => {
        for (const path of IN_NOINDEX_FOLDER) {
            const page = await served(canonicalPath(path))
            expect(select('meta[name="robots"]', page)?.properties['content']).toBe(
                'noindex, follow'
            )
        }
        const other = await served(canonicalPath(BARREL))
        expect(select('meta[name="robots"]', other)).toBeUndefined()
    })

    test('a note under one leaves the sitemaps', async () => {
        const dir = built().dir
        const files = (await readdir(dir)).filter((name) => /^sitemap-.+\.xml$/u.test(name))
        const sitemaps = (
            await Promise.all(files.map((name) => readFile(join(dir, name), 'utf8')))
        ).join(' ')
        expect(sitemaps).toContain(encodeURI(canonicalPath(BARREL)))
        for (const path of IN_NOINDEX_FOLDER) {
            expect(sitemaps).not.toContain(encodeURI(canonicalPath(path)))
        }
    })

    // Issue 10 (R110, R85, IDX-14): the files for agents hold every published note.
    test('a note under one, a noindex note and a note of the main site stay in the files for agents', async () => {
        const dir = built().dir
        const names = [
            'llms.txt',
            ...(await readdir(join(dir, '-', 'llms'), { recursive: true }))
                .filter((name) => name.endsWith('.txt'))
                .map((name) => join('-', 'llms', name))
        ]
        expect(names.length).toBeGreaterThan(2)
        const texts = (
            await Promise.all(names.map((name) => readFile(join(dir, name), 'utf8')))
        ).join('\n')
        expect(texts).toContain(markdownPath(BARREL))
        for (const path of [...IN_NOINDEX_FOLDER, NOINDEX, ...NOT_VERIFIED]) {
            expect(texts, path).toContain(`${markdownPath(path)})`)
        }
        // No post is verified here: no entry names an original.
        expect(texts).not.toContain('original: ')
    })

    test('the build warns about a folder that covers no published note', () => {
        expect(buildErrors).toContain(`"${UNUSED_FOLDER}" of configuration.json`)
        expect(buildErrors).toContain(
            `"${OTHER_CASE_FOLDER}" of configuration.json covers no published note: did you mean "20 Library/20.04 Books"?`
        )
        expect(buildErrors).not.toContain(`"${NOINDEX_FOLDER}" of configuration.json`)
    })
})

// The "start here" block of the home page (NAV-02, R212, issue 297).
describe('the "start here" block of a built home page', () => {
    const homeOf = async (dir: string | undefined): Promise<Root> =>
        fromHtml(await readFile(join(dir ?? '', 'index.html'), 'utf8'))

    test('shows the published notes of the list, in its order, right after the hero', async () => {
        expect(classedExit).toBe(0)
        const home = await homeOf(classedDir)
        expect(
            selectAll('[data-start-here] a', home).map((link) => link.properties['href'])
        ).toEqual(['/40+Writing/Reading+list', '/10+Garden/Compost+basics'])
        const titles = selectAll('main h2[id]', home).map((title) => title.properties['id'])
        expect(titles[titles.indexOf('start-here') + 1]).toBe('recent-added')
    })

    test('is not there without the list, and the hero says who writes', async () => {
        const home = await homeOf(outDir)
        expect(select('[data-start-here]', home)).toBeUndefined()
        expect(select('[data-home-author] a', home)?.properties['href']).toEndWith('/about/')
    })
})
