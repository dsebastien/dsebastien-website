import { describe, expect, test } from 'bun:test'
import { adjacencyOf, neighborsIn, NODE_RADIUS, nodeRadius } from './highlight.ts'

// The size of a node and its neighborhood (issue 150, R122): invented graphs.

describe('the radius of a node', () => {
    test('grows with the number of connections, on a square root scale', () => {
        const radii = [0, 1, 4, 16, 64].map((degree) => nodeRadius(degree))
        for (let index = 1; index < radii.length; index += 1) {
            expect(radii[index] ?? 0).toBeGreaterThan(radii[index - 1] ?? 0)
        }
        // Four times the links give twice the growth over the floor, not four times.
        expect(nodeRadius(16) - 2).toBeCloseTo((nodeRadius(4) - 2) * 2)
    })

    test('has a floor and a ceiling', () => {
        expect(nodeRadius(0)).toBe(NODE_RADIUS.min)
        expect(nodeRadius(500)).toBe(NODE_RADIUS.max)
        expect(nodeRadius(20_000)).toBe(NODE_RADIUS.max)
    })

    test('grows a little with the zoom, within 0.6 and 3 times', () => {
        expect(nodeRadius(9, 4)).toBeCloseTo(nodeRadius(9) * 2)
        expect(nodeRadius(9, 100)).toBeCloseTo(nodeRadius(9) * 3)
        expect(nodeRadius(9, 0.01)).toBeCloseTo(nodeRadius(9) * 0.6)
    })
})

describe('the neighbors of a node', () => {
    // 0 - 1, 0 - 2, 2 - 3; node 4 has no edge.
    const adjacency = adjacencyOf(5, new Uint32Array([0, 1, 0, 2, 2, 3]))

    test('are the nodes at the other end of its edges', () => {
        expect([...neighborsIn(adjacency, 0)].sort()).toEqual([1, 2])
        expect([...neighborsIn(adjacency, 2)].sort()).toEqual([0, 3])
        expect([...neighborsIn(adjacency, 3)]).toEqual([2])
    })

    test('are none for a node with no edge', () => {
        expect([...neighborsIn(adjacency, 4)]).toEqual([])
    })
})
