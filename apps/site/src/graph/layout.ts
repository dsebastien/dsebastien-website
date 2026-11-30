// The layout of the global graph, computed at build time (issue 152, R123,
// GRAPH-01): the layout of clusters that the author chose on the prototype
// of issue 152. Each cluster (`clusters.ts`) is laid out on its own, in a
// disc: a ForceAtlas2 force layout (Jacomy et al., 2014) with a Barnes-Hut
// quadtree, a strong pull to the middle and a mass on the square root of the
// degree, then scaled to a fixed density and cleared of every overlap; the
// cluster of the loose notes is a sunflower, the most linked in the middle.
// Then the discs are placed by their links, with a gap between all of them,
// in two arrangements: a wide one and a taller one for a screen held upright.
// The browser runs no physics: it draws the places.
//
// The layout is deterministic: the start places come from a seeded generator
// (no random source of the system), the nodes and edges are read in their
// order, and the result is made of whole numbers. So two builds of the same
// content give the same bytes. Its steps use only the four operations and
// `Math.sqrt`, which IEEE 754 rounds the same way everywhere, and the
// logarithm, the sine and the cosine of `fixed-math.ts`.

import type { Clusters } from './clusters.ts'
import { fixedCos, fixedLog, fixedSin } from './fixed-math.ts'
import { layoutRadius } from './highlight.ts'

/** The options of a layout. */
export interface LayoutOptions {
    /** The seed of the start places. */
    readonly seed?: number
}

/** The disc of a cluster: its middle in each arrangement and its radius, whole numbers. */
export interface Disc {
    readonly x: number
    readonly y: number
    readonly radius: number
    /** The middle of the disc in the tall arrangement (a screen held upright). */
    readonly tallX: number
    readonly tallY: number
}

/** The places of a graph. */
export interface GraphLayout {
    /** x and y of each node in the wide arrangement, whole numbers, the middle of their box at 0. */
    readonly places: Int32Array
    /** The disc of each cluster. In the tall arrangement a node moves with its disc. */
    readonly discs: readonly Disc[]
}

/** The seed of the site. */
export const LAYOUT_SEED = 152

/** The space between two nodes, in layout units. */
const NODE_GAP = 2
/** The space between two discs, in layout units. */
const DISC_GAP = 60
/** The part of a disc that its nodes cover. */
const FILL = 0.3
/** The steps of the force layout of a cluster. */
const STEPS = 300
/** The pull of the tall arrangement: below 1, the discs pull to the middle more across than down. */
const TALL = 0.2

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

/** A quadtree of weighted points, in flat lists (one cell per index), rebuilt at each step. */
class Quadtree {
    // Per cell: the center of mass, the mass, the side, the corner, the first child (four in a row) or -1, the node of a leaf or -1.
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

    build(px: Float64Array, py: Float64Array, weight: Float64Array): void {
        const count = px.length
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
            this.#insert(index, px[index] ?? 0, py[index] ?? 0, weight[index] ?? 1)
        }
        // Children always come after their parent: a walk from the last cell back sums them.
        for (let cell = this.cells - 1; cell >= 0; cell -= 1) {
            const first = this.child[cell] ?? -1
            if (first < 0) continue
            let mass = 0
            let x = 0
            let y = 0
            for (let each = first; each < first + 4; each += 1) {
                const part = this.mass[each] ?? 0
                mass += part
                x += (this.x[each] ?? 0) * part
                y += (this.y[each] ?? 0) * part
            }
            this.mass[cell] = mass
            this.x[cell] = mass === 0 ? 0 : x / mass
            this.y[cell] = mass === 0 ? 0 : y / mass
        }
    }

    #quarter(cell: number, x: number, y: number): number {
        const half = (this.side[cell] ?? 0) / 2
        return (
            (x >= (this.left[cell] ?? 0) + half ? 1 : 0) +
            (y >= (this.top[cell] ?? 0) + half ? 2 : 0)
        )
    }

    #insert(node: number, x: number, y: number, weight: number): void {
        let cell = 0
        for (let depth = 0; ; depth += 1) {
            const first = this.child[cell] ?? -1
            if (first >= 0) {
                cell = first + this.#quarter(cell, x, y)
                continue
            }
            const held = this.node[cell] ?? -1
            if (held === -1 && (this.mass[cell] ?? 0) === 0) {
                // An empty leaf takes the node.
                this.node[cell] = node
                this.x[cell] = x
                this.y[cell] = y
                this.mass[cell] = weight
                return
            }
            if (depth > 40) {
                // Two nodes at one place: the leaf holds both as one body.
                this.mass[cell] = (this.mass[cell] ?? 0) + weight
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
            const into = children + this.#quarter(cell, this.x[cell] ?? 0, this.y[cell] ?? 0)
            this.node[into] = held
            this.x[into] = this.x[cell] ?? 0
            this.y[into] = this.y[cell] ?? 0
            this.mass[into] = this.mass[cell] ?? 0
            this.node[cell] = -1
            this.mass[cell] = 0
            cell = children + this.#quarter(cell, x, y)
        }
    }
}

/**
 * ForceAtlas2 on a part of the graph: a repulsion by the mass of the nodes
 * (the square root of the degree plus one, so a hub does not empty a ring
 * around it), a linear attraction along the edges, a strong pull to the
 * middle, and the adaptive speed of the paper (swing and traction).
 */
function forceAtlas2(
    count: number,
    from: Int32Array,
    to: Int32Array,
    seed: number
): { x: Float64Array; y: Float64Array } {
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    const random = seeded(seed)
    const spread = Math.sqrt(count) * 10
    for (let node = 0; node < count; node += 1) {
        x[node] = (random() - 0.5) * spread
        y[node] = (random() - 0.5) * spread
    }
    if (count <= 1) return { x, y }
    const degree = new Float64Array(count)
    for (let edge = 0; edge < from.length; edge += 1) {
        const a = from[edge] ?? 0
        const b = to[edge] ?? 0
        degree[a] = (degree[a] ?? 0) + 1
        degree[b] = (degree[b] ?? 0) + 1
    }
    const mass = Float64Array.from(degree, (value) => Math.sqrt(value + 1))
    const fx = new Float64Array(count)
    const fy = new Float64Array(count)
    const oldX = new Float64Array(count)
    const oldY = new Float64Array(count)
    const tree = new Quadtree()
    const theta2 = 1.44
    const scaling = 2
    const gravity = 1
    const stack = new Int32Array(4 * 64 + 8)
    const cap = 10 * Math.sqrt(count)
    let speed = 1
    let efficiency = 1
    for (let step = 0; step < STEPS; step += 1) {
        oldX.set(fx)
        oldY.set(fy)
        fx.fill(0)
        fy.fill(0)
        // The repulsion, through the quadtree.
        tree.build(x, y, mass)
        for (let node = 0; node < count; node += 1) {
            const nx = x[node] ?? 0
            const ny = y[node] ?? 0
            const own = (mass[node] ?? 1) * scaling
            let sumX = 0
            let sumY = 0
            let top = 1
            stack[0] = 0
            while (top > 0) {
                top -= 1
                const cell = stack[top] ?? 0
                const weight = tree.mass[cell] ?? 0
                if (weight === 0 || tree.node[cell] === node) continue
                const dx = nx - (tree.x[cell] ?? 0)
                const dy = ny - (tree.y[cell] ?? 0)
                const squared = dx * dx + dy * dy
                const first = tree.child[cell] ?? -1
                const side = tree.side[cell] ?? 0
                if (first >= 0 && side * side >= theta2 * squared) {
                    stack[top] = first
                    stack[top + 1] = first + 1
                    stack[top + 2] = first + 2
                    stack[top + 3] = first + 3
                    top += 4
                    continue
                }
                if (squared < 0.01) continue
                const factor = (own * weight) / squared
                sumX += dx * factor
                sumY += dy * factor
            }
            // The strong pull to the middle: it keeps the far parts of a cluster in its disc.
            const pull = gravity * (mass[node] ?? 1)
            fx[node] = sumX - nx * pull
            fy[node] = sumY - ny * pull
        }
        // The attraction along the edges.
        for (let edge = 0; edge < from.length; edge += 1) {
            const a = from[edge] ?? 0
            const b = to[edge] ?? 0
            const dx = (x[a] ?? 0) - (x[b] ?? 0)
            const dy = (y[a] ?? 0) - (y[b] ?? 0)
            fx[a] = (fx[a] ?? 0) - dx
            fy[a] = (fy[a] ?? 0) - dy
            fx[b] = (fx[b] ?? 0) + dx
            fy[b] = (fy[b] ?? 0) + dy
        }
        // The adaptive speed of ForceAtlas2.
        let swinging = 0
        let traction = 0
        for (let node = 0; node < count; node += 1) {
            const m = mass[node] ?? 1
            const ax = fx[node] ?? 0
            const ay = fy[node] ?? 0
            const bx = oldX[node] ?? 0
            const by = oldY[node] ?? 0
            swinging += m * Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by))
            traction += m * 0.5 * Math.sqrt((ax + bx) * (ax + bx) + (ay + by) * (ay + by))
        }
        const optimal = 0.05 * Math.sqrt(count)
        let jitter = Math.max(
            Math.sqrt(optimal),
            Math.min(10, (optimal * traction) / (count * count))
        )
        if (traction > 0 && swinging / traction > 2) {
            if (efficiency > 0.05) efficiency *= 0.5
            jitter = Math.max(jitter, 1)
        }
        const target = swinging === 0 ? speed : (jitter * efficiency * traction) / swinging
        if (swinging > jitter * traction) {
            if (efficiency > 0.05) efficiency *= 0.7
        } else if (speed < 1000) {
            efficiency *= 1.3
        }
        speed += Math.min(target - speed, 0.5 * speed)
        for (let node = 0; node < count; node += 1) {
            const m = mass[node] ?? 1
            const ax = fx[node] ?? 0
            const ay = fy[node] ?? 0
            const sx = ax - (oldX[node] ?? 0)
            const sy = ay - (oldY[node] ?? 0)
            const swing = m * Math.sqrt(sx * sx + sy * sy)
            let factor = speed / (1 + Math.sqrt(speed * swing))
            // A cap of the move of one step, so a hub never jumps across the picture.
            const force = Math.sqrt(ax * ax + ay * ay)
            if (force * factor > cap) factor = cap / force
            x[node] = (x[node] ?? 0) + ax * factor
            y[node] = (y[node] ?? 0) + ay * factor
        }
    }
    return { x, y }
}

/**
 * Moves the nodes apart until no two discs overlap, with a gap between them:
 * a grid of cells, then passes that push each pair that overlaps, the smaller
 * node more than the larger one. Gives the number of pairs that still overlap.
 */
function removeOverlaps(
    x: Float64Array,
    y: Float64Array,
    radius: Float64Array,
    passes: number
): number {
    const count = x.length
    let maxRadius = 0
    for (let node = 0; node < count; node += 1) maxRadius = Math.max(maxRadius, radius[node] ?? 0)
    const cellSize = maxRadius * 2 + NODE_GAP
    const order = new Int32Array(count)
    let left = 0
    for (let pass = 0; pass < passes; pass += 1) {
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        for (let node = 0; node < count; node += 1) {
            minX = Math.min(minX, x[node] ?? 0)
            minY = Math.min(minY, y[node] ?? 0)
            maxX = Math.max(maxX, x[node] ?? 0)
            maxY = Math.max(maxY, y[node] ?? 0)
        }
        const columns = Math.max(1, Math.ceil((maxX - minX) / cellSize) + 1)
        const rows = Math.max(1, Math.ceil((maxY - minY) / cellSize) + 1)
        const head = new Int32Array(columns * rows + 1)
        const cellOf = new Int32Array(count)
        for (let node = 0; node < count; node += 1) {
            const column = Math.floor(((x[node] ?? 0) - minX) / cellSize)
            const row = Math.floor(((y[node] ?? 0) - minY) / cellSize)
            const cell = row * columns + column
            cellOf[node] = cell
            head[cell + 1] = (head[cell + 1] ?? 0) + 1
        }
        for (let cell = 0; cell < columns * rows; cell += 1) {
            head[cell + 1] = (head[cell + 1] ?? 0) + (head[cell] ?? 0)
        }
        const fill = head.slice()
        for (let node = 0; node < count; node += 1) {
            const cell = cellOf[node] ?? 0
            order[fill[cell] ?? 0] = node
            fill[cell] = (fill[cell] ?? 0) + 1
        }
        left = 0
        for (let node = 0; node < count; node += 1) {
            const cell = cellOf[node] ?? 0
            const column = cell % columns
            const row = (cell - column) / columns
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    const c = column + dx
                    const r = row + dy
                    if (c < 0 || r < 0 || c >= columns || r >= rows) continue
                    const at = r * columns + c
                    for (let slot = head[at] ?? 0; slot < (head[at + 1] ?? 0); slot += 1) {
                        const other = order[slot] ?? 0
                        if (other <= node) continue
                        const ra = radius[node] ?? 0
                        const rb = radius[other] ?? 0
                        const need = ra + rb + NODE_GAP
                        let ex = (x[other] ?? 0) - (x[node] ?? 0)
                        let ey = (y[other] ?? 0) - (y[node] ?? 0)
                        const squared = ex * ex + ey * ey
                        if (squared >= need * need) continue
                        left += 1
                        let distance = Math.sqrt(squared)
                        if (distance < 1e-6) {
                            // Two nodes at one place: a fixed direction from their indexes.
                            const angle = ((node * 7919 + other * 104729) % 360) * (Math.PI / 180)
                            ex = fixedCos(angle)
                            ey = fixedSin(angle)
                            distance = 0
                        } else {
                            ex /= distance
                            ey /= distance
                        }
                        const push = need - distance
                        const share = (ra * ra) / (ra * ra + rb * rb)
                        x[node] = (x[node] ?? 0) - ex * push * (1 - share)
                        y[node] = (y[node] ?? 0) - ey * push * (1 - share)
                        x[other] = (x[other] ?? 0) + ex * push * share
                        y[other] = (y[other] ?? 0) + ey * push * share
                    }
                }
            }
        }
        if (left === 0) break
    }
    return left
}

/** Moves the places so that their mean is 0, and gives the radius of the disc that holds them. */
function centerAndMeasure(x: Float64Array, y: Float64Array, radius: Float64Array): number {
    const count = x.length
    let sumX = 0
    let sumY = 0
    for (let node = 0; node < count; node += 1) {
        sumX += x[node] ?? 0
        sumY += y[node] ?? 0
    }
    const cx = count === 0 ? 0 : sumX / count
    const cy = count === 0 ? 0 : sumY / count
    let outer = 0
    for (let node = 0; node < count; node += 1) {
        const nx = (x[node] ?? 0) - cx
        const ny = (y[node] ?? 0) - cy
        x[node] = nx
        y[node] = ny
        outer = Math.max(outer, Math.sqrt(nx * nx + ny * ny) + (radius[node] ?? 0))
    }
    return outer
}

/** Scales the places around 0 so that their discs cover about `FILL` of the disc that holds most of them. */
function scaleToDensity(x: Float64Array, y: Float64Array, radius: Float64Array): void {
    const count = x.length
    let area = 0
    for (let node = 0; node < count; node += 1) {
        const own = radius[node] ?? 0
        area += Math.PI * own * own
    }
    // The radius that holds 90 percent of the nodes measures the body, not its far nodes.
    const distances = new Float64Array(count)
    for (let node = 0; node < count; node += 1) {
        const nx = x[node] ?? 0
        const ny = y[node] ?? 0
        distances[node] = Math.sqrt(nx * nx + ny * ny)
    }
    distances.sort()
    const body = distances[Math.floor(count * 0.9)] ?? 1
    const wanted = Math.sqrt(area / FILL / Math.PI / 0.9)
    const factor = body === 0 ? 1 : wanted / body
    for (let node = 0; node < count; node += 1) {
        x[node] = (x[node] ?? 0) * factor
        y[node] = (y[node] ?? 0) * factor
    }
}

/**
 * A sunflower (Vogel's spiral) of discs: the first ones in the middle, each
 * next one at the golden angle on a radius that grows with the area used.
 */
function sunflower(radius: readonly number[], gap: number): { x: Float64Array; y: Float64Array } {
    const count = radius.length
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    const golden = Math.PI * (3 - Math.sqrt(5))
    let area = 0
    for (let at = 0; at < count; at += 1) {
        const r = (radius[at] ?? 1) + gap / 2
        // The packing of a sunflower covers about 0.8 of its disc.
        const reach = Math.sqrt((area + Math.PI * r * r * 0.5) / (Math.PI * 0.8))
        area += Math.PI * r * r
        x[at] = fixedCos(at * golden) * reach
        y[at] = fixedSin(at * golden) * reach
    }
    return { x, y }
}

/**
 * Places discs so that none overlaps another (a gap between them) and the
 * clusters with many links sit near each other: a small force layout (a pull
 * along the links, a weak pull to the middle) with a hard separation of the
 * discs at each step. A stretch below 1 pulls more across than down: a tall
 * arrangement. Gives the middle of each disc.
 */
function placeDiscs(
    radius: Float64Array,
    links: readonly ReadonlyMap<number, number>[],
    seed: number,
    stretch: number
): { x: Float64Array; y: Float64Array } {
    const count = radius.length
    // The start: a sunflower of the discs, the largest in the middle.
    const order = Array.from({ length: count }, (_, index) => index).sort(
        (one, two) => (radius[two] ?? 0) - (radius[one] ?? 0) || one - two
    )
    const start = sunflower(
        order.map((index) => radius[index] ?? 0),
        DISC_GAP
    )
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    const root = Math.sqrt(stretch)
    order.forEach((index, at) => {
        x[index] = (start.x[at] ?? 0) * root
        y[index] = (start.y[at] ?? 0) / root
    })
    const random = seeded(seed)
    let maxLink = 1
    for (const disc of links)
        for (const weight of disc.values()) maxLink = Math.max(maxLink, weight)
    // The pull of each link, before the steps: Bun 1.4 (its optimizing compiler, FTL)
    // gave NaN from the logarithm inside the loop of the steps, from the second layout
    // of a process on (issue 152). Out of the loop, every run gives the same bits.
    const logMax = fixedLog(1 + maxLink)
    const pulls = links.map(
        (own) => new Map([...own].map(([b, weight]) => [b, (0.08 * fixedLog(1 + weight)) / logMax]))
    )
    const vx = new Float64Array(count)
    const vy = new Float64Array(count)
    const steps = 600
    for (let step = 0; step < steps; step += 1) {
        const heat = 1 - step / steps
        vx.fill(0)
        vy.fill(0)
        pulls.forEach((own, a) => {
            for (const [b, pull] of own) {
                if (b <= a) continue
                const dx = (x[b] ?? 0) - (x[a] ?? 0)
                const dy = (y[b] ?? 0) - (y[a] ?? 0)
                const distance = Math.sqrt(dx * dx + dy * dy) || 1
                const rest = (radius[a] ?? 0) + (radius[b] ?? 0) + DISC_GAP
                const move = ((distance - rest) / distance) * pull * heat
                const ra = radius[a] ?? 1
                const rb = radius[b] ?? 1
                const shareA = (rb * rb) / (ra * ra + rb * rb)
                vx[a] = (vx[a] ?? 0) + dx * move * shareA
                vy[a] = (vy[a] ?? 0) + dy * move * shareA
                vx[b] = (vx[b] ?? 0) - dx * move * (1 - shareA)
                vy[b] = (vy[b] ?? 0) - dy * move * (1 - shareA)
            }
        })
        for (let a = 0; a < count; a += 1) {
            x[a] = (x[a] ?? 0) + (vx[a] ?? 0) - ((x[a] ?? 0) * 0.02 * heat) / stretch
            y[a] = (y[a] ?? 0) + (vy[a] ?? 0) - (y[a] ?? 0) * 0.02 * heat * stretch
        }
        // The hard separation of the discs; at the last step, until no disc overlaps another.
        const rounds = step === steps - 1 ? 1000 : 4
        for (let round = 0; round < rounds; round += 1) {
            let overlapping = false
            for (let a = 0; a < count; a += 1) {
                for (let b = a + 1; b < count; b += 1) {
                    let dx = (x[b] ?? 0) - (x[a] ?? 0)
                    let dy = (y[b] ?? 0) - (y[a] ?? 0)
                    let distance = Math.sqrt(dx * dx + dy * dy)
                    const ra = radius[a] ?? 0
                    const rb = radius[b] ?? 0
                    const need = ra + rb + DISC_GAP
                    if (distance >= need - 0.01) continue
                    overlapping = true
                    if (distance < 1e-6) {
                        const angle = random() * Math.PI * 2
                        dx = fixedCos(angle)
                        dy = fixedSin(angle)
                        distance = 0
                    } else {
                        dx /= distance
                        dy /= distance
                    }
                    const push = need - distance
                    const share = (ra * ra) / (ra * ra + rb * rb)
                    x[a] = (x[a] ?? 0) - dx * push * (1 - share)
                    y[a] = (y[a] ?? 0) - dy * push * (1 - share)
                    x[b] = (x[b] ?? 0) + dx * push * share
                    y[b] = (y[b] ?? 0) + dy * push * share
                }
            }
            if (!overlapping) break
        }
    }
    return { x, y }
}

/** A cluster laid out on its own: its nodes and their places around 0, and the radius of its disc. */
interface Piece {
    readonly nodes: readonly number[]
    readonly x: Float64Array
    readonly y: Float64Array
    readonly radius: number
}

/**
 * A place of a node, or an error when it is not a whole number that an
 * `Int32Array` holds: the array would turn a NaN into 0 without a word.
 */
export function wholePlace(value: number): number {
    if (!Number.isInteger(value) || Math.abs(value) > 2_147_483_647) {
        throw new Error(`the layout of the graph gave a place that is not whole: ${String(value)}`)
    }
    return value
}

/**
 * The layout itself, or an error when a disc is not a finite whole number
 * (the places are checked by `wholePlace` as they are written): a build
 * never writes a wrong data file.
 */
export function checkedLayout(layout: GraphLayout): GraphLayout {
    for (const disc of layout.discs) {
        for (const value of [disc.x, disc.y, disc.radius, disc.tallX, disc.tallY]) {
            if (!Number.isInteger(value)) {
                throw new Error(
                    `the layout of the graph gave a disc that is not whole: ${String(value)}`
                )
            }
        }
    }
    return layout
}

/** The places of a graph, by its clusters. */
export function layoutOf(
    count: number,
    pairs: readonly (readonly [number, number])[],
    clusters: Clusters,
    options: LayoutOptions = {}
): GraphLayout {
    const seed = options.seed ?? LAYOUT_SEED
    const degree = new Float64Array(count)
    for (const [a, b] of pairs) {
        degree[a] = (degree[a] ?? 0) + 1
        degree[b] = (degree[b] ?? 0) + 1
    }
    const radius = Float64Array.from(degree, (value) => layoutRadius(value))
    const members = Array.from({ length: clusters.count }, () => [] as number[])
    for (let node = 0; node < count; node += 1) members[clusters.of[node] ?? 0]?.push(node)
    // The edges inside each cluster, and the links between clusters.
    const inner = Array.from({ length: clusters.count }, () => ({
        from: [] as number[],
        to: [] as number[]
    }))
    const local = new Int32Array(count)
    for (const nodes of members) nodes.forEach((node, at) => (local[node] = at))
    const links = Array.from({ length: clusters.count }, () => new Map<number, number>())
    for (const [a, b] of pairs) {
        const one = clusters.of[a] ?? 0
        const two = clusters.of[b] ?? 0
        if (one === two) {
            inner[one]?.from.push(local[a] ?? 0)
            inner[one]?.to.push(local[b] ?? 0)
            continue
        }
        const from = links[one]
        const to = links[two]
        from?.set(two, (from.get(two) ?? 0) + 1)
        to?.set(one, (to.get(one) ?? 0) + 1)
    }
    const pieces: Piece[] = members.map((nodes, cluster) => {
        if (cluster === clusters.loose) {
            // The loose notes: a sunflower, the most linked in the middle.
            const sorted = [...nodes].sort(
                (one, two) => (degree[two] ?? 0) - (degree[one] ?? 0) || one - two
            )
            const radii = Float64Array.from(sorted, (node) => radius[node] ?? 0)
            const { x, y } = sunflower([...radii], NODE_GAP)
            removeOverlaps(x, y, radii, 50)
            return { nodes: sorted, x, y, radius: centerAndMeasure(x, y, radii) }
        }
        const edges = inner[cluster] ?? { from: [], to: [] }
        const radii = Float64Array.from(nodes, (node) => radius[node] ?? 0)
        const { x, y } = forceAtlas2(
            nodes.length,
            Int32Array.from(edges.from),
            Int32Array.from(edges.to),
            seed
        )
        centerAndMeasure(x, y, radii)
        scaleToDensity(x, y, radii)
        // Passes until no two nodes overlap; a dense knot opens a little at each try.
        for (let tries = 0; removeOverlaps(x, y, radii, 200) > 0 && tries < 30; tries += 1) {
            for (let at = 0; at < nodes.length; at += 1) {
                x[at] = (x[at] ?? 0) * 1.05
                y[at] = (y[at] ?? 0) * 1.05
            }
        }
        return { nodes, x, y, radius: centerAndMeasure(x, y, radii) }
    })
    const discRadius = Float64Array.from(pieces, (piece) => piece.radius)
    const wide = placeDiscs(discRadius, links, seed, 1)
    const tall = placeDiscs(discRadius, links, seed, TALL)
    // The middle of the box of the nodes at 0, in each arrangement.
    const middle = (centers: { x: Float64Array; y: Float64Array }): [number, number] => {
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        pieces.forEach((piece, cluster) => {
            const cx = centers.x[cluster] ?? 0
            const cy = centers.y[cluster] ?? 0
            for (let at = 0; at < piece.nodes.length; at += 1) {
                minX = Math.min(minX, cx + (piece.x[at] ?? 0))
                maxX = Math.max(maxX, cx + (piece.x[at] ?? 0))
                minY = Math.min(minY, cy + (piece.y[at] ?? 0))
                maxY = Math.max(maxY, cy + (piece.y[at] ?? 0))
            }
        })
        return minX === Infinity ? [0, 0] : [(minX + maxX) / 2, (minY + maxY) / 2]
    }
    const [wideX, wideY] = middle(wide)
    const [tallX, tallY] = middle(tall)
    const discs: Disc[] = pieces.map((piece, cluster) => ({
        x: Math.round((wide.x[cluster] ?? 0) - wideX),
        y: Math.round((wide.y[cluster] ?? 0) - wideY),
        // The rounding of a node moves it by less than 1.
        radius: Math.ceil(piece.radius) + 1,
        tallX: Math.round((tall.x[cluster] ?? 0) - tallX),
        tallY: Math.round((tall.y[cluster] ?? 0) - tallY)
    }))
    // Each node at the middle of its disc, rounded, plus its place in the
    // cluster, rounded: in the tall arrangement it moves with its disc by
    // whole numbers, so both arrangements keep the same distances inside a disc.
    const places = new Int32Array(count * 2)
    pieces.forEach((piece, cluster) => {
        const disc = discs[cluster]
        piece.nodes.forEach((node, at) => {
            places[node * 2] = wholePlace((disc?.x ?? 0) + Math.round(piece.x[at] ?? 0))
            places[node * 2 + 1] = wholePlace((disc?.y ?? 0) + Math.round(piece.y[at] ?? 0))
        })
    })
    return checkedLayout({ places, discs })
}
