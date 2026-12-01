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
    return boxes.some((other) => covers(box, other))
}

/**
 * The two forms of the pill of a cluster (issue 157): `strong` (the text of
 * the page) and `quiet` (the muted text, AA on the pill too).
 */
export type PillForm = 'strong' | 'quiet'

/** The clusters that hold a lit node or one of its (shown) neighbors (issue 157). */
export function linkedClustersOf(
    of: ArrayLike<number>,
    focus: number,
    neighbors: readonly number[]
): Set<number> {
    const linked = new Set<number>([of[focus] ?? -1])
    for (const node of neighbors) linked.add(of[node] ?? -1)
    return linked
}

/**
 * The pill of each cluster, or `undefined` for none. Nothing lit (`linked`
 * undefined): every cluster with a shown node, strong, up to the near zoom.
 * A lit node: the clusters that hold it or one of its neighbors
 * (`linkedClustersOf`) stay strong at every zoom, so the reader sees at once
 * which clusters the note links to; the others stay quiet up to the near
 * zoom, and go away from it, where the labels of the hubs name the part in
 * view.
 */
export function pillFormsOf(
    sizes: readonly number[],
    zoom: number,
    linked?: ReadonlySet<number>
): (PillForm | undefined)[] {
    const far = showsClusterLabels(zoom)
    return sizes.map((size, cluster) => {
        if (size === 0) return undefined
        if (linked === undefined) return far ? 'strong' : undefined
        if (linked.has(cluster)) return 'strong'
        return far ? 'quiet' : undefined
    })
}

/** True when a box covers a part of another one. */
function covers(box: Box, other: Box): boolean {
    return (
        box.left < other.right &&
        box.right > other.left &&
        box.top < other.bottom &&
        box.bottom > other.top
    )
}

/** The number of the boxes that a box covers a part of. */
function countCovered(box: Box, boxes: readonly Box[]): number {
    let count = 0
    for (const other of boxes) if (covers(box, other)) count += 1
    return count
}

/** A disc on the screen: its middle and its radius. */
export interface ScreenDisc {
    readonly x: number
    readonly y: number
    readonly radius: number
}

/** True when a box covers a part of a disc. */
function coversDisc(box: Box, disc: ScreenDisc): boolean {
    const x = Math.max(box.left, Math.min(disc.x, box.right))
    const y = Math.max(box.top, Math.min(disc.y, box.bottom))
    return Math.hypot(x - disc.x, y - disc.y) < disc.radius
}

/**
 * The places of a pill of `size` for the disc `disc`, whose label sits at `at`
 * (its middle, or the top of its rim for a disc larger than the screen), on a
 * screen of `screen`: the place at `at` (inside the screen from left to right,
 * as R123), then, for a pill that may move (a strong pill of a lit
 * neighborhood), one and two steps above and below it while they stay inside
 * the rim of the disc (for a disc narrower than the pill, up to one step
 * outside it), and, for a disc narrower than the pill, the places just outside
 * it on its two sides. A place that leaves the screen, or that covers another
 * of the shown discs (`others`, where the pill would read as its name), is not
 * one.
 */
export function pillPlacesOf(
    at: { readonly x: number; readonly y: number },
    disc: ScreenDisc,
    size: { readonly width: number; readonly height: number },
    screen: { readonly width: number; readonly height: number },
    moves: boolean,
    others: readonly ScreenDisc[] = []
): Box[] {
    const { width, height } = size
    const box = (left: number, middle: number): Box => ({
        left,
        right: left + width,
        top: middle - height / 2,
        bottom: middle + height / 2
    })
    const middle = box(Math.min(Math.max(at.x - width / 2, 4), screen.width - width - 4), at.y)
    if (!moves) return [middle]
    const step = height + 6
    // A disc narrower than its pill: the pill may sit just outside it.
    const small = disc.radius * 2 < width
    const vertical = (place: Box): boolean =>
        (place.top >= disc.y - disc.radius && place.bottom <= disc.y + disc.radius) ||
        (small && Math.abs((place.top + place.bottom) / 2 - disc.y) <= disc.radius + step)
    const around = [
        ...[at.y - step, at.y + step].map((y) => box(middle.left, y)).filter(vertical),
        ...(small
            ? [box(disc.x - disc.radius - 4 - width, disc.y), box(disc.x + disc.radius + 4, disc.y)]
            : []),
        ...[at.y - 2 * step, at.y + 2 * step].map((y) => box(middle.left, y)).filter(vertical)
    ].filter(
        (place) =>
            place.left >= 0 &&
            place.right <= screen.width &&
            place.top >= 0 &&
            place.bottom <= screen.height &&
            !others.some(
                (other) =>
                    !(other.x === disc.x && other.y === disc.y && other.radius === disc.radius) &&
                    coversDisc(place, other)
            )
    )
    return [middle, ...around]
}

/**
 * The place of a pill among its `candidates`, in their order, never one over
 * the label of the lit note (`lit`): the first that covers no label (`taken`)
 * and no lit node (`dots`); else, for a pill that must show (`strong`), the
 * one that covers no label and the fewest lit nodes, then the `spare` place
 * (one over another disc) that covers no label and the fewest lit nodes, and
 * with no such place the one of its own that covers the fewest labels, then
 * the fewest lit nodes; else `undefined`. A strong
 * pill whose every place covers the label of the lit note gets `undefined`:
 * the view draws it at its middle and that label again on top.
 */
export function pillPlaceOf(
    candidates: readonly Box[],
    taken: readonly Box[],
    dots: readonly Box[],
    strong: boolean,
    lit?: Box,
    spare: readonly Box[] = []
): Box | undefined {
    let best: Box | undefined
    let fewest = Number.POSITIVE_INFINITY
    let leastBad: Box | undefined
    let leastBadScore = Number.POSITIVE_INFINITY
    for (const box of candidates) {
        if (lit !== undefined && covers(box, lit)) continue
        const labels = countCovered(box, taken)
        const count = countCovered(box, dots)
        if (labels === 0 && count === 0) return box
        if (labels === 0 && count < fewest) {
            fewest = count
            best = box
        }
        const score = labels * (dots.length + 1) + count
        if (score < leastBadScore) {
            leastBadScore = score
            leastBad = box
        }
    }
    if (!strong) return undefined
    if (best !== undefined) return best
    let spareBest: Box | undefined
    let spareFewest = Number.POSITIVE_INFINITY
    for (const box of spare) {
        if ((lit !== undefined && covers(box, lit)) || overlapsAny(box, taken)) continue
        const count = countCovered(box, dots)
        if (count < spareFewest) {
            spareFewest = count
            spareBest = box
        }
    }
    return spareBest ?? leastBad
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
