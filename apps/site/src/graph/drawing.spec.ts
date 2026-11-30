import { describe, expect, test } from 'bun:test'
import {
    arrangementOf,
    bundlesOf,
    clusterSizesOf,
    EDGE_ALPHAS,
    edgeStep,
    fitText,
    isFar,
    labelLeft,
    overlapsAny,
    shownRadius,
    showsClusterLabels,
    showsHubLabels
} from './drawing.ts'
import { layoutRadius, nodeRadius } from './highlight.ts'

// The rules of the drawing of the global graph (issue 152, R123): the size of
// a node, the alpha of an edge, the level of detail, the bundles between the
// clusters, the arrangement and the labels. Invented numbers only.

describe('the drawing of the global graph', () => {
    test('never draws a node larger than its space in the layout, but keeps a dot', () => {
        for (const degree of [0, 1, 4, 30, 500, 10_000]) {
            for (const scale of [0.05, 0.2, 0.5, 1, 3, 20]) {
                const radius = shownRadius(degree, scale)
                expect(radius).toBeLessThanOrEqual(nodeRadius(degree, scale))
                expect(radius).toBeLessThanOrEqual(Math.max(layoutRadius(degree) * scale, 3.2))
                expect(radius).toBeGreaterThanOrEqual(0.9)
            }
        }
        // Zoomed in, a node has the size of R122.
        expect(shownRadius(30, 4)).toBe(nodeRadius(30, 4))
        // Far, a hub stays larger than a note with one link.
        expect(shownRadius(5_000, 0.1)).toBeGreaterThan(shownRadius(1, 0.1))
    })

    test('makes an edge fainter as the larger of its ends has more links', () => {
        expect(EDGE_ALPHAS[edgeStep(1)]).toBe(0.3)
        expect(EDGE_ALPHAS[edgeStep(4)]).toBe(0.3)
        expect(EDGE_ALPHAS[edgeStep(10_000)]).toBe(0.03)
        let last = edgeStep(1)
        for (let degree = 2; degree < 20_000; degree += 37) {
            const step = edgeStep(degree)
            expect(step).toBeLessThanOrEqual(last)
            last = step
        }
    })

    test('draws bundles far away and single edges near', () => {
        expect(isFar(1)).toBe(true)
        expect(isFar(2)).toBe(true)
        expect(isFar(3)).toBe(false)
        expect(showsClusterLabels(1)).toBe(true)
        expect(showsClusterLabels(10)).toBe(false)
        expect(showsHubLabels(1)).toBe(false)
        expect(showsHubLabels(2)).toBe(true)
    })

    test('gives one bundle per pair of linked clusters, of the shown nodes only', () => {
        // Clusters: nodes 0-2 in 0, nodes 3-4 in 1, node 5 in 2.
        const of = [0, 0, 0, 1, 1, 2]
        const edges = Uint32Array.from([0, 1, 0, 3, 1, 3, 2, 4, 3, 5, 4, 5, 2, 5])
        const all = new Uint8Array(6).fill(1)
        expect(bundlesOf(edges, of, all)).toEqual([
            { a: 0, b: 1, links: 3 },
            { a: 1, b: 2, links: 2 },
            { a: 0, b: 2, links: 1 }
        ])
        // A filter hides node 5: its cluster has no bundle.
        const some = Uint8Array.from([1, 1, 1, 1, 1, 0])
        expect(bundlesOf(edges, of, some)).toEqual([{ a: 0, b: 1, links: 3 }])
        expect(clusterSizesOf(of, some, 3)).toEqual([3, 2, 0])
    })

    test('uses the tall arrangement on a screen held upright', () => {
        expect(arrangementOf(390, 700)).toBe('tall')
        expect(arrangementOf(1600, 900)).toBe('wide')
        expect(arrangementOf(800, 840)).toBe('wide')
    })

    test('never puts a label over another one, and cuts one to fit the screen', () => {
        const box = { left: 0, right: 10, top: 0, bottom: 10 }
        expect(overlapsAny(box, [{ left: 10, right: 20, top: 0, bottom: 10 }])).toBe(false)
        expect(overlapsAny(box, [{ left: 9, right: 20, top: 9, bottom: 10 }])).toBe(true)
        const measure = (text: string): number => text.length * 7
        expect(fitText('A short title', 400, measure)).toBe('A short title')
        const cut = fitText('A very long title of a note that goes on and on', 140, measure)
        expect(cut?.endsWith('…')).toBe(true)
        expect(measure(cut ?? '')).toBeLessThanOrEqual(140)
        expect(fitText('A title', 10, measure)).toBeUndefined()
        // A label goes to the right of its node, else to the left, inside the screen.
        expect(labelLeft(100, 5, 50, 400)).toBe(105)
        expect(labelLeft(380, 5, 50, 400)).toBe(325)
    })
})
