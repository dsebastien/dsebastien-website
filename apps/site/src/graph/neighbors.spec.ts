import { describe, expect, test } from 'bun:test'
import { graphLinksOf } from './neighbors.ts'

// The neighbors of the local graph (issue 52, PAGE-06): invented notes.

const BACKLINKS: Record<string, string[]> = {
    'a.md': ['b.md', 'c.md'],
    'b.md': ['a.md'],
    'c.md': [],
    'd.md': ['d.md']
}

const links = graphLinksOf(Object.keys(BACKLINKS), (path) => BACKLINKS[path] ?? [])

describe('the neighbors of a note', () => {
    test('are the notes that it links to and that link to it, one time each', () => {
        expect(links.neighborsOf('a.md')).toEqual([
            { vaultPath: 'b.md', way: 'both' },
            { vaultPath: 'c.md', way: 'in' }
        ])
        expect(links.neighborsOf('c.md')).toEqual([{ vaultPath: 'a.md', way: 'out' }])
    })

    test('give the degree of a note: its neighbors, one time each, as the edges of the global graph', () => {
        expect(links.degreeOf('a.md')).toBe(2)
        expect(links.degreeOf('c.md')).toBe(1)
        expect(links.degreeOf('d.md')).toBe(0)
        expect(links.degreeOf('none.md')).toBe(0)
    })

    test('leave out the note itself', () => {
        expect(links.neighborsOf('d.md')).toEqual([])
    })

    test('give the links of the graph', () => {
        expect(links.links).toEqual([
            { from: 'b.md', to: 'a.md' },
            { from: 'c.md', to: 'a.md' },
            { from: 'a.md', to: 'b.md' }
        ])
    })
})
