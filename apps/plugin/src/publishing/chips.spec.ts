import { describe, expect, test } from 'bun:test'
import type { Row } from './center.ts'
import {
    chipLabel,
    parsePropertyChip,
    sameChip,
    tagsOf,
    type Chip,
    type ChipFacts
} from './chips.ts'
import { filterRows } from './center.ts'

// The filter chips of the lists of the publication center (issue 248): a
// note type, a tag, or a property with an optional value. Different kinds
// all match; several chips of one kind match any of them. The notes and
// the values are invented.

function rowOf(path: string): Row {
    return { path, group: 'candidate', checkable: true, ticked: false, locked: false }
}

const FACTS: Record<string, ChipFacts> = {
    'A/Film one.md': {
        type: { name: 'movies', displayName: 'Movies' },
        tags: ['cinema', 'topics/drama'],
        properties: { status: 'draft', rating: 4 }
    },
    'A/Film two.md': {
        type: { name: 'movies', displayName: 'Movies' },
        tags: ['cinema'],
        properties: { status: 'done', genres: ['Comedy', 'Drama'] }
    },
    'B/Idea.md': {
        type: { name: 'permanent-notes', displayName: 'Permanent notes' },
        tags: ['topics/drama/noir'],
        properties: { status: 'Draft', empty: '' }
    },
    'B/Loose.md': { tags: [], properties: {} }
}

const PATHS = Object.keys(FACTS)
const ROWS = PATHS.map(rowOf)

function shown(chips: readonly Chip[], text = ''): string[] {
    return filterRows(ROWS, { text, folder: '', chips }, (path) => FACTS[path]).map(
        (row) => row.path
    )
}

describe('the chips of a filter (issue 248)', () => {
    test('no chip shows every row, and a row with no facts at all', () => {
        expect(shown([])).toEqual(PATHS)
    })

    test('a note type chip matches the name or the display name of the type, in any letter case', () => {
        expect(shown([{ kind: 'type', value: 'Movies' }])).toEqual([
            'A/Film one.md',
            'A/Film two.md'
        ])
        expect(shown([{ kind: 'type', value: 'permanent-NOTES' }])).toEqual(['B/Idea.md'])
        expect(shown([{ kind: 'type', value: 'Nothing' }])).toEqual([])
    })

    test('a tag chip matches the tag and its nested tags, not a longer name', () => {
        expect(shown([{ kind: 'tag', value: '#topics/drama' }])).toEqual([
            'A/Film one.md',
            'B/Idea.md'
        ])
        expect(shown([{ kind: 'tag', value: 'topics' }])).toEqual(['A/Film one.md', 'B/Idea.md'])
        expect(shown([{ kind: 'tag', value: 'topics/dram' }])).toEqual([])
        expect(shown([{ kind: 'tag', value: 'Cinema' }])).toEqual([
            'A/Film one.md',
            'A/Film two.md'
        ])
    })

    test('a property chip with a key alone matches a note that has a value for the key', () => {
        expect(shown([{ kind: 'property', key: 'status' }])).toEqual([
            'A/Film one.md',
            'A/Film two.md',
            'B/Idea.md'
        ])
        // An empty property is no property.
        expect(shown([{ kind: 'property', key: 'empty' }])).toEqual([])
    })

    test('a property chip with a value matches the text of a value, or one item of a list', () => {
        expect(shown([{ kind: 'property', key: 'status', value: 'draft' }])).toEqual([
            'A/Film one.md',
            'B/Idea.md'
        ])
        expect(shown([{ kind: 'property', key: 'genres', value: 'drama' }])).toEqual([
            'A/Film two.md'
        ])
        expect(shown([{ kind: 'property', key: 'rating', value: '4' }])).toEqual(['A/Film one.md'])
        expect(shown([{ kind: 'property', key: 'genres', value: 'Dram' }])).toEqual([])
    })

    test('chips of different kinds all match, chips of one kind match any of them', () => {
        const movies: Chip = { kind: 'type', value: 'Movies' }
        const notes: Chip = { kind: 'type', value: 'Permanent notes' }
        const drama: Chip = { kind: 'tag', value: 'topics/drama' }
        const draft: Chip = { kind: 'property', key: 'status', value: 'draft' }
        // OR inside the kind.
        expect(shown([movies, notes])).toEqual(['A/Film one.md', 'A/Film two.md', 'B/Idea.md'])
        // AND across the kinds.
        expect(shown([movies, notes, drama])).toEqual(['A/Film one.md', 'B/Idea.md'])
        expect(shown([movies, drama, draft])).toEqual(['A/Film one.md'])
        expect(shown([notes, { kind: 'tag', value: 'cinema' }])).toEqual([])
        // Two chips of the kind property: any of them.
        expect(shown([draft, { kind: 'property', key: 'genres' }])).toEqual([
            'A/Film one.md',
            'A/Film two.md',
            'B/Idea.md'
        ])
    })

    test('the chips work with the path filter and the folder filter', () => {
        const movies: Chip = { kind: 'type', value: 'Movies' }
        expect(shown([movies], 'two')).toEqual(['A/Film two.md'])
        const rows = filterRows(
            ROWS,
            { text: '', folder: 'B', chips: [movies] },
            (path) => FACTS[path]
        )
        expect(rows).toEqual([])
    })

    test('a row that the facts do not know matches no chip', () => {
        expect(
            filterRows(
                [rowOf('Z/Unknown.md')],
                { text: '', folder: '', chips: [{ kind: 'tag', value: 'a' }] },
                () => undefined
            )
        ).toEqual([])
    })
})

describe('the tags of a note (issue 248)', () => {
    test('they come from the inline tags and from the property tags, with no hash', () => {
        expect(
            tagsOf({
                tags: [{ tag: '#inline' }, { tag: '#a/b' }],
                frontmatter: { tags: ['one', '#two'], tag: 'three, four five' }
            })
        ).toEqual(['inline', 'a/b', 'one', 'two', 'three', 'four', 'five'])
        expect(tagsOf(undefined)).toEqual([])
        expect(tagsOf({ frontmatter: { tags: null } })).toEqual([])
    })
})

describe('the text of a chip (issue 248)', () => {
    test('a property is typed as a key or as key = value', () => {
        expect(parsePropertyChip('status')).toEqual({ kind: 'property', key: 'status' })
        expect(parsePropertyChip(' status = draft ')).toEqual({
            kind: 'property',
            key: 'status',
            value: 'draft'
        })
        expect(parsePropertyChip('a=b=c')).toEqual({ kind: 'property', key: 'a', value: 'b=c' })
        expect(parsePropertyChip('status =')).toEqual({ kind: 'property', key: 'status' })
        expect(parsePropertyChip(' = x')).toBeUndefined()
        expect(parsePropertyChip('  ')).toBeUndefined()
    })

    test('a label names the kind, and two chips are the same when they match the same way', () => {
        expect(chipLabel({ kind: 'type', value: 'Movies' })).toBe('Type: Movies')
        expect(chipLabel({ kind: 'tag', value: '#a/b' })).toBe('Tag: #a/b')
        expect(chipLabel({ kind: 'tag', value: 'a/b' })).toBe('Tag: #a/b')
        expect(chipLabel({ kind: 'property', key: 'status' })).toBe('Property: status')
        expect(chipLabel({ kind: 'property', key: 'status', value: 'draft' })).toBe(
            'Property: status = draft'
        )
        expect(sameChip({ kind: 'tag', value: '#A' }, { kind: 'tag', value: 'a' })).toBe(true)
        expect(sameChip({ kind: 'type', value: 'a' }, { kind: 'tag', value: 'a' })).toBe(false)
    })
})
