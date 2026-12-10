import { describe, expect, test } from 'bun:test'
import { generatedTexts, tagListsOf, typeHubsOf, type ListedNote } from './generated-pages.ts'
import {
    canvasHubOf,
    letterOfTag,
    listParentOf,
    recentIndexOf,
    refuseTagsThatTakeLetterPaths,
    tagIndexOf,
    typeIndexOf
} from './list-indexes.ts'
import { recentListsOf } from './recent.ts'

// The parents of the list pages (issue 236): the type index, the tag index
// by first letter and the recent page, with the parent of each list.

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

/** The tag lists of notes that each write these tags. */
function tagLists(...written: string[][]): ReturnType<typeof tagListsOf> {
    return tagListsOf(
        written.map((tags, index) => ({
            note: note(`Note ${String(index)}`),
            tags: new Map(tags.map((tag) => [tag.toLowerCase(), tag]))
        }))
    )
}

describe('the type index', () => {
    test('lists every type hub from A to Z with its count, at /-/types', () => {
        const hubs = typeHubsOf([note('Alien'), note('Atlas'), note('Compost', NOTE)])
        const index = typeIndexOf(hubs)
        expect(index.path).toBe('/-/types')
        expect(index.title).toBe('Types · Sébastien’s Notes')
        expect(index.hubs.map((hub) => [hub.label, hub.count])).toEqual([
            ['Movies', 2],
            ['Permanent notes', 1]
        ])
        expect(index.description).toBe(
            'The 2 note types of Sébastien’s Notes from A to Z, each with its number of notes.'
        )
    })

    test('is indexed when one of its hubs is indexed (IDX-22)', () => {
        const five = ['Alien', 'Atlas', 'Brave', 'Cobra', 'Dune'].map((title) => note(title))
        expect(typeIndexOf(typeHubsOf(five)).indexed).toBe(true)
        expect(typeIndexOf(typeHubsOf([note('Alien')])).indexed).toBe(false)
        expect(typeIndexOf([]).indexed).toBe(false)
    })
})

// Decision of the author of 2026-12-10: the canvases get a hub, as a note type.
describe('the hub of the canvases', () => {
    function canvas(title: string): ListedNote {
        return { vaultPath: `${title}.canvas`, path: `/${title}.canvas`, title, canvas: true }
    }

    test('lists every canvas from A to Z at /-/types/canvas, counted as canvases', () => {
        const hub = canvasHubOf([canvas('Seed map'), canvas('Bed plan')], [])
        expect(hub?.key).toBe('canvas')
        expect(hub?.kind).toBe('type')
        expect(hub?.label).toBe('Canvases')
        expect(hub?.countedAs).toBe('canvases')
        expect(hub?.pages.map((page) => [page.path, page.title, page.description])).toEqual([
            [
                '/-/types/canvas',
                'Canvases · Sébastien’s Notes',
                'Canvases of Sébastien’s Notes: 2 canvases from A to Z.'
            ]
        ])
        expect(hub?.pages[0]?.notes.map((item) => item.title)).toEqual(['Bed plan', 'Seed map'])
    })

    test('has the paging and the floor of a type hub', () => {
        const many = Array.from({ length: 101 }, (_item, index) => canvas(`Board ${String(index)}`))
        const hub = canvasHubOf(many, [])
        expect(hub?.pages.map((page) => page.path)).toEqual([
            '/-/types/canvas',
            '/-/types/canvas/page/2'
        ])
        expect(hub?.indexed).toBe(true)
        expect(canvasHubOf([canvas('Seed map')], [])?.indexed).toBe(false)
    })

    test('is not there with no canvas', () => {
        expect(canvasHubOf([], [])).toBeUndefined()
    })

    test('stops the build when a note type takes its path', () => {
        const hubs = typeHubsOf([
            note('Alien', { name: 'canvas', one: 'Canvas', many: 'Canvases', media: false })
        ])
        expect(() => canvasHubOf([canvas('Seed map')], hubs)).toThrow('canvas')
    })

    test('is in the type index, by its label among the type hubs', () => {
        const hubs = typeHubsOf([note('Alien'), note('Compost', NOTE)])
        const hub = canvasHubOf([canvas('Seed map')], hubs)
        const index = typeIndexOf([...hubs, ...(hub === undefined ? [] : [hub])])
        expect(index.hubs.map((item) => item.label)).toEqual([
            'Canvases',
            'Movies',
            'Permanent notes'
        ])
        expect(index.description).toBe(
            'The 2 note types and the canvases of Sébastien’s Notes from A to Z, each with its number of notes.'
        )
    })
})

describe('the first letter of a tag', () => {
    test('is its first letter without accents, or other for a digit, a sign or another script', () => {
        expect(letterOfTag('compost')).toBe('c')
        expect(letterOfTag('école/rentrée')).toBe('e')
        expect(letterOfTag('2024')).toBe('other')
        expect(letterOfTag('_draft')).toBe('other')
        expect(letterOfTag('日本')).toBe('other')
        expect(letterOfTag('ßeta')).toBe('other')
    })
})

describe('the tag index', () => {
    const lists = tagLists(
        ['Compost', 'compost/hot', 'Biochar'],
        ['compost', 'Écorce', 'Eau', '2024'],
        ['zinnia']
    )
    const index = tagIndexOf(lists)

    test('has a bar of the letters A to Z and Other, each with its number of tags', () => {
        expect(index.letters.map((letter) => letter.label)).toEqual([
            ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(/(?=[A-Z])/u),
            'Other'
        ])
        expect(
            index.letters.filter((letter) => letter.count > 0).map((l) => [l.key, l.count])
        ).toEqual([
            ['b', 1],
            ['c', 2],
            ['e', 2],
            ['z', 1],
            ['other', 1]
        ])
    })

    test('shows the first letter with tags at /-/tags, and has one page per other letter with tags', () => {
        expect(index.pages.map((page) => [page.letter.key, page.path])).toEqual([
            ['b', '/-/tags'],
            ['c', '/-/tags/letter/c'],
            ['e', '/-/tags/letter/e'],
            ['z', '/-/tags/letter/z'],
            ['other', '/-/tags/letter/other']
        ])
        expect(index.letters.find((letter) => letter.key === 'b')?.path).toBe('/-/tags')
        expect(index.letters.find((letter) => letter.key === 'a')?.path).toBeUndefined()
    })

    test('lists the tags of a letter from A to Z, nested ones too, each with its count and page', () => {
        const page = index.pages.find((item) => item.letter.key === 'e')
        expect(page?.tags).toEqual([
            { label: '#Eau', path: '/-/tags/eau', count: 1 },
            { label: '#Écorce', path: '/-/tags/%C3%A9corce', count: 1 }
        ])
        expect(index.pages[1]?.tags.map((tag) => [tag.label, tag.count])).toEqual([
            ['#Compost', 2],
            ['#compost/hot', 1]
        ])
    })

    test('names each page, with titles and descriptions of their own', () => {
        expect(index.pages.map((page) => page.title)).toEqual([
            'Tags · Sébastien’s Notes',
            'Tags: C · Sébastien’s Notes',
            'Tags: E · Sébastien’s Notes',
            'Tags: Z · Sébastien’s Notes',
            'Tags: Other · Sébastien’s Notes'
        ])
        expect(index.pages[0]?.description).toBe(
            'The 7 tags of Sébastien’s Notes by first letter, each with its number of notes: the 1 tag that starts with B.'
        )
        expect(index.pages[2]?.description).toBe(
            'The 2 tags of Sébastien’s Notes that start with E, each with its number of notes.'
        )
        expect(index.pages[4]?.description).toBe(
            'The 1 tag of Sébastien’s Notes that starts with a digit, a sign or another script, each with its number of notes.'
        )
        expect(new Set(index.pages.map((page) => page.description)).size).toBe(5)
    })

    test('indexes a page when one of its tags is indexed (IDX-22)', () => {
        expect(index.pages.every((page) => !page.indexed)).toBe(true)
        const five = tagLists(...Array.from({ length: 5 }, () => ['Compost']))
        expect(tagIndexOf(five).pages.map((page) => page.indexed)).toEqual([true])
        // A tag of the system is never indexed.
        const system = tagLists(...Array.from({ length: 5 }, () => ['type/movie']))
        expect(tagIndexOf(system).pages.map((page) => page.indexed)).toEqual([false])
    })

    test('with no tag is one page with no tag, not indexed', () => {
        const empty = tagIndexOf([])
        expect(empty.pages).toHaveLength(1)
        expect(empty.pages[0]?.path).toBe('/-/tags')
        expect(empty.pages[0]?.tags).toEqual([])
        expect(empty.pages[0]?.indexed).toBe(false)
        expect(empty.letters.every((letter) => letter.count === 0)).toBe(true)
    })

    test('the build stops on a tag that takes the path of a page of a letter', () => {
        expect(() => {
            refuseTagsThatTakeLetterPaths(['letter/b'])
        }).toThrow('letter/b')
        expect(() => {
            refuseTagsThatTakeLetterPaths(['letter/other'])
        }).toThrow('rename the tag')
        expect(() => {
            refuseTagsThatTakeLetterPaths(['letter', 'letter/bb', 'letters/b', 'x/letter/b'])
        }).not.toThrow()
    })
})

describe('the recent page', () => {
    const lists = recentListsOf(
        Array.from({ length: 12 }, (_item, index) => ({
            note: note(`Movie ${String(index)}`),
            firstPublished: `2031-05-${String(index + 10)}T00:00:00Z`,
            lastPublished: `2031-06-${String(index + 10)}T00:00:00Z`,
            created: undefined,
            updated: undefined
        })),
        { importRun: undefined }
    )
    const recent = recentIndexOf(lists)

    test('has the 10 newest notes of each list, with a link to the whole list', () => {
        expect(recent.path).toBe('/-/recent')
        expect(recent.title).toBe('Recent · Sébastien’s Notes')
        expect(recent.lists.map((list) => [list.key, list.label, list.path])).toEqual([
            ['added', 'Recently added notes', '/-/recent/added'],
            ['updated', 'Recently updated notes', '/-/recent/updated']
        ])
        expect(recent.lists[0]?.notes.map((item) => item.title)).toEqual(
            Array.from({ length: 10 }, (_item, index) => `Movie ${String(11 - index)}`)
        )
        expect(recent.indexed).toBe(true)
        expect(recent.description).toBe(
            'The 10 notes of Sébastien’s Notes most recently added and the 10 most recently updated, with a link to each whole list.'
        )
    })

    test('with no note is not indexed', () => {
        expect(recentIndexOf([]).indexed).toBe(false)
        expect(recentIndexOf([]).lists).toEqual([])
    })
})

describe('the parent of a list (issue 236)', () => {
    test('is the type index, the tag index or the recent page; the notes with no type have none', () => {
        const [hub] = typeHubsOf([note('Alien')])
        const [tag] = tagLists(['Compost'])
        const [added] = recentListsOf(
            [
                {
                    note: note('Alien'),
                    firstPublished: '2031-05-01T00:00:00Z',
                    lastPublished: '2031-05-01T00:00:00Z',
                    created: undefined,
                    updated: undefined
                }
            ],
            { importRun: undefined }
        )
        expect(hub && listParentOf(hub)).toEqual({ name: 'Types', path: '/-/types' })
        expect(tag && listParentOf(tag)).toEqual({ name: 'Tags', path: '/-/tags' })
        expect(added && listParentOf(added)).toEqual({ name: 'Recent', path: '/-/recent' })
        expect(listParentOf({ kind: 'other' })).toBeUndefined()
        const canvases = canvasHubOf(
            [{ vaultPath: 'A.canvas', path: '/A.canvas', title: 'A', canvas: true }],
            []
        )
        expect(canvases && listParentOf(canvases)).toEqual({ name: 'Types', path: '/-/types' })
    })
})

describe('the texts of the generated pages', () => {
    test('hold the titles and the descriptions of the indexed parents, and refuse a shared title', () => {
        const hubs = typeHubsOf(['Alien', 'Atlas', 'Brave', 'Cobra', 'Dune'].map((t) => note(t)))
        const types = typeIndexOf(hubs)
        const { titles, descriptions } = generatedTexts(hubs, [types])
        expect(titles).toContain('Types · Sébastien’s Notes')
        expect(descriptions).toContain(types.description)
        const hidden = typeIndexOf([])
        expect(generatedTexts([], [hidden]).titles).not.toContain(hidden.title)
        expect(() => generatedTexts([], [types, types])).toThrow('Types · Sébastien’s Notes')
    })
})
