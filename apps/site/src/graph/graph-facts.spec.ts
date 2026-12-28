import { describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import { graphDataOf } from './graph-data.ts'
import { graphFactsOf, type FactsNote } from './graph-facts.ts'
import { graphFactsFrom } from './graph-format.ts'

// The facts of the graph (issue 23): invented notes only.

const note = (vaultPath: string, tags: string[], updated?: string): FactsNote => ({
    vaultPath,
    path: canonicalPath(vaultPath),
    tags,
    updated
})

// Not in the order of the nodes, on purpose.
const NOTES = [
    note('Soil.md', ['garden', 'garden/soil'], '2031-04-02T08:00:00Z'),
    note('Compost.md', ['garden', 'garden/soil', 'heat'], '2031-04-01'),
    note('Water.md', [])
]
const LINKS = [
    { from: 'Soil.md', to: 'Compost.md' },
    { from: 'Soil.md', to: 'Water.md' },
    { from: 'Water.md', to: 'Soil.md' },
    { from: 'Compost.md', to: 'Water.md' },
    // A note that is not published, and a link to itself.
    { from: 'Diary.md', to: 'Water.md' },
    { from: 'Soil.md', to: 'Soil.md' }
]
const DATA = graphDataOf(
    NOTES.map(({ vaultPath, path }) => ({ vaultPath, path, title: vaultPath.slice(0, -3) })),
    LINKS
)
const RELEASE = { content: 'a'.repeat(40), site: 'b'.repeat(40) }
const FACTS = graphFactsOf({
    data: DATA,
    hash: 'c0ffee',
    release: RELEASE,
    notes: NOTES,
    links: LINKS
})

describe('the facts of the graph', () => {
    test('give the tags, the days and the ways in the order of the graph data', () => {
        expect(DATA.titles).toEqual(['Compost', 'Soil', 'Water'])
        expect(FACTS).toEqual({
            version: 1,
            release: RELEASE,
            graph: 'c0ffee',
            // The parent level `garden` is in `garden/soil`.
            tags: ['garden/soil', 'heat'],
            tagged: [2, 0, 1, 1, 0, 0],
            days: [
                Date.parse('2031-04-01') / 86_400_000,
                Date.parse('2031-04-02') / 86_400_000,
                null
            ],
            // Soil links to Compost, Compost to Water, Soil and Water to each other.
            ways: '213'
        })
    })

    test('say that no deployment started the build', () => {
        const facts = graphFactsOf({
            data: DATA,
            hash: '',
            release: undefined,
            notes: NOTES,
            links: LINKS
        })
        expect(facts.release).toBeNull()
    })

    test('stop on an edge with no link', () => {
        expect(() =>
            graphFactsOf({ data: DATA, hash: '', release: undefined, notes: NOTES, links: [] })
        ).toThrow('an edge of the graph has no link')
    })

    test('are read back, and refused when they are of other notes or have another form', () => {
        const value = JSON.parse(JSON.stringify(FACTS)) as object
        expect(graphFactsFrom(value, 3, 3)).toEqual(FACTS)
        expect(() => graphFactsFrom(value, 4, 3)).toThrow()
        expect(() => graphFactsFrom(value, 3, 2)).toThrow()
        expect(() => graphFactsFrom(null, 3, 3)).toThrow()
        expect(() => graphFactsFrom({ ...value, version: 2 }, 3, 3)).toThrow()
        expect(() => graphFactsFrom({ ...value, tagged: [0, 0] }, 3, 3)).toThrow()
    })
})
