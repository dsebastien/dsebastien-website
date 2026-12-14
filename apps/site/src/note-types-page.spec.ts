import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Element, Root } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { select, selectAll } from 'hast-util-select'
import { toText } from 'hast-util-to-text'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import {
    canonicalPath,
    markdownPath,
    resolve,
    SITE_ORIGIN,
    type ResolverMap
} from '@dsebastien-website/resolver'
import { fileMainSite, fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../plugin/src/publishing/tool.ts'
import { SITE_NAME } from './site.ts'
import { TYPE_FAMILIES, TYPE_FAMILY_LABELS, type TypeFamily, typeFamilyOf } from './type-labels.ts'
import { startSiteBuild } from './test-build.ts'

// The generated pages on the built site: the note types (issue 49, decision
// R61) and the home page, the recent pages and the 404 page (issue 50, R62).
// The note types: the title of a page with its type word, the display title without the prefix and the
// suffix of the type, the type badge, the descriptions, the type hubs, the
// tag pages, the library and the home page. The tool publishes the fixture
// vault with the answers of an invented Starter Kit, the site is built, and
// the tests read the output. The build itself checks that no two indexable
// pages share a title or a description and that every note is near the home
// page (`site-checks.ts`): a build that completes passed those checks.
const SITE = fileURLToPath(new URL('..', import.meta.url))

const PATIENT = '20 Library/20.04 Books/The Patient Gardener (Book).md'
const SEEDS = '20 Library/20.04 Books/Seeds of Time (Book).md'
const LETTER_1 = '40 Writing/Letters/Garden letter 1 (Newsletter).md'
const LETTER_2 = '40 Writing/Letters/Garden letter 2 (Newsletter).md'
const MULCH = '40 Writing/AI Wiki - Mulch.md'
const WELCOME = 'Welcome.md'
const FILM = '20 Library/20.01 Films/The Lantern Keeper (2019).md'
/** Published for the first time by the second run, after the import. */
const LATE = '10 Garden/Wormery.md'
/** A map of content that no note links to. */
const READING_LIST = '40 Writing/Reading list.md'
/** Imported, then edited and published again by the second run. */
const EDITED = '10 Garden/Seed swap day.md'
/** An article with the URL of its post on the main site, which names itself (issue 55). */
const JOURNAL = '40 Writing/Why I keep a garden journal.md'
const POST = 'https://www.dsebastien.net/why-i-keep-a-garden-journal/'
/** A news post without the URL of its post. */
const NEWS = '40 Writing/Garden news, week 12.md'
/** The note with `publish_noindex: true` (R85). */
const NOINDEX = '10 Garden/Seed swap draft.md'
/** The notes of the first publication whose original is not verified (IDX-13). */
let notVerified: string[] = []

let stores: TestStores | undefined
let outDir: string | undefined
let exitCode = -1
/** What the build wrote: the checks of the built site say there that they ran. */
let buildOutput = ''
let map: ResolverMap | undefined
const notes = new Map<string, Root>()

function textOf(node: Element | Root | undefined | null): string {
    return node === undefined || node === null ? '' : toText(node).replace(/\s+/gu, ' ').trim()
}

function noteOf(vaultPath: string): Root {
    const page = notes.get(vaultPath)
    if (page === undefined) {
        throw new Error(`the build made no page for "${vaultPath}"`)
    }
    return page
}

/** The page that the resolver serves for a path of the site. */
async function served(path: string): Promise<Root> {
    if (map === undefined || outDir === undefined) {
        throw new Error('the site was not built')
    }
    const resolution = resolve(path, map)
    if (resolution.kind !== 'page') {
        throw new Error(`"${path}" is no page: ${resolution.kind}`)
    }
    return fromHtml(await readFile(join(outDir, resolution.file), 'utf8'))
}

function titleOf(page: Root): string {
    return textOf(select('title', page))
}

function metaOf(page: Root, name: string): string | undefined {
    const content = select(`meta[name="${name}"]`, page)?.properties['content']
    return typeof content === 'string' ? content : undefined
}

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const contentStore = await makeContentStoreCopy(stores)
    // The main site of the test: the post of the article names itself.
    const posts = join(stores.root, 'main-site.json')
    await writeFile(
        posts,
        JSON.stringify({
            answers: {
                [POST]: {
                    status: 200,
                    url: POST,
                    body: `<html><head><link rel="canonical" href="${POST}"></head></html>`
                }
            }
        })
    )
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage,
        mainSite: fileMainSite(posts)
    })
    // Two runs (R62): the import holds every note but one; the second run
    // publishes that note for the first time and a real edit of another one.
    const queue = await status(device)
    const planned = await plan(device, { include: queue.new.filter((path) => path !== LATE) })
    const first = await publish(device, planned.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    notVerified = first.originalsNotVerified.map((entry) => entry.path)
    await appendFile(join(vault, EDITED), '\nBring a pencil too.\n')
    const second = await plan(device, { include: [LATE, EDITED] })
    await publish(device, second.id, {
        time: '2031-06-01T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'note-types-spec-'))
    const child = startSiteBuild(outDir, {
        env: { CONTENT_STORE: contentStore },
        stdout: 'pipe',
        stderr: 'inherit'
    })
    buildOutput = await new Response(child.stdout).text()
    exitCode = await child.exited
    if (exitCode !== 0) return
    map = JSON.parse(await readFile(join(outDir, '-', 'resolver-map.json'), 'utf8')) as ResolverMap
    const manifest = join(contentStore, 'manifest')
    for (const name of await readdir(manifest)) {
        const entry = JSON.parse(await readFile(join(manifest, name), 'utf8')) as {
            id: string
            path: string
            state: string
        }
        if (entry.state !== 'published') continue
        const html = await readFile(join(outDir, '-', 'note', `${entry.id}.html`), 'utf8')
        notes.set(entry.path, fromHtml(html))
    }
}, 300_000)

afterAll(async () => {
    // Remove only the folders that this test made.
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    await stores?.remove()
})

describe('build of the fixture vault with note types', () => {
    test('completes, so its checks of titles, descriptions and links passed', () => {
        expect(exitCode).toBe(0)
        expect(buildOutput).toMatch(
            /\d+ pages: titles and descriptions unique, every indexable note within 4 links of the home page/u
        )
        expect(notes.size).toBeGreaterThan(80)
    })
})

// Issue 55 (ADR 0010, IDX-11 to IDX-14, PUB-100): a note of a type that the
// main site also publishes names the post there, once the tool verified it.
describe('the notes that also exist on the main site', () => {
    function canonicalOf(page: Root): unknown {
        return select('link[rel="canonical"]', page)?.properties['href']
    }

    test('name the verified post in their canonical link and their card, and stay indexable', () => {
        const page = noteOf(JOURNAL)
        expect(canonicalOf(page)).toBe(POST)
        expect(select('meta[property="og:url"]', page)?.properties['content']).toBe(POST)
        expect(metaOf(page, 'robots')).toBeUndefined()
    })

    test('are still served under their own path', async () => {
        expect(canonicalOf(await served(canonicalPath(JOURNAL)))).toBe(POST)
    })

    test('without a verified post are noindex, and the publication report lists them', () => {
        expect(metaOf(noteOf(NEWS), 'robots')).toBe('noindex, follow')
        expect(canonicalOf(noteOf(NEWS))).toBe(new URL(canonicalPath(NEWS), SITE_ORIGIN).href)
        expect(notVerified).toContain(NEWS)
        expect(notVerified).not.toContain(JOURNAL)
    })

    test('are in no sitemap', async () => {
        const built = outDir ?? ''
        const sitemaps = (await readdir(built)).filter((file) => file.startsWith('sitemap'))
        expect(sitemaps.length).toBeGreaterThan(1)
        const text = (
            await Promise.all(sitemaps.map((file) => readFile(join(built, file), 'utf8')))
        ).join(' ')
        for (const path of [JOURNAL, NEWS]) {
            expect(text, path).not.toContain(new URL(canonicalPath(path), SITE_ORIGIN).href)
        }
        expect(text).not.toContain(POST)
        expect(text).toContain(new URL(canonicalPath(WELCOME), SITE_ORIGIN).href)
    })
})

describe('the title of every page (IDX-01)', () => {
    test('ends with the site name, also on a page that is not indexed', async () => {
        const built = outDir ?? ''
        const files = (await readdir(built, { recursive: true })).filter((file) =>
            file.endsWith('.html')
        )
        for (const folder of ['-/folder/', '-/choice/', '-/tags/', '-/note/']) {
            expect(
                files.some((file) => file.startsWith(folder)),
                folder
            ).toBe(true)
        }
        expect(files).toContain('404.html')
        const without: string[] = []
        for (const file of files) {
            const title = titleOf(fromHtml(await readFile(join(built, file), 'utf8')))
            if (title !== SITE_NAME && !title.endsWith(` · ${SITE_NAME}`)) {
                without.push(`${file}: ${title}`)
            }
        }
        expect(without).toEqual([])
    })
})

describe('the title of a note page (IDX-01, IDX-03, IDX-07)', () => {
    test('is the display title, the type word and the site name; the H1 is the display title', () => {
        const page = noteOf(PATIENT)
        expect(titleOf(page)).toBe('The Patient Gardener · Book · Sébastien’s Notes')
        expect(textOf(select('h1', page))).toBe('The Patient Gardener')
        expect(selectAll('h1', page)).toHaveLength(1)
    })

    test('takes the first heading over the file name, and drops a prefix of the type', () => {
        expect(textOf(select('h1', noteOf(MULCH)))).toBe('Mulch')
        expect(titleOf(noteOf(MULCH))).toBe('Mulch · AI wiki article · Sébastien’s Notes')
    })

    // R111: a first heading that repeats the file name loses the suffix of the type too.
    test('drops the suffix of the type from the first heading, and the old anchor keeps it', () => {
        const page = noteOf(SEEDS)
        const h1 = select('h1', page)
        expect(textOf(h1)).toBe('Seeds of Time')
        expect(titleOf(page)).toBe('Seeds of Time · Book · Sébastien’s Notes')
        expect(h1?.properties['dataHeading']).toBe('Seeds of Time (Book)')
    })

    // Issue 94: the H1 keeps the display title, only the title of the page changes.
    test('takes the file name without the suffix when two notes share their first heading', () => {
        expect(titleOf(noteOf(LETTER_1))).toBe('Garden letter 1 · Newsletter · Sébastien’s Notes')
        expect(titleOf(noteOf(LETTER_2))).toBe('Garden letter 2 · Newsletter · Sébastien’s Notes')
        expect(textOf(select('h1', noteOf(LETTER_1)))).toBe('The garden letter')
        expect(textOf(select('h1', noteOf(LETTER_2)))).toBe('The garden letter')
        expect(select('meta[property="og:title"]', noteOf(LETTER_1))?.properties['content']).toBe(
            'Garden letter 1 · Newsletter'
        )
        // The full-text search shows the title of the title index: the fallback.
        expect(select('h1', noteOf(LETTER_1))?.properties['dataPagefindMeta']).toBe(
            'title:Garden letter 1'
        )
    })

    test('has no type word for a note with no type', () => {
        expect(titleOf(noteOf(WELCOME))).toBe('Welcome · Sébastien’s Notes')
        expect(select('[data-type-badge]', noteOf(WELCOME))).toBeUndefined()
    })
})

describe('the type badge of a note page', () => {
    test('names the type and leads to its hub, with a name that says where it leads', () => {
        const badge = select('[data-type-badge]', noteOf(FILM))
        expect(textOf(badge)).toBe('Movie')
        expect(badge?.properties['href']).toBe('/-/types/movies')
        expect(badge?.properties['ariaLabel']).toBe('Movie, all notes of this type')
        expect(badge?.properties['className']).toEqual(['badge-link'])
    })

    // Issue 140, R112: the badge takes the color of the family of the type,
    // "others" for a type that no family names; its label stays.
    test('names the family of its type, and "others" for a type that the table does not know', () => {
        expect(select('[data-type-badge] .badge', noteOf(FILM))?.properties['dataTypeFamily']).toBe(
            'screen'
        )
        expect(
            select('[data-type-badge] .badge', noteOf(MULCH))?.properties['dataTypeFamily']
        ).toBe('knowledge')
        const recipe = noteOf('20 Library/20.02 Recipes/Mint.md')
        expect(select('[data-type-badge] .badge', recipe)?.properties['dataTypeFamily']).toBe(
            'others'
        )
        expect(textOf(select('[data-type-badge] .badge', recipe))).toBe('Recipes')
    })

    test('has the color of its family in the lists', async () => {
        const badges = selectAll('[data-listed-note] .badge', await served('/-/recent/added'))
        expect(badges.length).toBeGreaterThan(0)
        for (const badge of badges) {
            const family = badge.properties['dataTypeFamily']
            expect(
                TYPE_FAMILIES.some((name) => name === family),
                textOf(badge)
            ).toBe(true)
        }
        expect(
            badges.find((badge) => textOf(badge) === 'Recipes')?.properties['dataTypeFamily']
        ).toBe('others')
        expect(badges.find((badge) => textOf(badge) === 'Book')?.properties['dataTypeFamily']).toBe(
            'reading'
        )
    })
})

/** The items of the visible breadcrumb of a page: the name and the link of each. */
function trailOf(page: Root): { name: string; path?: string }[] {
    const nav = select('nav[aria-label="Breadcrumb"]', page)
    if (nav === undefined) {
        throw new Error('the page has no breadcrumb')
    }
    return selectAll(':scope > ol > li', nav).map((item) => {
        const link = select('a', item)
        const href = link?.properties['href']
        return {
            name: textOf(link ?? item),
            ...(typeof href === 'string' ? { path: href } : {})
        }
    })
}

/** The `BreadcrumbList` data of a page, or `undefined` when it has none. */
function breadcrumbDataOf(page: Root): unknown {
    return selectAll('script[type="application/ld+json"]', page)
        .map((script) => JSON.parse(textOf(script)) as { '@type'?: string })
        .find((data) => data['@type'] === 'BreadcrumbList')
}

/** The `BreadcrumbList` data that a trail must have, with the canonical URL of the page last. */
function expectedData(trail: readonly { name: string; path?: string }[], last: string): unknown {
    return {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        'itemListElement': trail.map((crumb, index) => ({
            '@type': 'ListItem',
            'position': index + 1,
            'name': crumb.name,
            'item': index === trail.length - 1 ? last : new URL(crumb.path ?? '', SITE_ORIGIN).href
        }))
    }
}

/** The vault folders of the fixture vault, by their names. */
const FOLDER_NAMES = ['10 Garden', 'Herb bed', '20 Library', '20.01 Films', '40 Writing', 'Letters']

// Issue 204 (NAV-08, R16): a breadcrumb on every page, visible and as
// `BreadcrumbList` data with the same items.
describe('the breadcrumb of a note page (NAV-08)', () => {
    test('is Home, the type hub with the title of the hub page, then the note', async () => {
        expect(trailOf(noteOf(FILM))).toEqual([
            { name: 'Home', path: '/' },
            { name: 'Movies', path: '/-/types/movies' },
            { name: 'The Lantern Keeper (2019)' }
        ])
        // A type that the site does not know: the hub page says its name.
        const recipe = trailOf(noteOf('20 Library/20.02 Recipes/Mint.md'))
        expect(recipe[1]).toEqual({
            name: textOf(select('[data-list-title]', await served('/-/types/recipes'))),
            path: '/-/types/recipes'
        })
    })

    test('is Home, then the note, for a note with no type', () => {
        expect(trailOf(noteOf(WELCOME))).toEqual([{ name: 'Home', path: '/' }, { name: 'Welcome' }])
    })

    test('of every note follows its type, ends with its H1 and names no vault folder', () => {
        for (const [path, page] of notes) {
            const badge = select('[data-type-badge]', page)?.properties['href']
            const trail = trailOf(page)
            expect(trail.map((crumb) => crumb.path).slice(0, -1), path).toEqual(
                typeof badge === 'string' ? ['/', badge] : ['/']
            )
            expect(trail.at(-1)?.name, path).toBe(textOf(select('h1', page)))
            for (const name of FOLDER_NAMES) {
                expect(
                    trail.slice(0, -1).map((crumb) => crumb.name),
                    path
                ).not.toContain(name)
            }
        }
        // A folder note is a normal note.
        expect(trailOf(noteOf('10 Garden/Herb bed/Thyme.md')).map((crumb) => crumb.name)).toEqual([
            'Home',
            'Permanent notes',
            'Thyme'
        ])
    })

    test('is a labelled nav in the title band, above the H1, the current page last', () => {
        const page = noteOf(FILM)
        const nav = select('.title-band nav[aria-label="Breadcrumb"]', page)
        expect(nav).toBeDefined()
        expect(select('.title-band .nh-crumbs + h1', page)).toBeDefined()
        const items = selectAll(':scope > ol > li', nav)
        const last = items.at(-1)
        expect(last?.properties['ariaCurrent']).toBe('page')
        expect(select('a', last)).toBeUndefined()
        // The separators are hidden from a screen reader; the last item has none.
        for (const item of items.slice(0, -1)) {
            expect(textOf(select('[aria-hidden="true"]', item))).toBe('/')
        }
        expect(select('[aria-hidden]', last)).toBeUndefined()
    })

    // One quiet line (look A): small muted text, the earlier items keep their
    // width and the current page is cut with an ellipsis; the current page has
    // the normal text color; a link underlines under the pointer.
    test('is one line of small muted text, with the current page cut by an ellipsis', () => {
        const nav = select('nav[aria-label="Breadcrumb"]', noteOf(FILM))
        const classes = (element: Element | undefined): unknown => element?.properties['className']
        const items = selectAll(':scope > ol > li', nav)
        expect(classes(select(':scope > ol', nav))).toEqual([
            'flex',
            'items-center',
            'gap-1.5',
            'text-sm'
        ])
        for (const item of items.slice(0, -1)) {
            expect(classes(item)).toEqual([
                'flex',
                'shrink-0',
                'items-center',
                'gap-1.5',
                'text-muted'
            ])
            // A target of 44 px on a touch screen (R95), wider than its text
            // only by its own area, so the "/" sits at the same distance after
            // every item (issue 236): `crumb-link`.
            expect(classes(select('a', item))).toEqual(['crumb-link'])
        }
        expect(classes(items.at(-1))).toEqual(['min-w-0', 'truncate'])
    })

    test('has the same items as BreadcrumbList data, the note with its own URL last', () => {
        for (const [path, page] of notes) {
            expect(breadcrumbDataOf(page), path).toEqual(
                expectedData(trailOf(page), new URL(canonicalPath(path), SITE_ORIGIN).href)
            )
        }
    })
})

describe('the breadcrumb of a generated page (NAV-08)', () => {
    /** Generated pages with an address of their own, and the H1 that their trail ends with. */
    const PAGES = [
        '/-/other',
        '/-/library',
        '/-/search',
        '/-/folders',
        '/-/types',
        '/-/tags',
        '/-/recent'
    ]
    /** The lists and their parents (issue 236): Home, the parent, then the page. */
    const LISTS = [
        ['/-/types/movies', { name: 'Types', path: '/-/types' }],
        ['/-/tags/compost', { name: 'Tags', path: '/-/tags' }],
        ['/-/tags/topic/water', { name: 'Tags', path: '/-/tags' }],
        ['/-/recent/added', { name: 'Recent', path: '/-/recent' }],
        ['/-/recent/updated/movies', { name: 'Recent', path: '/-/recent' }]
    ] as const

    test('is Home, then the page, with the same items as BreadcrumbList data', async () => {
        for (const path of PAGES) {
            const page = await served(path)
            const trail = trailOf(page)
            expect(trail, path).toEqual([
                { name: 'Home', path: '/' },
                { name: textOf(select('h1', page)) }
            ])
            expect(
                selectAll('nav[aria-label="Breadcrumb"] [aria-current="page"]', page)
            ).toHaveLength(1)
            const canonical = select('link[rel="canonical"]', page)?.properties['href']
            expect(breadcrumbDataOf(page), path).toEqual(expectedData(trail, String(canonical)))
        }
    })

    test('of a type hub, a tag page and a recent list goes through its parent (issue 236)', async () => {
        for (const [path, parent] of LISTS) {
            const page = await served(path)
            const trail = trailOf(page)
            expect(trail, path).toEqual([
                { name: 'Home', path: '/' },
                parent,
                { name: textOf(select('h1', page)) }
            ])
            const canonical = select('link[rel="canonical"]', page)?.properties['href']
            expect(breadcrumbDataOf(page), path).toEqual(expectedData(trail, String(canonical)))
        }
        expect(trailOf(await served('/-/types/movies'))[2]?.name).toBe('Movies')
    })

    test('of a page of the tag index goes through the tag index (issue 236)', async () => {
        const page = await served('/-/tags/letter/t')
        const trail = trailOf(page)
        expect(trail).toEqual([
            { name: 'Home', path: '/' },
            { name: 'Tags', path: '/-/tags' },
            { name: 'T' }
        ])
        expect(textOf(select('h1', page))).toBe('Tags: T')
        expect(breadcrumbDataOf(page)).toEqual(
            expectedData(trail, `${SITE_ORIGIN}/-/tags/letter/t`)
        )
    })

    test('of the graph, the offline page and a folder page ends with the page', async () => {
        const dist = outDir ?? ''
        const graph = fromHtml(await readFile(join(dist, '-', 'graph.html'), 'utf8'))
        expect(trailOf(graph)).toEqual([{ name: 'Home', path: '/' }, { name: 'Graph' }])
        expect(breadcrumbDataOf(graph)).toEqual(
            expectedData(trailOf(graph), `${SITE_ORIGIN}/-/graph`)
        )
        const offline = fromHtml(await readFile(join(dist, '-', 'offline.html'), 'utf8'))
        expect(trailOf(offline)).toEqual([{ name: 'Home', path: '/' }, { name: 'Offline' }])
        const folders = await readdir(join(dist, '-', 'folder'))
        expect(folders.length).toBeGreaterThan(0)
        for (const name of folders) {
            const folder = fromHtml(await readFile(join(dist, '-', 'folder', name), 'utf8'))
            // The name of a vault folder is never breadcrumb text.
            expect(trailOf(folder), name).toEqual([{ name: 'Home', path: '/' }, { name: 'Folder' }])
        }
    })

    test('of the 404 page is Home, then the page, with no data: it has no address of its own', async () => {
        const page = fromHtml(await readFile(join(outDir ?? '', '404.html'), 'utf8'))
        expect(trailOf(page)).toEqual([{ name: 'Home', path: '/' }, { name: 'Not found' }])
        expect(breadcrumbDataOf(page)).toBeUndefined()
    })
})

describe('the description of a note page (IDX-05)', () => {
    test('is the description property', () => {
        expect(metaOf(noteOf(SEEDS), 'description')).toBe(
            'A short history of seed banks, told by the people who keep them.'
        )
    })

    test('is made from the type, the properties and the text without one', () => {
        expect(metaOf(noteOf(PATIENT), 'description')).toBe(
            'Book, rated 4 by Sébastien, read. A slow book about waiting for things to grow, one season at a time.'
        )
    })

    test('is on every note page', () => {
        for (const [path, page] of notes) {
            expect(metaOf(page, 'description')?.length ?? 0, path).toBeGreaterThan(10)
        }
    })
})

describe('the type hubs (NAV-03)', () => {
    test('are indexed with 5 notes or more (IDX-22)', async () => {
        expect(metaOf(await served('/-/types/permanent-notes'), 'robots')).toBeUndefined()
        expect(metaOf(await served('/-/types/movies'), 'robots')).toBe('noindex, follow')
    })

    test('list the notes of a type from A to Z, with its canonical link', async () => {
        const hub = await served('/-/types/movies')
        expect(titleOf(hub)).toBe('Movies · Sébastien’s Notes')
        expect(textOf(select('[data-list-title]', hub))).toBe('Movies')
        expect(textOf(select('[data-list-count]', hub))).toBe('2 notes, from A to Z.')
        expect(selectAll('[data-listed-note]', hub).map((link) => textOf(link))).toEqual([
            'The Lantern Keeper (2019)',
            'The Quiet Orchard (2021)'
        ])
        expect(metaOf(hub, 'description')).toBe('Movies of Sébastien’s Notes: 2 notes from A to Z.')
        expect(select('link[rel="canonical"]', hub)?.properties['href']).toBe(
            'https://notes.dsebastien.net/-/types/movies'
        )
    })

    test('use the display name of the Starter Kit for a type that the site does not know', async () => {
        expect(textOf(select('[data-list-title]', await served('/-/types/recipes')))).toBe(
            'Recipes'
        )
    })

    test('are listed on the home page, with the library', async () => {
        const home = await served('/')
        const hubs = selectAll('[data-type-hubs] a', home).map((link) => link.properties['href'])
        expect(hubs).toContain('/-/types/movies')
        expect(hubs).toContain('/-/types/permanent-notes')
        expect(select('a[href="/-/library"]', home)).toBeDefined()
        expect(metaOf(home, 'description')?.startsWith('Sébastien’s Notes:')).toBe(true)
    })

    // The movies hub of the fixture vault has fewer than 5 notes: no hub of
    // the library is indexed, so the library is not either (IDX-22, issue 98).
    test('of the media types are in the library, not indexed with no indexed hub, with its title as its H1', async () => {
        const library = await served('/-/library')
        expect(
            selectAll('[data-library] a', library).map((link) => link.properties['href'])
        ).toEqual(['/-/types/movies'])
        expect(metaOf(library, 'robots')).toBe('noindex, follow')
        expect(titleOf(library)).toBe('Library · Sébastien’s Notes')
        expect(textOf(select('h1', library))).toBe('Library')
    })
})

describe('the list of the notes with no type', () => {
    test('holds them, and the home page links to it', async () => {
        const other = await served('/-/other')
        // The note with publish_noindex stays in the lists of the site (R85).
        expect(selectAll('[data-listed-note]', other).map((link) => textOf(link))).toEqual([
            'Seed swap draft',
            'Welcome'
        ])
        expect(titleOf(other)).toBe('Other notes · Sébastien’s Notes')
        expect(metaOf(other, 'robots')).toBe('noindex, follow')
        const hubs = selectAll('[data-type-hubs] a', await served('/')).map(
            (link) => link.properties['href']
        )
        expect(hubs).toContain('/-/other')
    })
})

describe('the tag pages (NAV-04)', () => {
    test('list the notes of a tag and of its nested tags', async () => {
        const topic = await served('/-/tags/topic')
        const water = await served('/-/tags/topic/water')
        expect(
            selectAll('[data-listed-note] > span:first-child', water).map((link) => textOf(link))
        ).toEqual(['Drip irrigation', 'Rain barrel'])
        expect(
            selectAll('[data-child-tags] a', topic).map((link) => link.properties['href'])
        ).toEqual(['/-/tags/topic/water'])
        expect(
            selectAll('[data-listed-note] > span:first-child', topic).map((link) => textOf(link))
        ).toEqual(['Drip irrigation', 'Rain barrel'])
    })

    test('list a note whose tag is only in its text', async () => {
        for (const path of ['/-/tags/compost', '/-/tags/garden/soil', '/-/tags/garden']) {
            const titles = selectAll(
                '[data-listed-note] > span:first-child',
                await served(path)
            ).map((link) => textOf(link))
            expect(titles, path).toContain('Tags')
        }
    })

    test('are not indexed for a tag of the system or a tag with fewer than 5 notes', async () => {
        expect(metaOf(await served('/-/tags/type/note'), 'robots')).toBe('noindex, follow')
        // Two notes only.
        expect(metaOf(await served('/-/tags/topic/water'), 'robots')).toBe('noindex, follow')
    })

    test('are the target of the tags of the properties panel', () => {
        const tags = selectAll('[data-property="tags"] a', noteOf(FILM)).map(
            (link) => link.properties['href']
        )
        expect(tags).toContain('/-/tags/type/movie')
    })
})

/** The created or the updated date of the title band of a note page, by the path of the note. */
async function bandDate(path: string, which: 'created' | 'updated'): Promise<string> {
    const times = selectAll('[data-note-title] ~ p time', await served(path))
    const time = times[which === 'created' ? 0 : 1]?.properties['dateTime']
    return typeof time === 'string' ? time : ''
}

/** The paths and the dates of the notes of a list page. */
function listedDates(page: Root): { path: string; date: string }[] {
    return selectAll('[data-listed-note]', page).map((link) => {
        const time = select('[data-listed-date]', link)?.properties['dateTime']
        return {
            path: String(link.properties['href']),
            date: typeof time === 'string' ? time : ''
        }
    })
}

function newestFirst(dates: readonly string[]): boolean {
    return dates.every((date, index) => index === 0 || (dates[index - 1] ?? '') >= date)
}

describe('the home page (NAV-02, R62)', () => {
    test('has its blocks in order: the hero, recent notes, topics, note types, the stats line', async () => {
        // The recent notes come before the topics (issue 226).
        const html = await readFile(join(outDir ?? '', 'index.html'), 'utf8')
        const at = [
            'id="home-search"',
            'data-recent="added"',
            'data-recent="updated"',
            'data-topics',
            'data-type-hubs',
            'data-stats'
        ].map((mark) => html.indexOf(mark))
        expect(at.every((position) => position > 0)).toBe(true)
        expect([...at].sort((one, two) => one - two)).toEqual(at)
    })

    // Issue 199 (R152): the note types by family, my own work first and the
    // other notes last, each family with its badge and its total, each type a
    // chip with its count that leads to its hub, the most notes first.
    test('groups the note types by family, each type a chip that leads to its hub with its count', async () => {
        const home = await served('/')
        const families = selectAll('[data-type-hubs] > li', home)
        expect(families.map((family) => family.properties['dataHomeFamily'])).toEqual([
            'work',
            'knowledge',
            'reading',
            'screen',
            'music',
            'people',
            'others'
        ])
        for (const family of families) {
            const name = String(family.properties['dataHomeFamily'])
            const badge = select('h3 .badge', family)
            expect(badge?.properties['dataTypeFamily']).toBe(name)
            expect(textOf(badge)).toBe(TYPE_FAMILY_LABELS[name as TypeFamily])
            const chips = selectAll('a.chip', family)
            expect(chips.length, name).toBeGreaterThan(0)
            const counts: number[] = []
            for (const chip of chips) {
                const href = String(chip.properties['href'])
                const count = Number(textOf(select('span', chip)).replace(/,/gu, ''))
                // The count of the chip is the count of the page that it leads to.
                const hub = await served(href)
                expect(textOf(select('[data-list-count]', hub)), href).toStartWith(
                    `${count.toLocaleString('en')} note`
                )
                const key = href === '/-/other' ? 'other' : href.replace('/-/types/', '')
                expect(typeFamilyOf(key), href).toBe(name as TypeFamily)
                counts.push(count)
            }
            expect([...counts].sort((one, two) => two - one)).toEqual(counts)
            const total = counts.reduce((sum, count) => sum + count, 0)
            expect(textOf(select('h3 .badge + span', family))).toBe(
                `${total.toLocaleString('en')} ${total === 1 ? 'note' : 'notes'}`
            )
        }
        // A type that no family names and the notes with no type: the other notes.
        const others = selectAll('[data-home-family="others"] a.chip', home).map(
            (chip) => chip.properties['href']
        )
        expect(others).toContain('/-/types/recipes')
        expect(others).toContain('/-/other')
        // Its chip names what its notes lack, not the family.
        expect(textOf(select('[data-home-family="others"] a.chip[href="/-/other"]', home))).toMatch(
            /^No type \d/u
        )
    })

    test('has its headings in order: one h1 first, and no level skipped', async () => {
        const levels = selectAll('h1, h2, h3, h4, h5, h6', await served('/')).map((heading) =>
            Number(heading.tagName.slice(1))
        )
        expect(levels[0]).toBe(1)
        expect(levels.filter((level) => level === 1)).toHaveLength(1)
        expect(
            levels.every((level, index) => index === 0 || level <= (levels[index - 1] ?? 0) + 1)
        ).toBe(true)
    })

    test('leads to the maps of content as topics, but not to one that no note links to', async () => {
        const topics = selectAll('[data-topics] a', await served('/')).map(
            (link) => link.properties['href']
        )
        expect(topics).toEqual(['/10+Garden/Compost+basics'])
        // The reading list is a map of content too, and no published note links to it.
        const maps = selectAll('[data-listed-note]', await served('/-/types/maps-of-content')).map(
            (link) => link.properties['href']
        )
        expect(maps).toEqual(['/10+Garden/Compost+basics', '/40+Writing/Reading+list'])
        expect(select('[data-backlinks]', noteOf(READING_LIST))).toBeUndefined()
    })

    // R153: with no home topics in the configuration, the automatic topics
    // stay; under the section, a link to the tag index.
    test('with no topics chosen in the settings, shows the automatic ones, and leads to every topic under the section', async () => {
        const home = await served('/')
        expect(
            selectAll('[data-topics] a', home).map((link) => link.properties['dataTopic'])
        ).toEqual(['map'])
        expect(textOf(select('[data-topics] a span + span', home))).toMatch(
            /^\d+ notes? links? here$/u
        )
        const all = select('section[aria-labelledby="topics"] [data-all-topics]', home)
        expect(textOf(all)).toBe('All topics')
        expect(all?.properties['href']).toBe('/-/tags')
        expect(select('h1', await served('/-/tags'))).toBeDefined()
    })

    test('shows the 10 notes most recently added and updated, newest first, with a link to each list', async () => {
        const home = await served('/')
        for (const kind of ['added', 'updated']) {
            const items = selectAll(`[data-recent="${kind}"] li`, home)
            expect(items, kind).toHaveLength(10)
            const dates = items.map((item) => String(select('time', item)?.properties['dateTime']))
            expect(newestFirst(dates), kind).toBe(true)
            expect(
                select(`[data-recent="${kind}"] a[href="/-/recent/${kind}"]`, home),
                kind
            ).toBeDefined()
        }
    })

    test('marks the link to each recent list with an emoji that a screen reader does not read (issue 226)', async () => {
        const home = await served('/')
        for (const [kind, emoji] of [
            ['added', '🆕'],
            ['updated', '🔄']
        ] as const) {
            const link = select(`[data-recent="${kind}"] a[href="/-/recent/${kind}"]`, home)
            const hidden = link === undefined ? undefined : select('span[aria-hidden="true"]', link)
            expect(textOf(hidden), kind).toBe(emoji)
            // The first child of the link: the emoji comes before the text.
            expect(
                link?.children.find((child) => child.type === 'element'),
                kind
            ).toBe(hidden)
            const name = textOf(link).replace(emoji, '').trim()
            expect(name, kind).toBe(`All recently ${kind} notes`)
        }
    })

    test('ends with the stats line, whose last update is the newest day of the two lists', async () => {
        const stats = textOf(select('[data-stats]', await served('/')))
        expect(stats).toMatch(
            new RegExp(`^${String(notes.size)} notes, \\d+ note types and \\d+ tags\\. `, 'u')
        )
        // The second run only added Wormery and edited one note: both on 2031-06-01.
        expect(stats.endsWith('Last update: 2031-06-01.')).toBe(true)
    })
})

describe('the recent pages (NAV-05, PUB-70, PUB-71, R62)', () => {
    test('list the notes added, newest first; a note of the import keeps its created date', async () => {
        const page = await served('/-/recent/added')
        expect(titleOf(page)).toBe('Recently added notes · Sébastien’s Notes')
        expect(metaOf(page, 'robots')).toBeUndefined()
        const listed = listedDates(page)
        expect(listed).toHaveLength(Math.min(notes.size, 100))
        expect(newestFirst(listed.map((item) => item.date))).toBe(true)
        // The note of the second run comes first, with the date of that run
        // (its created property says 2031-03-06).
        expect(listed[0]).toEqual({ path: '/10+Garden/Wormery', date: '2031-06-01' })
        // The edited note keeps its created date: it was imported.
        expect(listed.find((item) => item.path === '/10+Garden/Seed+swap+day')?.date).toBe(
            '2031-03-03'
        )
        for (const { path, date } of listed.slice(1, 15)) {
            expect(date, path).toBe(await bandDate(path, 'created'))
        }
    })

    test('list the notes updated, newest first; a note unchanged since the import keeps its updated date', async () => {
        const listed = listedDates(await served('/-/recent/updated'))
        expect(newestFirst(listed.map((item) => item.date))).toBe(true)
        // The edit of the second run moved one note up (its updated property
        // still says 2031-03-03). The note that the second run published for
        // the first time is not here: it never changed.
        expect(listed[0]).toEqual({ path: '/10+Garden/Seed+swap+day', date: '2031-06-01' })
        expect(listed.map((item) => item.path)).not.toContain('/10+Garden/Wormery')
        for (const { path, date } of listed.slice(1, 15)) {
            expect(date, path).toBe(await bandDate(path, 'updated'))
        }
    })

    test('say what each date is, in an ordered list, with a canonical link', async () => {
        const added = await served('/-/recent/added')
        expect(textOf(select('[data-listed-when]', added))).toBe('Added 2031-06-01')
        expect(select('ol[data-list]', added)?.properties['start']).toBe(1)
        expect(select('link[rel="canonical"]', added)?.properties['href']).toBe(
            'https://notes.dsebastien.net/-/recent/added'
        )
        const updated = await served('/-/recent/updated')
        expect(textOf(select('[data-listed-when]', updated))).toBe('Changed 2031-06-01')
        const home = await served('/')
        expect(textOf(select('[data-recent="added"] [data-listed-when]', home))).toBe(
            'Added 2031-06-01'
        )
        expect(textOf(select('[data-recent="updated"] [data-listed-when]', home))).toBe(
            'Changed 2031-06-01'
        )
    })

    test('have a filter by note type: folded on a list, open on a filter page', async () => {
        const added = await served('/-/recent/added')
        expect(select('details[data-filters]', added)?.properties['open']).toBeUndefined()
        // It looks like the other folds: a chevron that turns, hidden from a
        // screen reader, and a count that says what it counts.
        expect(select('details[data-filters]', added)?.properties['className']).toContain('group')
        const chevron = select('[data-filters] summary [aria-hidden="true"]', added)
        expect(textOf(chevron)).toBe('▾')
        expect(chevron?.properties['className']).toContain('group-open:rotate-180')
        const types = selectAll('[data-filters] nav > *', added).length - 1
        expect(textOf(select('[data-filters] summary', added))).toBe(
            `Filter by note type ${String(types)} types ▾`
        )
        expect(
            select('details[data-filters]', await served('/-/recent/added/movies'))?.properties[
                'open'
            ]
        ).toBe(true)
    })

    test('have a filter by note type: one page per type, not indexed', async () => {
        const movies = await served('/-/recent/added/movies')
        expect(titleOf(movies)).toBe('Recently added: Movies · Sébastien’s Notes')
        expect(metaOf(movies, 'robots')).toBe('noindex, follow')
        expect(
            listedDates(movies)
                .map((item) => item.path)
                .sort()
        ).toEqual([
            '/20+Library/20.01+Films/The+Lantern+Keeper+(2019)',
            '/20+Library/20.01+Films/The+Quiet+Orchard+(2021)'
        ])
        expect(select('link[rel="canonical"]', movies)?.properties['href']).toBe(
            'https://notes.dsebastien.net/-/recent/added/movies'
        )
        const filters = selectAll('[data-filters] a', movies).map((link) => link.properties['href'])
        expect(filters).toContain('/-/recent/added')
        expect(filters).toContain('/-/recent/added/permanent-notes')
        expect(textOf(select('[data-filters] [aria-current="page"]', movies))).toBe('Movies')
    })
})

describe('the 404 page (NAV-06, URL-26, R62)', () => {
    test('answers an unknown path, also under /-/, and leads home, to the recent lists and to the hubs', async () => {
        for (const path of ['/No+such+note', '/-/no-such-page']) {
            expect(resolve(path, map ?? { pages: {} }).kind, path).toBe('not-found')
        }
        const page = fromHtml(await readFile(join(outDir ?? '', '404.html'), 'utf8'))
        const links = selectAll('a', page).map((link) => link.properties['href'])
        for (const href of ['/', '/-/recent/added', '/-/recent/updated', '/-/types/movies']) {
            expect(links, href).toContain(href)
        }
        expect(metaOf(page, 'robots')).toBe('noindex, follow')
    })
})

// Decision R85 (issue 54): a note with `publish_noindex: true` stays on the
// site with noindex, and is in no sitemap; `lastmod` is the `updated`
// property of a note.
/** The links of a part of a page, each with what the built site answers for it. */
function answersOf(page: Root, selector: string): { href: string; kind: string }[] {
    return selectAll(`${selector} a`, page).map((link) => {
        const href = String(link.properties['href'])
        return { href, kind: resolve(href, map ?? { pages: {} }).kind }
    })
}

// Issue 236 (decisions of the author of 2026-12-10): the parents of the list
// pages, HTML only, in the sitemaps when they are indexed.
describe('the parents of the list pages (issue 236)', () => {
    test('the type index lists every type hub with its count, each link a page', async () => {
        const page = await served('/-/types')
        expect(titleOf(page)).toBe('Types · Sébastien’s Notes')
        expect(textOf(select('h1', page))).toBe('Types')
        const cards = selectAll('[data-type-index] a', page)
        const home = selectAll('[data-type-hubs] a', await served('/'))
            .map((link) => String(link.properties['href']))
            .filter((href) => href.startsWith('/-/types/'))
        // The home page groups them by family (issue 199): the same hubs, in another order.
        expect(cards).toHaveLength(home.length)
        expect(new Set(cards.map((link) => String(link.properties['href'])))).toEqual(new Set(home))
        expect(
            cards.map((link) => selectAll('span', link).map((span) => textOf(span)))
        ).toContainEqual(['Movies', '2 notes'])
        // The switch of the view of the list pages (issue 227), on the same list
        // and rows, with the part of the shared script that runs it.
        expect(select('ul[data-type-index]', page)?.properties['dataList']).toBe('')
        expect(cards.every((link) => link.properties['dataListedNote'] === '')).toBe(true)
        expect(
            selectAll('[data-list-view-switch] [data-list-view-choice]', page).map((button) =>
                textOf(button)
            )
        ).toEqual(['Cards', 'List'])
        expect(
            String(select('script[data-parts]', page)?.properties['dataParts']).split(' ')
        ).toContain('list-view')
        for (const link of answersOf(page, 'main')) {
            expect(link.kind, link.href).toBe('page')
        }
        // Permanent notes has 5 notes or more: its hub is indexed, so is the index (IDX-22).
        expect(metaOf(page, 'robots')).toBeUndefined()
        expect(select('link[rel="canonical"]', page)?.properties['href']).toBe(
            `${SITE_ORIGIN}/-/types`
        )
    })

    test('the tag index has the bar of the letters and the tags of the first letter, each link a page', async () => {
        const page = await served('/-/tags')
        expect(titleOf(page)).toBe('Tags · Sébastien’s Notes')
        const bar = selectAll('[data-tag-letters] li', page).map((item) => textOf(item))
        expect(bar).toHaveLength(27)
        expect(bar.at(-1)?.startsWith('Other')).toBe(true)
        const current = select('[data-tag-letters] [aria-current="page"]', page)
        expect(textOf(current).charAt(0)).toBe(textOf(select('#index-letter', page)).charAt(0))
        for (const link of answersOf(page, 'main')) {
            expect(link.kind, link.href).toBe('page')
        }
        // Every tag of the site is on one page of the index, with its count.
        const pages = [
            page,
            ...(await Promise.all(
                answersOf(page, '[data-tag-letters]').map((link) => served(link.href))
            ))
        ]
        const listed = pages.flatMap((one) =>
            selectAll('[data-tag-index] a', one).map((link) => String(link.properties['href']))
        )
        const tagPages = Object.keys(map?.pages ?? {}).filter(
            (path) => /^\/-\/tags\/(?!letter\/)/u.test(path) && !/\/page\/\d+$/u.test(path)
        )
        expect(new Set(listed).size).toBe(listed.length)
        expect([...listed].sort()).toEqual([...tagPages].sort())
        // The first letter with tags of the fixture vault is C.
        expect(selectAll('[data-tag-index] a', page).map((link) => textOf(link))).toEqual([
            '#compost 1'
        ])
        expect(
            selectAll('[data-tag-index] a', await served('/-/tags/letter/l')).map((link) =>
                textOf(link)
            )
        ).toEqual(['#légumes 1'])
    })

    test('a page of the tag index for each other letter with tags, each link a page', async () => {
        const letters = answersOf(await served('/-/tags'), '[data-tag-letters]')
        expect(letters.length).toBeGreaterThan(2)
        for (const letter of letters) {
            expect(letter.kind, letter.href).toBe('page')
            const page = await served(letter.href)
            for (const link of answersOf(page, 'main')) {
                expect(link.kind, `${letter.href}: ${link.href}`).toBe('page')
            }
            if (letter.href !== '/-/tags') {
                expect(textOf(select('h1', page))).toMatch(/^Tags: [A-Z]$|^Tags: Other$/u)
            }
        }
    })

    test('the recent page has the 10 newest notes of each list and a link to each list', async () => {
        const page = await served('/-/recent')
        expect(titleOf(page)).toBe('Recent · Sébastien’s Notes')
        for (const key of ['added', 'updated']) {
            const part = select(`[data-recent="${key}"]`, page)
            const rows = selectAll('ol > li', part ?? { type: 'root', children: [] })
            expect(rows.length, key).toBeGreaterThan(0)
            expect(rows.length, key).toBeLessThanOrEqual(10)
            expect(
                select(`a[href="/-/recent/${key}"]`, part ?? { type: 'root', children: [] })
            ).toBeDefined()
        }
        const newest = selectAll('[data-recent="added"] ol a', page).map((link) => textOf(link))
        const list = selectAll(
            '[data-listed-note] > span:first-child',
            await served('/-/recent/added')
        )
            .map((link) => textOf(link))
            .slice(0, newest.length)
        expect(newest).toEqual(list)
        for (const link of answersOf(page, 'main')) {
            expect(link.kind, link.href).toBe('page')
        }
        expect(metaOf(page, 'robots')).toBeUndefined()
    })

    test('are HTML only, and in the sitemaps when they are indexed', async () => {
        const sitemap = await readFile(join(outDir ?? '', 'sitemap-generated.xml'), 'utf8')
        const parents = ['/-/types', '/-/tags', '/-/tags/letter/g', '/-/tags/letter/t', '/-/recent']
        for (const path of parents) {
            const resolution = resolve(path, map ?? { pages: {} })
            expect(resolution, path).toEqual({ kind: 'page', file: `-${path.slice(2)}.html` })
            const indexed = metaOf(await served(path), 'robots') === undefined
            expect(sitemap.includes(`<loc>${SITE_ORIGIN}${path}</loc>`), path).toBe(indexed)
        }
        expect(sitemap).toContain(`<loc>${SITE_ORIGIN}/-/types</loc>`)
        expect(sitemap).toContain(`<loc>${SITE_ORIGIN}/-/recent</loc>`)
        // No tag of the fixture vault is indexed (5 notes or more, not of the
        // system): no page of the tag index is either (IDX-22).
        expect(metaOf(await served('/-/tags'), 'robots')).toBe('noindex, follow')
    })

    test('the parent of a page and the form with a slash lead to a page of the built site', () => {
        const moved = (path: string): unknown => {
            const answer = resolve(path, map ?? { pages: {} })
            return answer.kind === 'redirect' ? [answer.status, answer.location] : answer.kind
        }
        expect(moved('/-/')).toEqual([301, '/'])
        expect(moved('/-/types/')).toEqual([301, '/-/types'])
        expect(moved('/-/types/movies/')).toEqual([301, '/-/types/movies'])
        expect(moved('/-/graph/')).toEqual([301, '/-/graph'])
        expect(moved('/-/search/')).toEqual([301, '/-/search'])
        expect(moved('/-/folders/')).toEqual([301, '/-/folders'])
        expect(moved('/-/folder')).toEqual([301, '/-/folders'])
        for (const path of ['/-/note', '/-/canvas', '/-/backlinks', '/-/choice', '/-/md']) {
            expect(moved(path), path).toBe('not-found')
        }
    })
})

describe('the sitemaps of the fixture vault', () => {
    const NOINDEX_URL = 'https://notes.dsebastien.net/10+Garden/Seed+swap+draft'

    async function sitemapTexts(): Promise<string[]> {
        if (outDir === undefined) {
            throw new Error('the site was not built')
        }
        const folder = outDir
        const names = (await readdir(folder)).filter((name) => /^sitemap(-.+)?\.xml$/u.test(name))
        return await Promise.all(names.map((name) => readFile(join(folder, name), 'utf8')))
    }

    test('keep the page of a note with publish_noindex, which says noindex', async () => {
        const page = await served('/10+Garden/Seed+swap+draft')
        expect(select('meta[name="robots"]', page)?.properties['content']).toBe('noindex, follow')
        expect(select('link[rel="canonical"]', page)?.properties['href']).toBe(NOINDEX_URL)
    })

    test('do not list a note with publish_noindex', async () => {
        const texts = await sitemapTexts()
        expect(texts.length).toBeGreaterThan(1)
        for (const text of texts) {
            expect(text).not.toContain('Seed+swap+draft')
        }
    })

    test('date a note with its updated property', async () => {
        const texts = (await sitemapTexts()).join('\n')
        expect(texts).toContain(
            '<url><loc>https://notes.dsebastien.net/10+Garden/Bean+trellis</loc><lastmod>2031-03-05</lastmod></url>'
        )
    })
})

// Issue 10 (AGENT-04, R110): `/llms.txt` and one index per note type for
// agents, with the notes that the sitemaps list only.
describe('the files for agents of the fixture vault', () => {
    /** The text of each file for agents, by its path on the site. */
    async function agentFiles(): Promise<Map<string, string>> {
        if (map === undefined || outDir === undefined) {
            throw new Error('the site was not built')
        }
        const folder = outDir
        const files = new Map<string, string>()
        for (const [path, file] of Object.entries(map.files ?? {})) {
            if (path === '/llms.txt' || path.startsWith('/-/llms/')) {
                expect(file.type, path).toBe('text')
                files.set(path, await readFile(join(folder, file.file), 'utf8'))
            }
        }
        return files
    }

    const markdownUrl = (path: string): string => new URL(markdownPath(path), SITE_ORIGIN).href

    test('name the site, its entry points, the Markdown form and each index', async () => {
        const files = await agentFiles()
        const main = files.get('/llms.txt') ?? ''
        expect(main.startsWith(`# ${SITE_NAME}\n\n> `)).toBe(true)
        expect(main).toContain('`https://notes.dsebastien.net/-/md/<path>.md`')
        expect(main).toContain('`Accept: text/markdown`')
        for (const path of [
            '/',
            '/-/search',
            '/-/library',
            '/-/recent/added',
            '/-/recent/updated'
        ]) {
            expect(main, path).toContain(`](${new URL(path, SITE_ORIGIN).href})`)
        }
        const indexes = [...files.keys()].filter((path) => path !== '/llms.txt')
        expect(indexes).toContain('/-/llms/types/movies.txt')
        for (const path of indexes) {
            expect(main, path).toContain(`](${new URL(path, SITE_ORIGIN).href})`)
        }
    })

    test('give the title, the Markdown URL, the description of the page and the date of a note', async () => {
        const files = await agentFiles()
        const movies = files.get('/-/llms/types/movies.txt') ?? ''
        expect(movies.startsWith('# Movies\n')).toBe(true)
        expect(movies).toContain(
            'The page of the type: https://notes.dsebastien.net/-/types/movies\n'
        )
        const description = metaOf(noteOf(FILM), 'description')
        expect(description).toBeDefined()
        expect(movies).toContain(
            `](${markdownUrl(FILM)}): ${description ?? ''} (updated 2031-03-09)\n`
        )
        expect([...files.values()].join('\n')).toMatch(
            /\/Bean\+trellis\.md\): [^\n]* \(updated 2031-03-05\)\n/u
        )
    })

    // R85, IDX-14, OPEN-22: a noindex note and a note of the main site stay listed.
    test('list a noindex note, and a note of the main site with its verified original', async () => {
        const all = [...(await agentFiles()).values()].join('\n')
        for (const path of [JOURNAL, NEWS, NOINDEX]) {
            expect(all, path).toContain(`](${markdownUrl(path)}): `)
        }
        const journal = all.split('\n').find((line) => line.includes(`](${markdownUrl(JOURNAL)})`))
        expect(journal?.endsWith(`original: ${POST})`)).toBe(true)
        expect(journal).toMatch(/(?:\(|; )original: /u)
        const news = all.split('\n').find((line) => line.includes(`](${markdownUrl(NEWS)})`))
        expect(news).not.toContain('original: ')
    })

    test('are served as text', () => {
        if (map === undefined) throw new Error('the site was not built')
        expect(resolve('/llms.txt', map)).toEqual({ kind: 'file', file: 'llms.txt', type: 'text' })
        expect(resolve('/-/llms/types/movies.txt', map)).toEqual({
            kind: 'file',
            file: '-/llms/types/movies.txt',
            type: 'text'
        })
    })
})
