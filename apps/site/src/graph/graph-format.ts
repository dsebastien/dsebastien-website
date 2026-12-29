// The form of the graph data file (issue 52, GRAPH-01, R115): what the build
// writes and what the graph page reads. The build and the page both use this
// module, so it imports nothing of the build. The file is compact: the nodes
// are one flat list of numbers, each edge is written as small gaps from the
// edge before it, which Brotli packs well, and the address of a note comes
// from its folder and its file name (`graphPathOf`), which is mostly its
// title, so the file holds no list of addresses (R115, PROTO-09). Version 2
// (issue 152, R123) adds the clusters: the cluster of each node, and per
// cluster its label and its disc in both arrangements.

/** The version of the form of the file. A change of the form raises it. */
export const GRAPH_FORMAT = 2

/** The numbers of one node in `GraphData.nodes`: x, y, type, folder. */
export const NODE_FIELDS = 4

/** The numbers of one cluster in `GraphData.discs`: label, x, y, radius, tall x, tall y. */
export const CLUSTER_FIELDS = 6

/** The disc of a cluster, as the page reads it. */
export interface ClusterDisc {
    /** The node that names the cluster, or -1 for the cluster of the loose notes. */
    readonly label: number
    /** The middle of the disc in the wide arrangement, and its radius. */
    readonly x: number
    readonly y: number
    readonly radius: number
    /** The middle of the disc in the tall arrangement (a screen held upright); its nodes move with it. */
    readonly tallX: number
    readonly tallY: number
}

/** The graph data file, as the build writes it. */
export interface GraphData {
    readonly version: typeof GRAPH_FORMAT
    /** The families of note types, in the order of `TYPE_FAMILIES` (R112). */
    readonly families: readonly string[]
    /** Each note type of the nodes: its singular label and the index of its family. */
    readonly types: readonly (readonly [label: string, family: number])[]
    /** The folders of the notes, in code point order: `''` is the root of the vault. */
    readonly folders: readonly string[]
    /**
     * Per node, in the order of the canonical paths: x and y (whole numbers),
     * the index of its type in `types` (-1 for no type) and of its folder.
     */
    readonly nodes: readonly number[]
    /** The display title of each node. */
    readonly titles: readonly string[]
    /**
     * The file name of each node without `.md`: `''` when it is the title. A
     * text that starts with `/` is the canonical path itself, for a path that
     * `graphPathOf` does not give.
     */
    readonly names: readonly string[]
    /** The edges, each a pair of node indexes `a < b`, in order, as gaps (`encodeEdges`). */
    readonly edges: readonly number[]
    /** The cluster of each node, an index of a disc. */
    readonly clusters: readonly number[]
    /** Per cluster, the numbers of its disc (`CLUSTER_FIELDS`, `discsOf`). */
    readonly discs: readonly number[]
}

/**
 * Writes edges as gaps: for each pair `[a, b]` (with `a < b`, sorted), the
 * gap from the `a` before it, then the gap from the `b` before it when `a`
 * is the same, else from `a`. Every number is small and positive.
 */
export function encodeEdges(pairs: readonly (readonly [number, number])[]): number[] {
    const out: number[] = []
    let lastA = 0
    let lastB = 0
    for (const [a, b] of pairs) {
        const gap = a - lastA
        out.push(gap, b - (gap === 0 ? lastB : a))
        lastA = a
        lastB = b
    }
    return out
}

/** Reads the edges of `encodeEdges` into one list `a0, b0, a1, b1, ...`. */
export function decodeEdges(gaps: readonly number[]): Uint32Array {
    const out = new Uint32Array(gaps.length)
    let lastA = 0
    let lastB = 0
    for (let index = 0; index + 1 < gaps.length; index += 2) {
        const gap = gaps[index] ?? 0
        const a = lastA + gap
        const b = (gap === 0 ? lastB : a) + (gaps[index + 1] ?? 0)
        out[index] = a
        out[index + 1] = b
        lastA = a
        lastB = b
    }
    return out
}

/** Reads and checks the shape of a graph data file. */
export function graphDataFrom(value: unknown): GraphData {
    const data = value as Partial<GraphData> | null
    if (
        data === null ||
        typeof data !== 'object' ||
        data.version !== GRAPH_FORMAT ||
        !Array.isArray(data.families) ||
        !Array.isArray(data.types) ||
        !Array.isArray(data.folders) ||
        !Array.isArray(data.nodes) ||
        !Array.isArray(data.titles) ||
        !Array.isArray(data.names) ||
        !Array.isArray(data.edges) ||
        !Array.isArray(data.clusters) ||
        !Array.isArray(data.discs) ||
        data.nodes.length !== data.titles.length * NODE_FIELDS ||
        data.names.length !== data.titles.length ||
        data.clusters.length !== data.titles.length ||
        data.discs.length % CLUSTER_FIELDS !== 0 ||
        data.edges.length % 2 !== 0
    ) {
        throw new Error('the graph data file does not have the form of the site')
    }
    // Each node in a cluster that has a disc, each label a node (or -1, the loose notes).
    const clusters = data.discs.length / CLUSTER_FIELDS
    const nodes = data.titles.length
    const index = (value: unknown, from: number, below: number): boolean =>
        Number.isInteger(value) && (value as number) >= from && (value as number) < below
    if (
        !data.clusters.every((cluster) => index(cluster, 0, clusters)) ||
        !data.discs.every((value, at) => at % CLUSTER_FIELDS !== 0 || index(value, -1, nodes))
    ) {
        throw new Error('the graph data file names a cluster or a label that it does not hold')
    }
    return data as GraphData
}

/** The disc of each cluster of a graph data file. */
export function discsOf(data: GraphData): ClusterDisc[] {
    const out: ClusterDisc[] = []
    for (let base = 0; base + CLUSTER_FIELDS <= data.discs.length; base += CLUSTER_FIELDS) {
        const [label = -1, x = 0, y = 0, radius = 0, tallX = 0, tallY = 0] = data.discs.slice(
            base,
            base + CLUSTER_FIELDS
        )
        out.push({ label, x, y, radius, tallX, tallY })
    }
    return out
}

/**
 * The canonical path of a note from its folder and its file name: the
 * encoding of `canonicalPath()` of the resolver (URL-01), the twin that the
 * graph page needs without the module of the resolver. `graph-data.spec.ts`
 * checks it against the resolver, and the build writes the path itself for a
 * note whose path it does not give.
 */
export function graphPathOf(folder: string, name: string): string {
    return `/${[...(folder === '' ? [] : folder.split('/')), name]
        .map((segment) => encodeURIComponent(segment).replaceAll('%20', '+'))
        .join('/')}`
}

/** The canonical path of each node of a graph data file. */
export function graphPathsOf(data: GraphData): string[] {
    return data.titles.map((title, node) => {
        const name = data.names[node] ?? ''
        if (name.startsWith('/')) return name
        const folder = data.folders[data.nodes[node * NODE_FIELDS + 3] ?? 0] ?? ''
        return graphPathOf(folder, name === '' ? title : name)
    })
}

/**
 * Whether a folder of the notes is in the folder of the filter of the graph:
 * that folder or a folder under it, at any depth (issue 155, R125). `Notes 2`
 * is not under `Notes`, and `''`, the root of the vault, holds every folder.
 */
export function isInFolder(folder: string, wanted: string): boolean {
    return wanted === '' || folder === wanted || folder.startsWith(`${wanted}/`)
}

/** The version of the form of the facts file. A change of the form raises it. */
export const GRAPH_FACTS_FORMAT = 2

/** The way of an edge `a < b` in the facts: `a` links to `b`, `b` links to `a`, or both. */
export const EDGE_WAYS = { forward: '1', back: '2', both: '3' } as const

/**
 * The facts of a graph data file (issue 23): what the MCP server of the site
 * needs and the graph page does not, so no reader loads it. Every list is in
 * the order of the nodes or of the edges of the graph data file that `graph` names.
 */
export interface GraphFacts {
    readonly version: typeof GRAPH_FACTS_FORMAT
    /**
     * The revisions of the release of this build, as `/-/deployment.json`
     * names them: `null` for a build that no deployment started.
     */
    readonly release: { readonly content: string; readonly site: string } | null
    /** The hash of the text of the graph data file (`graphHashOf`). */
    readonly graph: string
    /** The folded forms of the tags, in code point order. */
    readonly tags: readonly string[]
    /** Per node, one after the other: the number of its tags, then their indexes in `tags`. */
    readonly tagged: readonly number[]
    /** Per node, the day of its last update as days since 1970-01-01: `null` when it is not known. */
    readonly days: readonly (number | null)[]
    /** One sign per edge, in the order of the edges (`EDGE_WAYS`). */
    readonly ways: string
    /**
     * The published canvases, which are no node of the graph, in the order of
     * their paths: the title, the canonical path of the page, and the day of
     * the last update as in `days`.
     */
    readonly canvases: readonly (readonly [title: string, path: string, day: number | null])[]
}

/** Whether a value is a canvas of the facts. */
function isCanvasFact(value: unknown): boolean {
    if (!Array.isArray(value) || value.length !== 3) return false
    const [title, path, day] = value as unknown[]
    return (
        typeof title === 'string' &&
        typeof path === 'string' &&
        (day === null || typeof day === 'number')
    )
}

/** The hash of a graph data file as its facts name it, from its SHA-256 in hexadecimal. */
export function graphHashOf(sha256: string): string {
    return sha256.slice(0, 32)
}

/**
 * Reads and checks the shape of a facts file, for the graph data file with
 * these numbers of nodes and edges.
 */
export function graphFactsFrom(value: unknown, nodes: number, edges: number): GraphFacts {
    const facts = value as Partial<GraphFacts> | null
    const release = facts?.release
    if (
        facts === null ||
        typeof facts !== 'object' ||
        facts.version !== GRAPH_FACTS_FORMAT ||
        typeof facts.graph !== 'string' ||
        release === undefined ||
        (release !== null &&
            (typeof release.content !== 'string' || typeof release.site !== 'string')) ||
        !Array.isArray(facts.tags) ||
        !Array.isArray(facts.tagged) ||
        !Array.isArray(facts.days) ||
        typeof facts.ways !== 'string' ||
        !Array.isArray(facts.canvases) ||
        !facts.canvases.every(isCanvasFact) ||
        facts.days.length !== nodes ||
        facts.ways.length !== edges
    ) {
        throw new Error('the facts of the graph do not have the form of the site')
    }
    let at = 0
    for (let node = 0; node < nodes; node += 1) at += 1 + Number(facts.tagged[at])
    if (at !== facts.tagged.length) {
        throw new Error('the facts of the graph do not hold the tags of each note')
    }
    return facts as GraphFacts
}
