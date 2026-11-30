// The page of the prototype of issue 152: the graph of today and three
// layout variants on the real graph data, one canvas, no physics.
//
// Query parameters (for the screenshots): `v` (Now, A, B, C), `theme`
// (dark, light), `center` (a node index) and `zoom` (times the whole view),
// `select` (a node index), `legend=open`.

import {
    decodeEdges,
    graphPathsOf,
    NODE_FIELDS,
    type GraphData
} from '../../apps/site/src/graph/graph-format.ts'

type Variant = 'Now' | 'A' | 'B' | 'C'

interface VariantFile {
    readonly places: number[]
    readonly groups?: number[]
    readonly labels?: string[]
    readonly tall?: number[]
}

/** A group of a variant: its label, its members, its disc. */
interface Group {
    readonly label: string
    readonly size: number
    x: number
    y: number
    radius: number
}

interface Layout {
    readonly variant: Variant
    readonly x: Float32Array
    readonly y: Float32Array
    readonly group: Int32Array | undefined
    readonly groups: readonly Group[]
    /** The links between groups: a, b, weight. */
    readonly bundles: readonly (readonly [number, number, number])[]
    /** The move of each group for a screen held upright (B, C). */
    readonly tall: readonly number[] | undefined
    /** True when the places are turned by a quarter (a portrait screen). */
    turned: boolean
}

const ABOUT: Record<Variant, string> = {
    Now: 'Now: the layout of today (d3-force, 300 steps), drawn as today.',
    A: 'A · Tuned force: ForceAtlas2 (LinLog, repulsion by degree), no overlap, small parts on a shelf.',
    B: 'B · Communities: Louvain groups, each laid out in its own disc, discs placed by their links.',
    C: 'C · Islands: one island per folder, a sunflower each (hubs in the middle), placed by their links.'
}

const THEMES = {
    dark: {
        bg: '#151a2c',
        surface: '#1d2338',
        text: '#f3f4fb',
        muted: '#aeb3cc',
        edge: '#aeb3cc',
        selected: '#ff4fa8',
        disc: 'rgba(196, 181, 253, 0.05)',
        discEdge: 'rgba(196, 181, 253, 0.14)',
        // The fill of the badge of each family (R112), lighter: a node on a dark surface.
        families: ['#9b85e6', '#e0619f', '#c98a3a', '#2fb0b5', '#4fb35a', '#3d9ae6', '#8e98a9']
    },
    light: {
        bg: '#f6f5fc',
        surface: '#ffffff',
        text: '#17162b',
        muted: '#55567a',
        edge: '#55567a',
        selected: '#d10070',
        disc: 'rgba(110, 79, 193, 0.045)',
        discEdge: 'rgba(110, 79, 193, 0.16)',
        families: ['#6e4fc1', '#b42370', '#935a00', '#00787d', '#1b7e2a', '#006bb9', '#5f6a7b']
    }
} as const

const BADGES = ['#7658cb', '#bf2f79', '#9f6200', '#008287', '#268631', '#0074c8', '#677284']
const FAMILY_NAMES: Record<string, string> = {
    knowledge: 'Knowledge notes',
    work: 'My own work',
    reading: 'Reading',
    screen: 'Screen and games',
    music: 'Music',
    people: 'People',
    others: 'Others'
}

const params = new URLSearchParams(location.search)
const element = (id: string): HTMLElement => {
    const found = document.getElementById(id)
    if (found === null) throw new Error(`no #${id}`)
    return found
}
const canvas = element('graph') as HTMLCanvasElement
const context =
    canvas.getContext('2d') ??
    (() => {
        throw new Error('no canvas')
    })()
const hoverable = matchMedia('(hover: hover)').matches

let theme: keyof typeof THEMES = params.get('theme') === 'light' ? 'light' : 'dark'
document.documentElement.dataset['theme'] = theme

const data = (await (await fetch('/data/data.json')).json()) as GraphData
const count = data.titles.length
const edges = decodeEdges(data.edges)
const edgeCount = edges.length / 2
const degree = new Uint32Array(count)
for (const node of edges) degree[node] = (degree[node] ?? 0) + 1
const family = new Uint8Array(count)
for (let node = 0; node < count; node += 1) {
    const type = data.nodes[node * NODE_FIELDS + 2] ?? -1
    family[node] =
        type < 0 ? data.families.length - 1 : (data.types[type]?.[1] ?? data.families.length - 1)
}
const paths = graphPathsOf(data)
// The neighbors of each node.
const start = new Uint32Array(count + 1)
for (const node of edges) start[node + 1] = (start[node + 1] ?? 0) + 1
for (let node = 0; node < count; node += 1)
    start[node + 1] = (start[node + 1] ?? 0) + (start[node] ?? 0)
const neighbors = new Uint32Array(edges.length)
{
    const next = start.slice(0, count)
    for (let edge = 0; edge < edgeCount; edge += 1) {
        const a = edges[edge * 2] ?? 0
        const b = edges[edge * 2 + 1] ?? 0
        neighbors[next[a] ?? 0] = b
        next[a] = (next[a] ?? 0) + 1
        neighbors[next[b] ?? 0] = a
        next[b] = (next[b] ?? 0) + 1
    }
}
// The nodes from the fewest links to the most: the hubs draw last, on top.
const byDegree = Uint32Array.from({ length: count }, (_, node) => node).sort(
    (one, two) => (degree[one] ?? 0) - (degree[two] ?? 0) || one - two
)
const hubsFirst = [...byDegree].reverse()
// The alpha bucket of each edge: an edge to a hub of thousands of links says little, it fades.
const ALPHAS = [0.03, 0.06, 0.11, 0.18, 0.3]
const edgeBucket = new Uint8Array(edgeCount)
for (let edge = 0; edge < edgeCount; edge += 1) {
    const most = Math.max(degree[edges[edge * 2] ?? 0] ?? 1, degree[edges[edge * 2 + 1] ?? 0] ?? 1)
    const alpha = 0.3 / Math.sqrt(Math.max(most, 4) / 4)
    let bucket = 0
    while (bucket + 1 < ALPHAS.length && (ALPHAS[bucket + 1] ?? 1) <= alpha) bucket += 1
    edgeBucket[edge] = bucket
}

/** The radius of R122 on the screen. */
const r122 = (node: number, scale: number): number => {
    const zoom = Math.min(Math.max(Math.sqrt(scale), 0.6), 3)
    return Math.min(Math.max(2 + Math.sqrt(degree[node] ?? 0) * 1.1, 2.5), 12) * zoom
}
/** The radius of a node in layout units (the collision radius of the variants). */
const worldRadius = (node: number): number =>
    Math.min(Math.max(2 + Math.sqrt(degree[node] ?? 0) * 1.1, 2.5), 12)

const layouts = new Map<Variant, Layout>()

async function layoutOf(variant: Variant): Promise<Layout> {
    const known = layouts.get(variant)
    if (known !== undefined) return known
    const x = new Float32Array(count)
    const y = new Float32Array(count)
    let file: VariantFile | undefined
    if (variant === 'Now') {
        for (let node = 0; node < count; node += 1) {
            x[node] = data.nodes[node * NODE_FIELDS] ?? 0
            y[node] = data.nodes[node * NODE_FIELDS + 1] ?? 0
        }
    } else {
        file = (await (await fetch(`/data/layout-${variant}.json`)).json()) as VariantFile
        for (let node = 0; node < count; node += 1) {
            x[node] = file.places[node * 2] ?? 0
            y[node] = file.places[node * 2 + 1] ?? 0
        }
    }
    const groups: Group[] = []
    let group: Int32Array | undefined
    const bundles: [number, number, number][] = []
    if (file?.groups !== undefined && file.labels !== undefined) {
        group = Int32Array.from(file.groups)
        const sumX = new Float64Array(file.labels.length)
        const sumY = new Float64Array(file.labels.length)
        const size = new Uint32Array(file.labels.length)
        for (let node = 0; node < count; node += 1) {
            const g = group[node] ?? 0
            sumX[g] = (sumX[g] ?? 0) + (x[node] ?? 0)
            sumY[g] = (sumY[g] ?? 0) + (y[node] ?? 0)
            size[g] = (size[g] ?? 0) + 1
        }
        file.labels.forEach((label, g) => {
            const n = size[g] ?? 1
            groups.push({ label, size: n, x: (sumX[g] ?? 0) / n, y: (sumY[g] ?? 0) / n, radius: 0 })
        })
        for (let node = 0; node < count; node += 1) {
            const each = groups[group[node] ?? 0]
            if (each === undefined) continue
            each.radius = Math.max(
                each.radius,
                Math.hypot((x[node] ?? 0) - each.x, (y[node] ?? 0) - each.y) + worldRadius(node)
            )
        }
        const weights = new Map<number, number>()
        const width = groups.length
        for (let edge = 0; edge < edgeCount; edge += 1) {
            const a = group[edges[edge * 2] ?? 0] ?? 0
            const b = group[edges[edge * 2 + 1] ?? 0] ?? 0
            if (a === b) continue
            const key = Math.min(a, b) * width + Math.max(a, b)
            weights.set(key, (weights.get(key) ?? 0) + 1)
        }
        for (const [key, weight] of weights)
            bundles.push([Math.floor(key / width), key % width, weight])
        bundles.sort((one, two) => two[2] - one[2])
    }
    const layout: Layout = {
        variant,
        x,
        y,
        group,
        groups,
        bundles,
        tall: file?.tall,
        turned: false
    }
    layouts.set(variant, layout)
    return layout
}

// The view.
let layout = await layoutOf(
    (['Now', 'A', 'B', 'C'] as const).find((each) => each === params.get('v')) ?? 'Now'
)
let scale = 1
let panX = 0
let panY = 0
let width = 0
let height = 0
let hovered: number | undefined
let selected: number | undefined
let frame = 0

function bounds(): { left: number; right: number; top: number; bottom: number } {
    let left = Infinity
    let right = -Infinity
    let top = Infinity
    let bottom = -Infinity
    for (let node = 0; node < count; node += 1) {
        left = Math.min(left, layout.x[node] ?? 0)
        right = Math.max(right, layout.x[node] ?? 0)
        top = Math.min(top, layout.y[node] ?? 0)
        bottom = Math.max(bottom, layout.y[node] ?? 0)
    }
    return { left, right, top, bottom }
}

/** The part of the canvas that the first view fills: on a wide screen, beside the legend and the zoom buttons. */
function frameOf(): { left: number; right: number; top: number; bottom: number } {
    if (width <= 720) return { left: 12, right: width - 12, top: 12, bottom: height - 12 }
    const legendWidth = document.getElementById('legend')?.offsetWidth ?? 0
    return { left: legendWidth + 28, right: width - 76, top: 24, bottom: height - 24 }
}

function fitScale(): number {
    const box = bounds()
    const frame = frameOf()
    return Math.min(
        (frame.right - frame.left) / Math.max(box.right - box.left, 1),
        (frame.bottom - frame.top) / Math.max(box.bottom - box.top, 1)
    )
}

function fit(): void {
    const box = bounds()
    const frame = frameOf()
    scale = fitScale()
    panX = (frame.left + frame.right) / 2 - ((box.left + box.right) / 2) * scale
    panY = (frame.top + frame.bottom) / 2 - ((box.top + box.bottom) / 2) * scale
    redraw()
}

function zoomBy(factor: number, x = width / 2, y = height / 2): void {
    const fitted = fitScale()
    const next = Math.min(Math.max(scale * factor, fitted / 2), fitted * 400)
    panX = x - ((x - panX) * next) / scale
    panY = y - ((y - panY) * next) / scale
    scale = next
    redraw()
}

function centerOn(node: number, zoom: number): void {
    scale = Math.max(scale, fitScale() * zoom)
    panX = width / 2 - (layout.x[node] ?? 0) * scale
    panY = height / 2 - (layout.y[node] ?? 0) * scale
    redraw()
}

function measure(): void {
    const box = canvas.getBoundingClientRect()
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    width = box.width
    height = box.height
    canvas.width = Math.max(1, Math.round(width * ratio))
    canvas.height = Math.max(1, Math.round(height * ratio))
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
}

function redraw(): void {
    if (frame !== 0) return
    frame = requestAnimationFrame(() => {
        frame = 0
        draw()
    })
}

/** The radius of a node on the screen. */
function radiusOf(node: number): number {
    if (layout.variant === 'Now') return r122(node, scale)
    // Never larger than its disc of the layout, so a hub never covers its neighbors; a floor keeps it a dot.
    const floor = Math.min(0.9 + Math.sqrt(degree[node] ?? 0) * 0.06, 3.2)
    return Math.min(r122(node, scale), Math.max(worldRadius(node) * scale, floor))
}

function nodeAt(px: number, py: number): number | undefined {
    let best: number | undefined
    let bestDistance = Infinity
    const slop = hoverable ? 6 : 14
    for (let node = 0; node < count; node += 1) {
        const dx = (layout.x[node] ?? 0) * scale + panX - px
        const dy = (layout.y[node] ?? 0) * scale + panY - py
        const distance = dx * dx + dy * dy
        const reach = slop + radiusOf(node)
        if (distance < reach * reach && distance < bestDistance) {
            best = node
            bestDistance = distance
        }
    }
    return best
}

interface Box {
    left: number
    right: number
    top: number
    bottom: number
}
const overlaps = (box: Box, boxes: readonly Box[]): boolean =>
    boxes.some(
        (other) =>
            box.left < other.right &&
            box.right > other.left &&
            box.top < other.bottom &&
            box.bottom > other.top
    )

function truncate(text: string, size: number): string {
    return text.length > size ? `${text.slice(0, size - 1)}…` : text
}

function draw(): void {
    const colors = THEMES[theme]
    const { x, y } = layout
    const sx = (node: number): number => (x[node] ?? 0) * scale + panX
    const sy = (node: number): number => (y[node] ?? 0) * scale + panY
    context.clearRect(0, 0, width, height)
    const now = layout.variant === 'Now'
    const fitted = fitScale()
    const zoom = scale / fitted
    const focus = hovered ?? selected
    const near = new Uint8Array(count)
    if (focus !== undefined) {
        near[focus] = 1
        for (let slot = start[focus] ?? 0; slot < (start[focus + 1] ?? 0); slot += 1)
            near[neighbors[slot] ?? 0] = 1
    }
    const inView = (node: number, pad: number): boolean => {
        const px = sx(node)
        const py = sy(node)
        return px > -pad && py > -pad && px < width + pad && py < height + pad
    }
    // The discs of the groups.
    if (!now) {
        for (const group of layout.groups) {
            const r = group.radius * scale + 6
            if (r < 4) continue
            context.beginPath()
            context.arc(group.x * scale + panX, group.y * scale + panY, r, 0, Math.PI * 2)
            context.fillStyle = colors.disc
            context.fill()
            context.lineWidth = 1
            context.strokeStyle = colors.discEdge
            context.stroke()
        }
    }
    // The edges.
    context.lineCap = 'round'
    if (now) {
        context.beginPath()
        for (let edge = 0; edge < edgeCount; edge += 1) {
            const a = edges[edge * 2] ?? 0
            const b = edges[edge * 2 + 1] ?? 0
            context.moveTo(sx(a), sy(a))
            context.lineTo(sx(b), sy(b))
        }
        context.strokeStyle = colors.edge
        context.globalAlpha = focus === undefined ? 0.45 : 0.12
        context.lineWidth = 1
        context.stroke()
    } else {
        const far = zoom < 2.2
        const dim = focus === undefined ? 1 : 0.4
        if (far && layout.bundles.length > 0) {
            // Far: one bundle per pair of linked groups, its width by the number of links.
            const most = layout.bundles[0]?.[2] ?? 1
            for (const [a, b, weight] of layout.bundles.slice(0, 40)) {
                const one = layout.groups[a]
                const two = layout.groups[b]
                if (one === undefined || two === undefined) continue
                context.beginPath()
                context.moveTo(one.x * scale + panX, one.y * scale + panY)
                context.lineTo(two.x * scale + panX, two.y * scale + panY)
                context.lineWidth = 0.5 + (3.5 * Math.log(1 + weight)) / Math.log(1 + most)
                context.strokeStyle = colors.edge
                context.globalAlpha = 0.11 * dim
                context.stroke()
            }
        }
        if (!far || layout.bundles.length === 0) {
            // Near: the edges with an end in view and the other end not far away (a long edge
            // crosses the picture and says less than the bundles), faint by the degree of their hub.
            const paths = ALPHAS.map(() => new Path2D())
            const pad = 40
            const reach = Math.max(width, height) * 0.6
            for (let edge = 0; edge < edgeCount; edge += 1) {
                const a = edges[edge * 2] ?? 0
                const b = edges[edge * 2 + 1] ?? 0
                if (far && Math.max(degree[a] ?? 0, degree[b] ?? 0) > 150) continue
                if (!inView(a, pad) && !inView(b, pad)) continue
                if (!inView(a, reach) || !inView(b, reach)) continue
                const path = paths[edgeBucket[edge] ?? 0]
                path?.moveTo(sx(a), sy(a))
                path?.lineTo(sx(b), sy(b))
            }
            context.lineWidth = zoom > 8 ? 1 : 0.8
            context.strokeStyle = colors.edge
            paths.forEach((path, bucket) => {
                context.globalAlpha =
                    (ALPHAS[bucket] ?? 0.1) * (focus === undefined ? (far ? 0.8 : 1) : 0.4)
                context.stroke(path)
            })
        }
    }
    // The nodes: one path per family, from the fewest links to the most.
    const nodePaths = colors.families.map(() => new Path2D())
    const hubs: number[] = []
    for (const node of byDegree) {
        if (focus !== undefined && near[node] === 1) continue
        const r = radiusOf(node)
        if (!inView(node, r)) continue
        if (!now && r >= 3.5) {
            hubs.push(node)
            continue
        }
        const path = nodePaths[family[node] ?? 0]
        path?.moveTo(sx(node) + r, sy(node))
        path?.arc(sx(node), sy(node), r, 0, Math.PI * 2)
    }
    context.globalAlpha = focus === undefined ? 1 : 0.2
    nodePaths.forEach((path, index) => {
        context.fillStyle = colors.families[index] ?? colors.edge
        context.fill(path)
    })
    // The larger nodes one by one, with a ring of the background that keeps them apart.
    for (const node of hubs) {
        const r = radiusOf(node)
        context.beginPath()
        context.arc(sx(node), sy(node), r + (r >= 5 ? 1 : 0), 0, Math.PI * 2)
        context.fillStyle = colors.bg
        if (r >= 5) context.fill()
        context.beginPath()
        context.arc(sx(node), sy(node), r, 0, Math.PI * 2)
        context.fillStyle = colors.families[family[node] ?? 0] ?? colors.edge
        context.fill()
    }
    context.globalAlpha = 1
    const lit: number[] = []
    if (focus !== undefined) {
        context.beginPath()
        for (let slot = start[focus] ?? 0; slot < (start[focus + 1] ?? 0); slot += 1) {
            const other = neighbors[slot] ?? 0
            context.moveTo(sx(focus), sy(focus))
            context.lineTo(sx(other), sy(other))
            lit.push(other)
        }
        context.strokeStyle = colors.selected
        context.lineWidth = 1.25
        // Many edges at full color make a solid beam: the more there are, the fainter each one.
        context.globalAlpha = Math.min(0.8, Math.max(0.18, 6 / Math.sqrt(lit.length)))
        context.stroke()
        context.globalAlpha = 1
        for (const node of [...lit, focus]) {
            const r = Math.max(radiusOf(node), 2)
            context.beginPath()
            context.arc(sx(node), sy(node), r, 0, Math.PI * 2)
            context.fillStyle = colors.families[family[node] ?? 0] ?? colors.edge
            context.fill()
            if (!now) {
                context.lineWidth = 1
                context.strokeStyle = colors.bg
                context.stroke()
            }
        }
        context.beginPath()
        context.arc(sx(focus), sy(focus), radiusOf(focus) + 3, 0, Math.PI * 2)
        context.lineWidth = 3
        context.strokeStyle = focus === selected ? colors.selected : colors.text
        context.stroke()
    }
    drawLabels(focus, lit, zoom)
    document.body.dataset['ready'] = layout.variant
}

function drawLabels(focus: number | undefined, lit: readonly number[], zoom: number): void {
    const colors = THEMES[theme]
    const boxes: Box[] = []
    const sx = (node: number): number => (layout.x[node] ?? 0) * scale + panX
    const sy = (node: number): number => (layout.y[node] ?? 0) * scale + panY
    context.textBaseline = 'middle'
    context.lineJoin = 'round'
    const nodeLabel = (node: number, strong: boolean): void => {
        const px = sx(node)
        const py = sy(node)
        if (px < 0 || py < 0 || px > width || py > height) return
        context.font = `${String(strong ? 700 : 600)} ${String(strong ? 13 : 12)}px "Noto Sans", system-ui, sans-serif`
        const gap = radiusOf(node) + 4
        // The side with more room; a title that does not fit is cut, never cut by the edge of the screen.
        const room = Math.max(width - 4 - (px + gap), px - gap - 4)
        let text = truncate(data.titles[node] ?? '', 36)
        while (text.length > 6 && context.measureText(text).width > room)
            text = truncate(text, text.length - 2)
        const textWidth = context.measureText(text).width
        if (textWidth > room) return
        const right = px + gap + textWidth <= width - 4
        const left = right ? px + gap : px - gap - textWidth
        const box = { left: left - 3, right: left + textWidth + 3, top: py - 9, bottom: py + 9 }
        if (!strong && overlaps(box, boxes)) return
        boxes.push(box)
        context.lineWidth = 4
        context.strokeStyle = colors.bg
        context.strokeText(text, left, py)
        context.fillStyle = colors.text
        context.fillText(text, left, py)
    }
    if (focus !== undefined) {
        // A lit neighborhood: only its labels, the node first, then its neighbors with most links.
        nodeLabel(focus, true)
        const sorted = [...lit].sort((one, two) => (degree[two] ?? 0) - (degree[one] ?? 0))
        let shown = 0
        for (const node of sorted) {
            if (shown > 60) break
            nodeLabel(node, false)
            shown += 1
        }
        return
    }
    if (selected !== undefined) nodeLabel(selected, true)
    const now = layout.variant === 'Now'
    // The labels of the groups, at far zoom: a pill in the middle of the disc, above it when near.
    if (!now && layout.groups.length > 0 && zoom < 7) {
        const order = [...layout.groups].sort((one, two) => two.size - one.size)
        for (const group of order) {
            const r = group.radius * scale
            if (r < 18) continue
            const size = Math.round(
                Math.min(width < 500 ? 14 : 16, (width < 500 ? 11 : 12) + Math.log10(group.size))
            )
            context.font = `700 ${String(size)}px "Noto Sans", system-ui, sans-serif`
            const text = truncate(group.label, 28)
            const textWidth = context.measureText(text).width
            const cx = group.x * scale + panX
            let cy = group.y * scale + panY
            // A disc larger than the screen: its label at its top edge, kept in view.
            if (r > Math.min(width, height) * 0.6) cy = Math.max(cy - r + size + 12, size + 8)
            // A label stays inside the screen.
            const left = Math.min(Math.max(cx - textWidth / 2 - 8, 4), width - textWidth - 20)
            const box = {
                left,
                right: left + textWidth + 16,
                top: cy - size / 2 - 5,
                bottom: cy + size / 2 + 5
            }
            if (box.right < 0 || box.left > width || box.bottom < 0 || box.top > height) continue
            if (overlaps(box, boxes)) continue
            boxes.push(box)
            context.beginPath()
            context.roundRect(box.left, box.top, box.right - box.left, box.bottom - box.top, 8)
            context.globalAlpha = 0.88
            context.fillStyle = colors.surface
            context.fill()
            context.globalAlpha = 1
            context.lineWidth = 1
            context.strokeStyle = colors.discEdge
            context.stroke()
            context.fillStyle = colors.text
            context.fillText(text, box.left + 8, cy + 0.5)
        }
    }
    // The labels of the hubs as the reader zooms in: the most linked first, never one over another.
    // With no group, the largest hubs name the parts of the picture from the first view.
    const threshold = now ? 3 : layout.groups.length === 0 ? 0 : 1.6
    if (zoom < threshold) return
    let shown = 0
    for (const node of hubsFirst) {
        if (shown >= 140) break
        const r = radiusOf(node)
        if (zoom < 1.6 && (degree[node] ?? 0) < 500) break
        if (!now && r < 3 && zoom < 12) continue
        const px = sx(node)
        const py = sy(node)
        if (px < 0 || py < 0 || px > width || py > height) continue
        nodeLabel(node, false)
        shown += 1
    }
}

// The interface.
const about = element('about')
const card = element('card')
const loading = element('loading')
const switcher = [...document.querySelectorAll<HTMLButtonElement>('.switcher button')]

function renderLegend(): void {
    const totals = new Uint32Array(data.families.length)
    for (let node = 0; node < count; node += 1)
        totals[family[node] ?? 0] = (totals[family[node] ?? 0] ?? 0) + 1
    element('families').innerHTML = data.families
        .map(
            (name, index) =>
                `<li><span class="dot" style="background:${THEMES[theme].families[index] ?? ''}"></span>${FAMILY_NAMES[name] ?? name}<span class="n">${(totals[index] ?? 0).toLocaleString('en')}</span></li>`
        )
        .join('')
    element('count').textContent =
        `${count.toLocaleString('en')} notes · ${edgeCount.toLocaleString('en')} links`
}

function escape(text: string): string {
    return text.replace(/[&<>"]/g, (character) => `&#${String(character.charCodeAt(0))};`)
}

function showCard(node: number | undefined): void {
    if (node === undefined) {
        card.hidden = true
        return
    }
    const type = data.nodes[node * NODE_FIELDS + 2] ?? -1
    const label = type < 0 ? 'Note' : (data.types[type]?.[0] ?? 'Note')
    const group = layout.group?.[node]
    const groupLabel = group === undefined ? '' : (layout.groups[group]?.label ?? '')
    card.innerHTML =
        `<button type="button" class="close" aria-label="Close">✕</button>` +
        `<span class="badge" style="background:${BADGES[family[node] ?? 0] ?? ''}">${escape(label)}</span>` +
        `<h2>${escape(data.titles[node] ?? '')}</h2>` +
        `<div class="meta">${String(degree[node] ?? 0)} links${groupLabel === '' ? '' : ` · in “${escape(groupLabel)}”`}</div>` +
        `<a href="https://notes.dsebastien.net${paths[node] ?? ''}" target="_blank" rel="noopener">Open the note</a>`
    card.hidden = false
    card.querySelector('.close')?.addEventListener('click', () => {
        select(undefined)
    })
}

function select(node: number | undefined, center = false): void {
    selected = node
    showCard(node)
    if (node !== undefined && center) centerOn(node, 8)
    redraw()
}

/**
 * Turns a variant by a quarter turn when the screen and the picture have not
 * the same shape (a wide picture on a phone held upright): the browser only
 * draws the places, so the turn costs nothing and the picture fills the
 * screen. The layout of today stays as it is.
 */
function orient(): boolean {
    if (layout.variant === 'Now' || width === 0) return false
    const tallMoves = layout.tall
    if (tallMoves !== undefined && layout.group !== undefined) {
        // A variant of discs moves its discs to their tall arrangement instead (made at build time).
        const want = height > width * 1.1
        if (want === layout.turned) return false
        const sign = want ? 1 : -1
        for (let node = 0; node < count; node += 1) {
            const g = layout.group[node] ?? 0
            layout.x[node] = (layout.x[node] ?? 0) + sign * (tallMoves[g * 2] ?? 0)
            layout.y[node] = (layout.y[node] ?? 0) + sign * (tallMoves[g * 2 + 1] ?? 0)
        }
        layout.groups.forEach((group, g) => {
            group.x += sign * (tallMoves[g * 2] ?? 0)
            group.y += sign * (tallMoves[g * 2 + 1] ?? 0)
        })
        layout.turned = want
        return true
    }
    const box = bounds()
    const wide = box.right - box.left
    const tall = box.bottom - box.top
    const ratio = Math.max(wide, tall) / Math.max(Math.min(wide, tall), 1)
    const pictureWide = layout.turned ? tall > wide : wide > tall
    const want = ratio > 1.12 && height > width === pictureWide
    if (want === layout.turned) return false
    const turn = (px: number, py: number): [number, number] => (want ? [py, -px] : [-py, px])
    for (let node = 0; node < count; node += 1) {
        const [nx, ny] = turn(layout.x[node] ?? 0, layout.y[node] ?? 0)
        layout.x[node] = nx
        layout.y[node] = ny
    }
    for (const group of layout.groups) {
        const [gx, gy] = turn(group.x, group.y)
        group.x = gx
        group.y = gy
    }
    layout.turned = want
    return true
}

async function show(variant: Variant): Promise<void> {
    loading.hidden = false
    layout = await layoutOf(variant)
    loading.hidden = true
    for (const button of switcher)
        button.setAttribute('aria-pressed', String(button.dataset['variant'] === variant))
    about.textContent = ABOUT[variant]
    hovered = undefined
    orient()
    fit()
    if (selected !== undefined) {
        showCard(selected)
        centerOn(selected, 6)
    }
    const url = new URL(location.href)
    url.searchParams.set('v', variant)
    history.replaceState(null, '', url)
}

for (const button of switcher) {
    button.addEventListener('click', () => {
        void show((button.dataset['variant'] ?? 'Now') as Variant)
    })
}
element('theme').addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset['theme'] = theme
    element('theme').setAttribute('aria-label', theme === 'dark' ? 'Light mode' : 'Dark mode')
    renderLegend()
    redraw()
})
element('zoom-in').addEventListener('click', () => {
    zoomBy(1.5)
})
element('zoom-out').addEventListener('click', () => {
    zoomBy(1 / 1.5)
})
for (const id of ['fit', 'fit-bar']) {
    element(id).addEventListener('click', () => {
        select(undefined)
        fit()
    })
}
const legend = element('legend')
const legendToggle = element('legend-toggle')
legendToggle.addEventListener('click', () => {
    const open = !legend.classList.contains('open')
    legend.classList.toggle('open', open)
    legendToggle.setAttribute('aria-expanded', String(open))
})

// The search: each word starts a word of the title.
const search = element('search') as HTMLInputElement
const answers = element('answers')
const lowered = data.titles.map((title) => ` ${title.toLowerCase()}`)
search.addEventListener('input', () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) {
        answers.hidden = true
        return
    }
    const found: number[] = []
    for (const node of hubsFirst) {
        const title = lowered[node] ?? ''
        if (words.every((word) => title.includes(` ${word}`))) found.push(node)
        if (found.length >= 8) break
    }
    answers.innerHTML = found
        .map(
            (node) =>
                `<li><button type="button" data-node="${String(node)}"><span class="dot" style="background:${THEMES[theme].families[family[node] ?? 0] ?? ''}"></span>${escape(truncate(data.titles[node] ?? '', 48))}</button></li>`
        )
        .join('')
    answers.hidden = found.length === 0
})
answers.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-node]')
    if (button === null) return
    answers.hidden = true
    search.value = ''
    select(Number(button.dataset['node']), true)
})

// The pointer: drag and one finger pan, wheel and pinch zoom, a tap selects.
const pointers = new Map<number, { x: number; y: number }>()
let press: { x: number; y: number; moved: boolean } | undefined
let pinch: { distance: number; x: number; y: number } | undefined
const pointOf = (event: PointerEvent | WheelEvent): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
}
const pinchOf = (): { distance: number; x: number; y: number } | undefined => {
    const [one, two] = [...pointers.values()]
    if (one === undefined || two === undefined) return undefined
    return {
        distance: Math.max(Math.hypot(one.x - two.x, one.y - two.y), 1),
        x: (one.x + two.x) / 2,
        y: (one.y + two.y) / 2
    }
}
canvas.addEventListener('pointerdown', (event) => {
    const point = pointOf(event)
    pointers.set(event.pointerId, point)
    canvas.setPointerCapture(event.pointerId)
    if (pointers.size === 1) press = { ...point, moved: false }
    else if (pointers.size === 2) {
        press = undefined
        pinch = pinchOf()
    }
})
canvas.addEventListener('pointermove', (event) => {
    const point = pointOf(event)
    const before = pointers.get(event.pointerId)
    if (before === undefined) {
        if (hoverable && event.pointerType !== 'touch') {
            const node = nodeAt(point.x, point.y)
            if (node !== hovered) {
                hovered = node
                canvas.style.cursor = node === undefined ? '' : 'pointer'
                redraw()
            }
        }
        return
    }
    pointers.set(event.pointerId, point)
    if (pinch !== undefined && pointers.size >= 2) {
        const next = pinchOf()
        if (next !== undefined) {
            panX += next.x - pinch.x
            panY += next.y - pinch.y
            zoomBy(next.distance / pinch.distance, next.x, next.y)
            pinch = next
        }
        return
    }
    if (press === undefined) return
    if (!press.moved && Math.hypot(point.x - press.x, point.y - press.y) < 8) return
    press.moved = true
    hovered = undefined
    panX += point.x - before.x
    panY += point.y - before.y
    redraw()
})
const end = (event: PointerEvent, cancelled: boolean): void => {
    if (!pointers.has(event.pointerId)) return
    pointers.delete(event.pointerId)
    const pressed = press
    if (pointers.size < 2) pinch = undefined
    if (pointers.size === 0) press = undefined
    if (cancelled || pressed === undefined || pressed.moved) return
    const point = pointOf(event)
    select(nodeAt(point.x, point.y))
}
canvas.addEventListener('pointerup', (event) => {
    end(event, false)
})
canvas.addEventListener('pointercancel', (event) => {
    end(event, true)
})
if (hoverable) {
    canvas.addEventListener('pointerleave', () => {
        if (hovered === undefined) return
        hovered = undefined
        redraw()
    })
}
canvas.addEventListener(
    'wheel',
    (event) => {
        event.preventDefault()
        const point = pointOf(event)
        zoomBy(Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.002)), point.x, point.y)
    },
    { passive: false }
)
canvas.addEventListener('keydown', (event) => {
    const actions: Record<string, () => void> = {
        'ArrowLeft': () => (panX += 60),
        'ArrowRight': () => (panX -= 60),
        'ArrowUp': () => (panY += 60),
        'ArrowDown': () => (panY -= 60),
        '+': () => {
            zoomBy(1.25)
        },
        '-': () => {
            zoomBy(0.8)
        },
        '0': () => {
            fit()
        },
        'Escape': () => {
            select(undefined)
        }
    }
    const action = actions[event.key]
    if (action === undefined) return
    event.preventDefault()
    action()
    redraw()
})
new ResizeObserver(() => {
    const first = width === 0
    measure()
    if (orient() || first) fit()
    redraw()
}).observe(canvas)

measure()
renderLegend()
await show(layout.variant)
if (params.get('legend') === 'open') {
    legend.classList.add('open')
    legendToggle.setAttribute('aria-expanded', 'true')
}
const center = params.get('center')
if (center !== null) centerOn(Number(center), Number(params.get('zoom') ?? 6))
const chosen = params.get('select')
if (chosen !== null) select(Number(chosen))
requestAnimationFrame(() => {
    requestAnimationFrame(() => {
        document.body.dataset['settled'] = 'true'
    })
})
