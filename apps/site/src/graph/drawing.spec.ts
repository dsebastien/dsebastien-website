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
    linkedClustersOf,
    overlapsAny,
    pillFormsOf,
    pillPlaceOf,
    pillPlacesOf,
    shownRadius,
    showsClusterLabels,
    showsHubLabels,
    type Box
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

    test('names the clusters of a lit note at full contrast, the others quieter (issue 157)', () => {
        // Clusters: nodes 0-1 in 0, nodes 2-3 in 1, node 4 in 2, node 5 in 3.
        const of = [0, 0, 1, 1, 2, 3]
        const sizes = [2, 2, 1, 1]
        // Nothing lit: every cluster with a shown node has its pill up to the near zoom.
        expect(pillFormsOf(sizes, 1)).toEqual(['strong', 'strong', 'strong', 'strong'])
        expect(pillFormsOf(sizes, 10)).toEqual([undefined, undefined, undefined, undefined])
        // Node 0 lit, with the neighbors 1 and 4: its cluster and the cluster 2 are strong.
        const linked = linkedClustersOf(of, 0, [1, 4])
        expect([...linked].sort()).toEqual([0, 2])
        expect(pillFormsOf(sizes, 1, linked)).toEqual(['strong', 'quiet', 'strong', 'quiet'])
        // Near, only the clusters of the lit nodes keep a pill.
        expect(pillFormsOf(sizes, 10, linked)).toEqual(['strong', undefined, 'strong', undefined])
        // A filter hides the clusters 2 and 3: no pill for a cluster with no
        // shown node, lit or not (the view gives only the shown neighbors).
        const filtered = [2, 2, 0, 0]
        const shown = linkedClustersOf(of, 0, [1])
        expect(pillFormsOf(filtered, 1, shown)).toEqual(['strong', 'quiet', undefined, undefined])
        expect(pillFormsOf(filtered, 1, linked)).toEqual(['strong', 'quiet', undefined, undefined])
        // A lit node in a cluster of its own, with no neighbor.
        expect(pillFormsOf(sizes, 1, linkedClustersOf(of, 5, []))).toEqual([
            'quiet',
            'quiet',
            'quiet',
            'strong'
        ])
    })

    test('places a pill where it covers no label and no lit node, else where it covers fewest', () => {
        const at = (top: number): Box => ({ left: 0, right: 40, top, bottom: top + 20 })
        const dot = (y: number): Box => ({ left: 10, right: 14, top: y, bottom: y + 4 })
        const candidates = [at(100), at(70), at(130)]
        // Free: the first place.
        expect(pillPlaceOf(candidates, [], [], false)).toEqual(at(100))
        // A label in the middle: the next free place.
        expect(pillPlaceOf(candidates, [at(100)], [], false)).toEqual(at(70))
        // Lit nodes under the first two places: the third.
        expect(pillPlaceOf(candidates, [], [dot(80), dot(105)], false)).toEqual(at(130))
        // Every place covers a lit node: a quiet pill goes away, a strong one
        // takes the free place that covers fewest.
        const dots = [dot(75), dot(105), dot(110), dot(135), dot(140)]
        expect(pillPlaceOf(candidates, [], dots, false)).toBeUndefined()
        expect(pillPlaceOf(candidates, [], dots, true)).toEqual(at(70))
        expect(pillPlaceOf(candidates, [at(70)], dots, true)).toEqual(at(100))
        // A quiet pill with its only place taken goes away; a strong one always
        // shows: with no free place, at the place that covers the fewest labels.
        expect(pillPlaceOf([at(100)], [at(100)], [], false)).toBeUndefined()
        expect(pillPlaceOf([at(100)], [at(100)], [], true)).toEqual(at(100))
        expect(pillPlaceOf(candidates, [at(100), at(70), at(75), at(130)], [], true)).toEqual(
            at(100)
        )
    })

    test('gives a strong pill places around its disc, inside the screen (issue 157)', () => {
        const screen = { width: 800, height: 600 }
        const size = { width: 80, height: 24 }
        const disc = (
            x: number,
            y: number,
            radius: number
        ): { x: number; y: number; radius: number } => ({ x, y, radius })
        // A pill that does not move (nothing lit, or quiet): its middle only.
        const still = pillPlacesOf(disc(400, 300, 10), disc(400, 300, 10), size, screen, false)
        expect(still).toEqual([{ left: 360, right: 440, top: 288, bottom: 312 }])
        // A small disc: above and below just outside it, and to its sides.
        const small = pillPlacesOf(disc(400, 300, 10), disc(400, 300, 10), size, screen, true)
        expect(small[0]).toEqual(still[0])
        expect(small.length).toBeGreaterThanOrEqual(5)
        const centers = small.map((box) => [(box.left + box.right) / 2, (box.top + box.bottom) / 2])
        expect(centers).toContainEqual([400, 270])
        expect(centers).toContainEqual([400, 330])
        expect(centers).toContainEqual([400 - 10 - 4 - 40, 300])
        expect(centers).toContainEqual([400 + 10 + 4 + 40, 300])
        // The middle of a small linked disc taken by the label of the lit note:
        // its pill takes the next place, over no label.
        const label = { left: 330, right: 470, top: 290, bottom: 310 }
        const place = pillPlaceOf(small, [label], [], true)
        expect(place).toBeDefined()
        expect(overlapsAny(place ?? label, [label])).toBe(false)
        // A place out of the screen is not one: a disc at the left edge has no
        // place to its left.
        const edge = pillPlacesOf(disc(20, 300, 10), disc(20, 300, 10), size, screen, true)
        for (const box of edge.slice(1)) {
            expect(box.left).toBeGreaterThanOrEqual(0)
            expect(box.right).toBeLessThanOrEqual(800)
            expect(box.top).toBeGreaterThanOrEqual(0)
            expect(box.bottom).toBeLessThanOrEqual(600)
        }
        // A large disc: its pill moves up and down inside it, two steps at most.
        const large = pillPlacesOf(disc(400, 300, 200), disc(400, 300, 200), size, screen, true)
        const middles = large.map((box) => (box.top + box.bottom) / 2)
        expect(middles).toContain(240)
        expect(middles).toContain(360)
        // No place beside a large disc: it would sit on the next disc.
        expect(middles.filter((middle) => middle === 300)).toHaveLength(1)
        // A disc larger than the screen, its label at the top of its rim: no
        // place above the rim, where it would name the space outside it.
        const huge = disc(400, 400, 300)
        const top = pillPlacesOf(disc(400, 128, 0), huge, size, screen, true)
        for (const box of top) expect(box.top).toBeGreaterThanOrEqual(400 - 300)
        expect(top.map((box) => (box.top + box.bottom) / 2)).toContain(158)
    })

    test('never puts a strong pill outside its disc over another disc (issue 157)', () => {
        const screen = { width: 800, height: 600 }
        const size = { width: 80, height: 24 }
        const covers = (box: Box, other: { x: number; y: number; radius: number }): boolean => {
            const x = Math.max(box.left, Math.min(other.x, box.right))
            const y = Math.max(box.top, Math.min(other.y, box.bottom))
            return Math.hypot(x - other.x, y - other.y) < other.radius
        }
        // Two small linked discs side by side, a few pixels apart.
        const one = { x: 400, y: 300, radius: 10 }
        const two = { x: 425, y: 300, radius: 10 }
        const places = pillPlacesOf(one, one, size, screen, true, [one, two])
        expect(places.length).toBeGreaterThan(1)
        for (const box of places.slice(1)) expect(covers(box, two)).toBe(false)
        // A small disc beside a large one: no place on the large disc.
        const large = { x: 520, y: 300, radius: 90 }
        const beside = pillPlacesOf(one, one, size, screen, true, [large, one])
        expect(beside.length).toBeGreaterThan(1)
        for (const box of beside.slice(1)) expect(covers(box, large)).toBe(false)
    })

    test('never puts a pill over the label of the lit note (issue 157)', () => {
        const at = (top: number): Box => ({ left: 0, right: 40, top, bottom: top + 20 })
        const label = { left: 0, right: 60, top: 95, bottom: 125 }
        // The least bad place covers fewer labels, but it covers the lit one: the
        // pill takes another place, over the label of a neighbor.
        const neighbor = at(70)
        expect(pillPlaceOf([at(100), at(70)], [label, neighbor], [], true, label)).toEqual(at(70))
        expect(
            pillPlaceOf([at(100), at(70), at(65)], [neighbor, at(62), label], [], true, label)
        ).toEqual(at(70))
        // A small disc at the edge whose every place covers the lit label: no
        // place is given, and the view draws the pill at its middle and the
        // lit label again on top.
        expect(pillPlaceOf([at(100), at(110)], [label], [], true, label)).toBeUndefined()
        // A quiet pill over it goes away, as before.
        expect(pillPlaceOf([at(100)], [label], [], false, label)).toBeUndefined()
    })

    test('lets a strong pill sit over another disc before it covers a label (issue 157)', () => {
        const at = (top: number): Box => ({ left: 0, right: 40, top, bottom: top + 20 })
        const pill = at(100)
        // Its own places all cover an earlier pill; a spare place (over another
        // disc) covers none: the spare place.
        expect(pillPlaceOf([at(100), at(110)], [pill], [], true, undefined, [at(200)])).toEqual(
            at(200)
        )
        // A free place of its own wins over a spare one.
        expect(pillPlaceOf([at(100), at(150)], [pill], [], true, undefined, [at(200)])).toEqual(
            at(150)
        )
        // No spare place free of labels: the least bad place of its own.
        expect(pillPlaceOf([at(100)], [pill], [], true, undefined, [at(105)])).toEqual(at(100))
        // A quiet pill never takes a spare place.
        expect(pillPlaceOf([at(100)], [pill], [], false, undefined, [at(200)])).toBeUndefined()
        // A spare place over the label of the lit note is never one.
        expect(pillPlaceOf([at(100)], [], [], true, at(200), [at(200)])).toEqual(at(100))
    })
})
