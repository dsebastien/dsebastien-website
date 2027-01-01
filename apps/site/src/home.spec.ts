import { describe, expect, test } from 'bun:test'
import { tagPagePath } from '@dsebastien-website/resolver'
import { tagLevels } from './tags.ts'
import { otherNotesOf, tagListsOf, typeHubsOf, type ListedNote } from './generated-pages.ts'
import {
    homeTopicsOf,
    startHereNotes,
    newestDay,
    statsLine,
    topicsOf,
    type TypeChip,
    typeChipOf,
    typeFamiliesOf
} from './home.ts'

const MAP = {
    name: 'maps-of-content',
    one: 'Map of content',
    many: 'Maps of content',
    media: false
}
const NOTE = {
    name: 'permanent-notes',
    one: 'Permanent note',
    many: 'Permanent notes',
    media: false
}

function note(title: string, type: ListedNote['type'] = MAP): ListedNote {
    return { vaultPath: `${title}.md`, path: `/${title}`, title, type }
}

describe('the entry points by topic of the home page (NAV-02, R62)', () => {
    test('are the 12 maps of content that most notes link to, then A to Z', () => {
        const maps = Array.from({ length: 14 }, (_item, index) => ({
            note: note(`Map ${String(index).padStart(2, '0')}`),
            backlinks: index < 3 ? 50 : index
        }))
        const topics = topicsOf([
            ...maps,
            { note: note('Busy note', NOTE), backlinks: 999 },
            {
                note: { vaultPath: 'Untyped.md', path: '/Untyped', title: 'Untyped' },
                backlinks: 999
            }
        ])
        expect(topics.map((topic) => `${topic.note.title} ${String(topic.backlinks)}`)).toEqual([
            'Map 00 50',
            'Map 01 50',
            'Map 02 50',
            'Map 13 13',
            'Map 12 12',
            'Map 11 11',
            'Map 10 10',
            'Map 09 9',
            'Map 08 8',
            'Map 07 7',
            'Map 06 6',
            'Map 05 5'
        ])
    })

    test('leave out a map of content that no note links to', () => {
        expect(topicsOf([{ note: note('Lonely map'), backlinks: 0 }])).toEqual([])
    })

    test('are none without a map of content', () => {
        expect(topicsOf([{ note: note('Busy note', NOTE), backlinks: 3 }])).toEqual([])
    })
})

// R153: the topics that the author chose, as tags in the settings of the
// publication center (homeTopics of the configuration of the content store).
describe('the topics of the home page that the author chose (R153)', () => {
    const tagged = (title: string, ...tags: string[]) => ({
        note: note(title, NOTE),
        tags: new Map(tags.flatMap((tag) => tagLevels(tag)))
    })
    const lists = tagListsOf([
        tagged('Compost heap', 'garden/compost'),
        tagged('Raised beds', 'garden'),
        tagged('Frog census', 'pond'),
        tagged('Seed swap', 'Seed-Bank'),
        tagged('Seed vault', 'seed-bank')
    ])
    const automatic = [{ note: note('Garden map'), backlinks: 4 }]

    test('are the tags of the list in its order, each with the count and the address of its tag page', () => {
        expect(
            homeTopicsOf(['pond', 'Garden', 'garden/compost', 'SEED-BANK'], lists, automatic)
        ).toEqual([
            { kind: 'tag', title: '#pond', count: 1, path: tagPagePath('pond', 1) },
            // A tag counts the notes of its nested tags, as its tag page does.
            { kind: 'tag', title: '#garden', count: 2, path: tagPagePath('garden', 1) },
            {
                kind: 'tag',
                title: '#garden/compost',
                count: 1,
                path: tagPagePath('garden/compost', 1)
            },
            // Found in any letter case; named as most of its notes write it, as its page names it.
            {
                kind: 'tag',
                title: lists.find((list) => list.key === 'seed-bank')?.label ?? '',
                count: 2,
                path: tagPagePath('seed-bank', 1)
            }
        ])
    })

    test('leave out a tag with no published note, with no message', () => {
        expect(
            homeTopicsOf(['nowhere', 'pond', 'garden/nowhere'], lists, automatic).map(
                (topic) => topic.title
            )
        ).toEqual(['#pond'])
    })

    // R219: the tile says the topic in words when a map of content has its name.
    test('say the topic in the words of the map of content with the same name, else the tag', () => {
        const titles = (tags: readonly string[], maps: readonly string[]) =>
            homeTopicsOf(tags, lists, automatic, maps).map((topic) => topic.title)
        expect(titles(['pond', 'seed-bank'], ['Pond', 'Seed Bank', 'Garden map'])).toEqual([
            'Pond',
            'Seed Bank'
        ])
        // The name is found in any letter case, with `_`, `-` or a space between its words.
        expect(titles(['seed-bank'], ['SEED_BANK'])).toEqual(['SEED_BANK'])
        // No map, a map with more words, and the whole tag for a nested one: the tag.
        expect(titles(['pond', 'garden/compost'], ['Pond life', 'Compost'])).toEqual([
            '#pond',
            '#garden/compost'
        ])
        // Two maps with one name tell nothing.
        expect(titles(['seed-bank'], ['Seed Bank', 'Seed-bank'])).toEqual([
            lists.find((list) => list.key === 'seed-bank')?.label ?? ''
        ])
    })

    test('keep the count and the address of the tag page with the words of a map', () => {
        expect(homeTopicsOf(['garden'], lists, automatic, ['Garden'])).toEqual([
            { kind: 'tag', title: 'Garden', count: 2, path: tagPagePath('garden', 1) }
        ])
    })

    test('with no list, are the automatic topics: the maps of content that most notes link to', () => {
        expect(homeTopicsOf([], lists, automatic)).toEqual([
            { kind: 'map', title: 'Garden map', count: 4, path: '/Garden map' }
        ])
    })

    test('with a list of tags that no published note has, are the automatic topics too', () => {
        expect(homeTopicsOf(['nowhere'], lists, automatic).map((topic) => topic.kind)).toEqual([
            'map'
        ])
    })
})

describe('the stats line of the home page (NAV-02, R62)', () => {
    test('counts the notes, the note types and the tags, with the last update', () => {
        expect(statsLine({ notes: 20734, types: 34, tags: 856, lastUpdate: '2031-05-02' })).toBe(
            '20,734 notes, 34 note types and 856 tags. Last update: 2031-05-02.'
        )
    })

    test('says one note, one type, one tag', () => {
        expect(statsLine({ notes: 1, types: 1, tags: 1, lastUpdate: '2031-05-02' })).toBe(
            '1 note, 1 note type and 1 tag. Last update: 2031-05-02.'
        )
    })
})

describe('the last update of the stats line (R62)', () => {
    test('is the newest day of the two recent lists', () => {
        // A run that only adds a note: "updated" does not hold it.
        expect(newestDay(['2031-06-01', '2031-03-03'])).toBe('2031-06-01')
        expect(newestDay([undefined, '2031-03-03'])).toBe('2031-03-03')
    })

    test('is left out of the line when no list has a note', () => {
        expect(newestDay([undefined, undefined])).toBeUndefined()
        expect(statsLine({ notes: 0, types: 0, tags: 0, lastUpdate: undefined })).toBe(
            '0 notes, 0 note types and 0 tags.'
        )
    })
})

describe('the note types of the home page by family (issue 199, R152)', () => {
    function chip(key: string, label: string, count: number): TypeChip {
        return { key, label, count, path: `/-/types/${key}` }
    }
    const OTHER: TypeChip = { key: 'other', label: 'No type', count: 4, path: '/-/other' }

    test('take a type hub as a chip with its label, its count and its first page', () => {
        const [hub] = typeHubsOf([note('Compost'), note('Mulch')])
        expect(hub === undefined ? undefined : typeChipOf(hub)).toEqual({
            key: 'maps-of-content',
            label: 'Maps of content',
            count: 2,
            path: '/-/types/maps-of-content'
        })
    })

    test('name the chip of the notes with no type "No type", a link to their list', () => {
        const other = otherNotesOf([
            { vaultPath: 'Untyped.md', path: '/Untyped', title: 'Untyped' },
            note('Compost')
        ])
        expect(typeChipOf(other)).toEqual({
            key: 'other',
            label: 'No type',
            count: 1,
            path: '/-/other'
        })
        expect(typeChipOf(otherNotesOf([note('Compost')]))).toBeUndefined()
    })

    test('put my own work first, then the families of the badges, and the other notes last', () => {
        const families = typeFamiliesOf(
            [
                chip('movies', 'Movies', 2),
                chip('persons', 'People', 1),
                chip('recipes', 'Recipes', 7),
                chip('permanent-notes', 'Permanent notes', 69),
                chip('music-works', 'Music works', 1),
                chip('book-notes', 'Books', 2),
                chip('own-articles', 'Articles', 3)
            ],
            OTHER
        )
        expect(families.map((family) => [family.family, family.label])).toEqual([
            ['work', 'My own work'],
            ['knowledge', 'Knowledge notes'],
            ['reading', 'Reading'],
            ['screen', 'Screen and games'],
            ['music', 'Music'],
            ['people', 'People'],
            ['others', 'Other notes']
        ])
    })

    test('put a type of no family and the notes with no type under the other notes', () => {
        const families = typeFamiliesOf(
            [chip('folder-notes', 'Folder notes', 3), chip('recipes', 'Recipes', 7)],
            OTHER
        )
        expect(families).toEqual([
            {
                family: 'others',
                label: 'Other notes',
                total: 14,
                types: [
                    chip('recipes', 'Recipes', 7),
                    OTHER,
                    chip('folder-notes', 'Folder notes', 3)
                ]
            }
        ])
    })

    test('order the types of a family by their counts, then by their labels', () => {
        const [work] = typeFamiliesOf([
            chip('own-news', 'News', 2),
            chip('own-books', 'My books', 2),
            chip('own-articles', 'Articles', 30),
            chip('own-newsletters', 'Newsletters', 5),
            chip('own-stories', 'my stories', 2)
        ])
        expect(work?.types.map((type) => `${type.label} ${String(type.count)}`)).toEqual([
            'Articles 30',
            'Newsletters 5',
            'My books 2',
            'my stories 2',
            'News 2'
        ])
    })

    test('count the notes of each family', () => {
        const families = typeFamiliesOf([
            chip('permanent-notes', 'Permanent notes', 69),
            chip('maps-of-content', 'Maps of content', 2),
            chip('movies', 'Movies', 1)
        ])
        expect(families.map((family) => [family.family, family.total])).toEqual([
            ['knowledge', 71],
            ['screen', 1]
        ])
    })

    test('leave out a family with no type hub', () => {
        expect(
            typeFamiliesOf([chip('movies', 'Movies', 2)], OTHER).map((family) => family.family)
        ).toEqual(['screen', 'others'])
        expect(typeFamiliesOf([chip('movies', 'Movies', 2)]).map((f) => f.family)).toEqual([
            'screen'
        ])
        expect(typeFamiliesOf([])).toEqual([])
    })
})

// The "start here" notes (R212, issue 297), from home.json of the content
// store.
describe('the "start here" notes of the home page', () => {
    test('keep the order of the list, and leave out a note that is not published', () => {
        const published = new Map(
            ['Pond', 'Compost'].map((title) => [`${title}.md`, { path: `/${title}`, title }])
        )
        const shown = startHereNotes(['Compost.md', 'Shed.md', 'Pond.md'], (path) =>
            published.get(path)
        )
        expect(shown.map((note) => note.title)).toEqual(['Compost', 'Pond'])
        expect(startHereNotes([], (path) => published.get(path))).toEqual([])
    })
})
