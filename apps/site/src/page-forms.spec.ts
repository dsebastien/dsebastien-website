import { describe, expect, test } from 'bun:test'
import { libraryOf, typeHubsOf, type ListedNote, type NoteList } from './generated-pages.ts'
import { homeForm } from './page-forms.ts'
import { SITE_NAME } from './site.ts'

// Issue 215: the Markdown form of the home page. Invented notes only.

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
                library: libraryOf(hubs),
                startHere: [{ path: '/10+Garden/Pond', title: 'Pond' }]
            },
            ORIGIN
        )
        expect(text.startsWith(`# ${SITE_NAME}\n\n> `)).toBe(true)
        expect(text).toContain(`${ORIGIN}/llms.txt`)
        expect(text).toContain(`## Start here\n\n- [Pond](${ORIGIN}/10+Garden/Pond)\n`)
        expect(text).toContain(`- [Movies](${ORIGIN}/-/types/movies): 2 notes\n`)
        expect(text).toContain(`- [Books](${ORIGIN}/-/types/books): 1 note\n`)
        expect(text).toContain(`- [Library](${ORIGIN}/-/library)`)
        expect(text).toContain(`- [Recently added](${ORIGIN}/-/recent/added)`)
    })

    test('has no library line when no hub is a media type', () => {
        const hubs = typeHubsOf([listed('Seed keeping', '30 Shelf', BOOK)])
        const text = homeForm(
            {
                typeHubs: hubs,
                otherNotes: undefined,
                recentLists: [],
                library: libraryOf(hubs),
                startHere: []
            },
            ORIGIN
        )
        expect(text).not.toContain('/-/library')
        expect(text).not.toContain('Start here')
    })
})
