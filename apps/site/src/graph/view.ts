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

import { adjacencyOf, neighborsIn, nodeRadius, type Adjacency } from './highlight.ts'
import { resized, wheelZooms } from './transform.ts'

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
}

/** The colors of the view, read from the style sheet of the page. */
export interface ViewColors {
    readonly families: readonly string[]
    readonly edge: string
    readonly text: string
    readonly halo: string
    readonly selected: string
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
        this.#listen()
        this.#resize = new ResizeObserver(() => {
            const first = this.#width === 0
            this.#measure()
            if (first) this.fit()
            this.redraw()
        })
        this.#resize.observe(canvas)
        this.#measure()
        this.fit()
        this.#drawNow()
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
        this.#visible = visible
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
        if (node !== undefined && center) {
            this.#scale = Math.max(this.#scale, this.#fitScale() * 6, 1.2)
            this.#panX = this.#width / 2 - (this.#graph.x[node] ?? 0) * this.#scale
            this.#panY = this.#height / 2 - (this.#graph.y[node] ?? 0) * this.#scale
        }
        this.#options.onSelect?.(node, 'program')
        this.redraw()
    }

    /** Shows the whole graph. */
    fit(): void {
        const bounds = this.#bounds()
        if (bounds === undefined || this.#width === 0) return
        this.#scale = this.#fitScale(bounds)
        this.#panX = this.#width / 2 - ((bounds.left + bounds.right) / 2) * this.#scale
        this.#panY = this.#height / 2 - ((bounds.top + bounds.bottom) / 2) * this.#scale
        this.redraw()
    }

    /** Zooms by a factor, around a point of the canvas (its middle by default). */
    zoomBy(factor: number, x = this.#width / 2, y = this.#height / 2): void {
        const fitted = this.#fitScale()
        const scale = Math.min(Math.max(this.#scale * factor, fitted / 4), fitted * 400)
        this.#panX = x - ((x - this.#panX) * scale) / this.#scale
        this.#panY = y - ((y - this.#panY) * scale) / this.#scale
        this.#scale = scale
        this.redraw()
    }

    panBy(dx: number, dy: number): void {
        this.#panX += dx
        this.#panY += dy
        this.redraw()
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
            const dx = (graph.x[node] ?? 0) * this.#scale + this.#panX - x
            const dy = (graph.y[node] ?? 0) * this.#scale + this.#panY - y
            const distance = dx * dx + dy * dy
            const reach = HIT_SLOP + this.#radius(node)
            if (distance < reach * reach && distance < bestDistance) {
                best = node
                bestDistance = distance
            }
        }
        return best
    }

    #measure(): void {
        const box = this.#canvas.getBoundingClientRect()
        const ratio = Math.min(window.devicePixelRatio || 1, 2)
        const before = { width: this.#width, height: this.#height, fit: this.#fitScale() }
        this.#width = box.width
        this.#height = box.height
        if (before.width > 0 && before.height > 0 && box.width > 0 && box.height > 0) {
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
    }

    #bounds(): { left: number; right: number; top: number; bottom: number } | undefined {
        const graph = this.#graph
        let left = Infinity
        let right = -Infinity
        let top = Infinity
        let bottom = -Infinity
        for (let node = 0; node < graph.count; node += 1) {
            if (this.#visible[node] !== 1) continue
            const x = graph.x[node] ?? 0
            const y = graph.y[node] ?? 0
            if (x < left) left = x
            if (x > right) right = x
            if (y < top) top = y
            if (y > bottom) bottom = y
        }
        return left === Infinity ? undefined : { left, right, top, bottom }
    }

    #fitScale(bounds = this.#bounds()): number {
        if (bounds === undefined || this.#width === 0) return 1
        const margin = 32
        const width = Math.max(bounds.right - bounds.left, 1)
        const height = Math.max(bounds.bottom - bounds.top, 1)
        return Math.min((this.#width - margin * 2) / width, (this.#height - margin * 2) / height, 4)
    }

    /** The radius of a node on the screen: larger for more connections, a little larger when zoomed in. */
    #radius(node: number): number {
        return nodeRadius(this.#degree[node] ?? 0, this.#scale)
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
        const context = this.#context
        const graph = this.#graph
        const colors = this.#colors
        const { x, y } = graph
        const scale = this.#scale
        const panX = this.#panX
        const panY = this.#panY
        const width = this.#width
        const height = this.#height
        context.clearRect(0, 0, width, height)
        const visible = this.#visible
        const selected = this.#selected
        const focus = this.#focus()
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
        context.globalAlpha = focus === undefined ? 0.45 : 0.12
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
        context.globalAlpha = focus !== undefined ? 0.2 : lit === undefined ? 1 : 0.35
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
            context.stroke()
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
        this.#drawLabels(marked, focus, neighbors)
        this.#drawn = true
        // The zoom of the picture and the lit neighborhood, for the tests.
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

    /**
     * The labels: the lit, selected, hovered, marked and center nodes, then
     * the lit neighbors or, with none, the nodes with most edges once zoomed
     * in. No label is dimmed: a label shows at full contrast or not at all.
     */
    #drawLabels(
        marked: readonly number[],
        focus: number | undefined,
        neighbors: readonly number[]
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
        // A lit neighborhood, or zoomed in: the labels of the nodes in view, the most linked first.
        const fitted = this.#fitScale()
        const candidates =
            focus !== undefined
                ? neighbors
                : this.#scale > fitted * 3 || graph.count <= 60
                  ? graph.x.keys()
                  : []
        const inView: number[] = []
        for (const node of candidates) {
            if (this.#visible[node] !== 1) continue
            const sx = (graph.x[node] ?? 0) * this.#scale + this.#panX
            const sy = (graph.y[node] ?? 0) * this.#scale + this.#panY
            if (sx >= 0 && sy >= 0 && sx <= this.#width && sy <= this.#height) inView.push(node)
        }
        inView.sort((one, two) => (this.#degree[two] ?? 0) - (this.#degree[one] ?? 0))
        for (const node of inView.slice(0, LABELS)) add(node)
        context.font = '600 12px "Noto Sans Variable", system-ui, sans-serif'
        context.textBaseline = 'middle'
        context.lineJoin = 'round'
        const boxes: { left: number; right: number; top: number; bottom: number }[] = []
        for (const node of shown) {
            const text = truncate(graph.label(node))
            const sx = (graph.x[node] ?? 0) * this.#scale + this.#panX
            const sy = (graph.y[node] ?? 0) * this.#scale + this.#panY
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
            context.lineWidth = 3
            context.strokeStyle = colors.halo
            context.strokeText(text, left, sy)
            context.fillStyle = colors.text
            context.fillText(text, left, sy)
        }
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
                        this.panBy(step, 0)
                    },
                    'ArrowRight': () => {
                        this.panBy(-step, 0)
                    },
                    'ArrowUp': () => {
                        this.panBy(0, step)
                    },
                    'ArrowDown': () => {
                        this.panBy(0, -step)
                    },
                    '+': () => {
                        this.zoomBy(1.25)
                    },
                    '=': () => {
                        this.zoomBy(1.25)
                    },
                    '-': () => {
                        this.zoomBy(0.8)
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

/**
 * The colors of a view from the style sheet: each family from the fill of a
 * swatch of the page that carries it (`data-graph-swatch`), the edges, the
 * text and the halo of a label from the element that holds the canvas.
 */
export function colorsOf(root: Element, families: readonly string[]): ViewColors {
    const style = getComputedStyle(root)
    const swatches = new Map(
        [...root.querySelectorAll<HTMLElement>('[data-graph-swatch]')].map((swatch) => [
            swatch.dataset['graphSwatch'] ?? '',
            getComputedStyle(swatch).backgroundColor
        ])
    )
    const edge = style.getPropertyValue('--graph-edge').trim() || style.color
    return {
        families: families.map((family) => swatches.get(family) ?? edge),
        edge,
        text: style.color,
        halo: style.getPropertyValue('--graph-halo').trim() || style.backgroundColor,
        selected: style.getPropertyValue('--graph-selected').trim() || style.color
    }
}
