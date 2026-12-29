import { compareEachCodePoint as compareCodePoints } from '../../../plugin/src/publishing/order.ts'
import { TYPE_FAMILIES, typeFamilyOf } from '../type-labels.ts'
import { clusterLabelsOf, clustersOf } from './clusters.ts'
import { encodeEdges, GRAPH_FORMAT, graphPathOf, type GraphData } from './graph-format.ts'
import { LAYOUT_SEED, layoutOf } from './layout.ts'

// The data of the global graph of a build (issue 52, GRAPH-01, R115). Only
// published notes are nodes, and an edge joins two published notes that a
// link of the link index joins (`SitePages`: the links of the text, the
// embeds and the links of the properties), in either way, one time. The
// clusters come from `clusters.ts` and the places from the layout of the
// build (`layout.ts`, issue 152, R123). Every list is in code point order, so
// the same content gives the same bytes on every system.

/** A published note, as the graph needs it. */
export interface GraphNote {
    readonly vaultPath: string
    /** The canonical path of its page. */
    readonly path: string
    /** Its display title. */
    readonly title: string
    /** Its note type: the canonical name and the singular label. */
    readonly type?: { readonly name: string; readonly one: string } | undefined
}

/** A link of one published note to another, by their vault paths. */
export interface GraphLink {
    readonly from: string
    readonly to: string
}

/** The folder of a note: `''` is the root of the vault. */
function folderOf(vaultPath: string): string {
    return vaultPath.split('/').slice(0, -1).join('/')
}

/**
 * A folder of the filter of the graph: its path, its text in the list and,
 * for a folder of the second level, its accessible name with its parent
 * ("A in Notes"), since its text holds only its own name.
 */
export interface FilterFolder {
    readonly folder: string
    readonly label: string
    readonly name?: string
}

/** The indent of a folder of the second level in the list of the filter. */
const FILTER_INDENT = ' '.repeat(4)

/**
 * The folders of the filter of a graph data file (issue 155, R125): the first
 * two levels of the folders of the notes, as a tree. Each folder of the first
 * level comes first, also with no note of its own, then its folders of the
 * second level, indented, by their names, each with its parent in its
 * accessible name. A deeper folder is in the folder of the second level above
 * it (`isInFolder`), so that the list stays short. The
 * root is not in the list: "Every folder" is the root with every folder under
 * it. The order is that of the code points, level by level, so that the
 * folders of `Notes` come before `Notes 2`.
 */
export function filterFoldersOf(data: GraphData): FilterFolder[] {
    const tops = new Map<string, Set<string>>()
    for (const folder of data.folders) {
        const [top, second] = folder.split('/')
        if (top === undefined || top === '') continue
        const seconds = tops.get(top) ?? new Set<string>()
        if (second !== undefined) seconds.add(second)
        tops.set(top, seconds)
    }
    const out: FilterFolder[] = []
    for (const top of [...tops.keys()].sort(compareCodePoints)) {
        out.push({ folder: top, label: top })
        for (const second of [...(tops.get(top) ?? [])].sort(compareCodePoints)) {
            out.push({
                folder: `${top}/${second}`,
                label: `${FILTER_INDENT}${second}`,
                name: `${second} in ${top}`
            })
        }
    }
    return out
}

/** The notes in the order of the nodes of a graph data file. */
export function inGraphOrder<T extends Pick<GraphNote, 'path' | 'vaultPath'>>(
    notes: readonly T[]
): T[] {
    return [...notes].sort(
        (one, two) =>
            compareCodePoints(one.path, two.path) || compareCodePoints(one.vaultPath, two.vaultPath)
    )
}

/** The graph data of these published notes and links. */
export function graphDataOf(
    notes: readonly GraphNote[],
    links: readonly GraphLink[],
    options: { seed?: number } = {}
): GraphData {
    const ordered = inGraphOrder(notes)
    const indexOf = new Map(ordered.map((note, index) => [note.vaultPath, index]))
    const types = [
        ...new Map(
            ordered.flatMap((note) =>
                note.type === undefined ? [] : [[note.type.one, note.type.name] as const]
            )
        )
    ].sort(([one], [two]) => compareCodePoints(one, two))
    const typeIndex = new Map(types.map(([label], index) => [label, index]))
    const folders = [...new Set(ordered.map((note) => folderOf(note.vaultPath)))].sort(
        compareCodePoints
    )
    const folderIndex = new Map(folders.map((folder, index) => [folder, index]))
    const keys = new Set<number>()
    const pairs: [number, number][] = []
    for (const link of links) {
        const one = indexOf.get(link.from)
        const two = indexOf.get(link.to)
        if (one === undefined || two === undefined || one === two) continue
        const a = Math.min(one, two)
        const b = Math.max(one, two)
        const key = a * ordered.length + b
        if (keys.has(key)) continue
        keys.add(key)
        pairs.push([a, b])
    }
    pairs.sort(([a1, b1], [a2, b2]) => a1 - a2 || b1 - b2)
    const clusters = clustersOf(ordered.length, pairs)
    // A folder note names a folder, not a topic: it names its cluster last.
    const labels = clusterLabelsOf(
        clusters,
        pairs,
        (node) => ordered[node]?.type?.name === 'folder-notes'
    )
    const { places, discs } = layoutOf(ordered.length, pairs, clusters, {
        seed: options.seed ?? LAYOUT_SEED
    })
    const nodes: number[] = []
    ordered.forEach((note, index) => {
        nodes.push(
            places[index * 2] ?? 0,
            places[index * 2 + 1] ?? 0,
            note.type === undefined ? -1 : (typeIndex.get(note.type.one) ?? -1),
            folderIndex.get(folderOf(note.vaultPath)) ?? 0
        )
    })
    // The file name when it is not the title, and the path itself when the
    // twin of the resolver does not give it.
    const names = ordered.map((note) => {
        const name = (note.vaultPath.split('/').pop() ?? '').replace(/\.md$/u, '')
        if (graphPathOf(folderOf(note.vaultPath), name) !== note.path) return note.path
        return name === note.title ? '' : name
    })
    return {
        version: GRAPH_FORMAT,
        families: [...TYPE_FAMILIES],
        types: types.map(([label, name]) => [label, TYPE_FAMILIES.indexOf(typeFamilyOf(name))]),
        folders,
        nodes,
        titles: ordered.map((note) => note.title),
        names,
        edges: encodeEdges(pairs),
        clusters: [...clusters.of],
        discs: discs.flatMap((disc, cluster) => [
            labels[cluster] ?? -1,
            disc.x,
            disc.y,
            disc.radius,
            disc.tallX,
            disc.tallY
        ])
    }
}

/** The text of the graph data file: JSON with no space. */
export function graphDataText(data: GraphData): string {
    return JSON.stringify(data)
}
