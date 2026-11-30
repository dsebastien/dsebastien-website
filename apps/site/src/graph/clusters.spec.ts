import { describe, expect, test } from 'bun:test'
import { clusterLabelsOf, clustersOf } from './clusters.ts'

// The clusters of the global graph (issue 152): Louvain communities of an
// invented graph, the small ones merged, a label per cluster.

type Pairs = [number, number][]

/** Every pair of the nodes from `first` to `first + size - 1`: a dense part. */
function clique(first: number, size: number): Pairs {
    const pairs: Pairs = []
    for (let a = first; a < first + size; a += 1) {
        for (let b = a + 1; b < first + size; b += 1) pairs.push([a, b])
    }
    return pairs
}

/** The nodes of each cluster, as sets. */
function members(of: Int32Array, count: number): Set<number>[] {
    const out = Array.from({ length: count }, () => new Set<number>())
    of.forEach((cluster, node) => out[cluster]?.add(node))
    return out
}

// Six dense parts of 12 nodes in a chain, one link between two parts; a
// small part of three nodes with two links to the first part and one to the
// second; two nodes with no link.
const PAIRS: Pairs = [
    ...Array.from({ length: 6 }, (_, part) => clique(part * 12, 12)).flat(),
    ...Array.from({ length: 5 }, (_, part): [number, number] => [part * 12 + 11, part * 12 + 12]),
    ...clique(72, 3),
    [3, 72],
    [4, 73],
    [20, 74]
]
const COUNT = 77

describe('the clusters of the graph', () => {
    test('find the dense parts and merge a small part into the one it links to most', () => {
        const clusters = clustersOf(COUNT, PAIRS)
        const of = clusters.of
        expect(of.length).toBe(COUNT)
        for (let part = 0; part < 6; part += 1) {
            const own = Array.from({ length: 12 }, (_, node) => of[part * 12 + node])
            expect(new Set(own).size).toBe(1)
            if (part > 0) expect(own[0]).not.toBe(of[part * 12 - 1])
        }
        for (const node of [72, 73, 74]) expect(of[node]).toBe(of[0])
    })

    test('put the notes with no link in one cluster of their own', () => {
        const clusters = clustersOf(COUNT, PAIRS)
        expect(clusters.loose).toBeGreaterThanOrEqual(0)
        expect(clusters.of[75]).toBe(clusters.loose)
        expect(clusters.of[76]).toBe(clusters.loose)
        expect(clusters.count).toBe(7)
    })

    test('number the clusters from the largest', () => {
        const clusters = clustersOf(COUNT, PAIRS)
        const sizes = members(clusters.of, clusters.count).map((set) => set.size)
        expect(sizes).toEqual([15, 12, 12, 12, 12, 12, 2])
    })

    test('give no cluster of loose notes when every note is in a part', () => {
        const clusters = clustersOf(72, PAIRS.slice(0, 6 * 66 + 5))
        expect(clusters.loose).toBe(-1)
        expect(clusters.count).toBe(6)
    })

    test('give the same clusters for the same graph', () => {
        expect([...clustersOf(COUNT, PAIRS).of]).toEqual([...clustersOf(COUNT, PAIRS).of])
    })

    test('handle a graph with no node and with no edge', () => {
        expect(clustersOf(0, [])).toEqual({ of: new Int32Array(0), count: 0, loose: -1 })
        const alone = clustersOf(3, [])
        expect([...alone.of]).toEqual([0, 0, 0])
        expect(alone.loose).toBe(0)
    })
})

describe('the labels of the clusters', () => {
    test('name a cluster by its member with the most links inside it, a folder note last', () => {
        // Node 0 is a folder note with the most links in its cluster; node 5 is the next.
        const pairs: Pairs = [
            ...PAIRS.slice(0, 6 * 66 + 5),
            ...clique(72, 3),
            [0, 72],
            [0, 73],
            [0, 74],
            [5, 72],
            [5, 73]
        ]
        const clusters = clustersOf(COUNT, pairs)
        const labels = clusterLabelsOf(clusters, pairs, (node) => node === 0)
        expect(labels[clusters.of[0] ?? -1]).toBe(5)
        expect(labels[clusters.of[24] ?? -1]).toBe(24)
        expect(labels[clusters.of[30] ?? -1]).toBe(24)
        // The cluster of the loose notes has no member for a label.
        expect(labels[clusters.loose]).toBe(-1)
    })
})
