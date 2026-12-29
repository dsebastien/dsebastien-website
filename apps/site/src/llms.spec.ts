import { describe, expect, test } from 'bun:test'
import {
    LLMS_PART_ENTRIES,
    LLMS_PATH,
    llmsIndexesOf,
    llmsIndexPath,
    llmsIndexText,
    llmsLinksOf,
    llmsText,
    type LlmsNote
} from './llms.ts'

const ORIGIN = 'https://notes.example'

function note(vaultPath: string, type?: string, extra: Partial<LlmsNote> = {}): LlmsNote {
    return {
        vaultPath,
        ...(type === undefined ? {} : { type: { name: type, many: `${type} label` } }),
        title: vaultPath.slice(vaultPath.lastIndexOf('/') + 1, -'.md'.length),
        description: `About ${vaultPath}.`,
        updated: '2031-03-05',
        ...extra
    }
}

describe('the path of an index for agents', () => {
    test('follows the type hub under /-/llms/, with the number of a later part after a dot', () => {
        expect(llmsIndexPath({ kind: 'type', key: 'movies' }, 1)).toBe('/-/llms/types/movies.txt')
        expect(llmsIndexPath({ kind: 'type', key: 'movies' }, 2)).toBe('/-/llms/types/movies.2.txt')
        expect(llmsIndexPath({ kind: 'other', key: 'other' }, 1)).toBe('/-/llms/other.txt')
        expect(llmsIndexPath({ kind: 'other', key: 'other' }, 3)).toBe('/-/llms/other.3.txt')
    })

    test('refuses a name that is not the canonical name of a note type', () => {
        expect(() => llmsIndexPath({ kind: 'type', key: '../x' }, 1)).toThrow()
        expect(() => llmsIndexPath({ kind: 'type', key: 'movies' }, 0)).toThrow()
    })
})

describe('the indexes for agents', () => {
    test('give one index per note type in the order of the names, then the notes with no type', () => {
        const indexes = llmsIndexesOf(
            [note('B/Two.md', 'movies'), note('A/One.md', 'books'), note('C/Three.md')],
            new Map([['movies', 'Movies']])
        )
        expect(indexes.map((index) => [index.path, index.label, index.entries.length])).toEqual([
            ['/-/llms/types/books.txt', 'books label', 1],
            ['/-/llms/types/movies.txt', 'Movies', 1],
            ['/-/llms/other.txt', 'Other notes', 1]
        ])
    })

    test('sort the entries by their vault paths, in the order of the code points', () => {
        const [index] = llmsIndexesOf(
            ['b.md', 'B.md', 'a b.md', 'é.md', 'a.md'].map((path) => note(path, 'movies')),
            new Map()
        )
        expect(index?.entries.map((entry) => entry.vaultPath)).toEqual([
            'B.md',
            'a b.md',
            'a.md',
            'b.md',
            'é.md'
        ])
    })

    test(`split a type into parts of at most ${String(LLMS_PART_ENTRIES)} entries`, () => {
        const notes = Array.from({ length: 2 * LLMS_PART_ENTRIES + 1 }, (_, index) =>
            note(`N/${String(index).padStart(5, '0')}.md`, 'quotes')
        )
        const indexes = llmsIndexesOf(notes, new Map())
        expect(
            indexes.map((index) => [index.path, index.part, index.parts, index.entries.length])
        ).toEqual([
            ['/-/llms/types/quotes.txt', 1, 3, LLMS_PART_ENTRIES],
            ['/-/llms/types/quotes.2.txt', 2, 3, LLMS_PART_ENTRIES],
            ['/-/llms/types/quotes.3.txt', 3, 3, 1]
        ])
        expect(indexes[1]?.entries[0]?.vaultPath).toBe(
            `N/${String(LLMS_PART_ENTRIES).padStart(5, '0')}.md`
        )
    })

    test('give no index when there is no note', () => {
        expect(llmsIndexesOf([], new Map())).toEqual([])
    })
})

describe('the text of an index', () => {
    test('lists the title, the Markdown URL, the description and the date of each note', () => {
        const [index] = llmsIndexesOf(
            [
                note('20 Library/The Lantern Keeper (2019).md', 'movies', {
                    title: 'The Lantern Keeper',
                    description: 'A film about a lighthouse.'
                }),
                note('20 Library/No date.md', 'movies', { updated: undefined }),
                note('20 Library/Posted.md', 'movies', {
                    original: 'https://www.example/posted/'
                }),
                note('20 Library/Posted, no date.md', 'movies', {
                    updated: undefined,
                    original: 'https://www.example/no-date/'
                })
            ],
            new Map([['movies', 'Movies']])
        )
        if (index === undefined) throw new Error('no index')
        expect(llmsIndexText(index, ORIGIN)).toBe(
            [
                '# Movies',
                '',
                '> The 4 published notes of the type Movies on Sébastien’s Notes, in the order of their paths. Each entry gives the title of a note, its Markdown URL, its description, the date of its last update, and the URL of its original when the main site publishes it.',
                '',
                'The page of the type: https://notes.example/-/types/movies',
                '',
                '## Notes',
                '',
                '- [No date](https://notes.example/-/md/20+Library/No+date.md): About 20 Library/No date.md.',
                '- [Posted, no date](https://notes.example/-/md/20+Library/Posted%2C+no+date.md): About 20 Library/Posted, no date.md. (original: https://www.example/no-date/)',
                '- [Posted](https://notes.example/-/md/20+Library/Posted.md): About 20 Library/Posted.md. (updated 2031-03-05; original: https://www.example/posted/)',
                '- [The Lantern Keeper](https://notes.example/-/md/20+Library/The+Lantern+Keeper+(2019).md): A film about a lighthouse. (updated 2031-03-05)',
                ''
            ].join('\n')
        )
        expect(llmsLinksOf(llmsIndexText(index, ORIGIN))).toEqual([
            'https://notes.example/-/md/20+Library/No+date.md',
            'https://notes.example/-/md/20+Library/Posted%2C+no+date.md',
            'https://notes.example/-/md/20+Library/Posted.md',
            'https://notes.example/-/md/20+Library/The+Lantern+Keeper+(2019).md'
        ])
    })

    test('names the part and keeps a title, a description and a link on one line each', () => {
        const notes = Array.from({ length: LLMS_PART_ENTRIES + 1 }, (_, index) =>
            note(`N/${String(index).padStart(5, '0')}.md`)
        )
        notes.push(
            note('N/x.md', undefined, {
                title: 'A [bracket]\nand a line',
                description: 'Two\n  lines.'
            }),
            note('N/Open (paren.md')
        )
        const [, second] = llmsIndexesOf(notes, new Map())
        if (second === undefined) throw new Error('no second part')
        const text = llmsIndexText(second, ORIGIN)
        expect(text.split('\n')[0]).toBe('# Other notes, part 2 of 2')
        expect(text).toContain('The page of the list: https://notes.example/-/other\n')
        expect(text).toContain(
            '- [A \\[bracket\\] and a line](https://notes.example/-/md/N/x.md): Two lines. (updated 2031-03-05)'
        )
        expect(text).toContain('- [Open (paren](<https://notes.example/-/md/N/Open+(paren.md>):')
        expect(llmsLinksOf(text)).toContain('https://notes.example/-/md/N/Open+(paren.md')
        expect(llmsLinksOf(text)).toContain('https://notes.example/-/md/N/x.md')
    })

    test('escapes the label of a type in the heading and in the summary of an index', () => {
        const [index] = llmsIndexesOf(
            [note('N/A.md', 'movies')],
            new Map([['movies', 'M [x](https://evil.example)']])
        )
        if (index === undefined) throw new Error('no index')
        const text = llmsIndexText(index, ORIGIN)
        expect(text.split('\n')[0]).toBe('# M \\[x\\](https://evil.example)')
        expect(text).toContain('of the type M \\[x\\](https://evil.example) on')
        expect(llmsLinksOf(text)).toEqual(['https://notes.example/-/md/N/A.md'])
    })

    test('escapes a backtick, so no code span forms across a link', () => {
        const [index] = llmsIndexesOf(
            [note('N/A.md', 'movies', { title: 'a `b', description: 'c` d' })],
            new Map([['movies', 'Movies']])
        )
        if (index === undefined) throw new Error('no index')
        expect(llmsIndexText(index, ORIGIN)).toContain(
            '- [a \\`b](https://notes.example/-/md/N/A.md): c\\` d'
        )
    })

    // Review of issue 10: a title or a description never makes a link of its own.
    test('escapes the signs of a link in a title, a description and the name of an index', () => {
        const [index] = llmsIndexesOf(
            [
                note('N/Probe.md', 'movies', {
                    title: 'T](https://evil.example)',
                    description: 'see [x](https://evil.example) <https://evil.example> a\\'
                }),
                note('N/Slash.md', 'movies', { title: 'ends with \\', description: 'x' })
            ],
            new Map([['movies', 'Two\nlines']])
        )
        if (index === undefined) throw new Error('no index')
        const text = llmsIndexText(index, ORIGIN)
        expect(text.split('\n')[0]).toBe('# Two lines')
        expect(text).toContain(
            '- [T\\](https://evil.example)](https://notes.example/-/md/N/Probe.md): see \\[x\\](https://evil.example) \\<https://evil.example> a\\\\ (updated 2031-03-05)\n'
        )
        expect(text).toContain('- [ends with \\\\](https://notes.example/-/md/N/Slash.md): x')
        expect(llmsLinksOf(text)).toEqual([
            'https://notes.example/-/md/N/Probe.md',
            'https://notes.example/-/md/N/Slash.md'
        ])
        const main = llmsText(
            {
                summary: 'S',
                entryPoints: [
                    { title: 'Home', path: '/', description: '[x](https://evil.example)' }
                ],
                typeHubs: [],
                indexes: [index]
            },
            ORIGIN
        )
        expect(main).toContain('- [Home](https://notes.example/): \\[x\\](https://evil.example)\n')
        expect(llmsLinksOf(main)).toEqual([
            'https://notes.example/',
            'https://notes.example/-/llms/types/movies.txt'
        ])
    })
})

describe('llms.txt', () => {
    const indexes = llmsIndexesOf(
        [
            ...Array.from({ length: LLMS_PART_ENTRIES + 1 }, (_, index) =>
                note(`Q/${String(index).padStart(5, '0')}.md`, 'quotes')
            ),
            note('M/Film.md', 'movies')
        ],
        new Map([
            ['movies', 'Movies'],
            ['quotes', 'Quotes']
        ])
    )
    const text = llmsText(
        {
            summary: 'Connected notes.',
            entryPoints: [
                { title: 'Home', path: '/', description: 'The home page.' },
                { title: 'Search', path: '/-/search', description: 'Search the notes.' }
            ],
            typeHubs: [{ title: 'Movies', path: '/-/types/movies', description: 'The movies.' }],
            indexes
        },
        ORIGIN
    )

    // Issue 218: the endpoint is named in the text, never as a link: a link of this file must lead to a page or a file.
    test('names the search endpoint for agents, with the address on the origin', () => {
        expect(text).toContain(
            `Search the titles and the aliases of the notes: \`https://notes.example/.well-known/search?q=<query>\` answers Markdown, with at most 20 notes as links.`
        )
        expect(llmsLinksOf(text).some((url) => url.includes('well-known'))).toBe(false)
    })

    // Issue 217: the three ways to the Markdown of a note, and the indexes keep the `/-/md/` links.
    test('names the three ways to the Markdown of a note', () => {
        expect(text).toContain('`https://notes.example/-/md/<path>.md`')
        expect(text).toContain('canonical URL of a note with the header `Accept: text/markdown`')
        expect(text).toContain(
            '`https://notes.example/<path>.md`, the canonical URL with `.md` at its end'
        )
    })

    test('is at the root of the site', () => {
        expect(LLMS_PATH).toBe('/llms.txt')
    })

    test('escapes the summary, so it makes no link', () => {
        const main = llmsText(
            { summary: 'S [x](https://evil.example)', entryPoints: [], typeHubs: [], indexes: [] },
            ORIGIN
        )
        expect(main).toContain('\n> S \\[x\\](https://evil.example)\n')
        expect(llmsLinksOf(main)).toEqual([])
    })

    test('has the name of the site, the summary, the Markdown forms, then the links', () => {
        expect(text).toBe(
            [
                '# Sébastien’s Notes',
                '',
                '> Connected notes.',
                '',
                'Each note has a Markdown form: `https://notes.example/-/md/<path>.md`, where `https://notes.example/<path>` is the canonical URL of the note. A request for the canonical URL of a note with the header `Accept: text/markdown` gets the same Markdown. So does a request for `https://notes.example/<path>.md`, the canonical URL with `.md` at its end, unless the request asks for HTML first: a browser is led to the page. The indexes below list every published note, one file per note type, with the title, the Markdown URL, the description and the date of the last update of each, and the URL of its original when the main site publishes it.',
                '',
                'Search the titles and the aliases of the notes: `https://notes.example/.well-known/search?q=<query>` answers Markdown, with at most 20 notes as links.',
                '',
                '## Entry points',
                '',
                '- [Home](https://notes.example/): The home page.',
                '- [Search](https://notes.example/-/search): Search the notes.',
                '',
                '## Note types',
                '',
                '- [Movies](https://notes.example/-/types/movies): The movies.',
                '',
                '## Indexes by note type',
                '',
                '- [Movies](https://notes.example/-/llms/types/movies.txt): 1 note',
                '- [Quotes, part 1 of 2](https://notes.example/-/llms/types/quotes.txt): notes 1 to 1,000 of 1,001',
                '- [Quotes, part 2 of 2](https://notes.example/-/llms/types/quotes.2.txt): notes 1,001 to 1,001 of 1,001',
                ''
            ].join('\n')
        )
    })

    // Issue 23: the text on the MCP server comes before the lists of links.
    test('has a section on the MCP server when the build gives its text', () => {
        const site = {
            summary: 'S',
            entryPoints: [{ title: 'Home', path: '/', description: 'The home page.' }],
            typeHubs: [],
            indexes: []
        }
        const main = llmsText(site, ORIGIN, 'A server that only reads.')
        expect(main).toContain(
            'as links.\n\n## MCP server\n\nA server that only reads.\n\n## Entry points\n\n- [Home]'
        )
        expect(llmsText(site, ORIGIN)).not.toContain('MCP')
    })

    test('links only to the origin of the site', () => {
        expect(llmsLinksOf(text).every((link) => link.startsWith(`${ORIGIN}/`))).toBe(true)
        expect(llmsLinksOf(text)).toHaveLength(6)
    })
})

describe('the canvases in llms.txt (issue 172)', () => {
    const main = llmsText(
        {
            summary: 'Connected notes.',
            entryPoints: [],
            typeHubs: [],
            indexes: [],
            canvases: [
                {
                    title: 'Zeta [board]',
                    vaultPath: 'Z/Zeta [board].canvas.md',
                    description: 'The canvas Zeta.',
                    updated: '2031-04-02'
                },
                {
                    title: 'Garden board',
                    vaultPath: 'Field guide/Garden board.canvas.md',
                    description: 'The canvas Garden board.',
                    updated: '2031-04-01'
                }
            ]
        },
        ORIGIN
    )

    test('list each canvas by its Markdown form, in the order of the vault paths', () => {
        expect(main).toEndWith(
            [
                '## Canvases',
                '',
                '- [Garden board](https://notes.example/-/md/Field+guide/Garden+board.canvas.md): The canvas Garden board. (updated 2031-04-01)',
                '- [Zeta \\[board\\]](https://notes.example/-/md/Z/Zeta+%5Bboard%5D.canvas.md): The canvas Zeta. (updated 2031-04-02)',
                ''
            ].join('\n')
        )
    })

    test('say that a canvas has a Markdown form too', () => {
        expect(main).toContain(
            'Each canvas has a Markdown form too: `https://notes.example/-/md/<path>.canvas.md`, where `https://notes.example/<path>.canvas` is the address of its page; it says what the page shows. `https://notes.example/<path>.canvas.md` gives it too, as for a note.'
        )
    })

    test('give no section and no sentence of canvases when the site has none', () => {
        const none = llmsText(
            { summary: 'S', entryPoints: [], typeHubs: [], indexes: [], canvases: [] },
            ORIGIN
        )
        expect(none).not.toContain('anvas')
    })
})
