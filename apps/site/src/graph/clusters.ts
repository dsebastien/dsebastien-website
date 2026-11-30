// The clusters of the global graph (issue 152, R123): the groups of notes
// that link more to each other than to the rest. The build finds them with
// Louvain communities (Blondel et al., 2008) at a resolution of 2, which
// gives about twenty clusters on the published notes; a small community joins
// the cluster it links to most, and the notes that link to no large cluster
// share one cluster of their own (the loose notes). Each cluster is named by
// its member with the most links inside it, a folder note last: its title
// names a folder, not a topic.
//
// Every step is deterministic: the nodes move in their order, a tie keeps the
// first choice, and the numbers are sums of whole weights. The same graph
// gives the same clusters on every engine.

/** The clusters of a graph. */
export interface Clusters {
    /** The cluster of each node, from 0, the largest cluster first. */
    readonly of: Int32Array
    /** The number of clusters. */
    readonly count: number
    /** The cluster of the loose notes (the small parts with no large neighbor), or -1. */
    readonly loose: number
}

/** The resolution of the communities: 2 gives about twenty clusters on 20,000 notes. */
const RESOLUTION = 2

/** The size under which a community joins another one. */
function smallest(count: number): number {
    return Math.max(2, Math.round(count * 0.002), Math.min(30, Math.ceil(count / 12)))
}

/** The edges as two lists, with no loop. */
function listsOf(pairs: readonly (readonly [number, number])[]): { from: number[]; to: number[] } {
    const from: number[] = []
    const to: number[] = []
    for (const [a, b] of pairs) {
        if (a === b) continue
        from.push(a)
        to.push(b)
    }
    return { from, to }
}

/** The Louvain community of each node, numbered by their first node. */
function louvain(count: number, pairs: readonly (readonly [number, number])[]): Int32Array {
    let { from, to } = listsOf(pairs)
    let weight = new Array<number>(from.length).fill(1)
    let size = count
    let strength = new Float64Array(size)
    for (let edge = 0; edge < from.length; edge += 1) {
        const a = from[edge] ?? 0
        const b = to[edge] ?? 0
        strength[a] = (strength[a] ?? 0) + 1
        strength[b] = (strength[b] ?? 0) + 1
    }
    const total = from.length * 2
    const member = new Int32Array(count)
    for (let node = 0; node < count; node += 1) member[node] = node
    if (total === 0) return member
    for (let level = 0; level < 20; level += 1) {
        // The neighbors of each node of this level, with the weights.
        const start = new Int32Array(size + 1)
        for (let edge = 0; edge < from.length; edge += 1) {
            const a = from[edge] ?? 0
            const b = to[edge] ?? 0
            start[a + 1] = (start[a + 1] ?? 0) + 1
            start[b + 1] = (start[b + 1] ?? 0) + 1
        }
        for (let node = 0; node < size; node += 1) {
            start[node + 1] = (start[node + 1] ?? 0) + (start[node] ?? 0)
        }
        const next = start.slice(0, size)
        const list = new Int32Array(start[size] ?? 0)
        const listWeight = new Float64Array(start[size] ?? 0)
        for (let edge = 0; edge < from.length; edge += 1) {
            const a = from[edge] ?? 0
            const b = to[edge] ?? 0
            const w = weight[edge] ?? 1
            list[next[a] ?? 0] = b
            listWeight[next[a] ?? 0] = w
            next[a] = (next[a] ?? 0) + 1
            list[next[b] ?? 0] = a
            listWeight[next[b] ?? 0] = w
            next[b] = (next[b] ?? 0) + 1
        }
        const community = new Int32Array(size)
        const sum = new Float64Array(size)
        for (let node = 0; node < size; node += 1) {
            community[node] = node
            sum[node] = strength[node] ?? 0
        }
        const toCommunity = new Float64Array(size)
        const touched: number[] = []
        let movedAny = false
        for (let round = 0; round < 50; round += 1) {
            let moved = 0
            for (let node = 0; node < size; node += 1) {
                const own = community[node] ?? 0
                const k = strength[node] ?? 0
                touched.length = 0
                for (let slot = start[node] ?? 0; slot < (start[node + 1] ?? 0); slot += 1) {
                    const c = community[list[slot] ?? 0] ?? 0
                    if ((toCommunity[c] ?? 0) === 0) touched.push(c)
                    toCommunity[c] = (toCommunity[c] ?? 0) + (listWeight[slot] ?? 0)
                }
                sum[own] = (sum[own] ?? 0) - k
                let best = own
                let bestGain = (toCommunity[own] ?? 0) - (RESOLUTION * k * (sum[own] ?? 0)) / total
                for (const c of touched) {
                    const gain = (toCommunity[c] ?? 0) - (RESOLUTION * k * (sum[c] ?? 0)) / total
                    if (gain > bestGain + 1e-12) {
                        best = c
                        bestGain = gain
                    }
                }
                for (const c of touched) toCommunity[c] = 0
                toCommunity[own] = 0
                sum[best] = (sum[best] ?? 0) + k
                if (best !== own) {
                    community[node] = best
                    moved += 1
                }
            }
            if (moved === 0) break
            movedAny = true
        }
        if (!movedAny) break
        // The communities of this level become the nodes of the next one.
        const renumber = new Int32Array(size).fill(-1)
        let communities = 0
        for (let node = 0; node < size; node += 1) {
            const c = community[node] ?? 0
            if (renumber[c] === -1) {
                renumber[c] = communities
                communities += 1
            }
        }
        for (let node = 0; node < count; node += 1) {
            member[node] = renumber[community[member[node] ?? 0] ?? 0] ?? 0
        }
        const folded = new Map<number, number>()
        for (let edge = 0; edge < from.length; edge += 1) {
            const a = renumber[community[from[edge] ?? 0] ?? 0] ?? 0
            const b = renumber[community[to[edge] ?? 0] ?? 0] ?? 0
            if (a === b) continue
            const key = Math.min(a, b) * communities + Math.max(a, b)
            folded.set(key, (folded.get(key) ?? 0) + (weight[edge] ?? 1))
        }
        const keys = [...folded.keys()].sort((one, two) => one - two)
        from = keys.map((key) => Math.floor(key / communities))
        to = keys.map((key) => key % communities)
        weight = keys.map((key) => folded.get(key) ?? 0)
        const nextStrength = new Float64Array(communities)
        for (let node = 0; node < size; node += 1) {
            const c = renumber[community[node] ?? 0] ?? 0
            nextStrength[c] = (nextStrength[c] ?? 0) + (strength[node] ?? 0)
        }
        strength = nextStrength
        size = communities
    }
    return member
}

/**
 * The clusters of a graph of `count` nodes.
 *
 * @param pairs the edges, as pairs of node indexes, in a fixed order
 */
export function clustersOf(count: number, pairs: readonly (readonly [number, number])[]): Clusters {
    if (count === 0) return { of: new Int32Array(0), count: 0, loose: -1 }
    const raw = louvain(count, pairs)
    let communities = 0
    for (const value of raw) communities = Math.max(communities, value + 1)
    const size = new Int32Array(communities)
    for (const value of raw) size[value] = (size[value] ?? 0) + 1
    // The links between the communities.
    const links = Array.from({ length: communities }, () => new Map<number, number>())
    for (const [a, b] of pairs) {
        const one = raw[a] ?? 0
        const two = raw[b] ?? 0
        if (one === two) continue
        const from = links[one]
        const to = links[two]
        from?.set(two, (from.get(two) ?? 0) + 1)
        to?.set(one, (to.get(one) ?? 0) + 1)
    }
    // A small community joins the large one it links to most (a tie: the first); with none, the loose notes (-1).
    const minimum = smallest(count)
    const target = new Int32Array(communities)
    for (let community = 0; community < communities; community += 1) {
        if ((size[community] ?? 0) >= minimum) {
            target[community] = community
            continue
        }
        let best = -1
        let bestWeight = 0
        for (const [other, weight] of links[community] ?? []) {
            if ((size[other] ?? 0) < minimum) continue
            if (weight > bestWeight || (weight === bestWeight && other < best)) {
                best = other
                bestWeight = weight
            }
        }
        target[community] = best
    }
    // The clusters, the largest first (a tie: the one of the first node).
    const grouped = Int32Array.from(raw, (value) => target[value] ?? -1)
    const sizes = new Map<number, { size: number; first: number }>()
    grouped.forEach((group, node) => {
        const known = sizes.get(group)
        if (known === undefined) sizes.set(group, { size: 1, first: node })
        else known.size += 1
    })
    const order = [...sizes.entries()].sort(
        ([, one], [, two]) => two.size - one.size || one.first - two.first
    )
    const index = new Map(order.map(([group], at) => [group, at]))
    return {
        of: Int32Array.from(grouped, (group) => index.get(group) ?? 0),
        count: order.length,
        loose: index.get(-1) ?? -1
    }
}

/**
 * The label of each cluster: its member with the most links inside the
 * cluster (a tie: the first node), a note for which `last` is true (a folder
 * note) only when no other member has a link inside; -1 for the cluster of
 * the loose notes.
 */
export function clusterLabelsOf(
    clusters: Clusters,
    pairs: readonly (readonly [number, number])[],
    last: (node: number) => boolean
): number[] {
    const inner = new Int32Array(clusters.of.length)
    for (const [a, b] of pairs) {
        if (a === b || clusters.of[a] !== clusters.of[b]) continue
        inner[a] = (inner[a] ?? 0) + 1
        inner[b] = (inner[b] ?? 0) + 1
    }
    const labels = new Array<number>(clusters.count).fill(-1)
    const best = new Array<{ late: boolean; links: number }>(clusters.count)
    clusters.of.forEach((cluster, node) => {
        if (cluster === clusters.loose) return
        const own = { late: last(node), links: inner[node] ?? 0 }
        const known = best[cluster]
        if (
            known === undefined ||
            (known.late && !own.late) ||
            (known.late === own.late && own.links > known.links)
        ) {
            best[cluster] = own
            labels[cluster] = node
        }
    })
    return labels
}
