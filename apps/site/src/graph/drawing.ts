// The rules of the drawing of the global graph by clusters (issue 152, R123),
// apart from the canvas so that a test can run them: the size of a node, the
// alpha of an edge, the level of detail, the bundles between the clusters,
// the arrangement for the shape of the screen, and the place of a label.
// `view.ts` draws with them; the local graph keeps the drawing of R122.

import { layoutRadius, nodeRadius } from './highlight.ts'

/** The alphas of the edges, by step: an edge to a hub of thousands of links says little. */
export const EDGE_ALPHAS = [0.03, 0.06, 0.11, 0.18, 0.3] as const

/** The zoom (against the whole graph) under which the picture is far: bundles, no single edge. */
const FAR_ZOOM = 2.2
/** The zoom from which the labels of the hubs show. */
const HUB_LABEL_ZOOM = 1.6
/** The zoom from which the labels of the clusters go away: the hubs name the part in view. */
const CLUSTER_LABEL_ZOOM = 7

/**
 * The radius of a node on the screen: the radius of R122, but never larger
 * than its space in the layout times the zoom, so a hub never covers its
 * neighbors; a floor of about 1 px (a little more for a hub) keeps it a dot.
 */
export function shownRadius(degree: number, scale: number): number {
    const floor = Math.min(0.9 + Math.sqrt(Math.max(degree, 0)) * 0.06, 3.2)
    return Math.min(nodeRadius(degree, scale), Math.max(layoutRadius(degree) * scale, floor))
}

/** The step of `EDGE_ALPHAS` of an edge, from the number of links of the larger of its ends. */
export function edgeStep(degree: number): number {
    const alpha = 0.3 / Math.sqrt(Math.max(degree, 4) / 4)
    let step = 0
    while (step + 1 < EDGE_ALPHAS.length && (EDGE_ALPHAS[step + 1] ?? 1) <= alpha) step += 1
    return step
}

/** True when the picture is far: one bundle per pair of linked clusters, no single edge. */
export function isFar(zoom: number): boolean {
    return zoom < FAR_ZOOM
}

/** True when the labels of the clusters show (in a pill). */
export function showsClusterLabels(zoom: number): boolean {
    return zoom < CLUSTER_LABEL_ZOOM
}

/** True when the labels of the hubs show, the most linked first. */
export function showsHubLabels(zoom: number): boolean {
    return zoom >= HUB_LABEL_ZOOM
}

/** A bundle: the links between two clusters `a < b`. */
export interface Bundle {
    readonly a: number
    readonly b: number
    readonly links: number
}

/**
 * The bundles between the clusters, of the edges whose two ends show: the
 * most links first (a tie: in the order of the clusters).
 */
export function bundlesOf(
    edges: Uint32Array,
    of: ArrayLike<number>,
    visible: Uint8Array
): Bundle[] {
    const counts = new Map<number, number>()
    let clusters = 0
    for (let node = 0; node < of.length; node += 1)
        clusters = Math.max(clusters, (of[node] ?? 0) + 1)
    for (let index = 0; index + 1 < edges.length; index += 2) {
        const one = edges[index] ?? 0
        const two = edges[index + 1] ?? 0
        if (visible[one] !== 1 || visible[two] !== 1) continue
        const a = of[one] ?? 0
        const b = of[two] ?? 0
        if (a === b) continue
        const key = Math.min(a, b) * clusters + Math.max(a, b)
        counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts]
        .map(([key, links]) => ({ a: Math.floor(key / clusters), b: key % clusters, links }))
        .sort((one, two) => two.links - one.links || one.a - two.a || one.b - two.b)
}

/** The number of shown nodes of each cluster. */
export function clusterSizesOf(
    of: ArrayLike<number>,
    visible: Uint8Array,
    clusters: number
): number[] {
    const sizes = new Array<number>(clusters).fill(0)
    for (let node = 0; node < of.length; node += 1) {
        if (visible[node] !== 1) continue
        const cluster = of[node] ?? 0
        sizes[cluster] = (sizes[cluster] ?? 0) + 1
    }
    return sizes
}

/** The arrangement of the discs for a canvas: the tall one on a screen held upright. */
export function arrangementOf(width: number, height: number): 'wide' | 'tall' {
    return height > width * 1.1 ? 'tall' : 'wide'
}

/** A box on the screen. */
export interface Box {
    readonly left: number
    readonly right: number
    readonly top: number
    readonly bottom: number
}

/** True when a box covers a part of one of the boxes. */
export function overlapsAny(box: Box, boxes: readonly Box[]): boolean {
    return boxes.some(
        (other) =>
            box.left < other.right &&
            box.right > other.left &&
            box.top < other.bottom &&
            box.bottom > other.top
    )
}

/** A text of `size` characters at most, cut with an ellipsis. */
function cut(text: string, size: number): string {
    return text.length > size ? `${text.slice(0, size - 1)}…` : text
}

/**
 * A label that fits in `room` pixels: 36 characters at most, then cut until
 * it fits; `undefined` when not even a few characters fit.
 */
export function fitText(
    text: string,
    room: number,
    measure: (text: string) => number
): string | undefined {
    let shown = cut(text, 36)
    while (shown.length > 6 && measure(shown) > room) shown = cut(shown, shown.length - 2)
    return measure(shown) > room ? undefined : shown
}

/** The left edge of a label of a node at `x`: to its right, else to its left, inside the screen. */
export function labelLeft(x: number, gap: number, width: number, screen: number): number {
    return x + gap + width <= screen - 4 ? x + gap : x - gap - width
}
