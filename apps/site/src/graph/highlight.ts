// The size of a node and its neighborhood, for both graphs (issue 150, R122).
//
// The size of a node follows its number of connections (its edges, the links
// in and out, one time per neighbor), on the square root of that number: a
// hub stays larger than a note with few links, but a note with 500 links
// does not cover its part of the picture. The radius has a floor, so a note
// with no link stays a dot that a finger finds, and a ceiling.
//
// The neighborhood of a node is what a pointer over it, a tap on it or a
// focus on its entry lights: the node, its edges and the nodes at their ends.

/** The radius of a node on the screen, in CSS pixels, before the zoom. */
export const NODE_RADIUS = { min: 2.5, max: 12, perRoot: 1.1 } as const

/**
 * The radius of a node on the screen: from its degree, on a square root
 * scale between the floor and the ceiling, a little larger when zoomed in
 * (the zoom counts on its square root too, from 0.6 to 3 times).
 */
export function nodeRadius(degree: number, scale = 1): number {
    const zoom = Math.min(Math.max(Math.sqrt(scale), 0.6), 3)
    const base = Math.min(
        Math.max(2 + Math.sqrt(Math.max(degree, 0)) * NODE_RADIUS.perRoot, NODE_RADIUS.min),
        NODE_RADIUS.max
    )
    return base * zoom
}

/**
 * The space of a node in the layout of the global graph, its radius in
 * layout units: the radius of a node at a zoom of 1 (issue 152, R123). The
 * global graph never draws a node larger than this space times the zoom.
 */
export function layoutRadius(degree: number): number {
    return nodeRadius(degree, 1)
}

/** The neighbors of each node, from the edges: the neighbors of `n` are `list[start[n]]` to `list[start[n + 1] - 1]`. */
export interface Adjacency {
    readonly start: Uint32Array
    readonly list: Uint32Array
}

/** The neighbors of each node of a graph of `count` nodes, from its edges `a0, b0, a1, b1, ...`. */
export function adjacencyOf(count: number, edges: Uint32Array): Adjacency {
    const start = new Uint32Array(count + 1)
    for (const node of edges) {
        if (node < count) start[node + 1] = (start[node + 1] ?? 0) + 1
    }
    for (let node = 0; node < count; node += 1) {
        start[node + 1] = (start[node + 1] ?? 0) + (start[node] ?? 0)
    }
    const list = new Uint32Array(start[count] ?? 0)
    const next = start.slice(0, count)
    for (let index = 0; index + 1 < edges.length; index += 2) {
        const a = edges[index] ?? 0
        const b = edges[index + 1] ?? 0
        if (a >= count || b >= count) continue
        list[next[a] ?? 0] = b
        next[a] = (next[a] ?? 0) + 1
        list[next[b] ?? 0] = a
        next[b] = (next[b] ?? 0) + 1
    }
    return { start, list }
}

/** The neighbors of one node. */
export function neighborsIn(adjacency: Adjacency, node: number): Uint32Array {
    return adjacency.list.subarray(adjacency.start[node] ?? 0, adjacency.start[node + 1] ?? 0)
}
