import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import {
    LinkIndex,
    linkPathOfDestination,
    linkPathsOf,
    linksOf,
    pinNotReadyLinks,
    sameLinks,
    wikilinksOf
} from './links.ts'
import type { NoteLink } from './links.ts'

// The rules for the links of a note (documentation/Canonical Form.md, section
// "The links of a note" and "The attachments of a note"). The Rust implementation reads the same cases
// (`cli/src/links.rs`), so both must give the result that the file states.
const CASES = fileURLToPath(new URL('../../../../fixtures/canonical/links.json', import.meta.url))

interface Cases {
    linkPaths: { name: string; text: string; linkPaths: string[] }[]
    targets: {
        files: string[]
        cases: { name: string; from: string; link: string; target: string | null }[]
    }
    links: {
        name: string
        files: string[]
        guarded: string[]
        from: string
        text: string
        links: NoteLink[]
        attachments: NoteLink[]
    }[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const cases = (await Bun.file(CASES).json()) as Cases

describe('link paths of a note', () => {
    test.each(cases.linkPaths.map((entry) => [entry.name, entry] as const))(
        '%s',
        (_name, entry) => {
            expect(linkPathsOf(entry.text)).toEqual(entry.linkPaths)
        }
    )
})

// What the build reads to show a link. The build and the tool read a link in
// the same way, because both call these functions.
describe('wikilinks of a line', () => {
    test('each link has its place, its link path and the text that a reader sees', () => {
        expect(
            wikilinksOf('See [[Alpha]], ![[Beta#Part]] and [[Folder/Gamma|the third]].')
        ).toEqual([
            { start: 4, end: 13, linkPath: 'Alpha', text: 'Alpha', embed: false },
            { start: 15, end: 29, linkPath: 'Beta', text: 'Beta#Part', embed: true },
            { start: 34, end: 60, linkPath: 'Folder/Gamma', text: 'the third', embed: false }
        ])
    })

    test('a link into the note itself has an empty link path and its text', () => {
        expect(wikilinksOf('[[#Part one]]')).toEqual([
            { start: 0, end: 13, linkPath: '', text: '#Part one', embed: false }
        ])
    })

    test('a link in a table has its text without the backslash', () => {
        expect(wikilinksOf('| [[Alpha\\|a]] |')).toEqual([
            { start: 2, end: 14, linkPath: 'Alpha', text: 'a', embed: false }
        ])
    })

    test('a mark before a bracket that opens no link is no embed', () => {
        expect(wikilinksOf('![[[Alpha]]')).toEqual([
            { start: 2, end: 11, linkPath: 'Alpha', text: 'Alpha', embed: false }
        ])
        expect(wikilinksOf('[[Alpha]]![[Beta]]').map((link) => link.embed)).toEqual([false, true])
    })
})

describe('link path of a Markdown destination', () => {
    test('a file of the vault has its decoded path up to the hash', () => {
        expect(linkPathOfDestination('Folder/Beta%20one.md#part')).toBe('Folder/Beta one.md')
    })

    test.each(['', '#part', 'https://example.org/a.md', 'mailto:a@example.org'])(
        '"%s" is not a file of the vault',
        (destination) => {
            expect(linkPathOfDestination(destination)).toBeUndefined()
        }
    )
})

describe('target of a link path', () => {
    const index = new LinkIndex(cases.targets.files)

    test.each(cases.targets.cases.map((entry) => [entry.name, entry] as const))(
        '%s',
        (_name, entry) => {
            expect(index.targetOf(entry.link, entry.from) ?? null).toBe(entry.target)
        }
    )

    test('the order in which the notes are given changes nothing', () => {
        const reversed = new LinkIndex([...cases.targets.files].reverse())
        for (const entry of cases.targets.cases) {
            expect(reversed.targetOf(entry.link, entry.from) ?? null, entry.name).toBe(entry.target)
        }
    })

    test('the index built in parts gives every target of the index built at once, and gives turns (R124)', async () => {
        let now = 0
        let given = 0
        const ticking = {
            // One millisecond at each read: a turn every 50 files or so.
            clock: () => (now += 1),
            turn: () => {
                given += 1
                return Promise.resolve()
            }
        }
        const files = [...cases.targets.files]
        for (let index = 0; index < 200; index += 1) {
            files.push(`Many/Note ${String(index)}.md`)
        }
        const inParts = await LinkIndex.inParts(files, ticking)
        const atOnce = new LinkIndex(files)
        for (const entry of cases.targets.cases) {
            expect(inParts.targetOf(entry.link, entry.from) ?? null, entry.name).toBe(entry.target)
        }
        for (const link of ['Note 7', 'Many/Note 12', 'note 199.md']) {
            expect(inParts.targetOf(link, 'x.md')).toBe(atOnce.targetOf(link, 'x.md'))
        }
        expect(inParts).toEqual(atOnce)
        expect(given).toBeGreaterThanOrEqual(2)
    })

    test('every file of the list exists for a case to find', () => {
        for (const entry of cases.targets.cases) {
            expect(cases.targets.files, entry.name).toContain(entry.from)
            if (entry.target !== null) {
                expect(cases.targets.files, entry.name).toContain(entry.target)
            }
        }
    })
})

describe('links of a note', () => {
    test.each(cases.links.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const targets = linksOf(
            entry.text,
            entry.from,
            new LinkIndex(entry.files),
            new Set(entry.guarded)
        )
        expect(targets).toEqual({ links: entry.links, files: entry.attachments })
    })

    test('two lists are the same only with the same items in the same order', () => {
        const one = { link: 'Alpha', path: 'Alpha.md' }
        const two = { link: 'Beta', path: 'Folder/Beta.md' }
        expect(sameLinks([], [])).toBe(true)
        expect(sameLinks([one, two], [{ ...one }, { ...two }])).toBe(true)
        expect(sameLinks([one, two], [two, one])).toBe(false)
        expect(sameLinks([one], [one, two])).toBe(false)
        expect(sameLinks([one], [{ link: 'Alpha', path: 'Other/Alpha.md' }])).toBe(false)
        expect(sameLinks([one], [{ link: 'alpha', path: 'Alpha.md' }])).toBe(false)
    })

    test('the shared file has cases of each kind', () => {
        expect(cases.linkPaths.length).toBeGreaterThan(12)
        expect(cases.targets.cases.length).toBeGreaterThan(25)
        expect(cases.links.length).toBeGreaterThan(2)
        expect(cases.links.some((entry) => entry.attachments.length > 0)).toBe(true)
    })
})

describe('the links to a note that is not ready (issue 264, R177)', () => {
    const items: NoteLink[] = [
        { link: 'Kept', path: 'A/Kept.md' },
        { link: 'Late', path: 'A/Late.md' }
    ]
    const notReady = new Set(['A/Late.md'])

    test('an item to that note is the item of the stored entry or none', () => {
        expect(pinNotReadyLinks(items, notReady, [items[1] as NoteLink])).toEqual(items)
        expect(pinNotReadyLinks(items, notReady, [])).toEqual([items[0] as NoteLink])
        expect(pinNotReadyLinks(items, notReady, undefined)).toEqual([items[0] as NoteLink])
        expect(pinNotReadyLinks(items, new Set(), undefined)).toEqual(items)
    })

    test('an item is its two fields: a stored item with another link text is not that item', () => {
        const other: NoteLink = { link: 'Late, again', path: 'A/Late.md' }
        expect(pinNotReadyLinks(items, notReady, [other])).toEqual([items[0] as NoteLink])
    })
})
