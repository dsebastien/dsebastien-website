import { describe, expect, test } from 'bun:test'
import {
    TYPE_FAMILIES,
    TYPE_FAMILY_MEMBERS,
    TYPE_LABELS,
    typeFamilyOf,
    typeFamilyOfLabel,
    typeLabelOf
} from './type-labels.ts'

describe('the labels of a note type', () => {
    test('come from the table of the site for a known type', () => {
        expect(typeLabelOf({ name: 'movies', displayName: 'Movies' })).toEqual({
            one: 'Movie',
            many: 'Movies',
            media: true
        })
        expect(typeLabelOf({ name: 'persons', displayName: 'Persons' })).toEqual({
            one: 'Person',
            many: 'People',
            media: false
        })
    })

    test('are the display name of the Starter Kit for a type that the table does not know', () => {
        expect(typeLabelOf({ name: 'recipes', displayName: 'Recipes' })).toEqual({
            one: 'Recipes',
            many: 'Recipes',
            media: false
        })
    })

    test('do not take a member of every object for a type', () => {
        expect(typeLabelOf({ name: 'constructor', displayName: 'Builders' }).one).toBe('Builders')
    })
})

// Issue 140, decision R112: the type badge takes the color of the family of its type.
describe('the family of a note type', () => {
    test('comes from the table of the families for a known type', () => {
        expect(typeFamilyOf('permanent-notes')).toBe('knowledge')
        expect(typeFamilyOf('own-articles')).toBe('work')
        expect(typeFamilyOf('book-notes')).toBe('reading')
        expect(typeFamilyOf('movies')).toBe('screen')
        expect(typeFamilyOf('music-albums')).toBe('music')
        expect(typeFamilyOf('persons')).toBe('people')
        expect(typeFamilyOf('folder-notes')).toBe('others')
    })

    // Issue 199: the recordings and the transcripts of the Knowii events are my own work.
    test('puts the Knowii event recordings and transcripts in my own work', () => {
        expect(typeFamilyOf('knowii-event-recordings')).toBe('work')
        expect(typeFamilyOf('knowii-event-transcripts')).toBe('work')
        expect(typeFamilyOfLabel('Knowii event recording')).toBe('work')
        expect(
            typeLabelOf({ name: 'knowii-event-recordings', displayName: 'Knowii Event Recordings' })
                .many
        ).toBe('Knowii event recordings')
    })

    test('is "others" for a type that the table does not know, also a member of every object', () => {
        expect(typeFamilyOf('recipes')).toBe('others')
        expect(typeFamilyOf('constructor')).toBe('others')
        expect(typeFamilyOf('')).toBe('others')
    })

    test('is found from the singular label, for the search and the palette', () => {
        expect(typeFamilyOfLabel('Permanent note')).toBe('knowledge')
        expect(typeFamilyOfLabel('Movie')).toBe('screen')
        expect(typeFamilyOfLabel('Recipes')).toBe('others')
        expect(typeFamilyOfLabel('constructor')).toBe('others')
    })

    // The search and the palette find the family from the label: two types
    // with one label would share a family.
    test('has a different singular label for each type of the table', () => {
        const labels = Object.values(TYPE_LABELS).map((label) => label.one)
        expect(labels.length).toBeGreaterThan(30)
        expect(new Set(labels).size).toBe(labels.length)
    })

    test('names each type of the label table at most once, and only types of that table', () => {
        const members = Object.values(TYPE_FAMILY_MEMBERS).flat()
        expect(new Set(members).size).toBe(members.length)
        for (const name of members) {
            expect(typeLabelOf({ name, displayName: '(unknown)' }).one).not.toBe('(unknown)')
        }
        expect([...Object.keys(TYPE_FAMILY_MEMBERS), 'others']).toEqual([...TYPE_FAMILIES])
    })
})
