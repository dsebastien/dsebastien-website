import { describe, expect, test } from 'bun:test'
import type { FolderList } from './folder-lists.ts'
import {
    libraryOf,
    tagListsOf,
    typeHubsOf,
    type ListedNote,
    type NoteList
} from './generated-pages.ts'
import { folderForm, homeForm, libraryForm, listForm } from './page-forms.ts'
import { SITE_NAME } from './site.ts'

// Issue 215: the Markdown forms of the home page and of the lists. Invented
// notes only.

const ORIGIN = 'https://notes.example'

const MOVIE = { name: 'movies', one: 'Movie', many: 'Movies', media: true }
const BOOK = { name: 'books', one: 'Book', many: 'Books', media: false }

function listed(title: string, folder: string, type?: typeof MOVIE): ListedNote {
    return {
        vaultPath: `${folder}/${title}.md`,
        path: `/${folder.replaceAll(' ', '+')}/${title.replaceAll(' ', '+')}`,
        title,
        type
    }
}

const NOTES = [
    listed('Rain on the [roof]', '20 Films', MOVIE),
    listed('Quiet harbor', '20 Films', MOVIE),
    listed('Seed keeping', '30 Shelf', BOOK)
]

const RECENT: NoteList = {
    kind: 'recent',
    key: 'added',
    label: 'Recently added',
    count: 2,
    indexed: true,
    media: false,
    filters: [
        { label: 'All', path: '/-/recent/added' },
        { label: 'Movies', path: '/-/recent/added/movies' }
    ],
    pages: [
        {
            number: 1,
            path: '/-/recent/added',
            title: 'Recently added',
            description: 'The notes most recently added.',
            notes: [
                {
                    ...listed('Quiet harbor', '20 Films', MOVIE),
                    date: { datetime: '2031-05-02', shown: 'May 2, 2031' }
                }
            ],
            children: [],
            indexed: true,
            start: 1
        }
    ]
}

describe('the Markdown form of the home page', () => {
    test('names the site, its type hubs, the library, the recent lists and llms.txt', () => {
        const hubs = typeHubsOf(NOTES)
        const text = homeForm(
            {
                typeHubs: hubs,
                otherNotes: undefined,
                recentLists: [RECENT],
                library: libraryOf(hubs)
            },
            ORIGIN
        )
        expect(text.startsWith(`# ${SITE_NAME}\n\n> `)).toBe(true)
        expect(text).toContain(`${ORIGIN}/llms.txt`)
        expect(text).toContain(`- [Movies](${ORIGIN}/-/types/movies): 2 notes\n`)
        expect(text).toContain(`- [Books](${ORIGIN}/-/types/books): 1 note\n`)
        expect(text).toContain(`- [Library](${ORIGIN}/-/library)`)
        expect(text).toContain(`- [Recently added](${ORIGIN}/-/recent/added)`)
    })

    test('has no library line when no hub is a media type', () => {
        const hubs = typeHubsOf([listed('Seed keeping', '30 Shelf', BOOK)])
        const text = homeForm(
            { typeHubs: hubs, otherNotes: undefined, recentLists: [], library: libraryOf(hubs) },
            ORIGIN
        )
        expect(text).not.toContain('/-/library')
    })
})

describe('the Markdown form of a list', () => {
    test('a type hub gives its title and its notes in order, with absolute addresses', () => {
        const movies = typeHubsOf(NOTES).find((hub) => hub.key === 'movies')
        const page = movies?.pages[0]
        if (movies === undefined || page === undefined) throw new Error('no hub')
        const text = listForm(movies, page, ORIGIN)
        expect(text.startsWith('# Movies\n\n> Movies of ')).toBe(true)
        expect(text).toContain(
            `## Notes\n\n1. [Quiet harbor](${ORIGIN}/20+Films/Quiet+harbor)\n2. [Rain on the \\[roof\\]](${ORIGIN}/20+Films/Rain+on+the+[roof])\n`
        )
        expect(text).not.toContain('## Pages')
    })

    test('a page of a long list names every page of it', () => {
        const many = Array.from({ length: 101 }, (_, index) =>
            listed(`Note ${String(index).padStart(3, '0')}`, '20 Films', MOVIE)
        )
        const [movies] = typeHubsOf(many)
        const page = movies?.pages[1]
        if (movies === undefined || page === undefined) throw new Error('no second page')
        const text = listForm(movies, page, ORIGIN)
        expect(text.startsWith('# Movies, page 2 of 2\n')).toBe(true)
        expect(text).toContain('101. [Note 100]')
        expect(text).toContain(
            `- [Page 1](${ORIGIN}/-/types/movies)\n- [Page 2](${ORIGIN}/-/types/movies/page/2)\n`
        )
    })

    test('a tag page names its nested tags', () => {
        const tagged = (note: ListedNote, tags: string[]) => ({
            note,
            tags: new Map(tags.map((tag) => [tag, tag]))
        })
        const lists = tagListsOf([
            tagged(NOTES[0] ?? listed('x', 'y'), ['garden', 'garden/rain']),
            tagged(NOTES[1] ?? listed('x', 'y'), ['garden'])
        ])
        const garden = lists.find((list) => list.key === 'garden')
        const page = garden?.pages[0]
        if (garden === undefined || page === undefined) throw new Error('no tag page')
        const text = listForm(garden, page, ORIGIN)
        expect(text.startsWith('# #garden\n')).toBe(true)
        expect(text).toContain(`## Nested tags\n\n- [#garden/rain](${ORIGIN}/-/tags/garden/rain)\n`)
    })

    test('a recent list gives the date of each note and its filters', () => {
        const page = RECENT.pages[0]
        if (page === undefined) throw new Error('no page')
        const text = listForm(RECENT, page, ORIGIN)
        expect(text).toContain(
            `1. [Quiet harbor](${ORIGIN}/20+Films/Quiet+harbor) (added 2031-05-02)\n`
        )
        expect(text).toContain(
            `## By note type\n\n- [All](${ORIGIN}/-/recent/added)\n- [Movies](${ORIGIN}/-/recent/added/movies)\n`
        )
    })

    test('the library gives its type hubs', () => {
        const text = libraryForm(libraryOf(typeHubsOf(NOTES)), ORIGIN)
        expect(text.startsWith('# Library\n\n> The library of ')).toBe(true)
        expect(text).toContain(`- [Movies](${ORIGIN}/-/types/movies): 2 notes\n`)
        expect(text).not.toContain('Books')
    })
})

describe('the Markdown form of the list of a folder', () => {
    test('gives its folders and its notes, with absolute addresses', () => {
        const folder: FolderList = {
            path: '20 Films',
            name: '20 Films',
            folders: [{ href: '/20+Films/Shorts', title: 'Shorts' }],
            notes: [
                {
                    key: '20 Films/Quiet harbor.md',
                    href: '/20+Films/Quiet+harbor',
                    title: 'Quiet harbor',
                    canvas: false
                },
                {
                    key: '20 Films/Plan.canvas',
                    href: '/20+Films/Plan.canvas',
                    title: 'Plan',
                    canvas: true
                }
            ]
        }
        const text = folderForm(folder, ORIGIN)
        expect(text.startsWith('# 20 Films\n')).toBe(true)
        expect(text).toContain(`## Folders\n\n- [Shorts](${ORIGIN}/20+Films/Shorts)\n`)
        expect(text).toContain(
            `## Notes\n\n- [Quiet harbor](${ORIGIN}/20+Films/Quiet+harbor)\n- [Plan](${ORIGIN}/20+Films/Plan.canvas) (canvas)\n`
        )
    })
})
