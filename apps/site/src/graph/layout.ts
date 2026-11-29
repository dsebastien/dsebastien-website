// The layout of the global graph, computed at build time (issue 52, GRAPH-01,
// R115): a force layout in the way of d3-force (a many-body force with a
// Barnes-Hut quadtree, a link force, a weak pull to the center), run for a
// fixed number of steps. The browser runs no physics: it draws the places.
//
// The layout is deterministic: the start places come from a seeded generator
// (no random source of the system), the nodes and edges are read in their
// order, and the result is rounded to whole numbers and centered. So two
// builds of the same content give the same bytes. Its steps use only the four
// operations and `Math.sqrt`, which IEEE 754 rounds the same way everywhere;
// the one `Math.pow` (the decay of the heat) runs once per layout, so one
// runtime always gives the same number.

/** The options of a layout. */
export interface LayoutOptions {
    /** The seed of the start places. */
    readonly seed?: number
    /** The number of steps. */
    readonly ticks?: number
}

/** The seed of the site. */
export const LAYOUT_SEED = 52

/** The steps of a layout: enough for 20,000 nodes to settle. */
export const LAYOUT_TICKS = 300

/** The strength of the many-body force: negative, the nodes push each other away. */
const CHARGE = -30
/** The Barnes-Hut criterion: a cell this far, by its size, acts as one body. */
const THETA2 = 0.81
/** The length of an edge at rest. */
const LINK_DISTANCE = 30
/** The pull of each node to the center, so that nodes with no edge stay near. */
const GRAVITY = 0.03
/** The part of the speed that a node loses at each step. */
const VELOCITY_DECAY = 0.4

/** A generator of numbers in [0, 1) from a seed (mulberry32): 32-bit integer steps only. */
function seeded(seed: number): () => number {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

/** A quadtree over the places of the nodes, in flat lists (one cell per index). */
class Quadtree {
    // Per cell: the center of mass, the mass, the side, the first child (four in a row) or -1, the node of a leaf or -1.
    x = new Float64Array(0)
    y = new Float64Array(0)
    mass = new Float64Array(0)
    side = new Float64Array(0)
    left = new Float64Array(0)
    top = new Float64Array(0)
    child = new Int32Array(0)
    node = new Int32Array(0)
    cells = 0

    #grow(need: number): void {
        if (need <= this.x.length) return
        const size = Math.max(need, this.x.length * 2, 64)
        const copy = <T extends Float64Array | Int32Array>(from: T, made: T): T => {
            made.set(from)
            return made
        }
        this.x = copy(this.x, new Float64Array(size))
        this.y = copy(this.y, new Float64Array(size))
        this.mass = copy(this.mass, new Float64Array(size))
        this.side = copy(this.side, new Float64Array(size))
        this.left = copy(this.left, new Float64Array(size))
        this.top = copy(this.top, new Float64Array(size))
        this.child = copy(this.child, new Int32Array(size))
        this.node = copy(this.node, new Int32Array(size))
    }

    #cell(left: number, top: number, side: number): number {
        this.#grow(this.cells + 1)
        const cell = this.cells
        this.cells += 1
        this.x[cell] = 0
        this.y[cell] = 0
        this.mass[cell] = 0
        this.left[cell] = left
        this.top[cell] = top
        this.side[cell] = side
        this.child[cell] = -1
        this.node[cell] = -1
        return cell
    }

    build(px: Float64Array, py: Float64Array, count: number): void {
        this.cells = 0
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        for (let index = 0; index < count; index += 1) {
            const x = px[index] ?? 0
            const y = py[index] ?? 0
            if (x < minX) minX = x
            if (y < minY) minY = y
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
        }
        const side = Math.max(maxX - minX, maxY - minY, 1) * 1.0001
        this.#cell(minX, minY, side)
        for (let index = 0; index < count; index += 1) {
            this.#insert(index, px[index] ?? 0, py[index] ?? 0)
        }
        this.#sum(0)
    }

    #insert(node: number, x: number, y: number): void {
        let cell = 0
        for (let depth = 0; ; depth += 1) {
            const first = this.child[cell] ?? -1
            if (first >= 0) {
                cell = first + this.#quarter(cell, x, y)
                continue
            }
            const held = this.node[cell] ?? -1
            if (held < 0 && (this.mass[cell] ?? 0) === 0) {
                // An empty leaf takes the node.
                this.node[cell] = node
                this.x[cell] = x
                this.y[cell] = y
                this.mass[cell] = 1
                return
            }
            if (depth > 40) {
                // Two nodes at one place: the leaf holds both as one body.
                this.mass[cell] = (this.mass[cell] ?? 0) + 1
                this.node[cell] = -2
                return
            }
            // A leaf with one node splits into four, and both go on down.
            const half = (this.side[cell] ?? 0) / 2
            const left = this.left[cell] ?? 0
            const top = this.top[cell] ?? 0
            const children = this.#cell(left, top, half)
            this.#cell(left + half, top, half)
            this.#cell(left, top + half, half)
            this.#cell(left + half, top + half, half)
            this.child[cell] = children
            const heldX = this.x[cell] ?? 0
            const heldY = this.y[cell] ?? 0
            const heldMass = this.mass[cell] ?? 1
            this.node[cell] = -1
            this.mass[cell] = 0
            const into = children + this.#quarter(cell, heldX, heldY)
            this.node[into] = held
            this.x[into] = heldX
            this.y[into] = heldY
            this.mass[into] = heldMass
            cell = children + this.#quarter(cell, x, y)
        }
    }

    #quarter(cell: number, x: number, y: number): number {
        const half = (this.side[cell] ?? 0) / 2
        const right = x >= (this.left[cell] ?? 0) + half ? 1 : 0
        const below = y >= (this.top[cell] ?? 0) + half ? 2 : 0
        return right + below
    }

    /** The mass and the center of mass of each inner cell, from its children. */
    #sum(root: number): void {
        // Children always come after their parent: a walk from the last cell back sums them.
        for (let cell = this.cells - 1; cell >= root; cell -= 1) {
            const first = this.child[cell] ?? -1
            if (first < 0) continue
            let mass = 0
            let x = 0
            let y = 0
            for (let each = first; each < first + 4; each += 1) {
                const weight = this.mass[each] ?? 0
                mass += weight
                x += (this.x[each] ?? 0) * weight
                y += (this.y[each] ?? 0) * weight
            }
            this.mass[cell] = mass
            this.x[cell] = mass === 0 ? 0 : x / mass
            this.y[cell] = mass === 0 ? 0 : y / mass
        }
    }
}

/**
 * The places of the nodes of a graph: x and y of each node, whole numbers,
 * with the center of the nodes at 0.
 *
 * @param count the number of nodes
 * @param pairs the edges, as pairs of node indexes, in a fixed order
 */
export function layoutOf(
    count: number,
    pairs: readonly (readonly [number, number])[],
    options: LayoutOptions = {}
): Int32Array {
    const out = new Int32Array(count * 2)
    if (count <= 1) return out
    const random = seeded(options.seed ?? LAYOUT_SEED)
    const ticks = options.ticks ?? LAYOUT_TICKS
    const px = new Float64Array(count)
    const py = new Float64Array(count)
    const vx = new Float64Array(count)
    const vy = new Float64Array(count)
    // The start places: a square whose area grows with the number of nodes.
    const start = 10 * Math.sqrt(count)
    for (let node = 0; node < count; node += 1) {
        px[node] = (random() - 0.5) * 2 * start
        py[node] = (random() - 0.5) * 2 * start
    }
    // The link force of d3: each edge pulls less on a node with many edges.
    const degree = new Float64Array(count)
    for (const [a, b] of pairs) {
        degree[a] = (degree[a] ?? 0) + 1
        degree[b] = (degree[b] ?? 0) + 1
    }
    const edgeA = new Int32Array(pairs.length)
    const edgeB = new Int32Array(pairs.length)
    const bias = new Float64Array(pairs.length)
    const strength = new Float64Array(pairs.length)
    pairs.forEach(([a, b], index) => {
        const one = degree[a] ?? 1
        const two = degree[b] ?? 1
        edgeA[index] = a
        edgeB[index] = b
        bias[index] = one / (one + two)
        strength[index] = 1 / Math.min(one, two)
    })
    const tree = new Quadtree()
    // The heat of d3: from 1 down to 0.001 over the steps.
    let alpha = 1
    const decay = 1 - Math.pow(0.001, 1 / ticks)
    const stack = new Int32Array(4 * 64 + 8)
    for (let tick = 0; tick < ticks; tick += 1) {
        alpha += (0 - alpha) * decay
        // The links.
        for (let index = 0; index < edgeA.length; index += 1) {
            const a = edgeA[index] ?? 0
            const b = edgeB[index] ?? 0
            let dx = (px[b] ?? 0) + (vx[b] ?? 0) - (px[a] ?? 0) - (vx[a] ?? 0)
            let dy = (py[b] ?? 0) + (vy[b] ?? 0) - (py[a] ?? 0) - (vy[a] ?? 0)
            if (dx === 0 && dy === 0) {
                dx = (random() - 0.5) * 1e-6
                dy = (random() - 0.5) * 1e-6
            }
            const length = Math.sqrt(dx * dx + dy * dy)
            const pull = ((length - LINK_DISTANCE) / length) * alpha * (strength[index] ?? 0)
            dx *= pull
            dy *= pull
            const share = bias[index] ?? 0.5
            vx[b] = (vx[b] ?? 0) - dx * share
            vy[b] = (vy[b] ?? 0) - dy * share
            vx[a] = (vx[a] ?? 0) + dx * (1 - share)
            vy[a] = (vy[a] ?? 0) + dy * (1 - share)
        }
        // The many-body force, through the quadtree.
        tree.build(px, py, count)
        for (let node = 0; node < count; node += 1) {
            const x = px[node] ?? 0
            const y = py[node] ?? 0
            let fx = 0
            let fy = 0
            let top = 0
            stack[top] = 0
            top += 1
            while (top > 0) {
                top -= 1
                const cell = stack[top] ?? 0
                const mass = tree.mass[cell] ?? 0
                if (mass === 0) continue
                const held = tree.node[cell] ?? -1
                if (held === node) continue
                let dx = (tree.x[cell] ?? 0) - x
                let dy = (tree.y[cell] ?? 0) - y
                let squared = dx * dx + dy * dy
                const side = tree.side[cell] ?? 0
                const first = tree.child[cell] ?? -1
                if (first >= 0 && side * side >= THETA2 * squared) {
                    stack[top] = first
                    stack[top + 1] = first + 1
                    stack[top + 2] = first + 2
                    stack[top + 3] = first + 3
                    top += 4
                    continue
                }
                if (squared === 0) {
                    dx = (random() - 0.5) * 1e-6
                    dy = (random() - 0.5) * 1e-6
                    squared = dx * dx + dy * dy
                }
                // A short distance pushes as hard as a distance of 1 (`distanceMin` of d3).
                if (squared < 1) squared = Math.sqrt(squared)
                const push = (CHARGE * mass * alpha) / squared
                fx += dx * push
                fy += dy * push
            }
            vx[node] = (vx[node] ?? 0) + fx + (0 - x) * GRAVITY * alpha
            vy[node] = (vy[node] ?? 0) + fy + (0 - y) * GRAVITY * alpha
        }
        for (let node = 0; node < count; node += 1) {
            vx[node] = (vx[node] ?? 0) * (1 - VELOCITY_DECAY)
            vy[node] = (vy[node] ?? 0) * (1 - VELOCITY_DECAY)
            px[node] = (px[node] ?? 0) + (vx[node] ?? 0)
            py[node] = (py[node] ?? 0) + (vy[node] ?? 0)
        }
    }
    let sumX = 0
    let sumY = 0
    for (let node = 0; node < count; node += 1) {
        sumX += px[node] ?? 0
        sumY += py[node] ?? 0
    }
    const centerX = sumX / count
    const centerY = sumY / count
    for (let node = 0; node < count; node += 1) {
        out[node * 2] = Math.round((px[node] ?? 0) - centerX)
        out[node * 2 + 1] = Math.round((py[node] ?? 0) - centerY)
    }
    return out
}
