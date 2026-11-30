// Computes the places of the layout variants of issue 152 (a throwaway
// prototype) from a graph data file of the site, and writes one file per
// variant next to it: `layout-A.json`, `layout-B.json`, `layout-C.json`.
//
//     bun prototypes/graph-layout/layouts.ts .content/graph-152/data.json [A|B|C ...] [--now]
//
// `--now` also times the layout of today (`apps/site/src/graph/layout.ts`) on the same graph.
// It prints the compute time of each variant and the bytes it adds to the
// data file with Brotli. Every place is a whole number; the run is
// deterministic (seeded, no random source of the system).

import { brotliCompressSync, constants } from 'node:zlib'
import { dirname, join } from 'node:path'
import { decodeEdges, NODE_FIELDS, type GraphData } from '../../apps/site/src/graph/graph-format.ts'
import { layoutOf } from '../../apps/site/src/graph/layout.ts'
import {
    centerAndMeasure,
    componentsOf,
    degreesOf,
    forceAtlas2,
    louvain,
    placeDiscs,
    radiusOf,
    removeOverlaps,
    scaleToDensity,
    subgraphOf,
    sunflower,
    type Disc,
    type Graph
} from './algorithms.ts'

/** The file a variant writes: the places, and the groups when it has groups. */
export interface VariantFile {
    readonly variant: string
    /** x0, y0, x1, y1, ... in whole numbers. */
    readonly places: number[]
    /** The group of each node, an index in `labels`. */
    readonly groups?: number[]
    /** The label of each group. */
    readonly labels?: string[]
    /** The move of each group (dx, dy) for a screen held upright: a taller arrangement of the same discs. */
    readonly tall?: number[]
}

/** A part of the picture laid out on its own: its nodes and their places around 0. */
interface Piece {
    readonly nodes: readonly number[]
    readonly x: Float64Array
    readonly y: Float64Array
    readonly radius: number
}

const SEED = 152
/** The space between two nodes, in layout units (a node is 2.5 to 12 units wide). */
const NODE_GAP = 2

/** A template of a line of the report, numbers included. */
const line = (parts: TemplateStringsArray, ...values: (string | number)[]): string =>
    parts.reduce((out, part, at) => out + part + (at < values.length ? String(values[at]) : ''), '')

const write = (text: string): void => {
    process.stdout.write(`${text}\n`)
}

const path = process.argv[2] ?? join(import.meta.dirname, '../../.content/graph-152/data.json')
const wanted = process.argv.slice(3).filter((arg) => /^[ABC]$/.test(arg))
const variants = wanted.length === 0 ? ['A', 'B', 'C'] : wanted
const text = await Bun.file(path).text()
const data = JSON.parse(text) as GraphData
const count = data.titles.length
const pairs = decodeEdges(data.edges)
const graph: Graph = {
    count,
    from: Int32Array.from({ length: pairs.length / 2 }, (_, edge) => pairs[edge * 2] ?? 0),
    to: Int32Array.from({ length: pairs.length / 2 }, (_, edge) => pairs[edge * 2 + 1] ?? 0)
}
const degree = degreesOf(graph)
const radius = Float64Array.from(degree, (value) => radiusOf(value))
write(line`${count} nodes, ${graph.from.length} edges`)

/** The radii of some nodes. */
const radiiOf = (nodes: readonly number[]): Float64Array =>
    Float64Array.from(nodes, (node) => radius[node] ?? 2.5)

/** A force layout of some nodes on their own, with no overlap, centered. */
function forcePiece(
    nodes: readonly number[],
    options: {
        linLog: boolean
        iterations: number
        fill: number
        strongGravity?: boolean
        massPower?: number
    }
): Piece {
    const { graph: sub } = subgraphOf(graph, nodes)
    const radii = radiiOf(nodes)
    const { x, y } = forceAtlas2(sub, {
        iterations: options.iterations,
        scaling: 2,
        gravity: 1,
        linLog: options.linLog,
        strongGravity: options.strongGravity ?? false,
        massPower: options.massPower ?? 1,
        seed: SEED
    })
    centerAndMeasure(x, y, radii)
    scaleToDensity(x, y, radii, options.fill)
    removeOverlaps(x, y, radii, NODE_GAP, 200)
    return { nodes, x, y, radius: centerAndMeasure(x, y, radii) }
}

/** A sunflower of some nodes, the most linked in the middle, with no overlap, centered. */
function sunflowerPiece(nodes: readonly number[]): Piece {
    const sorted = [...nodes].sort(
        (one, two) => (degree[two] ?? 0) - (degree[one] ?? 0) || one - two
    )
    const radii = radiiOf(sorted)
    const { x, y } = sunflower([...radii], NODE_GAP)
    removeOverlaps(x, y, radii, NODE_GAP, 50)
    return { nodes: sorted, x, y, radius: centerAndMeasure(x, y, radii) }
}

/** The weight of the links between groups. */
function linksOf(group: Int32Array, groups: number): Map<number, number>[] {
    const links = Array.from({ length: groups }, () => new Map<number, number>())
    for (let edge = 0; edge < graph.from.length; edge += 1) {
        const a = group[graph.from[edge] ?? 0] ?? 0
        const b = group[graph.to[edge] ?? 0] ?? 0
        if (a === b) continue
        links.at(a)?.set(b, (links.at(a)?.get(b) ?? 0) + 1)
        links.at(b)?.set(a, (links.at(b)?.get(a) ?? 0) + 1)
    }
    return links
}

/** Places pieces as discs by their links, and gives the place of every node. */
function placePieces(
    pieces: readonly Piece[],
    group: Int32Array,
    gap: number
): { places: Int32Array; tall: number[] } {
    const links = linksOf(group, pieces.length)
    const discs: Disc[] = pieces.map((piece, index) => ({
        radius: piece.radius,
        links: links[index] ?? new Map<number, number>()
    }))
    const centers = placeDiscs(discs, gap, SEED)
    // A second arrangement of the same discs for a screen held upright: only the move of each disc.
    const upright = placeDiscs(discs, gap, SEED, 0.35)
    const tall: number[] = []
    pieces.forEach((_, index) => {
        tall.push(
            Math.round((upright.x[index] ?? 0) - (centers.x[index] ?? 0)),
            Math.round((upright.y[index] ?? 0) - (centers.y[index] ?? 0))
        )
    })
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    pieces.forEach((piece, index) => {
        piece.nodes.forEach((node, at) => {
            x[node] = (centers.x[index] ?? 0) + (piece.x[at] ?? 0)
            y[node] = (centers.y[index] ?? 0) + (piece.y[at] ?? 0)
        })
    })
    return { places: roundCentered(x, y), tall }
}

/** The fields of a variant file from a placement of pieces. */
const placed = (result: {
    places: Int32Array
    tall: number[]
}): { places: number[]; tall: number[] } => ({
    places: [...result.places],
    tall: result.tall
})

/** Whole numbers, with the middle of the box of the nodes at 0. */
function roundCentered(x: Float64Array, y: Float64Array): Int32Array {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let node = 0; node < count; node += 1) {
        minX = Math.min(minX, x[node] ?? 0)
        maxX = Math.max(maxX, x[node] ?? 0)
        minY = Math.min(minY, y[node] ?? 0)
        maxY = Math.max(maxY, y[node] ?? 0)
    }
    const out = new Int32Array(count * 2)
    for (let node = 0; node < count; node += 1) {
        out[node * 2] = Math.round((x[node] ?? 0) - (minX + maxX) / 2)
        out[node * 2 + 1] = Math.round((y[node] ?? 0) - (minY + maxY) / 2)
    }
    return out
}

/** The nodes of each group, in the order of the nodes. */
function membersOf(group: Int32Array, groups: number): number[][] {
    const members = Array.from({ length: groups }, () => [] as number[])
    for (let node = 0; node < count; node += 1) members[group[node] ?? 0]?.push(node)
    return members
}

/** The node of a group with the most links inside the group, a folder note last (its title names a folder, not a topic). */
function topHubOf(nodes: readonly number[], group: Int32Array): number {
    const folderNote = data.types.findIndex(([label]) => label === 'Folder note')
    const rank = (node: number): number =>
        (inner.get(node) ?? 0) / (data.nodes[node * NODE_FIELDS + 2] === folderNote ? 1000 : 1)
    const id = group[nodes[0] ?? 0] ?? 0
    const inner = new Map<number, number>()
    for (let edge = 0; edge < graph.from.length; edge += 1) {
        const a = graph.from[edge] ?? 0
        const b = graph.to[edge] ?? 0
        if (group[a] !== id || group[b] !== id) continue
        inner.set(a, (inner.get(a) ?? 0) + 1)
        inner.set(b, (inner.get(b) ?? 0) + 1)
    }
    let best = nodes[0] ?? 0
    for (const node of nodes) {
        if (rank(node) > rank(best)) best = node
    }
    return best
}

/**
 * A: one ForceAtlas2 layout of the main component (LinLog, repulsion by the
 * degree), with no overlap; the small components and the notes with no link
 * on a tidy shelf under it.
 */
function variantA(): VariantFile {
    const component = componentsOf(graph)
    const main: number[] = []
    const rest = new Map<number, number[]>()
    for (let node = 0; node < count; node += 1) {
        const c = component[node] ?? 0
        if (c === 0) main.push(node)
        else rest.set(c, [...(rest.get(c) ?? []), node])
    }
    const body = forcePiece(main, { linLog: true, iterations: 500, fill: 0.3 })
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    let minX = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    body.nodes.forEach((node, at) => {
        x[node] = body.x[at] ?? 0
        y[node] = body.y[at] ?? 0
        minX = Math.min(minX, (x[node] ?? 0) - (radius[node] ?? 0))
        maxX = Math.max(maxX, (x[node] ?? 0) + (radius[node] ?? 0))
        maxY = Math.max(maxY, (y[node] ?? 0) + (radius[node] ?? 0))
    })
    // The shelf: the small components from the largest, left to right under the body.
    const pieces = [...rest.values()].map((nodes) =>
        nodes.length > 8
            ? forcePiece(nodes, { linLog: false, iterations: 200, fill: 0.3 })
            : sunflowerPiece(nodes)
    )
    const shelfGap = 24
    let cursor = minX
    let row = maxY + shelfGap * 3
    let rowHeight = 0
    for (const piece of pieces) {
        const side = piece.radius * 2
        if (cursor + side > maxX && cursor > minX) {
            cursor = minX
            row += rowHeight + shelfGap
            rowHeight = 0
        }
        piece.nodes.forEach((node, at) => {
            x[node] = cursor + piece.radius + (piece.x[at] ?? 0)
            y[node] = row + piece.radius + (piece.y[at] ?? 0)
        })
        cursor += side + shelfGap
        rowHeight = Math.max(rowHeight, side)
    }
    return { variant: 'A', places: [...roundCentered(x, y)] }
}

/**
 * B: Louvain communities, each laid out on its own (a force layout in a
 * disc), the discs placed by the links between them; a label per group.
 */
function variantB(): VariantFile {
    // A resolution of 2 gives about twenty groups: enough to show the parts, few enough to name them.
    const raw = louvain(graph, 2)
    let groups = 0
    for (const value of raw) groups = Math.max(groups, value + 1)
    // The small communities join the community they have most links with; with none, a shared group.
    const minimum = Math.max(30, Math.round(count * 0.002))
    const size = new Int32Array(groups)
    for (const value of raw) size[value] = (size[value] ?? 0) + 1
    const links = linksOf(raw, groups)
    const target = new Int32Array(groups)
    for (let g = 0; g < groups; g += 1) {
        target[g] = g
        if ((size[g] ?? 0) >= minimum) continue
        let best = -1
        let bestWeight = 0
        for (const [other, weight] of links[g] ?? []) {
            if ((size[other] ?? 0) >= minimum && weight > bestWeight) {
                best = other
                bestWeight = weight
            }
        }
        target[g] = best
    }
    const renumber = new Map<number, number>()
    const group = new Int32Array(count)
    let unlinked = -1
    for (let node = 0; node < count; node += 1) {
        const into = target[raw[node] ?? 0] ?? -1
        if (into === -1) {
            if (unlinked === -1) {
                unlinked = renumber.size
                renumber.set(-1, unlinked)
            }
            group[node] = unlinked
            continue
        }
        if (!renumber.has(into)) renumber.set(into, renumber.size)
        group[node] = renumber.get(into) ?? 0
    }
    const members = membersOf(group, renumber.size)
    const pieces = members.map((nodes, index) =>
        index === unlinked
            ? sunflowerPiece(nodes)
            : forcePiece(nodes, {
                  linLog: false,
                  iterations: 300,
                  fill: 0.3,
                  strongGravity: true,
                  massPower: 0.5
              })
    )
    const labels = members.map((nodes, index) =>
        index === unlinked
            ? 'Small groups and unlinked notes'
            : (data.titles[topHubOf(nodes, group)] ?? '')
    )
    write(
        line`  B: ${members.length} groups (${[...size].filter((value) => value > 0).length} Louvain communities)`
    )
    return {
        variant: 'B',
        ...placed(placePieces(pieces, group, 60)),
        groups: [...group],
        labels
    }
}

/** The label of a folder: its last part, with no number in front. */
function folderLabel(folder: string): string {
    const parts = folder.split('/').map((part) => part.replace(/^[\d.]+\s+/, ''))
    return parts.at(-1) ?? folder
}

/**
 * C: islands from the data of the file: the folder of a note (three levels),
 * the folder note in the island of its folder; the small folders in one
 * island. Each island is a sunflower, the most linked notes in the middle.
 */
function variantC(): VariantFile {
    const keyOf = (node: number): string =>
        (data.folders[data.nodes[node * NODE_FIELDS + 3] ?? 0] ?? '')
            .split('/')
            .slice(0, 3)
            .join('/')
    const folderNoteType = data.types.findIndex(([label]) => label === 'Folder note')
    const size = new Map<string, number>()
    for (let node = 0; node < count; node += 1) {
        if (data.nodes[node * NODE_FIELDS + 2] === folderNoteType) continue
        size.set(keyOf(node), (size.get(keyOf(node)) ?? 0) + 1)
    }
    const keys = [...size.entries()]
        .filter(([, value]) => value >= 15)
        .sort((one, two) => two[1] - one[1] || (one[0] < two[0] ? -1 : 1))
        .map(([key]) => key)
    const index = new Map(keys.map((key, at) => [key, at]))
    const other = keys.length
    const group = new Int32Array(count)
    for (let node = 0; node < count; node += 1) {
        const key = keyOf(node)
        // A folder note opens its folder: it goes in the island of the folder (or of the folder under it).
        let at = index.get(key)
        if (at === undefined && data.nodes[node * NODE_FIELDS + 2] === folderNoteType) {
            at = keys.findIndex((each) => each.startsWith(`${key}/`))
            if (at === -1) at = undefined
        }
        group[node] = at ?? other
    }
    const labels = keys.map((key) => folderLabel(key))
    // Two islands with one label: the label of the folder above comes with it.
    const plain = [...labels]
    plain.forEach((label, at) => {
        if (plain.filter((each) => each === label).length > 1) {
            const parent = folderLabel((keys[at] ?? '').split('/').slice(0, -1).join('/'))
            labels[at] = `${label} (${parent})`
        }
    })
    labels.push('Other notes')
    const members = membersOf(group, labels.length)
    const pieces = members.map((nodes) => sunflowerPiece(nodes))
    write(line`  C: ${labels.length} islands`)
    return {
        variant: 'C',
        ...placed(placePieces(pieces, group, 60)),
        groups: [...group],
        labels
    }
}

/** The size of a text with Brotli at its best level (the build level). */
const brotli = (value: string): number =>
    brotliCompressSync(Buffer.from(value), {
        params: {
            [constants.BROTLI_PARAM_QUALITY]: 11,
            [constants.BROTLI_PARAM_SIZE_HINT]: value.length
        }
    }).length

const folder = dirname(path)
const base = brotli(text)
write(line`data file: ${text.length} bytes, ${base} with Brotli 11`)
if (process.argv.includes('--now')) {
    const started = performance.now()
    const edgePairs: [number, number][] = []
    for (let edge = 0; edge < graph.from.length; edge += 1) {
        edgePairs.push([graph.from[edge] ?? 0, graph.to[edge] ?? 0])
    }
    layoutOf(count, edgePairs)
    write(line`Now: ${Math.round(performance.now() - started)} ms (the layout of today, 300 steps)`)
}
for (const name of variants) {
    const started = performance.now()
    const file = name === 'A' ? variantA() : name === 'B' ? variantB() : variantC()
    const ms = Math.round(performance.now() - started)
    await Bun.write(join(folder, `layout-${name}.json`), JSON.stringify(file))
    // The data file with the places of the variant, then with its groups too.
    const nodes = [...data.nodes]
    for (let node = 0; node < count; node += 1) {
        nodes[node * NODE_FIELDS] = file.places[node * 2] ?? 0
        nodes[node * NODE_FIELDS + 1] = file.places[node * 2 + 1] ?? 0
    }
    const withPlaces = brotli(JSON.stringify({ ...data, nodes }))
    const grouped =
        file.groups === undefined
            ? withPlaces
            : brotli(
                  JSON.stringify({
                      ...data,
                      nodes,
                      groups: file.groups,
                      groupLabels: file.labels,
                      tall: file.tall
                  })
              )
    // The groups alone, on their own with Brotli: an upper bound of what they add.
    const alone =
        file.groups === undefined
            ? 0
            : brotli(JSON.stringify([file.groups, file.labels, file.tall]))
    write(
        line`${name}: ${ms} ms; data with its places ${withPlaces} B (${withPlaces - base >= 0 ? '+' : ''}${withPlaces - base}), ` +
            line`with its groups ${grouped} B (${grouped - withPlaces >= 0 ? '+' : ''}${grouped - withPlaces}); ` +
            line`the groups alone ${alone} B`
    )
}
