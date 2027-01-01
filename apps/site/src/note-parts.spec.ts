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
import { canonicalPath } from '@dsebastien-website/resolver'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import {
    filteredTree,
    folderListFrom,
    folderNodesOf,
    folderNotesFile,
    folderNotesFrom,
    notesOf,
    type FolderNode,
    type TreeNote
} from './folders/folder-format.ts'
import { graphDataFrom, graphPathsOf } from './graph/graph-format.ts'
import { plan, publish, status } from '../../plugin/src/publishing/tool.ts'
import { brotliSize, FIRST_FOLDERS_BROTLI, withFixedHashes } from './budgets.ts'
import { pinnedHeadScript } from './folders/pin.ts'
import { startSiteBuild } from './test-build.ts'

// The parts of a note page that come from data (issue 48, PAGE-02 to PAGE-04,
// R59): the properties panel, the backlinks with the sentence around each
// link, and the outline. The tool publishes the fixture vault but one note,
// the site is built, and the tests read the pages of the output.
const SITE = fileURLToPath(new URL('..', import.meta.url))

const FILM = '20 Library/20.01 Films/The Lantern Keeper (2019).md'
const ORCHARD = '20 Library/20.01 Films/The Quiet Orchard (2021).md'
const ADA = '30 People/Ada Quillfeather.md'
const BARREL = '10 Garden/Rain barrel.md'
const SWAP = '10 Garden/Seed swap day.md'
const FROST = '10 Garden/Frost dates explained.md'
/** A note whose type has a suffix: its display title has no suffix. */
const BOOK = '20 Library/20.04 Books/The Patient Gardener (Book).md'
/** A book with a description that its text does not hold. */
const SEEDS = '20 Library/20.04 Books/Seeds of Time (Book).md'
const HEADINGS = '50 Field guide/Text/Headings with the same text.md'
/** The one note that stays in the vault: a link to it is plain text. */
const NOT_PUBLISHED = '10 Garden/Winter plan (draft).md'
/** A note that the test adds to its copy of the vault: dates in the forms of a vault, and links in code. */
const DATED = '10 Garden/Dated note.md'

/**
 * The notes of the collections (R214) that the test adds to its copy of the
 * vault: their note types, their properties and their texts. No note but the
 * quotes links to the person.
 */
const BRAM = '30 People/Bram Thistledown (Person).md'
const QUOTES = ['Rain', 'Seeds', 'Weeds'].map((name) => `20 Library/20.05 Quotes/${name}.md`)
const [RAIN = '', SOWING = '', WEEDS = ''] = QUOTES
const GAMES = ['Beehive', 'Hedgerow', 'Orchard row'].map(
    (name) => `20 Library/20.06 Games/${name}.md`
)
const [BEEHIVE = '', HEDGEROW = '', ORCHARD_ROW = ''] = GAMES
const COLLECTED: readonly { path: string; type: string; lines: readonly string[] }[] = [
    { path: BRAM, type: 'persons', lines: ['An invented gardener who says a lot.'] },
    {
        path: RAIN,
        type: 'quotes',
        lines: ['> Rain is a guest.', '', 'By [[Bram Thistledown (Person)|the gardener]].']
    },
    {
        path: SOWING,
        type: 'quotes',
        lines: ['> A seed keeps its own calendar.', '', 'By [[Bram Thistledown (Person)]].']
    },
    { path: WEEDS, type: 'quotes', lines: ['> A weed is a plant with no friend.'] },
    // The first game has two designers, and only the second one has another game.
    {
        path: BEEHIVE,
        type: 'board-games',
        lines: ['---', 'designers:', '  - Cleo Marsh', '  - Dora Fenwick', '---', '']
    },
    {
        path: HEDGEROW,
        type: 'board-games',
        lines: ['---', 'designers: dora fenwick', 'release_date: 2030-05-01', '---', '']
    },
    { path: ORCHARD_ROW, type: 'board-games', lines: ['---', 'designers: []', '---', ''] }
]

let stores: TestStores | undefined
let outDir: string | undefined
let exitCode = -1
const pages = new Map<string, Root>()
const sources = new Map<string, string>()

/** The page of a note of the fixture vault. */
function pageOf(vaultPath: string): Root {
    const page = pages.get(vaultPath)
    if (page === undefined) {
        throw new Error(`the build made no page for "${vaultPath}"`)
    }
    return page
}

/** The classes of an element. */
function classOf(node: Element): string[] {
    const names = node.properties['className']
    return Array.isArray(names) ? names.map(String) : []
}

function textOf(node: Element | undefined): string {
    return node === undefined ? '' : toText(node).replace(/\s+/gu, ' ').trim()
}

/** The row of a property in the panel of a page. */
function rowOf(vaultPath: string, key: string): Element | undefined {
    return select(`[data-properties] [data-property="${key}"]`, pageOf(vaultPath)) ?? undefined
}

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    // The note that stays in the vault links to a published note: it is no backlink.
    await appendFile(join(vault, NOT_PUBLISHED), '\nThe water comes from the [[Rain barrel]].\n')
    await writeFile(
        join(vault, DATED),
        [
            '---',
            'tags:',
            '  - type/note',
            '  - ../../Welcome',
            'seen: 2031-03-09T08:00:00+02:00',
            'never: 2031-02-30',
            'see: "[[Rain barrel#Cleaning]]"',
            'created: 2031-03-09T01:00:00+02:00',
            'updated: 2031-03-10T09:30',
            '---',
            '',
            '# Dated note',
            '',
            'A link in code is no link: `[[Compost basics]]`.',
            '',
            '```text',
            '[[Compost basics]]',
            '```',
            ''
        ].join('\n')
    )
    // The notes of the collections, with their note types: the file of the fixture vault and theirs.
    const known = JSON.parse(await readFile(FIXTURE_NOTE_TYPES, 'utf8')) as {
        noteTypes: { name: string; [key: string]: unknown }[]
        notes: Record<string, string>
    }
    for (const { path, type, lines } of COLLECTED) {
        await mkdir(join(vault, path, '..'), { recursive: true })
        await writeFile(join(vault, path), `${lines.join('\n')}\n`)
        known.notes[path] = type
        if (known.noteTypes.some(({ name }) => name === type)) continue
        const affixes = { prefix: '', suffix: '', prefixOptional: false, suffixOptional: false }
        known.noteTypes.push({ name: type, displayName: type, ...affixes })
    }
    const noteTypes = join(vault, '..', 'note-types-of-the-collections.json')
    await writeFile(noteTypes, JSON.stringify(known))
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(noteTypes),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    const planned = await plan(device, {
        include: queue.new.filter((path) => path !== NOT_PUBLISHED)
    })
    await publish(device, planned.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'garden-shed',
        face: 'command-line'
    })
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'note-parts-spec-'))
    const child = startSiteBuild(outDir, {
        env: { CONTENT_STORE: contentStore },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode !== 0) return
    const manifest = join(contentStore, 'manifest')
    for (const name of await readdir(manifest)) {
        const entry = JSON.parse(await readFile(join(manifest, name), 'utf8')) as {
            id: string
            path: string
            state: string
        }
        if (entry.state !== 'published') continue
        const html = await readFile(join(outDir, '-', 'note', `${entry.id}.html`), 'utf8')
        sources.set(entry.path, html)
        pages.set(entry.path, fromHtml(html))
    }
}, 300_000)

afterAll(async () => {
    // Remove only the folders that this test made.
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    await stores?.remove()
})

describe('build of the fixture vault', () => {
    test('completes, with a page per published note', () => {
        expect(exitCode).toBe(0)
        expect(pages.size).toBeGreaterThan(50)
        expect(pages.has(NOT_PUBLISHED)).toBe(false)
    })
})

describe('properties panel of a note page (PAGE-02)', () => {
    test('is in the HTML of the page, closed, before the text of the note', () => {
        const panel = select('details[data-properties]', pageOf(FILM))
        const html = sources.get(FILM) ?? ''

        expect(panel).toBeDefined()
        expect(panel?.properties['open']).toBeUndefined()
        expect(textOf(select('summary span', panel ?? undefined) ?? undefined)).toBe('Properties')
        expect(html.indexOf('data-properties')).toBeGreaterThan(0)
        expect(html.indexOf('data-properties')).toBeLessThan(html.indexOf('data-note-body'))
    })

    test('shows the properties of the note in their order, without the empty ones', () => {
        const rows = selectAll('[data-properties] [data-property]', pageOf(FILM))

        // `rating` is empty in this note.
        expect(rows.map((row) => row.properties['dataProperty'])).toEqual([
            'tags',
            'status',
            'release_date',
            'directors',
            'created',
            'updated'
        ])
        expect(rows.map((row) => textOf(select('dt', row) ?? undefined))).toEqual([
            'Tags',
            'Status',
            'Release Date',
            'Directors',
            'Created',
            'Updated'
        ])
    })

    test('shows a text, a number, a truth value and a date by the rules of today', () => {
        expect(textOf(select('dd', rowOf(FILM, 'status')) ?? undefined)).toBe('To watch')
        expect(textOf(select('dd', rowOf(ORCHARD, 'rating')) ?? undefined)).toBe('4')
        expect(textOf(select('dd', rowOf(FROST, 'ai_generated')) ?? undefined)).toBe('✓ true')
        const release = select('dd time', rowOf(FILM, 'release_date'))
        expect(release?.properties['dateTime']).toBe('2019-10-04')
        expect(textOf(release ?? undefined)).toBe('2019-10-04')
        const created = select('dd time', rowOf(FILM, 'created'))
        expect(created?.properties['dateTime']).toBe('2031-03-09T08:00')
        expect(textOf(created ?? undefined)).toBe('2031-03-09, 08:00')
    })

    test('a link in a property is a link when its target is published', () => {
        const link = select('dd a', rowOf(FILM, 'directors'))

        expect(link?.properties['href']).toBe('/30+People/Ada+Quillfeather')
        expect(textOf(link ?? undefined)).toBe('Ada Quillfeather')
        // The link holds its text alone: a space inside it would be underlined.
        expect(sources.get(FILM)).toContain(
            '<a class="link-control" href="/30+People/Ada+Quillfeather">Ada Quillfeather</a>'
        )
    })

    test('a link in a property to a note that is not published is plain text, with no address', () => {
        const row = rowOf(SWAP, 'related')

        expect(textOf(select('dd .not-published', row) ?? undefined)).toBe('Winter plan (draft)')
        expect(selectAll('a', row)).toEqual([])
        expect(sources.get(SWAP)).not.toContain('Winter+plan')
    })

    test('the tags are links to their tag pages', () => {
        const tags = selectAll('dd a', rowOf(BARREL, 'tags'))

        expect(tags.map((tag) => [textOf(tag), tag.properties['href']])).toEqual([
            ['#type/note', '/-/tags/type/note'],
            ['#topic/water', '/-/tags/topic/water']
        ])
    })

    test('a web address is a link that opens another site in a new tab, and a list shows its items', () => {
        const site = select('dd a', rowOf(ADA, 'website'))

        expect(site?.properties['href']).toBe('https://quillfeather.example')
        expect(site?.properties['target']).toBe('_blank')
        expect(site?.properties['rel']).toEqual(['noopener', 'noreferrer'])
        expect(selectAll('dd li', rowOf(ADA, 'aliases')).map((item) => textOf(item))).toEqual([
            'A. Quillfeather'
        ])
        expect(textOf(select('dd', rowOf(ADA, 'date_of_birth')) ?? undefined)).toBe('1961-04-12')
    })

    // The panel keeps no state, so its script need not run before the first
    // paint: it is a part of the shared script, which the page names (issue 232).
    test('runs the script of the panel as a part of the shared script', () => {
        const html = sources.get(FILM) ?? ''
        const end = html.indexOf('</details>', html.indexOf('data-properties'))

        expect(html.slice(end, end + 200)).not.toMatch(/^<\/details>\s*<script>/u)
        expect(/data-parts="([^"]*)"/u.exec(html)?.[1]?.split(' ')).toContain('properties')
    })
})

describe('properties of a note with the dates and the tags of a real vault', () => {
    test('a time with a time zone shows as the vault writes it, and a day that does not exist is hidden', () => {
        const seen = select('dd time', rowOf(DATED, 'seen'))

        expect(seen?.properties['dateTime']).toBe('2031-03-09T08:00')
        expect(textOf(seen ?? undefined)).toBe('2031-03-09, 08:00')
        expect(rowOf(DATED, 'never')).toBeUndefined()
        // The title band keeps the day of the vault: it is the day before in UTC.
        expect(sources.get(DATED)).toContain(
            '<span class="sr-only">Created</span> <time datetime="2031-03-09">2031-03-09</time>'
        )
    })

    test('a text of the tags that is no tag is plain text, and writes no path of the site', () => {
        const row = rowOf(DATED, 'tags')

        expect(selectAll('a', row).map((tag) => tag.properties['href'])).toEqual([
            '/-/tags/type/note'
        ])
        expect(selectAll('li', row).map((item) => textOf(item))).toEqual([
            '#type/note',
            '../../Welcome'
        ])
    })

    test('a link to a heading shows the note and the heading, in the panel and as a backlink', () => {
        const link = select('dd a', rowOf(DATED, 'see'))

        expect(textOf(link ?? undefined)).toBe('Rain barrel > Cleaning')
        expect(link?.properties['href']).toBe('/10+Garden/Rain+barrel#cleaning')
    })
})

describe('backlinks of a note page (PAGE-03)', () => {
    const backlinksOf = (vaultPath: string): Element[] =>
        selectAll('[data-backlinks] [data-backlink]', pageOf(vaultPath))

    test('lists the notes that link to the note, the newest update first, then by title', () => {
        expect(
            backlinksOf(BARREL).map((backlink) => {
                const link = select('a', backlink)
                return [textOf(link ?? undefined), link?.properties['href']]
            })
        ).toEqual([
            ['Frozen table', '/50+Field+guide/Queries/Frozen+table'],
            ['Markdown links to notes', '/50+Field+guide/Links/Markdown+links+to+notes'],
            ['Reading list', '/40+Writing/Reading+list'],
            ['Dated note', '/10+Garden/Dated+note'],
            ['Drip irrigation', '/10+Garden/Drip+irrigation'],
            ['Garden index', '/10+Garden/Garden+index'],
            ['Compost basics', '/10+Garden/Compost+basics']
        ])
    })

    test('shows the sentence around each link, with the text of the link marked', () => {
        const [, markdown, , dated, drip, , compost] = backlinksOf(BARREL)

        expect(selectAll('[data-backlink-context]', compost).map((item) => textOf(item))).toEqual([
            'Water it from the Rain barrel when the summer is dry.'
        ])
        expect(textOf(select('[data-backlink-context] mark', compost) ?? undefined)).toBe(
            'Rain barrel'
        )
        // The mark holds the text of the link alone: no space goes into it or after it.
        expect(sources.get(BARREL)).toContain(
            'Water it from the <mark>Rain barrel</mark> when the summer is dry.</p>'
        )
        expect(sources.get(BARREL)).toContain(
            'The hose starts at the <mark>Rain barrel</mark>.</p>'
        )
        // A link of a property has the name of the property as its context.
        expect(textOf(select('[data-backlink-context]', dated) ?? undefined)).toBe(
            'See: Rain barrel > Cleaning'
        )
        // A Markdown link to a note is a link like any other.
        expect(textOf(select('[data-backlink-context]', markdown) ?? undefined)).toBe(
            'Fill the rain barrel first, then check the drip lines.'
        )
        // A note with many links shows three sentences at most. `Water butt` is
        // an alias, which is no link path, and a link to a heading shows the
        // note and the heading as Obsidian does.
        expect(selectAll('[data-backlink-context]', drip).map((item) => textOf(item))).toEqual([
            'The hose starts at the Rain barrel.',
            'People also call it the barrel or the Water butt.',
            'How to clean it: Rain barrel > Cleaning.'
        ])
        expect(selectAll('[data-backlink-context] mark', drip).map((item) => textOf(item))).toEqual(
            ['Rain barrel', 'the barrel', 'Rain barrel > Cleaning']
        )
    })

    // Issue 299 (R213): a sentence that is only the link says nothing.
    test('a backlink whose links stand alone shows its note type, and no sentence', () => {
        const shown = backlinksOf('10 Garden/Herb bed/Thyme.md').map((backlink) => [
            textOf(select('a', backlink) ?? undefined),
            textOf(select('[data-backlink-type] .badge', backlink) ?? undefined),
            selectAll('[data-backlink-context]', backlink).length
        ])

        expect(shown).toEqual([
            ['Reading list', 'Map of content', 0],
            ['Herb bed', 'Permanent note', 0]
        ])
        const badge = select('[data-backlinks] .badge', pageOf('10 Garden/Herb bed/Thyme.md'))
        expect(badge?.properties['dataTypeFamily']).toBe('knowledge')
        // The reader mode hides the type badge of the title band only.
        expect(badge?.properties['dataTypeBadge']).toBeUndefined()
    })

    test('a backlink with a sentence shows no note type', () => {
        const [compost] = backlinksOf(BARREL).slice(-1)
        expect(selectAll('[data-backlink-context]', compost)).toHaveLength(1)
        expect(select('[data-backlink-type]', compost)).toBeUndefined()
    })

    test('a note with ten backlinks or fewer has no fold', () => {
        expect(backlinksOf(BARREL)).toHaveLength(7)
        expect(select('[data-backlinks] details', pageOf(BARREL))).toBeUndefined()
    })

    test('names the number of the notes in the title of the section', () => {
        expect(textOf(select('[data-backlinks] h2', pageOf(BARREL)) ?? undefined)).toBe(
            'Notes that link here 7'
        )
    })

    test('a link in a property is a backlink, with the name of the property', () => {
        expect(
            backlinksOf(ADA).map((backlink) => [
                textOf(select('a', backlink) ?? undefined),
                textOf(select('[data-backlink-context]', backlink) ?? undefined)
            ])
        ).toEqual([
            ['The Quiet Orchard (2021)', 'Directors: Ada Quillfeather'],
            ['The Lantern Keeper (2019)', 'Directors: Ada Quillfeather']
        ])
    })

    // The note with links in code links to `Compost basics` nowhere else.
    test('a link inside code is no backlink', () => {
        const titles = backlinksOf('10 Garden/Compost basics.md').map((backlink) =>
            textOf(select('a', backlink) ?? undefined)
        )

        expect(titles).toContain('Reading list')
        expect(titles).not.toContain('Dated note')
    })

    test('a note that is not published is no backlink, and no file of the site names its address', async () => {
        const dist = outDir ?? ''
        const files = (await readdir(dist, { recursive: true })).filter((file) =>
            /\.(?:html|json|md|txt|xml)$/u.test(file)
        )
        const naming: string[] = []
        for (const file of files) {
            const text = await readFile(join(dist, file), 'utf8')
            // Its canonical path, its vault path, and the text that only it holds.
            if (
                /Winter\+plan|Winter%20plan|Winter plan \(draft\)\.md|The water comes from/u.test(
                    text
                )
            ) {
                naming.push(file)
            }
        }

        expect(files.length).toBeGreaterThan(100)
        expect(naming).toEqual([])
        const map = await readFile(join(dist, '-', 'resolver-map.json'), 'utf8')
        expect(map).not.toContain('winter plan')
    }, 30_000)

    test('a note that no note links to has no backlinks section', () => {
        expect(select('[data-backlinks]', pageOf(FILM))).toBeUndefined()
    })

    test('a note with few backlinks has them all on its page, and no page of backlinks', async () => {
        expect(select('[data-backlinks] a[href^="/-/backlinks/"]', pageOf(BARREL))).toBeUndefined()
        const map = JSON.parse(
            await readFile(join(outDir ?? '', '-', 'resolver-map.json'), 'utf8')
        ) as { pages: Record<string, string> }
        expect(Object.keys(map.pages).filter((path) => path.startsWith('/-/backlinks/'))).toEqual(
            []
        )
    })
})

// Issue 299 (R213): "Part of" and "In short", between the title and the text.
describe('the lead of a note page (PAGE-08, PAGE-09)', () => {
    const partOf = (vaultPath: string): unknown[] =>
        selectAll('[data-part-of] dd a', pageOf(vaultPath)).map((link) => [
            textOf(link),
            link.properties['href']
        ])

    test('"Part of" names the maps of content whose text links to the note, the smallest first', () => {
        // Compost basics links to 2 published notes, Reading list to 4. Garden
        // index links to the note too: it is no map of content.
        expect(partOf(BARREL)).toEqual([
            ['Compost basics', '/10+Garden/Compost+basics'],
            ['Reading list', '/40+Writing/Reading+list']
        ])
        expect(textOf(select('[data-part-of] dt', pageOf(BARREL)) ?? undefined)).toBe('Part of')
        // A map can be a part of another map, never of itself.
        expect(partOf('10 Garden/Compost basics.md')).toEqual([
            ['Reading list', '/40+Writing/Reading+list']
        ])
        expect(partOf('40 Writing/Reading list.md')).toEqual([])
    })

    test('"In short" shows the description of the note', () => {
        const box = select('[data-in-short]', pageOf(SEEDS)) ?? undefined
        expect(textOf(select('dt', box) ?? undefined)).toBe('In short')
        expect(textOf(select('dd', box) ?? undefined)).toBe(
            'A short history of seed banks, told by the people who keep them.'
        )
    })

    test('a note on no map shows no "Part of", and a note with no description no "In short"', () => {
        expect(select('[data-part-of]', pageOf(SEEDS))).toBeUndefined()
        expect(select('[data-in-short]', pageOf(BARREL))).toBeUndefined()
        expect(select('[data-note-lead]', pageOf(ADA))).toBeUndefined()
        for (const page of pages.values()) {
            const lead = select('[data-note-lead]', page)
            if (lead !== undefined) expect(textOf(select('dd', lead) ?? undefined)).not.toBe('')
        }
    })

    test('is after the title and before the properties and the text, with no script', () => {
        for (const path of [BARREL, SEEDS]) {
            const source = sources.get(path) ?? ''
            const lead = source.indexOf('data-note-lead')
            expect(lead).toBeGreaterThan(source.indexOf('data-note-title'))
            expect(lead).toBeLessThan(source.indexOf('class="note-properties"'))
            expect(lead).toBeLessThan(source.indexOf('data-note-body'))
            expect(select('.title-band [data-note-lead]', pageOf(path))).toBeUndefined()
            expect(select('[data-note-lead] script', pageOf(path))).toBeUndefined()
        }
    })

    test('the search reads the description one time: with the properties, not in the lead', () => {
        const page = pageOf(SEEDS)
        expect(select('[data-pagefind-body] [data-note-lead]', page)).toBeUndefined()
        expect(select('[data-note-lead][data-pagefind-body]', page)).toBeUndefined()
        expect(select('[data-note-lead] [data-pagefind-body]', page)).toBeUndefined()
        const indexed = selectAll('[data-pagefind-body]', page).map((part) => textOf(part))
        expect(indexed.join(' ').split('A short history of seed banks')).toHaveLength(2)
    })
})

// Issue 299 (R213): one note to read after this one, right after the text.
describe('"Read next" of a note page', () => {
    const nextOf = (vaultPath: string): string | undefined => {
        const link = select('[data-read-next] a', pageOf(vaultPath))
        return link === undefined ? undefined : String(link.properties['href'])
    }

    test('is the strongest related note, with its title, its type and the reason', () => {
        // The one related note of Ada Quillfeather: the other film that names her is a stub.
        const section = select('[data-read-next]', pageOf(ADA)) ?? undefined
        expect(nextOf(ADA)).toBe('/20+Library/20.01+Films/The+Quiet+Orchard+(2021)')
        expect(textOf(select('h2', section) ?? undefined)).toBe('Read next')
        expect(section?.properties['ariaLabel']).toBe('Read next')
        expect(textOf(select('.badge', section) ?? undefined)).toBe('Movie')
        expect(textOf(select('[data-related-why]', section) ?? undefined)).toBe('Links here')
        expect(selectAll('[data-read-next] a', pageOf(ADA))).toHaveLength(1)
        // Nothing is left in the list: no section for it.
        expect(select('[data-related]', pageOf(ADA))).toBeUndefined()
    })

    test('comes right after the text, before the related notes', () => {
        const source = sources.get(FILM) ?? ''
        const next = source.indexOf('data-read-next')
        expect(next).toBeGreaterThan(source.indexOf('</article>'))
        expect(next).toBeLessThan(source.indexOf('data-reader-end'))
        expect(next).toBeLessThan(source.search(/data-related[ >]/u))
        expect(select('[data-pagefind-body] [data-read-next]', pageOf(FILM))).toBeUndefined()
    })

    test('is the next note of the collection, before the strongest related note (R214)', () => {
        const next = (vaultPath: string): string[] => {
            const section = select('[data-read-next]', pageOf(vaultPath)) ?? undefined
            return [
                String(select('a', section)?.properties['href']),
                textOf(select('.badge', section) ?? undefined),
                textOf(select('[data-related-why]', section) ?? undefined)
            ]
        }
        // By the release date, then the first one again. A stub counts, and the link of a
        // property gives its text only: the card holds one link.
        const why = 'Same director: Ada Quillfeather'
        expect(next(FILM)).toEqual([canonicalPath(ORCHARD), 'Movie', why])
        expect(next(ORCHARD)).toEqual([canonicalPath(FILM), 'Movie', why])
        expect(selectAll('[data-read-next] a', pageOf(ORCHARD))).toHaveLength(1)
        // A quote: the person that its text links to, by the title of the person note.
        expect(next(RAIN)).toEqual([canonicalPath(SOWING), 'Quote', 'Also from Bram Thistledown'])
        expect(next(SOWING)).toEqual([canonicalPath(RAIN), 'Quote', 'Also from Bram Thistledown'])
        // The first maker with two notes, in any letter case, as the note writes it.
        expect(next(BEEHIVE)).toEqual([
            canonicalPath(HEDGEROW),
            'Board game',
            'Same designer: Dora Fenwick'
        ])
        expect(next(HEDGEROW)[2]).toBe('Same designer: dora fenwick')
        // No collection: the rule of R213. The person has two quotes that link to it, a tie.
        expect(nextOf(WEEDS)).toBeUndefined()
        expect(nextOf(ORCHARD_ROW)).toBeUndefined()
        expect(nextOf(BRAM)).toBeUndefined()
        for (const path of [FILM, RAIN, BEEHIVE]) {
            expect(select('[data-read-next] script', pageOf(path))).toBeUndefined()
        }
    })

    test('on every page: never a map of content, and the list names neither it nor a map of "Part of"', () => {
        const maps = ['/10+Garden/Compost+basics', '/40+Writing/Reading+list']
        let withNext = 0
        for (const [vaultPath, page] of pages) {
            const next = nextOf(vaultPath)
            if (next !== undefined) withNext += 1
            expect(maps, vaultPath).not.toContain(next)
            const named = [
                next,
                ...selectAll('[data-part-of] a', page).map((link) => link.properties['href'])
            ]
            for (const link of selectAll('[data-related] a', page)) {
                expect(named, vaultPath).not.toContain(link.properties['href'])
            }
        }
        expect(withNext).toBeGreaterThan(20)
    })
})

describe('related notes of a note page (PAGE-10, R116)', () => {
    /** "Read next" and the list under it: together, the related notes of the page. */
    const relatedOf = (vaultPath: string): string[][] =>
        [
            ...selectAll('[data-read-next] [data-related-note]', pageOf(vaultPath)),
            ...selectAll('[data-related] [data-related-note]', pageOf(vaultPath))
        ].map((item) => {
            const link = select('a', item)
            const badge = select('.badge', item)
            return [
                textOf(select('a > span', item) ?? undefined),
                String(link?.properties['href']),
                textOf(badge ?? undefined),
                String(badge?.properties['dataTypeFamily']),
                textOf(select('[data-related-why]', item) ?? undefined)
            ]
        })

    test('a stub is never a related note, but its own page has related notes', () => {
        // The two films name Ada Quillfeather in a property; The Lantern Keeper
        // is a stub (no text of the author), so the page of Ada names the other film only.
        expect(relatedOf(ADA)).toEqual([
            [
                'The Quiet Orchard (2021)',
                '/20+Library/20.01+Films/The+Quiet+Orchard+(2021)',
                'Movie',
                'screen',
                'Links here'
            ]
        ])
        // The page of each film names the other one as the next of its collection (R214).
        expect(relatedOf(ORCHARD)).toEqual([
            [
                'The Lantern Keeper (2019)',
                '/20+Library/20.01+Films/The+Lantern+Keeper+(2019)',
                'Movie',
                'screen',
                'Same director: Ada Quillfeather'
            ],
            [
                'Ada Quillfeather',
                '/30+People/Ada+Quillfeather',
                'Person',
                'people',
                'Linked from here'
            ]
        ])
        expect(relatedOf(FILM)).toEqual([
            [
                'The Quiet Orchard (2021)',
                '/20+Library/20.01+Films/The+Quiet+Orchard+(2021)',
                'Movie',
                'screen',
                'Same director: Ada Quillfeather'
            ],
            [
                'Ada Quillfeather',
                '/30+People/Ada+Quillfeather',
                'Person',
                'people',
                'Linked from here'
            ]
        ])
    })

    test('come after the text and before the ad and the backlinks, with a title', () => {
        const source = sources.get(BARREL) ?? ''
        const related = source.search(/data-related[ >]/u)
        expect(related).toBeGreaterThan(source.indexOf('data-reader-end'))
        expect(related).toBeLessThan(source.indexOf('data-backlinks'))
        expect(textOf(select('[data-related] h2', pageOf(BARREL)) ?? undefined)).toBe(
            'Related notes'
        )
        const section = select('[data-related]', pageOf(BARREL))
        const title = String(section?.properties['ariaLabelledBy'])
        expect(section?.properties['ariaLabel']).toBeUndefined()
        expect(select('[data-related] h2', pageOf(BARREL))?.properties['id']).toBe(title)
        expect(select('[data-pagefind-body] [data-related]', pageOf(BARREL))).toBeUndefined()
    })

    test('on every page: 6 at most, each to the page of another published note, with a label', () => {
        // A note whose original is on the main site leads to its page on this site too.
        const paths = new Set([...pages.keys()].map((vaultPath) => canonicalPath(vaultPath)))
        let shown = 0
        for (const [vaultPath, page] of pages) {
            const items = selectAll('[data-related] [data-related-note]', page)
            expect(items.length, vaultPath).toBeLessThanOrEqual(6)
            shown += items.length
            for (const item of items) {
                const href = String(select('a', item)?.properties['href'])
                expect(paths.has(href), href).toBe(true)
                expect(href, vaultPath).not.toBe(canonicalPath(vaultPath))
                expect(textOf(select('[data-related-why]', item) ?? undefined)).not.toBe('')
                expect(select('script', item)).toBeUndefined()
            }
            expect(textOf(select('[data-related]', page) ?? undefined)).not.toContain('Winter plan')
        }
        expect(shown).toBeGreaterThan(pages.size)
    })

    test('a section with no note is not on the page', () => {
        for (const page of pages.values()) {
            const section = select('[data-related]', page)
            if (section !== undefined) {
                expect(selectAll('[data-related-note]', section).length).toBeGreaterThan(0)
            }
        }
    })
})

// Issue 241: this build publishes no canvas, so no page lists one, also the
// page of a folder note (`canvas/folder-canvases-site.spec.ts` lists them).
describe('canvases of a folder note (issue 241)', () => {
    test('a folder note whose folder holds no published canvas has no section and no switch', () => {
        const folderNote = sources.get('10 Garden/Herb bed/Herb bed.md') ?? ''
        expect(folderNote).toContain('data-note-body')
        for (const [path, html] of sources) {
            expect(html.includes('data-folder-canvases'), path).toBe(false)
            expect(html.includes('data-list-view-switch'), path).toBe(false)
        }
    })
})

describe('outline of a note page (PAGE-04)', () => {
    const itemsOf = (outline: Element | undefined): [string, unknown][] =>
        selectAll('a', outline).map((link) => [textOf(link), link.properties['href']])

    test('lists the headings of a note with enough headings, as links to them', () => {
        const rail = select('[data-outline="rail"]', pageOf(HEADINGS)) ?? undefined

        expect(itemsOf(rail)).toEqual([
            ['Spring', '#spring'],
            ['Tasks', '#tasks'],
            ['Autumn', '#autumn'],
            ['Tasks', '#autumn-tasks']
        ])
        expect(rail?.properties['ariaLabel']).toBe('On this page')
    })

    test('is also a closed folding block above the text, for a small screen', () => {
        const page = pageOf(HEADINGS)
        const fold = select('details[data-outline="fold"]', page) ?? undefined
        const html = sources.get(HEADINGS) ?? ''

        expect(fold?.properties['open']).toBeUndefined()
        expect(textOf(select('summary span', fold) ?? undefined)).toBe('On this page')
        expect(itemsOf(fold)).toEqual(itemsOf(select('[data-outline="rail"]', page) ?? undefined))
        expect(html.indexOf('data-outline="fold"')).toBeLessThan(html.indexOf('data-note-body'))
    })

    test('a note with few headings has no outline', () => {
        expect(selectAll('[data-outline]', pageOf(FROST))).toEqual([])
    })
})

// Issue 141 (R111): the dates are two icons with their dates on one quiet
// line, and on a phone the properties and the outline are sheets that two
// icon buttons of the title band open.
describe('the title band of a note page on every screen and on a phone', () => {
    test('shows the dates as a calendar and a pencil, each with its name for a screen reader', () => {
        const dates = select('.title-band [data-note-dates]', pageOf(FILM))
        const parts = selectAll(':scope > span', dates ?? undefined)

        expect(parts.map((part) => textOf(part))).toEqual([
            'Created 2031-03-09',
            'Updated 2031-03-09'
        ])
        expect(parts.map((part) => part.properties['title'])).toEqual(['Created', 'Updated'])
        for (const part of parts) {
            expect(select(':scope > svg', part)?.properties['ariaHidden']).toBe('true')
            expect(select(':scope > .sr-only', part)).toBeDefined()
            expect(select(':scope > time', part)?.properties['dateTime']).toBe('2031-03-09')
        }
        expect(dates?.properties['className']).toContain('whitespace-nowrap')
        expect(sources.get(FILM)).toContain(
            '<span class="sr-only">Created</span> <time datetime="2031-03-09">2031-03-09</time>'
        )
    })

    test('has a button for the properties and one for the outline, in the More sheet', () => {
        const page = pageOf(HEADINGS)
        const sheet = select('.title-band #more-sheet[popover]', page)
        const buttons = selectAll(':scope > button[data-sheet-button]', sheet ?? undefined)

        expect(
            buttons.map((button) => [
                button.properties['dataSheetButton'],
                textOf(button),
                button.properties['ariaControls'],
                button.properties['ariaExpanded']
            ])
        ).toEqual([
            ['outline', 'On this page', ['outline-sheet'], 'false'],
            ['properties', 'Properties', ['properties-sheet'], 'false']
        ])
        // Each controls the folding block that it opens as a sheet, closed in the HTML.
        const fold = select('details#outline-sheet[data-sheet="outline"]', page)
        expect(fold?.properties['dataOutline']).toBe('fold')
        expect(fold?.properties['open']).toBeUndefined()
        const panel = select('details#properties-sheet[data-sheet="properties"]', page)
        expect(panel?.properties['dataProperties']).toBe('')
        expect(panel?.properties['open']).toBeUndefined()
    })

    test('has no button for a part that the note does not have', () => {
        expect(
            selectAll('[data-sheet-button]', pageOf(FROST)).map(
                (button) => button.properties['dataSheetButton']
            )
        ).toEqual(['properties', 'graph'])
    })
})

// Issue 52 (PAGE-06, R115): the local graph of a note, a second folding block
// of the right rail after the properties, a sheet on a phone. The list of the
// neighbors is in the HTML as links, published notes only (business rule 5).
describe('local graph of a note page (PAGE-06)', () => {
    /** The links of the neighbors of a page: [title, href]. */
    const neighborsOf = (vaultPath: string): string[][] =>
        selectAll('[data-local-graph] [data-graph-neighbors] a', pageOf(vaultPath)).map((link) => [
            textOf(link),
            String(link.properties['href'])
        ])

    test('is a folding block of the right rail after the properties, closed, with its key', () => {
        const rail = select('aside.note-properties > .rail', pageOf(BARREL))
        const blocks = selectAll(':scope > details', rail ?? undefined)
        expect(blocks.map((block) => block.properties['id'])).toEqual([
            'properties-sheet',
            'graph-sheet'
        ])
        const block = blocks[1]
        expect(block?.properties['dataSheet']).toBe('graph')
        expect(block?.properties['className']).toContain('fold')
        expect(block?.properties['open']).toBeUndefined()
        expect(textOf(select('summary > span', block))).toBe('Local graph')
        expect(select('summary', block)?.properties['ariaKeyShortcuts']).toBe('l')
        expect(block?.properties['dataGraphTitle']).toBe('Rain barrel')
        // Issue 150 (R122): the script gives the picture its focus and its role
        // of a graph; with no script it is a picture, with no focus stop.
        const canvas = select('canvas[data-graph-canvas]', block)
        expect(canvas?.properties['role']).toBe('img')
        expect(canvas?.properties['tabIndex']).toBeUndefined()
        expect(String(canvas?.properties['ariaLabel'])).toMatch(/^The local graph of this note: /u)
        // The buttons of the picture have names, and the size of each node comes with the page.
        const names = selectAll('[data-graph-full] > div > button', block).map((button) =>
            String(button.properties['ariaLabel'])
        )
        expect(names).toEqual(['Zoom out', 'Zoom in', 'Show the whole graph', 'Full screen'])
        expect(Number(block?.properties['dataGraphDegree'])).toBeGreaterThan(0)
        for (const link of selectAll('[data-graph-neighbors] a', block)) {
            expect(Number(link.properties['dataGraphDegree'])).toBeGreaterThan(0)
        }
    })

    test('lists the notes that it links to and that link to it, as links, from A to Z', () => {
        const neighbors = neighborsOf(BARREL)
        // Every backlink of the page is a neighbor.
        for (const link of selectAll('[data-backlinks] [data-backlink] > a', pageOf(BARREL))) {
            expect(neighbors).toContainEqual([textOf(link), String(link.properties['href'])])
        }
        const titles = neighbors.map(([title]) => title ?? '')
        expect(titles).toEqual(
            [...titles].sort(
                new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare
            )
        )
        expect(new Set(titles).size).toBe(titles.length)
        // Each neighbor carries the family of its note type and the way of its links.
        for (const link of selectAll('[data-graph-neighbors] a', pageOf(BARREL))) {
            expect(['out', 'in', 'both']).toContain(String(link.properties['dataGraphWay']))
            expect(typeof link.properties['dataGraphFamily']).toBe('string')
        }
    })

    test('never names a note that is not published', () => {
        for (const path of [BARREL, SWAP]) {
            expect(neighborsOf(path).map(([title]) => title)).not.toContain('Winter plan (draft)')
            const block = select('[data-local-graph]', pageOf(path))
            expect(toText(block ?? { type: 'root', children: [] })).not.toContain('Winter plan')
        }
    })

    test('links to the global graph, which opens on the note', () => {
        const link = select('[data-local-graph] a[data-graph-open]', pageOf(BARREL))
        expect(link?.properties['href']).toBe('/-/graph?note=%2F10%2BGarden%2FRain%2Bbarrel')
    })

    test('has a button of its sheet in the title band, which names its block and its key', () => {
        const button = select('.title-band button[data-sheet-button="graph"]', pageOf(BARREL))
        expect(textOf(button ?? undefined)).toBe('Local graph')
        expect(button?.properties['ariaControls']).toEqual(['graph-sheet'])
        expect(button?.properties['ariaKeyShortcuts']).toBe('l')
    })

    test('loads its picture only when it opens: no module of the picture with the page', () => {
        const html = sources.get(BARREL) ?? ''
        expect(html).not.toMatch(/local-graph\.[^"]*\.js/u)
        expect(html).not.toMatch(/modulepreload[^>]*local-graph/u)
    })
})

// Issue 52 (GRAPH-01, GRAPH-02, R115): the global graph and its data file.
describe('global graph', () => {
    const graphPage = async (): Promise<Root> =>
        fromHtml(await readFile(join(outDir ?? '', '-', 'graph.html'), 'utf8'))

    test('has a node per published note and edges between published notes only', async () => {
        const text = await readFile(join(outDir ?? '', '-', 'graph', 'data.json'), 'utf8')
        const data = graphDataFrom(JSON.parse(text))
        const paths = graphPathsOf(data)
        expect(paths).toHaveLength(pages.size)
        expect(new Set(paths)).toEqual(
            new Set([...pages.keys()].map((path) => canonicalPath(path)))
        )
        expect(text).not.toContain('Winter plan')
        expect(text).not.toContain('Winter+plan')
        expect(paths).toContain('/10+Garden/Rain+barrel')
        expect(data.edges.length).toBeGreaterThan(0)
    })

    test('is a page that search engines do not index, with its controls in the HTML', async () => {
        const page = await graphPage()
        expect(select('meta[name="robots"]', page)?.properties['content']).toBe('noindex, follow')
        expect(select('[data-graph]', page)?.properties['dataGraphData']).toBe('/-/graph/data.json')
        expect(select('canvas[data-graph-canvas]', page)?.properties['tabIndex']).toBe(0)
        expect(select('input[data-graph-search]', page)).toBeDefined()
        expect(
            selectAll('input[data-graph-family]', page).map((box) => box.properties['value'])
        ).toContain('others')
        expect(selectAll('select[data-graph-folder] option', page).length).toBeGreaterThan(2)
        expect(select('button[data-graph-reset]', page)).toBeDefined()
        // The text alternative: a description of the picture and the search.
        expect(textOf(select('#graph-help', page) ?? undefined)).toContain('search')
    })

    // Issue 152 (R123): the panel of the filters is the legend of the map: the
    // color, the name and the number of notes of each type family.
    test('has a legend: each family of the filters with its number of notes', async () => {
        const page = await graphPage()
        const rows = selectAll('.graph-filter-row', page)
        expect(rows.length).toBeGreaterThan(1)
        let total = 0
        for (const row of rows) {
            expect(select('[data-graph-swatch]', row)).toBeDefined()
            const count = Number(textOf(select('.graph-filter-count', row) ?? undefined))
            expect(count).toBeGreaterThan(0)
            total += count
        }
        expect(total).toBe(pages.size)
    })

    test('opens from a button of the header of every page', async () => {
        for (const page of [pageOf(BARREL), await graphPage()]) {
            expect(select('header a[data-graph-link]', page)?.properties['href']).toBe('/-/graph')
        }
    })
})

// Issue 205 (NAV-15, PERF-26, story 52): the folder tree, a page of its own
// whose data loads from files of its own when the page runs: the folder list,
// and the notes of each folder when the reader opens it (issue 211).
describe('folder tree', () => {
    const treePage = async (): Promise<{ page: Root; source: string }> => {
        const source = await readFile(join(outDir ?? '', '-', 'folders.html'), 'utf8')
        return { page: fromHtml(source), source }
    }
    const folderFile = (name: string): Promise<string> =>
        readFile(join(outDir ?? '', '-', 'folders', name), 'utf8')
    const treeData = async (): Promise<ReturnType<typeof folderListFrom>> =>
        folderListFrom(JSON.parse(await folderFile('data.json')))
    /** Every folder of the list with its path, the root first, and every note of their files. */
    const walk = async (): Promise<{ folders: FolderNode[]; notes: TreeNote[] }> => {
        const data = await treeData()
        const folders: FolderNode[] = []
        const visit = (node: FolderNode): void => {
            folders.push(node)
            node.folders.forEach(visit)
        }
        visit(folderNodesOf(data.root))
        const notes: TreeNote[] = []
        for (const node of folders.filter((one) => one.own > 0)) {
            const file = folderNotesFrom(JSON.parse(await folderFile(folderNotesFile(node.file))))
            expect(file.key, node.path).toBe(data.key)
            expect(file.notes, node.path).toHaveLength(node.own)
            notes.push(...notesOf(node.path, file.notes))
        }
        return { folders, notes }
    }

    test('holds every published note and nothing else, with the count of each folder', async () => {
        const data = await treeData()
        const { folders, notes } = await walk()
        expect(data.notes).toBe(pages.size)
        const paths = notes.map((note) => note.path)
        expect(new Set(paths)).toEqual(
            new Set([...pages.keys()].map((path) => canonicalPath(path)))
        )
        expect(paths).toHaveLength(pages.size)
        expect(paths).not.toContain(canonicalPath(NOT_PUBLISHED))
        expect(data.folders).toBe(folders.length - 1)
        for (const { path, count } of folders.slice(1)) {
            const inside = [...pages.keys()].filter((note) => note.startsWith(`${path}/`))
            expect(count, path).toBe(inside.length)
        }
    })

    test('has no note in the folder list, and a file of notes only for a folder with notes of its own', async () => {
        const list = await folderFile('data.json')
        expect(list).not.toContain('Rain barrel')
        expect(list).not.toContain('Welcome')
        const { folders } = await walk()
        const named = (await readdir(join(outDir ?? '', '-', 'folders'))).sort()
        expect(named).toEqual(
            [
                'data.json',
                ...folders.filter((one) => one.own > 0).map((one) => folderNotesFile(one.file))
            ].sort()
        )
        // A file name is the number of a folder of the list, and publishes nothing else.
        for (const name of named) expect(name).toMatch(/^(data|\d+)\.json$/u)
    })

    test('has no folder of the deny list and no folder with no published note', async () => {
        const { folders } = await walk()
        const paths = folders.map((folder) => folder.path)
        expect(paths).toContain('10 Garden')
        expect(paths.filter((path) => /^(80 Templates|90 Locked Shed)(\/|$)/u.test(path))).toEqual(
            []
        )
        expect(folders.filter((folder) => folder.count === 0)).toEqual([])
        const dir = join(outDir ?? '', '-', 'folders')
        for (const name of await readdir(dir)) {
            const text = await readFile(join(dir, name), 'utf8')
            expect(text, name).not.toContain('Locked Shed')
            expect(text, name).not.toContain('Winter plan')
        }
    })

    test('sorts the folders and the notes of each folder by number and by letter', async () => {
        const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
        const { folders } = await walk()
        for (const node of folders) {
            const names = node.folders.map((inside) => inside.name)
            expect(names, node.path).toEqual([...names].sort((one, two) => order.compare(one, two)))
            if (node.own === 0) continue
            const file = folderNotesFrom(JSON.parse(await folderFile(folderNotesFile(node.file))))
            const titles = notesOf(node.path, file.notes).map((note) => note.title)
            expect(titles, node.path).toEqual(
                [...titles].sort((one, two) => order.compare(one, two))
            )
        }
        expect(
            filteredTree(folderNodesOf((await treeData()).root), 'garden')?.count
        ).toBeGreaterThan(0)
    })

    // R138: the first opening of the folder tree loads the folder list (and,
    // later, the code of the drawer) within its budget with Brotli.
    test('keeps the folder list within the budget of the first opening of the folder tree', async () => {
        const bytes = brotliSize(new TextEncoder().encode(await folderFile('data.json')))
        expect(bytes).toBeGreaterThan(0)
        expect(bytes).toBeLessThanOrEqual(FIRST_FOLDERS_BROTLI)
    })

    test('is a page that search engines do not index, with its count of notes and no data in its HTML', async () => {
        const { page, source } = await treePage()
        expect(select('meta[name="robots"]', page)?.properties['content']).toBe('noindex, follow')
        expect(textOf(select('h1', page) ?? undefined)).toBe('Folders')
        expect(textOf(select('[data-folders-count]', page) ?? undefined)).toContain(
            `${pages.size.toLocaleString('en')} notes`
        )
        const root = select('[data-folders]', page)
        expect(root?.properties['dataFoldersData']).toBe('/-/folders/data.json')
        expect(select('[role="tree"]', page)).not.toBeNull()
        expect(select('input[data-folders-filter]', page)).not.toBeNull()
        // PERF-26: no folder and no note of the tree is in the page.
        expect(selectAll('[role="tree"] [role="treeitem"]', page)).toEqual([])
        expect(source).not.toContain('Rain barrel')
        expect(source).not.toContain('Field guide')
        expect(source).not.toContain('"version":2')
    })

    test('without a script, says so and links the library and the home page', async () => {
        const { source } = await treePage()
        const fallback = /<noscript>([\s\S]*?)<\/noscript>/u.exec(source)?.[1] ?? ''
        expect(fallback).toContain('href="/-/library"')
        expect(fallback).toContain('href="/"')
    })

    test('tells the page that its tree is its own, so that no pinned drawer stands beside it (issue 211)', async () => {
        const { source } = await treePage()
        expect(/<html[^>]*\sdata-folders-page/u.test(source)).toBe(true)
        expect(/<html[^>]*\sdata-folders-page/u.test(sources.get(BARREL) ?? '')).toBe(false)
    })

    test('opens from a plain link of the header of every page and from the home page', async () => {
        const home = fromHtml(await readFile(join(outDir ?? '', 'index.html'), 'utf8'))
        for (const page of [pageOf(BARREL), (await treePage()).page, home]) {
            const link = select('header a[data-folders-link]', page)
            expect(link?.properties['href']).toBe('/-/folders')
            // Issue 252: the menu button of a phone, the first control of the header, before the
            // logo.
            const menu = select('header > div > button:first-child[data-folders-menu]', page)
            expect(menu?.properties['ariaLabel']).toBe('Menu')
            expect(classOf(menu ?? ({ properties: {} } as Element))).toContain('sm:hidden')
        }
        expect(select('main a[href="/-/folders"]', home)).not.toBeNull()
    })

    // R219: the pages of the site are in the HTML of every page, in the popover that the menu
    // button opens with no script; the drawer takes them over with its script.
    test('has the pages of the site in the popover of the menu button, with no script', async () => {
        const home = fromHtml(await readFile(join(outDir ?? '', 'index.html'), 'utf8'))
        for (const page of [pageOf(BARREL), (await treePage()).page, home]) {
            const button = select('header button[data-folders-menu]', page)
            const menu = select('header [popover][data-site-menu]', page)
            expect(menu?.properties['id']).toBe('site-menu')
            expect(button?.properties['popoverTarget']).toBe('site-menu')
            const close = select('button[popovertargetaction="hide"]', menu ?? page)
            expect(close?.properties['popoverTarget']).toBe('site-menu')
            const links = selectAll('a', menu ?? page).map((link) => [
                textOf(link),
                link.properties['href']
            ])
            expect(links).toEqual([
                ['Maps', '/-/types/maps-of-content'],
                ['Note types', '/-/types'],
                ['Tags', '/-/tags'],
                ['Recent notes', '/-/recent'],
                ['About', 'https://www.dsebastien.net/about/'],
                ['Folders', '/-/folders']
            ])
            // The random note needs its script, so it is a button that shows with scripts only.
            const random = select('[data-site-pages] li > button[data-random-note]', page)
            expect(textOf(random)).toBe('Random note')
            const entry = selectAll('[data-site-pages] li', page).find(
                (item) => select('button[data-random-note]', item) !== undefined
            )
            expect(classOf(entry ?? ({ properties: {} } as Element))).toContain('noscript:hidden')
        }
    })

    // R219: a screen reader says which page of the menu is the open one.
    test('marks in the menu the page that the reader is on, and no other', async () => {
        for (const [file, marked] of [
            [join('-', 'types.html'), ['Note types']],
            [join('-', 'tags.html'), ['Tags']],
            [join('-', 'recent.html'), ['Recent notes']],
            [join('-', 'folders.html'), []],
            ['index.html', []]
        ] as const) {
            const page = fromHtml(await readFile(join(outDir ?? '', file), 'utf8'))
            const links = selectAll('[data-site-menu] a[aria-current="page"]', page)
            expect(links.map(textOf), file).toEqual([...marked])
        }
    })

    // R219: one tap to a random note from the home page, and from the end of every note.
    test('has the button of the random note under the search of the home page and at the end of a note', async () => {
        const home = fromHtml(await readFile(join(outDir ?? '', 'index.html'), 'utf8'))
        const places: [string, Root, string][] = [
            ['home', home, 'main form[role="search"] + p[data-random-place]'],
            ['a note', pageOf(ADA), '[data-read-next] + p[data-random-place]'],
            // A note with nothing to read next has the button right after its text.
            ['a note alone', pageOf(BRAM), 'article + p[data-random-place]']
        ]
        for (const [where, page, place] of places) {
            expect(textOf(select(`${place} > button[data-random-note]`, page)), where).toBe(
                'Random note'
            )
            expect(
                classOf(select(place, page) ?? ({ properties: {} } as Element)),
                where
            ).toContain('noscript:hidden')
            const parts = String(select('script[data-parts]', page)?.properties['dataParts'])
            expect(parts.split(' '), where).toContain('random')
        }
    })
})

/** The files that a module file imports with a static import: they load with it. */
function staticImports(code: string): string[] {
    return [...code.matchAll(/\b(?:from|import)\s*"\.\/([^"]+\.js)"/gu)].map(
        ([, file = '']) => file
    )
}

/**
 * The folder list of the real site with the Brotli of its host, measured on
 * 2026-12-12 (16,308 bytes, issue 211 slice 1): the fixture vault is far
 * smaller, so the budget of the first opening is also checked against it.
 */
const REAL_LIST_BROTLI = 16_308

// Issue 211, slice 2 (R147, budget R138): the drawer of the folders. A page holds its
// loader only; the drawer, its style and the rows of the tree load at the
// first opening, with the folder list, within 30,000 bytes with Brotli.
describe('the drawer of the folders', () => {
    const loaderOf = async (page: Root): Promise<{ file: string; code: string }> => {
        const files = selectAll('script[src]', page)
            .map((script) => String(script.properties['src']))
            .filter((src) => src.includes('FoldersLoader'))
        expect(files).toHaveLength(1)
        const file = (files[0] ?? '').replace(/^\//u, '')
        return { file, code: await readFile(join(outDir ?? '', file), 'utf8') }
    }

    test('has the Folders button name the folder and the path of the note on a note page, and nothing on the home page', async () => {
        const link = select('header a[data-folders-link]', pageOf(BARREL))
        expect(link?.properties['dataFoldersFolder']).toBe('10 Garden')
        expect(link?.properties['dataFoldersNote']).toBe(canonicalPath(BARREL))
        const home = fromHtml(await readFile(join(outDir ?? '', 'index.html'), 'utf8'))
        const plain = select('header a[data-folders-link]', home)
        expect(plain?.properties['href']).toBe('/-/folders')
        expect(plain?.properties['dataFoldersFolder']).toBeUndefined()
        expect(plain?.properties['dataFoldersNote']).toBeUndefined()
    })

    test('names the folder of a note at the root as an empty folder', () => {
        const root = [...pages.keys()].find((path) => !path.includes('/'))
        expect(root).toBeDefined()
        const link = select('header a[data-folders-link]', pageOf(root ?? ''))
        expect(link?.properties['dataFoldersFolder']).toBe('')
    })

    test('has a Folders entry in the More sheet of a note that clicks the button, and only a script shows it', () => {
        const entry = select(
            '[data-menu].note-more button[data-proxy="[data-folders-link]"]',
            pageOf(BARREL)
        )
        expect(textOf(entry ?? undefined)).toBe('Folders')
        expect(classOf(entry ?? ({ properties: {} } as Element))).toContain('note-menu-script')
    })

    test('loads its loader alone with the page: nothing of the tree, the drawer or the folder list', async () => {
        const page = pageOf(BARREL)
        expect(sources.get(BARREL)).not.toContain('folders-drawer')
        const { code } = await loaderOf(page)
        expect(code).not.toContain('folder-chevron')
        expect(code).not.toContain('Loading the folders')
        expect(code).not.toContain('/-/folders/data.json')
        for (const file of staticImports(code)) {
            const imported = await readFile(join(outDir ?? '', '_astro', file), 'utf8')
            expect(imported, file).not.toContain('folder-chevron')
            expect(imported, file).not.toContain('/-/folders/data.json')
        }
        // The one script that loads for the drawer is a few hundred bytes (R57).
        expect(brotliSize(new TextEncoder().encode(code))).toBeLessThan(900)
        // No style sheet of the drawer links from the page: its style is text of its module.
        expect(selectAll('link[rel="stylesheet"]', page)).toHaveLength(1)
    })

    test('loads at its first opening, with the folder list, within the budget of the first opening of the folder tree', async () => {
        const dir = outDir ?? ''
        const { code } = await loaderOf(pageOf(BARREL))
        const listed = /m\.f=\[([^\]]*)\]/u.exec(code)?.[1] ?? ''
        const withPage = new Set(staticImports(code).map((file) => `_astro/${file}`))
        const files = [...listed.matchAll(/"([^"]+)"/gu)]
            .map(([, file = '']) => file)
            .filter((file) => !withPage.has(file))
        const bundle = files.find((file) => file.includes('drawer-bundle')) ?? ''
        expect(files.filter((file) => file.endsWith('.css'))).toEqual([])
        const text = await readFile(join(dir, bundle), 'utf8')
        expect(text).toContain('.folders-panel')
        expect(text).toContain('.folder-row')
        // The current note is marked by more than its colour.
        expect(text).toContain('aria-current')
        const chunks = new Set(await readdir(join(dir, '_astro')))
        let bytes = 0
        for (const file of files) {
            const stable = withFixedHashes(await readFile(join(dir, file), 'utf8'), chunks)
            bytes += brotliSize(new TextEncoder().encode(stable.text))
        }
        const list = brotliSize(
            new TextEncoder().encode(await readFile(join(dir, '-', 'folders', 'data.json'), 'utf8'))
        )
        process.stdout.write(
            `folders: ${String(bytes)} bytes of code and ${String(list)} of fixture list at the first opening with Brotli\n`
        )
        expect(bytes).toBeGreaterThan(2_000)
        expect(bytes + list).toBeLessThanOrEqual(FIRST_FOLDERS_BROTLI)
        // And with the folder list of the real site.
        expect(bytes + REAL_LIST_BROTLI).toBeLessThanOrEqual(FIRST_FOLDERS_BROTLI)
    })

    test('keeps the place of a pinned drawer from the first paint: the head of every page marks the pin', async () => {
        const home = await readFile(join(outDir ?? '', 'index.html'), 'utf8')
        for (const source of [sources.get(BARREL) ?? '', home]) {
            expect(source).toContain(pinnedHeadScript)
        }
    })
})

// Issue 137: a plain link in the title band saves the Markdown form of the
// note, named after its title, with no script.
describe('download of the Markdown of a note page', () => {
    test('is a link of the title band to the download form, with the file name of the title', () => {
        const link = select('.title-band a[data-markdown-download]', pageOf(BARREL))
        expect(link?.properties['href']).toBe(
            '/-/md/10+Garden/Rain+barrel.md?download=Rain%20barrel.md'
        )
        expect(link?.properties['download']).toBe('Rain barrel.md')
        // One text for the name of the link and for its tooltip.
        expect(link?.properties['ariaLabel']).toBe('Download as Markdown')
        expect(link?.properties['title']).toBe('Download as Markdown')
        expect(textOf(select('[data-note-title]', pageOf(BARREL)) ?? undefined)).toBe('Rain barrel')
    })

    test('names the file after the display title, not the file name', () => {
        const link = select('.title-band a[data-markdown-download]', pageOf(BOOK))
        expect(link?.properties['download']).toBe('The Patient Gardener.md')
    })

    test('is on every note page', () => {
        for (const [path, page] of pages) {
            expect(selectAll('a[data-markdown-download]', page), path).toHaveLength(1)
        }
    })
})

// Issue 4 (R109): the reader mode is a style switch on the same HTML. Its
// controls are in the title band, next to the download, hidden until their
// script runs; the head shows the stored mode before any style.
describe('the reader mode of a note page', () => {
    test('has a toggle in the title band with its name, its pressed state and its key', () => {
        const toggle = select('.title-band button[data-reader-toggle="band"]', pageOf(BARREL))
        expect(toggle?.properties['ariaLabel']).toBe('Reader mode')
        expect(toggle?.properties['ariaPressed']).toBe('false')
        expect(toggle?.properties['ariaKeyShortcuts']).toBe('r')
        // It keeps its place from the first paint, invisible until its script runs (R57).
        expect(toggle?.properties['hidden']).toBeUndefined()
        expect(toggle?.properties['className']).toContain('invisible')
        // The header holds a second one, which the style sheet shows on a phone in the mode.
        const header = select('.site-header button[data-reader-toggle="header"]', pageOf(BARREL))
        expect(header?.properties['ariaLabel']).toBe('Reader mode')
        expect(header?.properties['className']).toContain('invisible')
        // The toggle, the download and Share share the row of the actions (issue 187).
        const actions = select('.title-band [data-note-actions]', pageOf(BARREL))
        expect(
            selectAll(
                ':scope > [data-reader-toggle], :scope > a, :scope > button',
                actions ?? undefined
            ).map((control) => control.properties['ariaLabel'])
        ).toEqual([
            'Reader settings',
            'Reader mode',
            'Download as Markdown',
            'Share',
            'More actions'
        ])
    })

    test('has the button and the panel of the settings, closed, with the defaults', () => {
        const page = pageOf(BARREL)
        const button = select('.title-band button[data-reader-settings]', page)
        expect(button?.properties['ariaControls']).toEqual(['reader-panel'])
        expect(button?.properties['ariaExpanded']).toBe('false')
        expect(button?.properties['hidden']).toBeUndefined()
        expect(button?.properties['className']).toContain('invisible')
        const panel = select('.title-band #reader-panel[data-reader-panel]', page)
        expect(panel?.properties['hidden']).toBe(true)
        expect(
            selectAll('input[data-reader-font]', page).map((input) => [
                input.properties['value'],
                input.properties['checked'] === true
            ])
        ).toEqual([
            ['sans', true],
            ['serif', false]
        ])
        expect(
            selectAll('[data-reader-step]', page).map((step) => [
                step.properties['dataReaderStep'],
                textOf(select('output', step) ?? undefined)
            ])
        ).toEqual([
            ['size', '18 px'],
            ['leading', '1.75'],
            ['width', '72 characters']
        ])
        expect(
            selectAll('[data-reader-change]', page).map((change) => change.properties['ariaLabel'])
        ).toEqual([
            'Smaller text',
            'Larger text',
            'Less line height',
            'More line height',
            'Narrower column',
            'Wider column'
        ])
    })

    test('ends the text with one plain line to the newsletter and the store, with no event', () => {
        const line = select('[data-reader-end]', pageOf(BARREL))
        expect(textOf(line ?? undefined)).toBe(
            'Thanks for reading. Get the newsletter or visit the store.'
        )
        expect(
            selectAll('a', line ?? pageOf(BARREL)).map((link) => link.properties['href'])
        ).toEqual([
            'https://www.dsebastien.net/#/portal/signup',
            'https://www.store.dsebastien.net/'
        ])
        for (const link of selectAll('a', line ?? pageOf(BARREL))) {
            expect(Object.keys(link.properties).filter((name) => name.startsWith('data'))).toEqual(
                []
            )
        }
        // After the text, out of what the search indexes.
        expect(select('[data-pagefind-body] [data-reader-end]', pageOf(BARREL))).toBeUndefined()
    })

    test('shows the stored mode in the head, before the style sheet', () => {
        const source = sources.get(BARREL) ?? ''
        const head = source.slice(0, source.indexOf('</head>'))
        const script = head.indexOf('localStorage.getItem("reader")')
        expect(script).toBeGreaterThan(0)
        expect(script).toBeLessThan(head.indexOf('rel="stylesheet"'))
    })

    test('is on every note page', () => {
        for (const [path, page] of pages) {
            expect(selectAll('[data-reader-toggle]', page), path).toHaveLength(2)
            expect(selectAll('[data-reader-end]', page), path).toHaveLength(1)
        }
    })
})

// Issue 187: the note header. The breadcrumb, the title, the dates and the
// actions are four parts of one grid; the page has one Share button with a
// menu, one More button with a sheet for a phone, and no share row.
describe('the note header of a note page', () => {
    test('has the breadcrumb, the title, the dates and the actions, in that order', () => {
        const band = select('.title-band > div', pageOf(BARREL))
        const parts = selectAll(
            ':scope > .nh-crumbs, :scope > h1, :scope > .nh-meta, :scope > .nh-actions',
            band ?? undefined
        )

        expect(parts.map((part) => (part.tagName === 'h1' ? 'h1' : classOf(part)[0]))).toEqual([
            'nh-crumbs',
            'h1',
            'nh-meta',
            'nh-actions'
        ])
        expect(
            select('.nh-crumbs nav[aria-label="Breadcrumb"]', band ?? pageOf(BARREL))
        ).toBeDefined()
        const meta = select(':scope > .nh-meta', band ?? pageOf(BARREL))
        expect(select(':scope > [data-note-dates]', meta ?? pageOf(BARREL))).toBeDefined()
    })

    test('has one Share button with a menu of the four networks and Copy link', () => {
        const page = pageOf(BARREL)
        const button = select('.title-band button[data-share]', page)

        expect(selectAll('[data-share]', page)).toHaveLength(1)
        expect(button?.properties['ariaLabel']).toBe('Share')
        expect(button?.properties['title']).toBe('Share')
        expect(button?.properties['ariaExpanded']).toBe('false')
        expect(button?.properties['popoverTarget']).toBe('share-menu')
        expect(button?.properties['dataTitle']).toBe('Rain barrel')
        // The address of the page at the canonical host, with no query.
        expect(button?.properties['dataUrl']).toBe(
            `https://notes.dsebastien.net${canonicalPath(BARREL)}`
        )
        const menu = select('#share-menu[popover][data-menu]', page)
        const links = selectAll(':scope > a', menu ?? undefined)
        expect(links.map((link) => textOf(link))).toEqual(['X', 'LinkedIn', 'Bluesky', 'Facebook'])
        for (const link of links) {
            expect(link.properties['target']).toBe('_blank')
            expect(link.properties['rel']).toEqual(['noopener', 'noreferrer'])
            expect(String(link.properties['href'])).toContain(
                encodeURIComponent(`https://notes.dsebastien.net${canonicalPath(BARREL)}`)
            )
        }
        expect(textOf(select(':scope > button[data-copy]', menu ?? undefined) ?? undefined)).toBe(
            'Copy link'
        )
    })

    test('has a More button with a sheet of every action, and no share row', () => {
        const page = pageOf(HEADINGS)
        const more = select('.title-band button[data-more]', page)

        expect(more?.properties['ariaLabel']).toBe('More actions')
        expect(more?.properties['popoverTarget']).toBe('more-sheet')
        expect(more?.properties['ariaExpanded']).toBe('false')
        const sheet = select('#more-sheet[popover][data-menu]', page)
        expect(
            selectAll(':scope > button, :scope > a', sheet ?? undefined).map((item) => textOf(item))
        ).toEqual([
            'On this page',
            'Properties',
            'Folders',
            'Reader mode',
            'Reader settings',
            'Download as Markdown'
        ])
        expect(selectAll('[data-share-links], [data-share-end]', page)).toEqual([])
        // The download link of the band stays the only one of its kind.
        expect(selectAll('a[data-markdown-download]', page)).toHaveLength(1)
    })
})
