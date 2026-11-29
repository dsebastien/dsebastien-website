import { describe, expect, test } from 'bun:test'
import { layoutOf } from './layout.ts'

// The layout of the graph at build time (issue 52, GRAPH-01): seeded, with
// no clock and no random source of the system.

/** A ring of `count` nodes and a few chords: an invented graph. */
function ring(count: number): [number, number][] {
    const pairs: [number, number][] = []
    for (let node = 0; node < count; node += 1) {
        pairs.push([Math.min(node, (node + 1) % count), Math.max(node, (node + 1) % count)])
        if (node % 7 === 0) pairs.push([node, (node + count / 2) % count])
    }
    return pairs.map(([a, b]) => (a < b ? [a, b] : [b, a]))
}

function distance(points: Int32Array, a: number, b: number): number {
    return Math.hypot(
        (points[a * 2] ?? 0) - (points[b * 2] ?? 0),
        (points[a * 2 + 1] ?? 0) - (points[b * 2 + 1] ?? 0)
    )
}

describe('the layout of the graph', () => {
    test('gives the same places for the same graph', () => {
        const edges = ring(300)
        expect([...layoutOf(300, edges)]).toEqual([...layoutOf(300, edges)])
    })

    test('depends on its seed', () => {
        const edges = ring(60)
        expect([...layoutOf(60, edges, { seed: 1 })]).not.toEqual([
            ...layoutOf(60, edges, { seed: 2 })
        ])
    })

    test('gives whole numbers, two per node', () => {
        const points = layoutOf(50, ring(50))
        expect(points.length).toBe(100)
        expect([...points].every((value) => Number.isInteger(value))).toBe(true)
    })

    test('puts linked nodes nearer than nodes with no link', () => {
        const count = 200
        const edges = ring(count)
        const points = layoutOf(count, edges)
        const linked = edges.map(([a, b]) => distance(points, a, b))
        const far: number[] = []
        for (let node = 0; node < count; node += 1) {
            far.push(distance(points, node, (node + 50) % count))
        }
        const mean = (values: number[]): number =>
            values.reduce((sum, value) => sum + value, 0) / values.length
        expect(mean(linked)).toBeLessThan(mean(far) / 2)
    })

    test('keeps nodes with no edge near the others, and apart', () => {
        const points = layoutOf(20, [])
        const spread = Math.max(...[...points].map((value) => Math.abs(value)))
        expect(spread).toBeLessThan(2_000)
        expect(
            new Set([
                ...Array.from(
                    { length: 20 },
                    (_, n) => `${String(points[n * 2])},${String(points[n * 2 + 1])}`
                )
            ]).size
        ).toBe(20)
    })

    test('handles a graph with no node and with one node', () => {
        expect([...layoutOf(0, [])]).toEqual([])
        expect([...layoutOf(1, [])]).toEqual([0, 0])
    })
})
