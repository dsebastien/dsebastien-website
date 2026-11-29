// The form of the graph data file (issue 52, GRAPH-01, R115): what the build
// writes and what the graph page reads. The build and the page both use this
// module, so it imports nothing of the build. The file is compact: the nodes
// are one flat list of numbers, each edge is written as small gaps from the
// edge before it, which Brotli packs well, and the address of a note comes
// from its folder and its file name (`graphPathOf`), which is mostly its
// title, so the file holds no list of addresses (R115, PROTO-09).

/** The version of the form of the file. A change of the form raises it. */
export const GRAPH_FORMAT = 1

/** The numbers of one node in `GraphData.nodes`: x, y, type, folder. */
export const NODE_FIELDS = 4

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
        data.nodes.length !== data.titles.length * NODE_FIELDS ||
        data.names.length !== data.titles.length ||
        data.edges.length % 2 !== 0
    ) {
        throw new Error('the graph data file does not have the form of the site')
    }
    return data as GraphData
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

/** The folder of the filter of the graph: the first two levels of a folder of the notes. */
export function filterFolderOf(folder: string): string {
    return folder.split('/').slice(0, 2).join('/')
}
