import { describe, expect, test } from 'bun:test'
import {
    generatedTexts,
    HOME,
    libraryOf,
    otherNotesOf,
    tagListsOf,
    typeHubsOf,
    type ListedNote
} from './generated-pages.ts'
import { tagsOfNote } from './lists.ts'
import { tagPagePath } from '@dsebastien-website/resolver'

const MOVIE = { name: 'movies', one: 'Movie', many: 'Movies', media: true }
const NOTE = {
    name: 'permanent-notes',
    one: 'Permanent note',
    many: 'Permanent notes',
    media: false
}

function note(title: string, type = MOVIE): ListedNote {
    return { vaultPath: `${title}.md`, path: `/${title}`, title, type }
}

/** The tags of a note as the lists read them: each folded form with its written form. */
function tags(...written: string[]): Map<string, string> {
    return new Map(written.map((tag) => [tag.toLowerCase(), tag]))
}

/** Notes of a type, each with its number of links. */
function linkedNotes(links: readonly number[], type = NOTE): ListedNote[] {
    return links.map((backlinks, index) => ({
        ...note(`Note ${String(index).padStart(3, '0')}`, type),
        backlinks
    }))
}

describe('the start of a long list (issue 300)', () => {
    /** 101 notes: the first ones with these links, the others with one. */
    const long = (...links: number[]): ListedNote[] =>
        linkedNotes([...links, ...Array.from({ length: 101 - links.length }, () => 1)])

    test('names the twelve most linked notes, a tie from A to Z', () => {
        const [hub] = typeHubsOf(long(10, 10, 30, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10))
        expect(hub?.mostLinked?.map((item) => item.title)).toEqual([
            'Note 002',
            'Note 000',
            'Note 001',
            ...['003', '004', '005', '006', '007', '008', '009', '010', '011'].map(
                (number) => `Note ${number}`
            )
        ])
    })

    test('names none when the twelfth has fewer than 10 links: the top is a tie', () => {
        const [hub] = typeHubsOf(long(90, 80, 70, 60, 50, 40, 30, 20, 20, 20, 20, 9))
        expect(hub?.mostLinked).toBeUndefined()
        expect(hub?.letters).toHaveLength(27)
    })

    test('is absent from a list of one page', () => {
        const [hub] = typeHubsOf(linkedNotes(Array.from({ length: 100 }, () => 50)))
        expect(hub?.mostLinked).toBeUndefined()
        expect(hub?.letters).toBeUndefined()
    })

    test('leads each letter to the page and the place of its first note', () => {
        const [hub] = typeHubsOf([
            ...Array.from({ length: 100 }, (_item, index) => note(`Alder ${String(index)}`)),
            note('Birch'),
            note('Écorce'),
            note('12 trees'),
            note('Ώχρα')
        ])
        expect(hub?.letters?.filter((letter) => letter.first !== undefined)).toEqual([
            {
                key: 'a',
                label: 'A',
                first: { vaultPath: 'Alder 0.md', path: '/-/types/movies#letter-a' }
            },
            {
                key: 'b',
                label: 'B',
                first: { vaultPath: 'Birch.md', path: '/-/types/movies/page/2#letter-b' }
            },
            {
                key: 'e',
                label: 'E',
                first: { vaultPath: 'Écorce.md', path: '/-/types/movies/page/2#letter-e' }
            },
            {
                key: 'other',
                label: 'Other',
                first: { vaultPath: '12 trees.md', path: '/-/types/movies/page/2#letter-other' }
            }
        ])
    })

    test('is the same on a tag page', () => {
        const notes = long(...Array.from({ length: 12 }, () => 11))
        const [list] = tagListsOf(notes.map((item) => ({ note: item, tags: tags('garden') })))
        expect(list?.mostLinked).toHaveLength(12)
        expect(list?.letters?.find((letter) => letter.key === 'n')?.first?.path).toBe(
            `${tagPagePath('garden', 1)}#letter-n`
        )
    })
})

describe('the type hubs', () => {
    test('list the notes of each type from A to Z, the hubs by their labels', () => {
        const hubs = typeHubsOf([
            note('Zorro'),
            note('Compost', NOTE),
            note('Alien'),
            { vaultPath: 'Welcome.md', path: '/Welcome', title: 'Welcome' }
        ])
        expect(hubs.map((hub) => hub.label)).toEqual(['Movies', 'Permanent notes'])
        const [movies] = hubs
        expect(movies?.count).toBe(2)
        expect(movies?.media).toBe(true)
        expect(movies?.pages).toEqual([
            {
                number: 1,
                path: '/-/types/movies',
                title: 'Movies · Sébastien’s Notes',
                description: 'Movies of Sébastien’s Notes: 2 notes from A to Z.',
                notes: [note('Alien'), note('Zorro')],
                children: [],
                indexed: false,
                start: 1
            }
        ])
    })

    test('have a page per 100 notes, with its number in its path, its title and its description', () => {
        const [hub] = typeHubsOf(
            Array.from({ length: 4890 }, (_item, index) => note(`Movie ${String(index)}`))
        )
        expect(hub?.pages).toHaveLength(49)
        const second = hub?.pages[1]
        expect(second?.path).toBe('/-/types/movies/page/2')
        expect(second?.title).toBe('Movies, page 2 · Sébastien’s Notes')
        expect(second?.description).toBe(
            'Movies of Sébastien’s Notes: 4,890 notes from A to Z, page 2 of 49.'
        )
        expect(hub?.pages.at(-1)?.notes).toHaveLength(90)
        // The number of the first note of each page, for its ordered list.
        expect(hub?.pages.slice(0, 3).map((page) => page.start)).toEqual([1, 101, 201])
        expect(hub?.pages.at(-1)?.start).toBe(4801)
    })

    test('are indexed with 5 notes or more (IDX-22)', () => {
        const four = Array.from({ length: 4 }, (_item, index) => note(`N${String(index)}`, NOTE))
        const five = Array.from({ length: 5 }, (_item, index) => note(`M${String(index)}`))
        const hubs = typeHubsOf([...four, ...five])
        expect(hubs.map((hub) => [hub.key, hub.count, hub.indexed])).toEqual([
            ['movies', 5, true],
            ['permanent-notes', 4, false]
        ])
    })
})

describe('a type hub after a rename of its type', () => {
    test('takes the label that most of its notes have', () => {
        const films = { ...MOVIE, many: 'Films' }
        const [hub] = typeHubsOf([note('A'), note('B', films), note('C', films)])
        expect(hub?.label).toBe('Films')
        expect(hub?.count).toBe(3)
    })

    test('two hubs with one label stop the build, with the name of a type', () => {
        const other = { ...MOVIE, name: 'films' }
        expect(() => generatedTexts(typeHubsOf([note('A'), note('B', other)]))).toThrow(
            'two generated pages have the title "Movies · Sébastien’s Notes" (IDX-04): the type hub of the note type "films" and the type hub of the note type "movies"'
        )
    })

    test('a type whose label is the one of the library stops the build, with both pages', () => {
        const library = { ...MOVIE, name: 'shelves', many: 'Library' }
        expect(() => generatedTexts(typeHubsOf([note('A', library)]))).toThrow(
            'the library and the type hub of the note type "shelves"'
        )
    })
})

describe('the list of the notes with no type', () => {
    test('lists them from A to Z, with its pages', () => {
        const welcome = { vaultPath: 'Welcome.md', path: '/Welcome', title: 'Welcome' }
        const about = { vaultPath: 'About.md', path: '/About', title: 'About' }
        const list = otherNotesOf([note('Alien'), welcome, about])
        expect(list?.count).toBe(2)
        expect(list?.indexed).toBe(false)
        expect(list?.pages[0]?.notes).toEqual([about, welcome])
        expect(list?.pages[0]?.path).toBe('/-/other')
        expect(list?.pages[0]?.title).toBe('Other notes · Sébastien’s Notes')
        expect(list?.pages[0]?.description).toBe(
            'Other notes of Sébastien’s Notes: 2 notes with no note type, from A to Z.'
        )
    })

    test('does not exist when every note has a type', () => {
        expect(otherNotesOf([note('Alien')])).toBeUndefined()
    })
})

describe('the tag pages', () => {
    test('list the notes of a tag and of its nested tags, with its child tags', () => {
        const lists = tagListsOf([
            { note: note('Alien'), tags: tags('media', 'media/movie') },
            { note: note('Atlas'), tags: tags('media') }
        ])
        expect(lists.map((list) => [list.label, list.count, list.pages[0]?.children])).toEqual([
            ['#media', 2, [{ label: '#media/movie', path: '/-/tags/media/movie' }]],
            ['#media/movie', 1, []]
        ])
        expect(lists[0]?.pages[0]?.path).toBe('/-/tags/media')
        expect(lists[0]?.pages[0]?.title).toBe('#media · Sébastien’s Notes')
        expect(lists[0]?.pages[0]?.description).toBe(
            'Notes tagged #media on Sébastien’s Notes: 2 notes from A to Z.'
        )
    })

    test('are indexed with 5 notes or more, and never for a tag of the system', () => {
        const five = Array.from({ length: 5 }, (_item, index) => ({
            note: note(`N${String(index)}`),
            tags: tags('garden', 'type', 'type/note')
        }))
        const lists = tagListsOf([...five, { note: note('Alone'), tags: tags('rare') }])
        expect(Object.fromEntries(lists.map((list) => [list.key, list.indexed]))).toEqual({
            'garden': true,
            'rare': false,
            'type': false,
            'type/note': false
        })
    })

    test('show the nested tags on page 1 only, as most of their notes write them', () => {
        const many = Array.from({ length: 101 }, (_item, index) => ({
            note: note(`N${String(index).padStart(3, '0')}`),
            tags: tags('Garden', 'Garden/Herbs')
        }))
        const [garden] = tagListsOf(many)
        expect(garden?.pages.map((page) => page.children)).toEqual([
            [{ label: '#Garden/Herbs', path: '/-/tags/garden/herbs' }],
            []
        ])
    })

    test('show the tag as most of its notes write it', () => {
        const lists = tagListsOf([
            { note: note('Alien'), tags: tags('PKM') },
            { note: note('Atlas'), tags: tags('pkm') },
            { note: note('Brave'), tags: tags('PKM') }
        ])
        expect(lists.map((list) => [list.key, list.label, list.pages[0]?.path])).toEqual([
            ['pkm', '#PKM', '/-/tags/pkm']
        ])
        expect(lists[0]?.pages[0]?.title).toBe('#PKM · Sébastien’s Notes')
    })

    test('show the tag in the first form by code points when two forms have as many notes', () => {
        const lists = tagListsOf([
            { note: note('Alien'), tags: tags('pkm') },
            { note: note('Atlas'), tags: tags('PKM') }
        ])
        expect(lists.map((list) => list.label)).toEqual(['#PKM'])
    })

    test('are one page for a tag that the notes write in two Unicode forms', () => {
        const decomposed = 'Café'
        const lists = tagListsOf([
            { note: note('Alien'), tags: tagsOfNote([decomposed], '') },
            { note: note('Atlas'), tags: tagsOfNote(['café'], '') },
            { note: note('Brave'), tags: tagsOfNote(['Café'], '') }
        ])
        expect(lists.map((list) => [list.key, list.label, list.count])).toEqual([
            ['café', '#Café', 3]
        ])
        expect(lists[0]?.pages[0]?.path).toBe(tagPagePath('café', 1))
    })
})

describe('the library and the texts of the generated pages', () => {
    test('the library holds the hubs of the media types', () => {
        const library = libraryOf(typeHubsOf([note('Alien'), note('Compost', NOTE)]))
        expect(library.path).toBe('/-/library')
        expect(library.hubs.map((hub) => hub.label)).toEqual(['Movies'])
        expect(library.description).toBe('The library of Sébastien’s Notes: Movies (1).')
    })

    test('the library is indexed only when one of its hubs is indexed (IDX-22)', () => {
        const fiveMovies = ['Alien', 'Atlas', 'Brave', 'Cobra', 'Dune'].map((title) => note(title))
        expect(libraryOf(typeHubsOf(fiveMovies)).indexed).toBe(true)
        expect(libraryOf(typeHubsOf([note('Alien'), note('Compost', NOTE)])).indexed).toBe(false)
        expect(libraryOf([]).indexed).toBe(false)
    })

    test('the texts are the ones of the indexed pages only', () => {
        const fiveMovies = ['Alien', 'Atlas', 'Brave', 'Cobra', 'Dune'].map((title) => note(title))
        const lists = [
            ...typeHubsOf([...fiveMovies, note('Compost', NOTE)]),
            ...tagListsOf([{ note: note('Alien'), tags: tags('rare') }])
        ]
        const { titles, descriptions } = generatedTexts(lists)
        expect([...titles]).toEqual([
            HOME.title,
            'Library · Sébastien’s Notes',
            'Movies · Sébastien’s Notes'
        ])
        expect(descriptions.has(HOME.description)).toBe(true)
        expect(descriptions.size).toBe(3)
    })
})
