// The picture of a graph on a canvas (issue 52, GRAPH-01, PAGE-06, R115): the
// global graph and the local graph of a note both draw with it. It runs no
// physics: the places come with the graph. It draws the edges as one path and
// the nodes in the color of the family of their note type (R112), and draws
// again only after a change (a pan, a zoom, a filter, a selection).
//
// The reader moves the picture with a mouse (drag, wheel), a finger (drag,
// pinch) or the keyboard (arrow keys, `+`, `-`, `0`); a tap or a click on a
// node selects it, and the page shows its card. A tap moves nothing: a press
// that moves less than a few pixels is a tap.
//
// A pointer over a node, the selected node (a tap on a touch screen) or a
// node that the page previews (the focus of its entry in a list) lights its
// neighborhood: the node, its edges and the nodes at their ends, and dims the
// rest (issue 150, R122). The size of a node follows its number of
// connections (`highlight.ts`). A change of the size of the canvas (a full
// screen, a turn of a phone) keeps what the reader sees, around its middle.
//
// A graph with clusters (the global graph, issue 152, R123) draws as a map:
// the disc of each cluster, a node never larger than its space in the
// layout, thin edges that fade with the links of their hub, one bundle per
// pair of linked clusters while the picture is far and the single edges of
// the part in view when it is near, the label of each cluster in a pill and
// the labels of the hubs as the reader zooms in, never one over another
// (`drawing.ts`). On a screen held upright the discs take their tall
// arrangement. The local graph keeps the drawing of R122.
//
// PROTOTYPE OF ISSUE 153: a copy of `apps/site/src/graph/view.ts` with the
// candidate animations of the graphs. Each one runs only when its token is in
// the attribute `data-a` of the root (the panel of the prototype) and the
// reader accepts motion. The parts that differ from the site are marked
// "Issue 153". The server of the prototype builds the graph scripts of the
// site with this file in place of the view of the site.

import type { ClusterDisc } from '../../../apps/site/src/graph/graph-format.ts'
import {
    arrangementOf,
    bundlesOf,
    clusterSizesOf,
    EDGE_ALPHAS,
    edgeStep,
    fitText,
    isFar,
    labelLeft,
    overlapsAny,
    shownRadius,
    showsClusterLabels,
    showsHubLabels,
    type Box,
    type Bundle
} from '../../../apps/site/src/graph/drawing.ts'
import {
    adjacencyOf,
    neighborsIn,
    nodeRadius,
    type Adjacency
} from '../../../apps/site/src/graph/highlight.ts'
import { resized, wheelZooms } from '../../../apps/site/src/graph/transform.ts'

/** Issue 153: true when an animation of the prototype is on and the reader accepts motion. */
function motion(id: string): boolean {
    const root = document.documentElement
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false
    return ` ${root.dataset['a'] ?? ''} `.includes(` ${id} `)
}

/** Issue 153: a duration of the prototype, 4 times longer in its slower mode. */
function ms(duration: number): number {
    return document.documentElement.hasAttribute('data-a-slow') ? duration * 4 : duration
}

/** Issue 153: the easing of the theme of Aurora, an exponential out. */
function easeOut(part: number): number {
    return part >= 1 ? 1 : 1 - Math.pow(2, -10 * part)
}

/** Issue 153: an ease in and out, for a camera that flies. */
function easeInOut(part: number): number {
    return part < 0.5 ? 4 * part * part * part : 1 - Math.pow(-2 * part + 2, 3) / 2
}

function clamp01(value: number): number {
    return value < 0 ? 0 : value > 1 ? 1 : value
}

function mix(from: number, to: number, part: number): number {
    return from + (to - from) * part
}

/** Issue 153: the place of the camera. */
interface Camera {
    readonly scale: number
    readonly panX: number
    readonly panY: number
}

/** Issue 153: a move of the camera. */
interface Tween {
    readonly from: Camera
    readonly to: Camera
    readonly start: number
    readonly duration: number
    /** True for a flight: the camera zooms out on the way, then in. */
    readonly fly: boolean
}

/** The clusters of a graph, as the view draws them (the global graph). */
export interface ViewClusters {
    /** The cluster of each node. */
    readonly of: Uint16Array
    /** The disc of each cluster. */
    readonly discs: readonly ClusterDisc[]
    /** The label of a cluster. */
    label(cluster: number): string
    /** The places of the nodes in the tall arrangement. */
    readonly tallX: Float32Array
    readonly tallY: Float32Array
}

/** A graph as the view draws it. */
export interface ViewGraph {
    readonly count: number
    /** The places of the nodes. */
    readonly x: Float32Array
    readonly y: Float32Array
    /** The index of the color of each node in `ViewColors.families`. */
    readonly color: Uint8Array
    /** The edges: `a0, b0, a1, b1, ...`. */
    readonly edges: Uint32Array
    /** The text of a node, for its label. */
    label(node: number): string
    /** The number of connections of each node, when the edges do not give it (a local graph). */
    readonly degree?: Uint16Array | undefined
    /** The clusters, when the graph draws as a map (the global graph). */
    readonly clusters?: ViewClusters | undefined
}

/** The colors of the view, read from the style sheet of the page. */
export interface ViewColors {
    readonly families: readonly string[]
    readonly edge: string
    readonly text: string
    readonly halo: string
    readonly selected: string
    /** The discs of the clusters (drawn faint) and the fill of their labels. */
    readonly disc: string
    readonly surface: string
}

/** The options of a view. */
export interface ViewOptions {
    /** Reads the colors of the page again: the theme and the mode can change. */
    colors(): ViewColors
    /** Called with the node that the reader selects, or `undefined`. */
    onSelect?(node: number | undefined, how: 'pointer' | 'program'): void
    /** True when the reader can move the picture (the global graph). */
    movable: boolean
    /**
     * False when a wheel zooms only once the reader chose the picture (its
     * focus, Ctrl, a full screen): the local graph, which sits in the page.
     */
    wheelAlways?: boolean
    /** A node that always shows its label (the note of a local graph). */
    center?: number
}

/** A press that moves less than this, in CSS pixels, is a tap. */
const TAP_SLOP = 8
/** The distance, in CSS pixels, within which a tap finds a node. */
const HIT_SLOP = 14
/** The labels that a picture shows at most. */
const LABELS = 160
/** The font of the labels of a picture. */
const FONT = '"Noto Sans Variable", system-ui, sans-serif'

/** What the map of a graph with clusters keeps between two pictures. */
interface MapState {
    readonly clusters: ViewClusters
    /** The nodes from the fewest links to the most: the hubs draw last, on top. */
    readonly byDegree: Uint32Array
    /** The step of `EDGE_ALPHAS` of each edge. */
    readonly steps: Uint8Array
    /** The bundles and the sizes of the clusters, of the nodes that show. */
    shown: { visible: Uint8Array; bundles: Bundle[]; sizes: number[] } | undefined
}

/** The picture of a graph on a canvas. */
export class GraphView {
    readonly #canvas: HTMLCanvasElement
    readonly #context: CanvasRenderingContext2D
    readonly #options: ViewOptions
    #graph: ViewGraph
    #colors: ViewColors
    #degree: Uint16Array
    #visible: Uint8Array
    #lit: Uint8Array | undefined
    #selected: number | undefined
    #hovered: number | undefined
    #preview: number | undefined
    #adjacency: Adjacency | undefined
    #near: Uint8Array | undefined
    // The places that the picture draws: the wide arrangement, or the tall one of a map.
    #x: Float32Array
    #y: Float32Array
    #tall = false
    readonly #map: MapState | undefined
    // The nodes from the most links to the fewest (a tie: in their order), made once.
    #order: number[] | undefined
    // The neighbors of the lit node, from the most links, made once per node.
    #litOrder: { node: number; order: number[] } | undefined
    // The transform: a screen point is (x * scale + panX, y * scale + panY), in CSS pixels.
    #scale = 1
    #panX = 0
    #panY = 0
    #width = 0
    #height = 0
    #frame = 0
    #drawn = false
    readonly #pointers = new Map<number, { x: number; y: number }>()
    #press: { x: number; y: number; moved: boolean } | undefined
    #pinch: { distance: number; x: number; y: number } | undefined
    readonly #abort = new AbortController()
    readonly #resize: ResizeObserver
    // Issue 153: the state of the animations.
    #now = 0
    #more = false
    #tween: Tween | undefined
    #light = 0
    #lightAt = 0
    #lightGoal = 0
    #lightFocus: number | undefined
    #intro: number | undefined
    #mask: HTMLCanvasElement | undefined
    #turn: { start: number; fromX: Float32Array; fromY: Float32Array; tall: boolean } | undefined
    #turnX: Float32Array | undefined
    #turnY: Float32Array | undefined
    #fade: { start: number; picture: HTMLCanvasElement } | undefined
    #labelsOn = { hubs: false, pills: false, zoomed: false }
    #labelsAt = { hubs: 0, pills: 0, zoomed: 0 }

    constructor(canvas: HTMLCanvasElement, graph: ViewGraph, options: ViewOptions) {
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('the browser cannot draw on a canvas')
        this.#canvas = canvas
        this.#context = context
        this.#options = options
        this.#graph = graph
        this.#colors = options.colors()
        this.#degree = graph.degree ?? degreesOf(graph)
        this.#visible = new Uint8Array(graph.count).fill(1)
        this.#x = graph.x
        this.#y = graph.y
        this.#map =
            graph.clusters === undefined ? undefined : mapOf(graph, graph.clusters, this.#degree)
        this.#listen()
        this.#resize = new ResizeObserver(() => {
            const first = this.#width === 0
            const turned = this.#measure()
            if (first || turned) this.#fitNow()
            // A turn to the other arrangement keeps the selected node in the middle.
            if (turned && this.#selected !== undefined) this.#center(this.#selected)
            this.redraw()
        })
        this.#resize.observe(canvas)
        this.#measure()
        this.#fitNow()
        // Issue 153: the first picture grows in.
        this.#startIntro()
        addEventListener(
            'a-replay',
            (event) => {
                const id = event instanceof CustomEvent ? String(event.detail) : ''
                if (id === (this.#map === undefined ? 'local-intro' : 'graph-intro')) {
                    this.#startIntro()
                    this.redraw()
                }
            },
            { signal: this.#abort.signal }
        )
        this.#drawNow()
    }

    /** Issue 153: starts the first appearance of the picture, when its entry is on. */
    #startIntro(): void {
        const on = motion(this.#map === undefined ? 'local-intro' : 'graph-intro')
        this.#intro = on ? performance.now() : undefined
    }

    /** Issue 153: moves the camera, at once or in a tween (`fly`: out, then in). */
    #moveTo(to: Camera, how: 'ease' | 'fly' | 'now'): void {
        if (how === 'now' || !this.#drawn) {
            this.#tween = undefined
            this.#scale = to.scale
            this.#panX = to.panX
            this.#panY = to.panY
            this.redraw()
            return
        }
        this.#tween = {
            from: { scale: this.#scale, panX: this.#panX, panY: this.#panY },
            to,
            start: performance.now(),
            duration: ms(how === 'fly' ? 650 : 260),
            fly: how === 'fly'
        }
        this.redraw()
    }

    /** Issue 153: where the camera goes, or where it is. */
    #target(): Camera {
        return this.#tween?.to ?? { scale: this.#scale, panX: this.#panX, panY: this.#panY }
    }

    /** Issue 153: the camera of a tween at a time; the world point in the middle moves, the scale in its logarithm. */
    #stepTween(now: number): void {
        const tween = this.#tween
        if (tween === undefined) return
        const part = clamp01((now - tween.start) / tween.duration)
        const eased = tween.fly ? easeInOut(part) : easeOut(part)
        const { from, to } = tween
        const middleX = this.#width / 2
        const middleY = this.#height / 2
        const fromX = (middleX - from.panX) / from.scale
        const fromY = (middleY - from.panY) / from.scale
        const toX = (middleX - to.panX) / to.scale
        const toY = (middleY - to.panY) / to.scale
        let logScale = mix(Math.log(from.scale), Math.log(to.scale), eased)
        if (tween.fly) {
            // Out on the way: both ends fit in the screen at the middle of the flight.
            const distance = Math.hypot(toX - fromX, toY - fromY)
            const wide = Math.min(this.#width, this.#height) * 0.8
            const middle = Math.min(from.scale, to.scale, wide / Math.max(distance, 1e-6))
            const bump = Math.max(
                0,
                (Math.log(from.scale) + Math.log(to.scale)) / 2 - Math.log(middle)
            )
            logScale -= bump * 4 * eased * (1 - eased)
        }
        const scale = Math.exp(logScale)
        this.#scale = scale
        this.#panX = middleX - mix(fromX, toX, eased) * scale
        this.#panY = middleY - mix(fromY, toY, eased) * scale
        if (part >= 1) {
            this.#tween = undefined
            this.#scale = to.scale
            this.#panX = to.panX
            this.#panY = to.panY
        } else {
            this.#more = true
        }
    }

    /** Issue 153: the amount of the light of a neighborhood, from 0 to 1, and its node. */
    #stepLight(now: number): { focus: number | undefined; amount: number } {
        const focus = this.#focus()
        if (focus !== undefined) this.#lightFocus = focus
        const goal = focus === undefined ? 0 : 1
        if (goal !== this.#lightGoal) {
            this.#lightGoal = goal
            this.#lightAt = now
        }
        if (!motion('graph-highlight')) {
            this.#light = goal
        } else if (this.#light !== goal) {
            const step = (now - this.#lightAt) / ms(goal === 1 ? 140 : 220)
            this.#light =
                goal === 1 ? Math.min(1, this.#light + step) : Math.max(0, this.#light - step)
            if (this.#light !== goal) this.#more = true
        }
        this.#lightAt = now
        const shown =
            focus ??
            (this.#light > 0 &&
            this.#lightFocus !== undefined &&
            this.#visible[this.#lightFocus] === 1
                ? this.#lightFocus
                : undefined)
        if (shown === undefined) this.#light = 0
        return { focus: shown, amount: easeOut(this.#light) * (shown === undefined ? 0 : 1) }
    }

    /** Issue 153: the places of a turn between the wide and the tall arrangement. */
    #stepTurn(now: number): void {
        const turn = this.#turn
        const clusters = this.#map?.clusters
        if (turn === undefined || clusters === undefined) return
        const part = clamp01((now - turn.start) / ms(520))
        const toX = turn.tall ? clusters.tallX : this.#graph.x
        const toY = turn.tall ? clusters.tallY : this.#graph.y
        if (part >= 1) {
            this.#turn = undefined
            this.#x = toX
            this.#y = toY
            return
        }
        const eased = easeInOut(part)
        const count = this.#graph.count
        const x = (this.#turnX ??= new Float32Array(count))
        const y = (this.#turnY ??= new Float32Array(count))
        for (let node = 0; node < count; node += 1) {
            x[node] = mix(turn.fromX[node] ?? 0, toX[node] ?? 0, eased)
            y[node] = mix(turn.fromY[node] ?? 0, toY[node] ?? 0, eased)
        }
        this.#x = x
        this.#y = y
        this.#more = true
    }

    /** Issue 153: the part of a turn that is done (1 with none). */
    #turnPart(): number {
        return this.#turn === undefined
            ? 1
            : easeInOut(clamp01((this.#now - this.#turn.start) / ms(520)))
    }

    /** Issue 153: the alpha of a kind of labels that just showed (they fade in at their zoom level). */
    #labelAlpha(kind: 'hubs' | 'pills' | 'zoomed', shows: boolean): number {
        if (shows && !this.#labelsOn[kind]) this.#labelsAt[kind] = this.#now
        this.#labelsOn[kind] = shows
        if (!shows || !motion('graph-labels')) return 1
        const alpha = clamp01((this.#now - this.#labelsAt[kind]) / ms(180))
        if (alpha < 1) this.#more = true
        return alpha
    }

    /** True once a picture is drawn. */
    get drawn(): boolean {
        return this.#drawn
    }

    get selected(): number | undefined {
        return this.#selected
    }

    /** Shows only the nodes marked 1, and the edges between them. */
    setVisible(visible: Uint8Array): void {
        // Issue 153: the old picture fades out over the new one.
        if (motion('graph-filter') && this.#drawn && this.#width > 0) {
            const picture = document.createElement('canvas')
            picture.width = this.#canvas.width
            picture.height = this.#canvas.height
            picture.getContext('2d')?.drawImage(this.#canvas, 0, 0)
            this.#fade = { start: performance.now(), picture }
        }
        this.#visible = visible
        this.#litOrder = undefined
        if (this.#selected !== undefined && visible[this.#selected] !== 1) {
            this.select(undefined)
        }
        this.redraw()
    }

    /** Marks some nodes (the answers of a search), or none. */
    light(nodes: readonly number[] | undefined): void {
        if (nodes === undefined || nodes.length === 0) {
            this.#lit = undefined
        } else {
            this.#lit = new Uint8Array(this.#graph.count)
            for (const node of nodes) this.#lit[node] = 1
        }
        this.redraw()
    }

    /** Lights the neighborhood of a node as a pointer over it does (the focus of its entry), or none. */
    preview(node: number | undefined): void {
        if (node === this.#preview) return
        this.#preview = node
        this.redraw()
    }

    /** Selects a node, or none; `center` moves it to the middle and zooms in to it. */
    select(node: number | undefined, center = false): void {
        this.#selected = node
        // Issue 153: a search answer flies to its note.
        if (node !== undefined && center) this.#center(node, motion('graph-fly') ? 'fly' : 'now')
        this.#options.onSelect?.(node, 'program')
        this.redraw()
    }

    /** Moves a node to the middle and zooms in to it. */
    #center(node: number, how: 'ease' | 'fly' | 'now' = 'now'): void {
        const scale = Math.max(this.#target().scale, this.#fitScale() * 6, 1.2)
        this.#moveTo(
            {
                scale,
                panX: this.#width / 2 - (this.#x[node] ?? 0) * scale,
                panY: this.#height / 2 - (this.#y[node] ?? 0) * scale
            },
            how
        )
    }

    /** Shows the whole graph. Issue 153: eased when the reader asks it. */
    fit(): void {
        this.#fitNow(motion('graph-ease') ? 'ease' : 'now')
    }

    #fitNow(how: 'ease' | 'now' = 'now'): void {
        const bounds = this.#bounds(true)
        if (bounds === undefined || this.#width === 0) return
        const scale = this.#fitScale(bounds)
        this.#moveTo(
            {
                scale,
                panX: this.#width / 2 - ((bounds.left + bounds.right) / 2) * scale,
                panY: this.#height / 2 - ((bounds.top + bounds.bottom) / 2) * scale
            },
            how
        )
    }

    /** Zooms by a factor, around a point of the canvas (its middle by default). */
    zoomBy(factor: number, x = this.#width / 2, y = this.#height / 2): void {
        this.#tween = undefined
        const fitted = this.#fitScale()
        const scale = Math.min(Math.max(this.#scale * factor, fitted / 4), fitted * 400)
        this.#panX = x - ((x - this.#panX) * scale) / this.#scale
        this.#panY = y - ((y - this.#panY) * scale) / this.#scale
        this.#scale = scale
        this.redraw()
    }

    panBy(dx: number, dy: number): void {
        this.#tween = undefined
        this.#panX += dx
        this.#panY += dy
        this.redraw()
    }

    /** Issue 153: a zoom of a key, eased from where the camera goes. */
    #keyZoom(factor: number): void {
        if (!motion('graph-ease')) {
            this.zoomBy(factor)
            return
        }
        const from = this.#target()
        const fitted = this.#fitScale()
        const scale = Math.min(Math.max(from.scale * factor, fitted / 4), fitted * 400)
        const x = this.#width / 2
        const y = this.#height / 2
        this.#moveTo(
            {
                scale,
                panX: x - ((x - from.panX) * scale) / from.scale,
                panY: y - ((y - from.panY) * scale) / from.scale
            },
            'ease'
        )
    }

    /** Issue 153: a pan of a key, eased from where the camera goes. */
    #keyPan(dx: number, dy: number): void {
        if (!motion('graph-ease')) {
            this.panBy(dx, dy)
            return
        }
        const from = this.#target()
        this.#moveTo({ scale: from.scale, panX: from.panX + dx, panY: from.panY + dy }, 'ease')
    }

    /** Reads the colors again (a change of the theme or of the mode) and draws. */
    recolor(): void {
        this.#colors = this.#options.colors()
        this.redraw()
    }

    /** Draws at the next frame. */
    redraw(): void {
        if (this.#frame !== 0) return
        this.#frame = requestAnimationFrame(() => {
            this.#frame = 0
            this.#drawNow()
        })
    }

    destroy(): void {
        this.#abort.abort()
        this.#resize.disconnect()
        if (this.#frame !== 0) cancelAnimationFrame(this.#frame)
    }

    /** The node nearest to a point of the canvas, within the reach of a finger. */
    nodeAt(x: number, y: number): number | undefined {
        const graph = this.#graph
        let best: number | undefined
        let bestDistance = Infinity
        for (let node = 0; node < graph.count; node += 1) {
            if (this.#visible[node] !== 1) continue
            const dx = (this.#x[node] ?? 0) * this.#scale + this.#panX - x
            const dy = (this.#y[node] ?? 0) * this.#scale + this.#panY - y
            const distance = dx * dx + dy * dy
            const reach = HIT_SLOP + this.#radius(node)
            if (distance < reach * reach && distance < bestDistance) {
                best = node
                bestDistance = distance
            }
        }
        return best
    }

    /** Reads the size of the canvas; true when a map turned to its other arrangement. */
    #measure(): boolean {
        const box = this.#canvas.getBoundingClientRect()
        const ratio = Math.min(window.devicePixelRatio || 1, 2)
        const before = { width: this.#width, height: this.#height, fit: this.#fitScale() }
        this.#width = box.width
        this.#height = box.height
        const turned = this.#arrange()
        if (!turned && before.width > 0 && before.height > 0 && box.width > 0 && box.height > 0) {
            // The same zoom against the whole graph, around the same middle (`transform.ts`).
            const after = resized(
                { scale: this.#scale, panX: this.#panX, panY: this.#panY },
                before,
                { width: box.width, height: box.height, fit: this.#fitScale() }
            )
            this.#scale = after.scale
            this.#panX = after.panX
            this.#panY = after.panY
        }
        this.#canvas.width = Math.max(1, Math.round(box.width * ratio))
        this.#canvas.height = Math.max(1, Math.round(box.height * ratio))
        this.#context.setTransform(ratio, 0, 0, ratio, 0, 0)
        return turned
    }

    /** A map takes the tall arrangement on a screen held upright; true when it changed. */
    #arrange(): boolean {
        const clusters = this.#map?.clusters
        if (clusters === undefined || this.#width === 0) return false
        const tall = arrangementOf(this.#width, this.#height) === 'tall'
        if (tall === this.#tall) return false
        // Issue 153: the nodes glide from the places they show to the other arrangement.
        if (motion('graph-turn') && this.#drawn) {
            const moving = this.#x === this.#turnX
            this.#turn = {
                start: performance.now(),
                fromX: moving ? Float32Array.from(this.#x) : this.#x,
                fromY: moving ? Float32Array.from(this.#y) : this.#y,
                tall
            }
        }
        this.#tall = tall
        this.#x = tall ? clusters.tallX : this.#graph.x
        this.#y = tall ? clusters.tallY : this.#graph.y
        return true
    }

    #bounds(
        final = false
    ): { left: number; right: number; top: number; bottom: number } | undefined {
        const graph = this.#graph
        // Issue 153: during a turn, the places of the end of the turn.
        const clusters = this.#map?.clusters
        const xs =
            final && clusters !== undefined ? (this.#tall ? clusters.tallX : graph.x) : this.#x
        const ys =
            final && clusters !== undefined ? (this.#tall ? clusters.tallY : graph.y) : this.#y
        let left = Infinity
        let right = -Infinity
        let top = Infinity
        let bottom = -Infinity
        for (let node = 0; node < graph.count; node += 1) {
            if (this.#visible[node] !== 1) continue
            const x = xs[node] ?? 0
            const y = ys[node] ?? 0
            if (x < left) left = x
            if (x > right) right = x
            if (y < top) top = y
            if (y > bottom) bottom = y
        }
        return left === Infinity ? undefined : { left, right, top, bottom }
    }

    #fitScale(bounds = this.#bounds()): number {
        if (bounds === undefined || this.#width === 0) return 1
        // A map fills a phone: a thin margin on a small screen.
        const margin = this.#map !== undefined && this.#width <= 720 ? 12 : 32
        const width = Math.max(bounds.right - bounds.left, 1)
        const height = Math.max(bounds.bottom - bounds.top, 1)
        return Math.min((this.#width - margin * 2) / width, (this.#height - margin * 2) / height, 4)
    }

    /** The radius of a node on the screen: larger for more connections, a little larger when zoomed in. */
    #radius(node: number): number {
        const degree = this.#degree[node] ?? 0
        return this.#map === undefined
            ? nodeRadius(degree, this.#scale)
            : shownRadius(degree, this.#scale)
    }

    /** The node whose neighborhood is lit: under the pointer, previewed, else selected. */
    #focus(): number | undefined {
        const node = this.#hovered ?? this.#preview ?? this.#selected
        return node !== undefined && this.#visible[node] === 1 ? node : undefined
    }

    /** Marks the neighborhood of a node in `#near` and gives its visible neighbors. */
    #nearOf(focus: number): number[] {
        const graph = this.#graph
        this.#adjacency ??= adjacencyOf(graph.count, graph.edges)
        const near = (this.#near ??= new Uint8Array(graph.count))
        near.fill(0)
        near[focus] = 1
        const shown: number[] = []
        for (const node of neighborsIn(this.#adjacency, focus)) {
            if (this.#visible[node] !== 1 || near[node] === 1) continue
            near[node] = 1
            shown.push(node)
        }
        return shown
    }

    #drawNow(): void {
        // Issue 153: the animations step, the picture draws, then the overlays.
        const now = performance.now()
        this.#now = now
        this.#stepTween(now)
        this.#stepTurn(now)
        const light = this.#stepLight(now)
        if (this.#map !== undefined) {
            this.#drawMap(this.#map, light)
        } else {
            this.#drawPlain(light)
        }
        this.#drawFade(now)
        const more = this.#more
        this.#more = false
        if (more) this.redraw()
    }

    /** Issue 153: the old picture of a filter change, fading out over the new one. */
    #drawFade(now: number): void {
        const fade = this.#fade
        if (fade === undefined) return
        const part = clamp01((now - fade.start) / ms(260))
        if (part >= 1) {
            this.#fade = undefined
            return
        }
        const context = this.#context
        context.save()
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.globalAlpha = 1 - easeOut(part)
        context.drawImage(fade.picture, 0, 0)
        context.restore()
        this.#more = true
    }

    /** Issue 153: the part of the first appearance that is done (1 with none). */
    #introPart(duration: number): number {
        if (this.#intro === undefined) return 1
        const part = clamp01((this.#now - this.#intro) / ms(duration))
        if (part >= 1) this.#intro = undefined
        else this.#more = true
        return part
    }

    /** The picture of a graph with no clusters (the local graph). */
    #drawPlain(light: { focus: number | undefined; amount: number }): void {
        const context = this.#context
        const graph = this.#graph
        const colors = this.#colors
        // Issue 153: the first picture spreads out from the note in the middle.
        const intro = this.#introPart(420)
        const spread = easeOut(intro)
        const middle = this.#options.center ?? 0
        const spreadOf = (places: Float32Array): Float32Array =>
            intro >= 1
                ? places
                : places.map((place) => mix(places[middle] ?? 0, place, 0.15 + 0.85 * spread))
        const x = spreadOf(this.#x)
        const y = spreadOf(this.#y)
        const scale = this.#scale
        const panX = this.#panX
        const panY = this.#panY
        const width = this.#width
        const height = this.#height
        context.clearRect(0, 0, width, height)
        const visible = this.#visible
        const selected = this.#selected
        const focus = light.focus
        const amount = light.amount
        const neighbors = focus === undefined ? [] : this.#nearOf(focus)
        const near = focus === undefined ? undefined : this.#near
        const sxOf = (node: number): number => (x[node] ?? 0) * scale + panX
        const syOf = (node: number): number => (y[node] ?? 0) * scale + panY
        // The edges: one path, thin and light, dimmer when a neighborhood is lit.
        context.beginPath()
        const edges = graph.edges
        for (let index = 0; index + 1 < edges.length; index += 2) {
            const a = edges[index] ?? 0
            const b = edges[index + 1] ?? 0
            if (visible[a] !== 1 || visible[b] !== 1) continue
            context.moveTo(sxOf(a), syOf(a))
            context.lineTo(sxOf(b), syOf(b))
        }
        context.strokeStyle = colors.edge
        context.globalAlpha = mix(0.45, 0.12, amount)
        context.lineWidth = 1
        context.stroke()
        // The nodes, one path per family; a lit neighborhood comes after, on top.
        const lit = this.#lit
        const fill = (family: number, node: number): void => {
            if (graph.color[node] !== family || visible[node] !== 1) return
            const sx = sxOf(node)
            const sy = syOf(node)
            const radius = this.#radius(node)
            if (sx < -radius || sy < -radius || sx > width + radius || sy > height + radius) {
                return
            }
            context.moveTo(sx + radius, sy)
            context.arc(sx, sy, radius, 0, Math.PI * 2)
        }
        const rest = lit === undefined ? 1 : 0.35
        context.globalAlpha = mix(rest, 0.2, amount)
        for (let family = 0; family < colors.families.length; family += 1) {
            context.beginPath()
            for (let node = 0; node < graph.count; node += 1) {
                if (near?.[node] !== 1) fill(family, node)
            }
            context.fillStyle = colors.families[family] ?? colors.edge
            context.fill()
        }
        context.globalAlpha = 1
        if (focus !== undefined) {
            // The edges of the lit node in the color of a selection, then its neighborhood.
            context.beginPath()
            for (const node of neighbors) {
                context.moveTo(sxOf(focus), syOf(focus))
                context.lineTo(sxOf(node), syOf(node))
            }
            context.strokeStyle = colors.selected
            context.lineWidth = 1.5
            context.globalAlpha = amount
            context.stroke()
            context.globalAlpha = mix(rest, 1, amount)
            for (let family = 0; family < colors.families.length; family += 1) {
                context.beginPath()
                fill(family, focus)
                for (const node of neighbors) fill(family, node)
                context.fillStyle = colors.families[family] ?? colors.edge
                context.fill()
            }
        }
        // The lit nodes again, on top, at full color, with a ring.
        const marked: number[] = []
        if (lit !== undefined) {
            for (let node = 0; node < graph.count; node += 1) {
                if (
                    lit[node] === 1 &&
                    visible[node] === 1 &&
                    (near === undefined || near[node] === 1)
                ) {
                    marked.push(node)
                }
            }
        }
        const ringed = new Set(marked)
        if (selected !== undefined && visible[selected] === 1) ringed.add(selected)
        if (focus !== undefined) ringed.add(focus)
        for (const node of ringed) {
            const strong = node === selected || node === focus
            // Issue 153: the ring of a node that is only lit fades with its light.
            context.globalAlpha =
                node === focus && node !== selected && !marked.includes(node) ? amount : 1
            context.beginPath()
            context.arc(
                sxOf(node),
                syOf(node),
                this.#radius(node) + (strong ? 2 : 1),
                0,
                Math.PI * 2
            )
            context.fillStyle = colors.families[graph.color[node] ?? 0] ?? colors.edge
            context.fill()
            context.lineWidth = strong ? 3 : 2
            context.strokeStyle = node === selected ? colors.selected : colors.text
            context.stroke()
        }
        context.globalAlpha = 1
        // Issue 153: a light that fades out shows the labels of the picture with no light.
        const fading = focus !== undefined && this.#focus() === undefined
        this.#drawLabels(marked, fading ? undefined : focus, fading ? [] : neighbors, x, y)
        if (intro < 1) {
            context.save()
            context.globalCompositeOperation = 'destination-in'
            context.globalAlpha = easeOut(intro)
            context.fillRect(0, 0, this.#width, this.#height)
            context.restore()
        }
        this.#mark(this.#focus(), neighbors)
    }

    /** Some nodes from the most links to the fewest; a tie keeps their order. */
    #byLinks(nodes: Iterable<number>): number[] {
        return [...nodes].sort((one, two) => (this.#degree[two] ?? 0) - (this.#degree[one] ?? 0))
    }

    /** The neighbors of the lit node from the most links, sorted once per node. */
    #litByLinks(focus: number, neighbors: readonly number[]): number[] {
        if (this.#litOrder?.node !== focus || this.#litOrder.order.length !== neighbors.length) {
            this.#litOrder = { node: focus, order: this.#byLinks(neighbors) }
        }
        return this.#litOrder.order
    }

    /** Marks the picture as drawn, with its zoom and its lit neighborhood, for the tests. */
    #mark(focus: number | undefined, neighbors: readonly number[]): void {
        this.#drawn = true
        const data = this.#canvas.dataset
        data['graphZoom'] = this.#scale.toFixed(4)
        if (focus === undefined) {
            delete data['graphFocus']
            delete data['graphNear']
        } else {
            data['graphFocus'] = String(focus)
            data['graphNear'] = String(neighbors.length)
        }
    }

    /** The bundles and the sizes of the clusters, of the nodes that show now. */
    #shown(map: MapState): { bundles: Bundle[]; sizes: number[] } {
        if (map.shown?.visible !== this.#visible) {
            const of = map.clusters.of
            map.shown = {
                visible: this.#visible,
                bundles: bundlesOf(this.#graph.edges, of, this.#visible),
                sizes: clusterSizesOf(of, this.#visible, map.clusters.discs.length)
            }
        }
        return map.shown
    }

    /** The middle of the disc of a cluster on the screen, in the arrangement of the picture. */
    #discAt(disc: ClusterDisc): { x: number; y: number } {
        // Issue 153: during a turn, the disc glides with its nodes.
        const part = this.#turnPart()
        const toX = this.#tall ? disc.tallX : disc.x
        const toY = this.#tall ? disc.tallY : disc.y
        const fromX = this.#tall ? disc.x : disc.tallX
        const fromY = this.#tall ? disc.y : disc.tallY
        return {
            x: mix(fromX, toX, part) * this.#scale + this.#panX,
            y: mix(fromY, toY, part) * this.#scale + this.#panY
        }
    }

    /** The picture of a graph with clusters (the global graph, issue 152, R123). */
    #drawMap(map: MapState, light: { focus: number | undefined; amount: number }): void {
        const context = this.#context
        const graph = this.#graph
        const colors = this.#colors
        const x = this.#x
        const y = this.#y
        const scale = this.#scale
        const panX = this.#panX
        const panY = this.#panY
        const width = this.#width
        const height = this.#height
        const visible = this.#visible
        const { discs } = map.clusters
        const { bundles, sizes } = this.#shown(map)
        context.clearRect(0, 0, width, height)
        const zoom = scale / this.#fitScale()
        const focus = light.focus
        const amount = light.amount
        // Issue 153: the first picture, each cluster in turn from the largest.
        const grown = this.#grown(map, sizes)
        const neighbors = focus === undefined ? [] : this.#nearOf(focus)
        const near = focus === undefined ? undefined : this.#near
        const sxOf = (node: number): number => (x[node] ?? 0) * scale + panX
        const syOf = (node: number): number => (y[node] ?? 0) * scale + panY
        const inView = (node: number, pad: number): boolean => {
            const sx = sxOf(node)
            const sy = syOf(node)
            return sx > -pad && sy > -pad && sx < width + pad && sy < height + pad
        }
        // The discs of the clusters that show a node.
        context.lineWidth = 1
        discs.forEach((disc, cluster) => {
            const radius = disc.radius * scale + 6
            if ((sizes[cluster] ?? 0) === 0 || radius < 4) return
            const middle = this.#discAt(disc)
            context.beginPath()
            context.arc(middle.x, middle.y, radius, 0, Math.PI * 2)
            context.fillStyle = colors.disc
            context.globalAlpha = 0.05
            context.fill()
            context.strokeStyle = colors.disc
            context.globalAlpha = 0.15
            context.stroke()
        })
        // The edges: far, one bundle per pair of linked clusters; near, the edges of the part in view.
        const dim = mix(1, 0.4, amount)
        const drawEdges = (): void => {
            context.lineCap = 'round'
            context.strokeStyle = colors.edge
            const far = isFar(zoom) && bundles.length > 0
            if (far) {
                const most = bundles[0]?.links ?? 1
                for (const bundle of bundles.slice(0, 40)) {
                    const one = discs[bundle.a]
                    const two = discs[bundle.b]
                    if (one === undefined || two === undefined) continue
                    const from = this.#discAt(one)
                    const to = this.#discAt(two)
                    context.beginPath()
                    context.moveTo(from.x, from.y)
                    context.lineTo(to.x, to.y)
                    context.lineWidth =
                        0.5 + (3.5 * Math.log(1 + bundle.links)) / Math.log(1 + most)
                    context.globalAlpha = 0.11 * dim
                    context.stroke()
                }
            } else {
                // An edge with an end in view and the other end not far away: a long edge
                // crosses the picture and says less than the bundles.
                const paths = EDGE_ALPHAS.map(() => new Path2D())
                const reach = Math.max(width, height) * 0.6
                const edges = graph.edges
                for (let index = 0; index + 1 < edges.length; index += 2) {
                    const a = edges[index] ?? 0
                    const b = edges[index + 1] ?? 0
                    if (visible[a] !== 1 || visible[b] !== 1) continue
                    if (!inView(a, 40) && !inView(b, 40)) continue
                    if (!inView(a, reach) || !inView(b, reach)) continue
                    const path = paths[map.steps[index / 2] ?? 0]
                    path?.moveTo(sxOf(a), syOf(a))
                    path?.lineTo(sxOf(b), syOf(b))
                }
                context.lineWidth = zoom > 8 ? 1 : 0.8
                paths.forEach((path, step) => {
                    context.globalAlpha = (EDGE_ALPHAS[step] ?? 0.1) * dim
                    context.stroke(path)
                })
            }
        }
        // Issue 153: during the first appearance, the edges come last, under the rest.
        if (grown === undefined) drawEdges()
        // The nodes, one path per family, from the fewest links to the most;
        // the larger ones one by one, with a ring of the background that keeps them apart.
        const lit = this.#lit
        const paths = colors.families.map(() => new Path2D())
        const hubs: number[] = []
        for (const node of map.byDegree) {
            if (visible[node] !== 1 || near?.[node] === 1) continue
            const radius = this.#radius(node)
            if (!inView(node, radius)) continue
            if (radius >= 3.5) {
                hubs.push(node)
                continue
            }
            const path = paths[graph.color[node] ?? 0]
            path?.moveTo(sxOf(node) + radius, syOf(node))
            path?.arc(sxOf(node), syOf(node), radius, 0, Math.PI * 2)
        }
        const rest = lit === undefined ? 1 : 0.35
        context.globalAlpha = mix(rest, 0.2, amount)
        paths.forEach((path, family) => {
            context.fillStyle = colors.families[family] ?? colors.edge
            context.fill(path)
        })
        for (const node of hubs) {
            const radius = this.#radius(node)
            if (radius >= 5) {
                context.beginPath()
                context.arc(sxOf(node), syOf(node), radius + 1, 0, Math.PI * 2)
                context.fillStyle = colors.halo
                context.fill()
            }
            context.beginPath()
            context.arc(sxOf(node), syOf(node), radius, 0, Math.PI * 2)
            context.fillStyle = colors.families[graph.color[node] ?? 0] ?? colors.edge
            context.fill()
        }
        context.globalAlpha = 1
        if (focus !== undefined) {
            // The edges of the lit node in the color of a selection: the more, the fainter each one.
            context.beginPath()
            for (const node of neighbors) {
                context.moveTo(sxOf(focus), syOf(focus))
                context.lineTo(sxOf(node), syOf(node))
            }
            context.strokeStyle = colors.selected
            context.lineWidth = 1.25
            context.globalAlpha =
                Math.min(0.8, Math.max(0.18, 6 / Math.sqrt(neighbors.length))) * amount
            context.stroke()
            context.globalAlpha = mix(rest, 1, amount)
            context.lineWidth = 1
            context.strokeStyle = colors.halo
            for (const node of [...neighbors, focus]) {
                context.beginPath()
                context.arc(sxOf(node), syOf(node), Math.max(this.#radius(node), 2), 0, Math.PI * 2)
                context.fillStyle = colors.families[graph.color[node] ?? 0] ?? colors.edge
                context.fill()
                context.stroke()
            }
        }
        // The answers of a search, and the selected and lit nodes, with a ring.
        const marked: number[] = []
        if (lit !== undefined) {
            for (let node = 0; node < graph.count; node += 1) {
                if (
                    lit[node] === 1 &&
                    visible[node] === 1 &&
                    (near === undefined || near[node] === 1)
                ) {
                    marked.push(node)
                }
            }
        }
        const ringed = new Set(marked)
        if (this.#selected !== undefined && visible[this.#selected] === 1)
            ringed.add(this.#selected)
        if (focus !== undefined) ringed.add(focus)
        context.globalAlpha = 1
        for (const node of ringed) {
            const strong = node === this.#selected || node === focus
            const radius = Math.max(this.#radius(node), 2)
            // Issue 153: the ring of a node that is only lit fades with its light.
            context.globalAlpha =
                node === focus && node !== this.#selected && !marked.includes(node) ? amount : 1
            context.beginPath()
            context.arc(sxOf(node), syOf(node), radius, 0, Math.PI * 2)
            context.fillStyle = colors.families[graph.color[node] ?? 0] ?? colors.edge
            context.fill()
            context.beginPath()
            context.arc(sxOf(node), syOf(node), radius + (strong ? 3 : 2), 0, Math.PI * 2)
            context.lineWidth = strong ? 3 : 2
            context.strokeStyle = node === this.#selected ? colors.selected : colors.text
            context.stroke()
        }
        context.globalAlpha = 1
        if (grown !== undefined) {
            // Issue 153: each disc shows as its part grows, then the edges come under it.
            const mask = this.#maskOf(map, grown)
            context.save()
            context.setTransform(1, 0, 0, 1, 0, 0)
            context.globalCompositeOperation = 'destination-in'
            context.drawImage(mask, 0, 0)
            context.restore()
            context.save()
            context.globalCompositeOperation = 'destination-over'
            const edges = clamp01((grown.part - 0.35) / 0.65)
            context.globalAlpha = edges
            if (edges > 0) drawEdges()
            context.restore()
            context.globalAlpha = 1
        }
        // Issue 153: a light that fades out shows the labels of the picture with no light.
        const fading = focus !== undefined && this.#focus() === undefined
        this.#drawMapLabels(
            map,
            sizes,
            zoom,
            marked,
            fading ? undefined : focus,
            fading ? [] : neighbors,
            grown
        )
        this.#mark(this.#focus(), neighbors)
    }

    /** Issue 153: the part of each cluster that has grown in, or nothing once the picture is whole. */
    #grown(
        map: MapState,
        sizes: readonly number[]
    ): { part: number; of: Float32Array } | undefined {
        if (this.#intro === undefined) return undefined
        const elapsed = this.#now - this.#intro
        const discs = map.clusters.discs
        const order = discs
            .map((_, cluster) => cluster)
            .filter((cluster) => (sizes[cluster] ?? 0) > 0)
            .sort((one, two) => (sizes[two] ?? 0) - (sizes[one] ?? 0) || one - two)
        // The clusters start one after the other over 450 ms; each grows in 380 ms.
        const step = order.length > 1 ? ms(450) / (order.length - 1) : 0
        const each = ms(380)
        const of = new Float32Array(discs.length)
        order.forEach((cluster, index) => {
            of[cluster] = clamp01((elapsed - index * step) / each)
        })
        const total = ms(450) + each
        const part = clamp01(elapsed / total)
        if (part >= 1) {
            this.#intro = undefined
            return undefined
        }
        this.#more = true
        return { part, of }
    }

    /** Issue 153: the mask of the first appearance, a disc per cluster that grows and fades in. */
    #maskOf(map: MapState, grown: { of: Float32Array }): HTMLCanvasElement {
        const mask = (this.#mask ??= document.createElement('canvas'))
        if (mask.width !== this.#canvas.width || mask.height !== this.#canvas.height) {
            mask.width = this.#canvas.width
            mask.height = this.#canvas.height
        }
        const context = mask.getContext('2d')
        if (context === null) return mask
        const ratio = this.#canvas.width / Math.max(this.#width, 1)
        context.setTransform(ratio, 0, 0, ratio, 0, 0)
        context.clearRect(0, 0, this.#width, this.#height)
        context.fillStyle = '#000'
        map.clusters.discs.forEach((disc, cluster) => {
            const part = grown.of[cluster] ?? 0
            if (part <= 0) return
            const eased = easeOut(part)
            const middle = this.#discAt(disc)
            const radius = (disc.radius * this.#scale + 10) * (0.35 + 0.65 * eased)
            context.globalAlpha = eased
            context.beginPath()
            context.arc(middle.x, middle.y, radius, 0, Math.PI * 2)
            context.fill()
        })
        return mask
    }

    /**
     * The labels of a map: with a lit neighborhood, only its labels; else the
     * selected node and the answers of a search, the label of each cluster in
     * a pill from the first view, then the labels of the hubs as the reader
     * zooms in, the most linked first. Never one label over another, each
     * with a halo of the background or in a pill of the surface: AA on any
     * part of the picture.
     */
    #drawMapLabels(
        map: MapState,
        sizes: readonly number[],
        zoom: number,
        marked: readonly number[],
        focus: number | undefined,
        neighbors: readonly number[],
        grown?: { of: Float32Array }
    ): void {
        const context = this.#context
        const graph = this.#graph
        const colors = this.#colors
        const width = this.#width
        const height = this.#height
        const boxes: Box[] = []
        // Issue 153: the labels of the clusters and of the hubs fade in as the zoom crosses their level.
        const pillsAlpha = this.#labelAlpha(
            'pills',
            focus === undefined && showsClusterLabels(zoom)
        )
        const hubsAlpha = this.#labelAlpha('hubs', focus === undefined && showsHubLabels(zoom))
        context.textBaseline = 'middle'
        context.lineJoin = 'round'
        const measure = (text: string): number => context.measureText(text).width
        const nodeLabel = (node: number, strong: boolean, alpha = 1): void => {
            if (this.#visible[node] !== 1) return
            const sx = (this.#x[node] ?? 0) * this.#scale + this.#panX
            const sy = (this.#y[node] ?? 0) * this.#scale + this.#panY
            if (sx < 0 || sy < 0 || sx > width || sy > height) return
            context.font = `${strong ? '700 13px' : '600 12px'} ${FONT}`
            const gap = this.#radius(node) + 4
            // The side with more room; a title that does not fit is cut, never cut by the edge of the screen.
            const text = fitText(
                graph.label(node),
                Math.max(width - 4 - (sx + gap), sx - gap - 4),
                measure
            )
            if (text === undefined) return
            const textWidth = measure(text)
            const left = labelLeft(sx, gap, textWidth, width)
            const box = { left: left - 3, right: left + textWidth + 3, top: sy - 9, bottom: sy + 9 }
            if (!strong && overlapsAny(box, boxes)) return
            boxes.push(box)
            context.globalAlpha = alpha
            context.lineWidth = 4
            context.strokeStyle = colors.halo
            context.strokeText(text, left, sy)
            context.fillStyle = colors.text
            context.fillText(text, left, sy)
            context.globalAlpha = 1
        }
        if (focus !== undefined) {
            nodeLabel(focus, true)
            const sorted = this.#litByLinks(focus, neighbors)
            for (const node of sorted.slice(0, 60)) nodeLabel(node, false)
            return
        }
        if (this.#selected !== undefined) nodeLabel(this.#selected, true)
        for (const node of marked.slice(0, 20)) nodeLabel(node, false)
        const narrow = width < 500
        // The node that names a cluster in a pill does not show its label again.
        const named = new Set<number>()
        if (showsClusterLabels(zoom)) {
            const order = map.clusters.discs
                .map((disc, cluster) => ({ disc, cluster, size: sizes[cluster] ?? 0 }))
                .filter((each) => each.size > 0)
                .sort((one, two) => two.size - one.size || one.cluster - two.cluster)
            for (const { disc, cluster, size } of order) {
                const radius = disc.radius * this.#scale
                if (radius < 18) continue
                const font = Math.round(
                    Math.min(narrow ? 14 : 16, (narrow ? 11 : 12) + Math.log10(size))
                )
                context.font = `700 ${String(font)}px ${FONT}`
                const text = fitText(map.clusters.label(cluster), width - 24, measure)
                if (text === undefined) continue
                const textWidth = measure(text)
                const middle = this.#discAt(disc)
                // A disc larger than the screen: its label at its top edge, kept in view.
                const cy =
                    radius > Math.min(width, height) * 0.6
                        ? Math.max(middle.y - radius + font + 12, font + 8)
                        : middle.y
                const left = Math.min(
                    Math.max(middle.x - textWidth / 2 - 8, 4),
                    width - textWidth - 20
                )
                const box = {
                    left,
                    right: left + textWidth + 16,
                    top: cy - font / 2 - 5,
                    bottom: cy + font / 2 + 5
                }
                if (box.right < 0 || box.left > width || box.bottom < 0 || box.top > height)
                    continue
                if (overlapsAny(box, boxes)) continue
                boxes.push(box)
                named.add(disc.label)
                const alpha =
                    pillsAlpha * (grown === undefined ? 1 : easeOut(grown.of[cluster] ?? 0))
                context.beginPath()
                context.roundRect(box.left, box.top, box.right - box.left, box.bottom - box.top, 8)
                context.globalAlpha = 0.88 * alpha
                context.fillStyle = colors.surface
                context.fill()
                context.globalAlpha = 0.3 * alpha
                context.lineWidth = 1
                context.strokeStyle = colors.disc
                context.stroke()
                context.globalAlpha = alpha
                context.fillStyle = colors.text
                context.fillText(text, box.left + 8, cy + 0.5)
                context.globalAlpha = 1
            }
        }
        if (!showsHubLabels(zoom)) return
        let shown = 0
        for (let at = map.byDegree.length - 1; at >= 0 && shown < 140; at -= 1) {
            const node = map.byDegree[at] ?? 0
            if (named.has(node) || (this.#radius(node) < 3 && zoom < 12)) continue
            const sx = (this.#x[node] ?? 0) * this.#scale + this.#panX
            const sy = (this.#y[node] ?? 0) * this.#scale + this.#panY
            if (this.#visible[node] !== 1 || sx < 0 || sy < 0 || sx > width || sy > height) continue
            nodeLabel(node, false, hubsAlpha)
            shown += 1
        }
    }

    /**
     * The labels: the lit, selected, hovered, marked and center nodes, then
     * the lit neighbors or, with none, the nodes with most edges once zoomed
     * in. No label is dimmed: a label shows at full contrast or not at all.
     */
    #drawLabels(
        marked: readonly number[],
        focus: number | undefined,
        neighbors: readonly number[],
        xs: Float32Array = this.#x,
        ys: Float32Array = this.#y
    ): void {
        const context = this.#context
        const graph = this.#graph
        const colors = this.#colors
        const shown: number[] = []
        const add = (node: number | undefined): void => {
            if (node !== undefined && this.#visible[node] === 1 && !shown.includes(node)) {
                shown.push(node)
            }
        }
        add(focus)
        add(this.#selected)
        add(this.#hovered)
        add(this.#options.center)
        for (const node of marked.slice(0, 20)) add(node)
        const fixed = shown.length
        // A lit neighborhood, or zoomed in: the labels of the nodes in view, the
        // most linked first (the order of the nodes by their links is made once).
        const fitted = this.#fitScale()
        // Issue 153: the labels of a zoom fade in as the zoom crosses their level.
        const zoomedAlpha = this.#labelAlpha(
            'zoomed',
            focus === undefined && this.#scale > fitted * 3 && graph.count > 60
        )
        const candidates =
            focus !== undefined
                ? this.#litByLinks(focus, neighbors)
                : this.#scale > fitted * 3 || graph.count <= 60
                  ? (this.#order ??= this.#byLinks(graph.x.keys()))
                  : []
        let inView = 0
        for (const node of candidates) {
            if (inView >= LABELS) break
            if (this.#visible[node] !== 1) continue
            const sx = (xs[node] ?? 0) * this.#scale + this.#panX
            const sy = (ys[node] ?? 0) * this.#scale + this.#panY
            if (sx >= 0 && sy >= 0 && sx <= this.#width && sy <= this.#height) {
                add(node)
                inView += 1
            }
        }
        context.font = `600 12px ${FONT}`
        context.textBaseline = 'middle'
        context.lineJoin = 'round'
        const boxes: { left: number; right: number; top: number; bottom: number }[] = []
        for (const [index, node] of shown.entries()) {
            const text = truncate(graph.label(node))
            const sx = (xs[node] ?? 0) * this.#scale + this.#panX
            const sy = (ys[node] ?? 0) * this.#scale + this.#panY
            const textWidth = context.measureText(text).width
            // A label goes away from the middle of the picture, so it stays in view.
            const gap = this.#radius(node) + 4
            const fitsLeft = sx - gap - textWidth >= 0
            const fitsRight = sx + gap + textWidth <= this.#width
            const toLeft =
                node !== this.#options.center &&
                fitsLeft &&
                (sx < this.#width / 2 - 1 || !fitsRight)
            const left = toLeft ? sx - gap - textWidth : sx + gap
            const box = { left, right: left + textWidth, top: sy - 8, bottom: sy + 8 }
            const first = node === shown[0] || node === this.#options.center
            // A label that would cover another one stays out, but the first ones.
            if (
                !first &&
                boxes.some(
                    (other) =>
                        box.left < other.right &&
                        box.right > other.left &&
                        box.top < other.bottom &&
                        box.bottom > other.top
                )
            ) {
                continue
            }
            boxes.push(box)
            context.globalAlpha = index >= fixed ? zoomedAlpha : 1
            context.lineWidth = 3
            context.strokeStyle = colors.halo
            context.strokeText(text, left, sy)
            context.fillStyle = colors.text
            context.fillText(text, left, sy)
        }
        context.globalAlpha = 1
    }

    #point(event: PointerEvent | WheelEvent): { x: number; y: number } {
        const box = this.#canvas.getBoundingClientRect()
        return { x: event.clientX - box.left, y: event.clientY - box.top }
    }

    #listen(): void {
        const canvas = this.#canvas
        const signal = this.#abort.signal
        canvas.addEventListener(
            'pointerdown',
            (event) => {
                // Issue 153: a finger or a mouse takes the camera from a tween.
                this.#tween = undefined
                const point = this.#point(event)
                this.#pointers.set(event.pointerId, point)
                canvas.setPointerCapture(event.pointerId)
                if (this.#pointers.size === 1) {
                    this.#press = { ...point, moved: false }
                } else if (this.#pointers.size === 2 && this.#options.movable) {
                    this.#press = undefined
                    this.#pinch = this.#pinchOf()
                }
            },
            { signal }
        )
        canvas.addEventListener(
            'pointermove',
            (event) => {
                const point = this.#point(event)
                const before = this.#pointers.get(event.pointerId)
                if (before === undefined) {
                    // A mouse or a pen over the canvas: the node under it lights its neighborhood.
                    if (event.pointerType !== 'touch') {
                        const node = this.nodeAt(point.x, point.y)
                        if (node !== this.#hovered) {
                            this.#hovered = node
                            canvas.style.cursor = node === undefined ? '' : 'pointer'
                            this.redraw()
                        }
                    }
                    return
                }
                this.#pointers.set(event.pointerId, point)
                if (this.#pinch !== undefined && this.#pointers.size >= 2) {
                    const pinch = this.#pinchOf()
                    if (pinch !== undefined) {
                        this.panBy(pinch.x - this.#pinch.x, pinch.y - this.#pinch.y)
                        this.zoomBy(pinch.distance / this.#pinch.distance, pinch.x, pinch.y)
                        this.#pinch = pinch
                    }
                    return
                }
                const press = this.#press
                if (press === undefined) return
                if (!press.moved && Math.hypot(point.x - press.x, point.y - press.y) < TAP_SLOP) {
                    return
                }
                press.moved = true
                // A drag moves the picture: the node under the pointer no longer lights.
                this.#hovered = undefined
                if (this.#options.movable) this.panBy(point.x - before.x, point.y - before.y)
            },
            { signal }
        )
        const end = (event: PointerEvent, cancelled: boolean): void => {
            if (!this.#pointers.has(event.pointerId)) return
            this.#pointers.delete(event.pointerId)
            const press = this.#press
            if (this.#pointers.size < 2) this.#pinch = undefined
            if (this.#pointers.size === 0) this.#press = undefined
            if (cancelled || press === undefined || press.moved) return
            const point = this.#point(event)
            const node = this.nodeAt(point.x, point.y)
            this.#selected = node
            this.#options.onSelect?.(node, 'pointer')
            this.redraw()
        }
        canvas.addEventListener(
            'pointerup',
            (event) => {
                end(event, false)
            },
            { signal }
        )
        canvas.addEventListener(
            'pointercancel',
            (event) => {
                end(event, true)
            },
            { signal }
        )
        // A mouse or a pen that leaves the canvas takes the light of its node
        // away. A screen with no hover gets no such listener (the mobile rules, R95).
        if (matchMedia('(any-hover: hover)').matches) {
            canvas.addEventListener(
                'pointerleave',
                () => {
                    if (this.#hovered !== undefined) {
                        this.#hovered = undefined
                        this.redraw()
                    }
                },
                { signal }
            )
        }
        if (!this.#options.movable) return
        canvas.addEventListener(
            'wheel',
            (event) => {
                const full = canvas.ownerDocument.fullscreenElement
                const zooms = wheelZooms({
                    always: this.#options.wheelAlways !== false,
                    focused: canvas.ownerDocument.activeElement === canvas,
                    ctrl: event.ctrlKey,
                    full:
                        (full !== null && full.contains(canvas)) ||
                        canvas.closest('[data-graph-maximized]') !== null
                })
                // Else the wheel scrolls the page.
                if (!zooms) return
                event.preventDefault()
                const point = this.#point(event)
                this.zoomBy(
                    Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.002)),
                    point.x,
                    point.y
                )
            },
            { signal, passive: false }
        )
        canvas.addEventListener(
            'keydown',
            (event) => {
                if (event.ctrlKey || event.metaKey || event.altKey) return
                // Escape takes the selection and its card away (a full screen leaves first).
                if (event.key === 'Escape') {
                    if (this.#selected === undefined) return
                    event.preventDefault()
                    event.stopPropagation()
                    this.select(undefined)
                    return
                }
                const step = 60
                const actions: Record<string, () => void> = {
                    'ArrowLeft': () => {
                        this.#keyPan(step, 0)
                    },
                    'ArrowRight': () => {
                        this.#keyPan(-step, 0)
                    },
                    'ArrowUp': () => {
                        this.#keyPan(0, step)
                    },
                    'ArrowDown': () => {
                        this.#keyPan(0, -step)
                    },
                    '+': () => {
                        this.#keyZoom(1.25)
                    },
                    '=': () => {
                        this.#keyZoom(1.25)
                    },
                    '-': () => {
                        this.#keyZoom(0.8)
                    },
                    '0': () => {
                        this.select(undefined)
                        this.fit()
                    }
                }
                const action = actions[event.key]
                if (action === undefined) return
                event.preventDefault()
                action()
            },
            { signal }
        )
    }

    #pinchOf(): { distance: number; x: number; y: number } | undefined {
        const [one, two] = [...this.#pointers.values()]
        if (one === undefined || two === undefined) return undefined
        return {
            distance: Math.max(Math.hypot(one.x - two.x, one.y - two.y), 1),
            x: (one.x + two.x) / 2,
            y: (one.y + two.y) / 2
        }
    }
}

/** What the map of a graph keeps: the order of the nodes by their links, the alpha of each edge. */
function mapOf(graph: ViewGraph, clusters: ViewClusters, degree: Uint16Array): MapState {
    const byDegree = Uint32Array.from({ length: graph.count }, (_, node) => node).sort(
        (one, two) => (degree[one] ?? 0) - (degree[two] ?? 0) || one - two
    )
    const steps = new Uint8Array(graph.edges.length / 2)
    for (let index = 0; index + 1 < graph.edges.length; index += 2) {
        const a = degree[graph.edges[index] ?? 0] ?? 0
        const b = degree[graph.edges[index + 1] ?? 0] ?? 0
        steps[index / 2] = edgeStep(Math.max(a, b))
    }
    return { clusters, byDegree, steps, shown: undefined }
}

/** The number of edges of each node. */
function degreesOf(graph: ViewGraph): Uint16Array {
    const degree = new Uint16Array(graph.count)
    for (const node of graph.edges) {
        degree[node] = Math.min((degree[node] ?? 0) + 1, 65_535)
    }
    return degree
}

/** A label of 40 characters at most. */
function truncate(text: string): string {
    return text.length > 40 ? `${text.slice(0, 39)}…` : text
}

/** The red, green and blue of a color that the browser computed, 0 to 255. */
function channelsOf(color: string): [number, number, number] | undefined {
    const [red, green, blue] = (color.match(/[\d.]+/gu) ?? []).map(Number)
    return red === undefined || green === undefined || blue === undefined
        ? undefined
        : [red, green, blue]
}

/** The relative luminance of a color (WCAG), from its channels. */
function luminanceOf([red, green, blue]: [number, number, number]): number {
    const linear = (value: number): number => {
        const part = value / 255
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

/** A color part of the way from one computed color to another, as a hex color. */
function between(from: string, to: string, part: number): string {
    const one = channelsOf(from)
    const two = channelsOf(to)
    if (one === undefined || two === undefined) return from
    const hex = one
        .map((value, index) => Math.round(value + ((two[index] ?? value) - value) * part))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('')
    return `#${hex}`
}

/**
 * The colors of a view from the style sheet: each family from the fill of a
 * swatch of the page that carries it (`data-graph-swatch`), the edges, the
 * text and the halo of a label from the element that holds the canvas.
 * `lighter` (the global graph, issue 152) moves the color of a node part of
 * the way to the edge of its swatch on a dark background, so that the dots
 * of the map stand out as the badge edges do (R112); the light mode keeps
 * the fill.
 */
export function colorsOf(root: Element, families: readonly string[], lighter = false): ViewColors {
    const style = getComputedStyle(root)
    const background = style.getPropertyValue('--graph-halo').trim() || style.backgroundColor
    const channels = channelsOf(background)
    const lift = lighter && channels !== undefined && luminanceOf(channels) < 0.2 ? 0.45 : 0
    const swatches = new Map(
        [...root.querySelectorAll<HTMLElement>('[data-graph-swatch]')].map((swatch) => {
            const own = getComputedStyle(swatch)
            const fill = own.backgroundColor
            return [
                swatch.dataset['graphSwatch'] ?? '',
                lift === 0 ? fill : between(fill, own.borderTopColor, lift)
            ]
        })
    )
    const edge = style.getPropertyValue('--graph-edge').trim() || style.color
    return {
        families: families.map((family) => swatches.get(family) ?? edge),
        edge,
        text: style.color,
        halo: background,
        selected: style.getPropertyValue('--graph-selected').trim() || style.color,
        disc: style.getPropertyValue('--graph-disc').trim() || edge,
        surface: style.getPropertyValue('--graph-pill').trim() || background
    }
}
