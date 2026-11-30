import { describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import { TYPE_FAMILIES } from '../type-labels.ts'
import {
    CLUSTER_FIELDS,
    decodeEdges,
    discsOf,
    GRAPH_FORMAT,
    graphDataFrom,
    graphPathOf,
    graphPathsOf,
    NODE_FIELDS
} from './graph-format.ts'
import {
    filterFoldersOf,
    graphDataOf,
    graphDataText,
    graphFolderOf,
    type GraphNote
} from './graph-data.ts'

// The graph data of a build (issue 52, GRAPH-01): invented notes only.

const NOTES: GraphNote[] = [
    {
        vaultPath: '30 Areas/33 Permanent notes/Compost.md',
        path: canonicalPath('30 Areas/33 Permanent notes/Compost.md'),
        title: 'Compost',
        type: { name: 'permanent-notes', one: 'Permanent note' }
    },
    {
        vaultPath: '30 Areas/33 Permanent notes/Soil.md',
        path: canonicalPath('30 Areas/33 Permanent notes/Soil.md'),
        title: 'Soil',
        type: { name: 'permanent-notes', one: 'Permanent note' }
    },
    {
        vaultPath: '30 Areas/34 Library/Gardens of Mars (Book).md',
        path: canonicalPath('30 Areas/34 Library/Gardens of Mars (Book).md'),
        title: 'Gardens of Mars',
        type: { name: 'book-notes', one: 'Book' }
    },
    { vaultPath: 'Loose.md', path: canonicalPath('Loose.md'), title: 'Loose' }
]

const LINKS = [
    { from: '30 Areas/33 Permanent notes/Compost.md', to: '30 Areas/33 Permanent notes/Soil.md' },
    // The same edge in the other way, and twice.
    { from: '30 Areas/33 Permanent notes/Soil.md', to: '30 Areas/33 Permanent notes/Compost.md' },
    { from: '30 Areas/33 Permanent notes/Soil.md', to: '30 Areas/33 Permanent notes/Compost.md' },
    {
        from: '30 Areas/34 Library/Gardens of Mars (Book).md',
        to: '30 Areas/33 Permanent notes/Soil.md'
    },
    // A link to itself, and links to and from a note that is not published.
    { from: 'Loose.md', to: 'Loose.md' },
    { from: 'Loose.md', to: '50 Private/Diary.md' },
    { from: '50 Private/Diary.md', to: '30 Areas/33 Permanent notes/Soil.md' }
]

/** The edges of a data file, as pairs of canonical paths. */
function edgePaths(text: string): string[][] {
    const data = graphDataFrom(JSON.parse(text))
    const paths = graphPathsOf(data)
    const flat = decodeEdges(data.edges)
    const pairs: string[][] = []
    for (let index = 0; index < flat.length; index += 2) {
        pairs.push([paths[flat[index] ?? 0] ?? '', paths[flat[index + 1] ?? 0] ?? ''])
    }
    return pairs
}

describe('the graph data', () => {
    test('has one node per published note, in the order of the canonical paths', () => {
        const data = graphDataOf(NOTES, LINKS)
        expect(graphPathsOf(data)).toEqual([
            '/30+Areas/33+Permanent+notes/Compost',
            '/30+Areas/33+Permanent+notes/Soil',
            '/30+Areas/34+Library/Gardens+of+Mars+(Book)',
            '/Loose'
        ])
        expect(data.titles).toEqual(['Compost', 'Soil', 'Gardens of Mars', 'Loose'])
        // A file name that is the title is not written again.
        expect(data.names).toEqual(['', '', 'Gardens of Mars (Book)', ''])
        expect(data.nodes.length).toBe(NOTES.length * NODE_FIELDS)
        expect(JSON.stringify(data)).not.toContain('Diary')
    })

    test('has one edge per pair of linked published notes, with no loop', () => {
        expect(edgePaths(graphDataText(graphDataOf(NOTES, LINKS)))).toEqual([
            ['/30+Areas/33+Permanent+notes/Compost', '/30+Areas/33+Permanent+notes/Soil'],
            ['/30+Areas/33+Permanent+notes/Soil', '/30+Areas/34+Library/Gardens+of+Mars+(Book)']
        ])
    })

    test('gives the same bytes for the same notes, in any order', () => {
        const first = graphDataText(graphDataOf(NOTES, LINKS))
        const second = graphDataText(graphDataOf([...NOTES].reverse(), [...LINKS].reverse()))
        expect(second).toBe(first)
        expect(graphDataText(graphDataOf(NOTES, LINKS))).toBe(first)
    })

    test('holds what the filters need: the families, the types and the folders', () => {
        const data = graphDataOf(NOTES, LINKS)
        expect(data.families).toEqual([...TYPE_FAMILIES])
        expect(data.types).toEqual([
            ['Book', TYPE_FAMILIES.indexOf('reading')],
            ['Permanent note', TYPE_FAMILIES.indexOf('knowledge')]
        ])
        expect(data.folders).toEqual(['', '30 Areas/33 Permanent notes', '30 Areas/34 Library'])
        expect(filterFoldersOf(data)).toEqual([...data.folders])
        const field = (node: number, offset: number): number | undefined =>
            data.nodes[node * NODE_FIELDS + offset]
        // Gardens of Mars is a book in the library; Loose has no type, at the root.
        expect([field(2, 2), field(2, 3)]).toEqual([0, 2])
        expect([field(3, 2), field(3, 3)]).toEqual([-1, 0])
        expect([field(1, 2), field(1, 3)]).toEqual([1, 1])
    })

    test('places each node on whole numbers', () => {
        const data = graphDataOf(NOTES, LINKS)
        for (let node = 0; node < NOTES.length; node += 1) {
            expect(Number.isInteger(data.nodes[node * NODE_FIELDS])).toBe(true)
            expect(Number.isInteger(data.nodes[node * NODE_FIELDS + 1])).toBe(true)
        }
    })

    test('gives the address of each note as the resolver does', () => {
        for (const vaultPath of [
            'Top.md',
            '10 Garden/Rain barrel.md',
            'A + B/C&D? #1 %.md',
            'Été 2031/Ça, c’est 😀.md',
            'Notes/Ünïcødé/Ăă (2031).md'
        ]) {
            const parts = vaultPath.slice(0, -'.md'.length).split('/')
            const name = parts.pop() ?? ''
            expect(graphPathOf(parts.join('/'), name)).toBe(canonicalPath(vaultPath))
        }
    })

    test('writes the path itself when the twin of the resolver does not give it', () => {
        const odd: GraphNote = { vaultPath: 'Odd.md', path: '/elsewhere/Odd', title: 'Odd' }
        const data = graphDataOf([odd], [])
        expect(data.names).toEqual(['/elsewhere/Odd'])
        expect(graphPathsOf(data)).toEqual(['/elsewhere/Odd'])
    })

    test('names a folder by its first two levels', () => {
        expect(graphFolderOf('Top.md')).toBe('')
        expect(graphFolderOf('A/Note.md')).toBe('A')
        expect(graphFolderOf('A/B/C/Note.md')).toBe('A/B')
    })

    test('is a file that the page reads, of the form of this version only', () => {
        expect(() => graphDataFrom(JSON.parse(graphDataText(graphDataOf([], []))))).not.toThrow()
        expect(GRAPH_FORMAT).toBe(2)
        const data = graphDataOf(NOTES, LINKS)
        expect(() => graphDataFrom({ ...data, version: 1 })).toThrow()
        expect(() => graphDataFrom({ ...data, clusters: data.clusters.slice(1) })).toThrow()
        expect(() => graphDataFrom({ ...data, discs: data.discs.slice(1) })).toThrow()
    })

    test('refuses a cluster outside the discs and a label outside the nodes', () => {
        const data = graphDataOf(NOTES, LINKS)
        const clusters = data.discs.length / CLUSTER_FIELDS
        const withCluster = (value: number) => ({
            ...data,
            clusters: [value, ...data.clusters.slice(1)]
        })
        expect(() => graphDataFrom(withCluster(clusters))).toThrow()
        expect(() => graphDataFrom(withCluster(-1))).toThrow()
        expect(() => graphDataFrom(withCluster(0.5))).toThrow()
        const withLabel = (value: number) => ({ ...data, discs: [value, ...data.discs.slice(1)] })
        expect(() => graphDataFrom(withLabel(NOTES.length))).toThrow()
        expect(() => graphDataFrom(withLabel(-2))).toThrow()
        expect(() => graphDataFrom(withLabel(-1))).not.toThrow()
        expect(() => graphDataFrom(withLabel(NOTES.length - 1))).not.toThrow()
    })

    // Issue 152 (R123): the clusters, their labels and their discs.
    test('puts each node in a cluster, with a disc and a label per cluster', () => {
        const data = graphDataOf(NOTES, LINKS)
        const discs = discsOf(data)
        expect(data.clusters).toHaveLength(NOTES.length)
        expect(data.discs.length).toBe(discs.length * CLUSTER_FIELDS)
        for (const cluster of data.clusters) expect(discs[cluster]).toBeDefined()
        discs.forEach((disc, cluster) => {
            // A label is a member of its cluster, or -1 for the cluster of the loose notes.
            if (disc.label >= 0) expect(data.clusters[disc.label]).toBe(cluster)
            for (const value of [disc.x, disc.y, disc.radius, disc.tallX, disc.tallY]) {
                expect(Number.isInteger(value)).toBe(true)
            }
        })
        // Loose links to nothing: it is a loose note, in the cluster with no label.
        expect(discs[data.clusters[3] ?? 0]?.label).toBe(-1)
    })

    test('names a cluster by a note that is not a folder note when it can', () => {
        const notes: GraphNote[] = [
            ...['A', 'B', 'C', 'D'].map((name) => ({
                vaultPath: `Top/${name}.md`,
                path: canonicalPath(`Top/${name}.md`),
                title: name,
                type: { name: 'permanent-notes', one: 'Permanent note' }
            })),
            {
                vaultPath: 'Top/Top.md',
                path: canonicalPath('Top/Top.md'),
                title: 'Top',
                type: { name: 'folder-notes', one: 'Folder note' }
            }
        ]
        const links = [
            ...['A', 'B', 'C', 'D'].map((name) => ({ from: 'Top/Top.md', to: `Top/${name}.md` })),
            { from: 'Top/A.md', to: 'Top/B.md' },
            { from: 'Top/A.md', to: 'Top/C.md' }
        ]
        const data = graphDataOf(notes, links)
        const labels = discsOf(data).map((disc) => data.titles[disc.label])
        expect(labels).toContain('A')
        expect(labels).not.toContain('Top')
    })
})
