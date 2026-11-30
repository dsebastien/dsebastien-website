import { describe, expect, test } from 'bun:test'
import { clustersOf, type Clusters } from './clusters.ts'
import { layoutRadius } from './highlight.ts'
import { layoutOf, type GraphLayout } from './layout.ts'

// The layout of the global graph at build time (issue 152, R123): each
// cluster laid out on its own in a disc, the discs placed by their links, a
// second taller arrangement for a screen held upright. Seeded, with no clock
// and no random source of the system. Invented graphs only.

type Pairs = [number, number][]

/** A generator of numbers in [0, 1) for the invented graphs. */
function numbers(seed: number): () => number {
    let state = seed
    return () => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
        return state / 2_147_483_648
    }
}

/**
 * An invented garden: `parts` parts of `size` notes, each with a hub that
 * links to most of its part and a few links inside; many links between the
 * first part and the last one, one link between the others and the next;
 * then `loose` notes with no link.
 */
function garden(parts: number, size: number, loose: number): { count: number; pairs: Pairs } {
    const random = numbers(7)
    const keys = new Set<string>()
    const pairs: Pairs = []
    const add = (a: number, b: number): void => {
        if (a === b) return
        const one = Math.min(a, b)
        const two = Math.max(a, b)
        if (keys.has(`${String(one)},${String(two)}`)) return
        keys.add(`${String(one)},${String(two)}`)
        pairs.push([one, two])
    }
    for (let part = 0; part < parts; part += 1) {
        const first = part * size
        for (let node = 1; node < size; node += 1) {
            if (random() < 0.8) add(first, first + node)
            add(first + node, first + Math.floor(random() * size))
            add(first + node, first + Math.floor(random() * size))
        }
    }
    // The first part and the last one are linked; so are the others, one to the next, by one link.
    for (let link = 2; link < 14; link += 1) add(link, (parts - 1) * size + link)
    for (let part = 1; part + 2 < parts; part += 1) add(part * size + 1, (part + 1) * size + 1)
    pairs.sort(([a1, b1], [a2, b2]) => a1 - a2 || b1 - b2)
    return { count: parts * size + loose, pairs }
}

const GARDEN = garden(8, 40, 12)
const CLUSTERS = clustersOf(GARDEN.count, GARDEN.pairs)
const LAYOUT = layoutOf(GARDEN.count, GARDEN.pairs, CLUSTERS)

/** The number of edges of each node. */
function degrees(count: number, pairs: Pairs): number[] {
    const degree = new Array<number>(count).fill(0)
    for (const [a, b] of pairs) {
        degree[a] = (degree[a] ?? 0) + 1
        degree[b] = (degree[b] ?? 0) + 1
    }
    return degree
}

/** The places of the nodes in an arrangement: the wide one, or the tall one. */
function placesOf(layout: GraphLayout, clusters: Clusters, tall: boolean): [number, number][] {
    return Array.from({ length: clusters.of.length }, (_, node) => {
        const disc = layout.discs[clusters.of[node] ?? 0]
        const dx = tall && disc !== undefined ? disc.tallX - disc.x : 0
        const dy = tall && disc !== undefined ? disc.tallY - disc.y : 0
        return [(layout.places[node * 2] ?? 0) + dx, (layout.places[node * 2 + 1] ?? 0) + dy]
    })
}

/** The width and the height of the box of some places. */
function boxOf(places: [number, number][]): { width: number; height: number } {
    const xs = places.map(([x]) => x)
    const ys = places.map(([, y]) => y)
    return {
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys)
    }
}

describe('the layout of the graph', () => {
    test('gives the same places for the same graph', () => {
        const again = layoutOf(GARDEN.count, GARDEN.pairs, clustersOf(GARDEN.count, GARDEN.pairs))
        expect(JSON.stringify({ ...again, places: [...again.places] })).toBe(
            JSON.stringify({ ...LAYOUT, places: [...LAYOUT.places] })
        )
    })

    test('depends on its seed', () => {
        const other = layoutOf(GARDEN.count, GARDEN.pairs, CLUSTERS, { seed: 3 })
        expect([...other.places]).not.toEqual([...LAYOUT.places])
    })

    test('gives whole numbers: two per node, five per disc', () => {
        expect(LAYOUT.places.length).toBe(GARDEN.count * 2)
        expect(LAYOUT.discs).toHaveLength(CLUSTERS.count)
        for (const disc of LAYOUT.discs) {
            for (const value of [disc.x, disc.y, disc.radius, disc.tallX, disc.tallY]) {
                expect(Number.isInteger(value)).toBe(true)
            }
        }
    })

    test('never puts a node on another one, in both arrangements', () => {
        const degree = degrees(GARDEN.count, GARDEN.pairs)
        for (const tall of [false, true]) {
            const places = placesOf(LAYOUT, CLUSTERS, tall)
            for (let a = 0; a < GARDEN.count; a += 1) {
                for (let b = a + 1; b < GARDEN.count; b += 1) {
                    const [ax, ay] = places[a] ?? [0, 0]
                    const [bx, by] = places[b] ?? [0, 0]
                    const need = layoutRadius(degree[a] ?? 0) + layoutRadius(degree[b] ?? 0)
                    expect(Math.hypot(ax - bx, ay - by)).toBeGreaterThanOrEqual(need)
                }
            }
        }
    })

    test('keeps each node inside the disc of its cluster, and a gap between the discs', () => {
        const degree = degrees(GARDEN.count, GARDEN.pairs)
        for (const tall of [false, true]) {
            const places = placesOf(LAYOUT, CLUSTERS, tall)
            places.forEach(([x, y], node) => {
                const disc = LAYOUT.discs[CLUSTERS.of[node] ?? 0]
                const cx = tall ? (disc?.tallX ?? 0) : (disc?.x ?? 0)
                const cy = tall ? (disc?.tallY ?? 0) : (disc?.y ?? 0)
                expect(
                    Math.hypot(x - cx, y - cy) + layoutRadius(degree[node] ?? 0)
                ).toBeLessThanOrEqual(disc?.radius ?? 0)
            })
            LAYOUT.discs.forEach((one, a) => {
                LAYOUT.discs.forEach((two, b) => {
                    if (b <= a) return
                    const distance = tall
                        ? Math.hypot(one.tallX - two.tallX, one.tallY - two.tallY)
                        : Math.hypot(one.x - two.x, one.y - two.y)
                    expect(distance).toBeGreaterThanOrEqual(one.radius + two.radius + 20)
                })
            })
        }
    })

    test('gives a taller arrangement for a screen held upright', () => {
        const wide = boxOf(placesOf(LAYOUT, CLUSTERS, false))
        const tall = boxOf(placesOf(LAYOUT, CLUSTERS, true))
        expect(tall.height / tall.width).toBeGreaterThan(1.3)
        expect(tall.height / tall.width).toBeGreaterThan((wide.height / wide.width) * 1.3)
    })

    test('puts the clusters with the most links between them side by side', () => {
        const first = CLUSTERS.of[0] ?? 0
        const last = CLUSTERS.of[7 * 40] ?? 0
        expect(first).not.toBe(last)
        const gapOf = (a: number, b: number): number => {
            const one = LAYOUT.discs[a]
            const two = LAYOUT.discs[b]
            if (one === undefined || two === undefined) return Infinity
            return Math.hypot(one.x - two.x, one.y - two.y) - one.radius - two.radius
        }
        // Side by side: the gap between them is the smallest gap of the layout, near 60.
        expect(gapOf(first, last)).toBeLessThan(80)
        const others: number[] = []
        LAYOUT.discs.forEach((_, a) => {
            LAYOUT.discs.forEach((_, b) => {
                if (b > a && a !== CLUSTERS.loose && b !== CLUSTERS.loose) others.push(gapOf(a, b))
            })
        })
        const mean = others.reduce((sum, value) => sum + value, 0) / others.length
        expect(gapOf(first, last)).toBeLessThan(mean / 2)
    })

    test('handles a graph with no node, with one node and with no edge', () => {
        const none = layoutOf(0, [], clustersOf(0, []))
        expect([...none.places]).toEqual([])
        expect(none.discs).toEqual([])
        const one = layoutOf(1, [], clustersOf(1, []))
        expect([...one.places]).toEqual([0, 0])
        const apart = layoutOf(5, [], clustersOf(5, []))
        expect(new Set(placesOf(apart, clustersOf(5, []), false).map(String)).size).toBe(5)
    })
})
