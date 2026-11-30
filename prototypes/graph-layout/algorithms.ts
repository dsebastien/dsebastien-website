// The algorithms of the layout variants of issue 152 (a throwaway prototype):
// a ForceAtlas2 force layout with a Barnes-Hut quadtree, a pass that removes
// the overlaps of the nodes, Louvain communities, a sunflower packing of a
// group, and a placement of discs (groups) by the links between them.
//
// Every step is deterministic: no random source of the system, a fixed order
// of the nodes and of the edges, and a seeded generator for the start places.

/** A generator of numbers in [0, 1) from a seed (mulberry32). */
export function seeded(seed: number): () => number {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

/** A graph: its node count and its edges as two lists. */
export interface Graph {
    readonly count: number
    readonly from: Int32Array
    readonly to: Int32Array
}

/** The number of edges of each node. */
export function degreesOf(graph: Graph): Float64Array {
    const degree = new Float64Array(graph.count)
    for (let edge = 0; edge < graph.from.length; edge += 1) {
        const a = graph.from[edge] ?? 0
        const b = graph.to[edge] ?? 0
        degree[a] = (degree[a] ?? 0) + 1
        degree[b] = (degree[b] ?? 0) + 1
    }
    return degree
}

/** The radius of a node in layout units: the radius of R122 at zoom 1. */
export function radiusOf(degree: number): number {
    return Math.min(Math.max(2 + Math.sqrt(degree) * 1.1, 2.5), 12)
}

/** The connected components: the component index of each node, the largest first. */
export function componentsOf(graph: Graph): Int32Array {
    const parent = new Int32Array(graph.count)
    for (let node = 0; node < graph.count; node += 1) parent[node] = node
    const find = (node: number): number => {
        let root = node
        while ((parent[root] ?? root) !== root) root = parent[root] ?? root
        let walk = node
        while (walk !== root) {
            const next = parent[walk] ?? root
            parent[walk] = root
            walk = next
        }
        return root
    }
    for (let edge = 0; edge < graph.from.length; edge += 1) {
        const a = find(graph.from[edge] ?? 0)
        const b = find(graph.to[edge] ?? 0)
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b)
    }
    const size = new Map<number, number>()
    for (let node = 0; node < graph.count; node += 1) {
        const root = find(node)
        size.set(root, (size.get(root) ?? 0) + 1)
    }
    const order = [...size.entries()].sort((one, two) => two[1] - one[1] || one[0] - two[0])
    const index = new Map(order.map(([root], at) => [root, at]))
    const out = new Int32Array(graph.count)
    for (let node = 0; node < graph.count; node += 1) out[node] = index.get(find(node)) ?? 0
    return out
}

/** The subgraph of some nodes, with the map from its nodes to the nodes of the graph. */
export function subgraphOf(
    graph: Graph,
    nodes: readonly number[]
): { graph: Graph; ids: Int32Array } {
    const local = new Map<number, number>()
    nodes.forEach((node, at) => local.set(node, at))
    const from: number[] = []
    const to: number[] = []
    for (let edge = 0; edge < graph.from.length; edge += 1) {
        const a = local.get(graph.from[edge] ?? 0)
        const b = local.get(graph.to[edge] ?? 0)
        if (a !== undefined && b !== undefined) {
            from.push(a)
            to.push(b)
        }
    }
    return {
        graph: { count: nodes.length, from: Int32Array.from(from), to: Int32Array.from(to) },
        ids: Int32Array.from(nodes)
    }
}

/** A quadtree of weighted points, rebuilt at each step of a force layout. */
class MassTree {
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
        const size = Math.max(need, this.x.length * 2, 1024)
        const grow = <T extends Float64Array | Int32Array>(from: T, made: T): T => {
            made.set(from)
            return made
        }
        this.x = grow(this.x, new Float64Array(size))
        this.y = grow(this.y, new Float64Array(size))
        this.mass = grow(this.mass, new Float64Array(size))
        this.side = grow(this.side, new Float64Array(size))
        this.left = grow(this.left, new Float64Array(size))
        this.top = grow(this.top, new Float64Array(size))
        this.child = grow(this.child, new Int32Array(size))
        this.node = grow(this.node, new Int32Array(size))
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

    build(px: Float64Array, py: Float64Array, weight: Float64Array, count: number): void {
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
        // Children always come after their parent: a walk back sums them.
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
                this.node[cell] = node
                this.x[cell] = x
                this.y[cell] = y
                this.mass[cell] = weight
                return
            }
            if (depth > 40) {
                this.mass[cell] = (this.mass[cell] ?? 0) + weight
                this.node[cell] = -2
                return
            }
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

/** The options of ForceAtlas2. */
export interface ForceOptions {
    readonly iterations: number
    /** The strength of the repulsion (the scaling ratio of ForceAtlas2). */
    readonly scaling: number
    /** The pull to the center. */
    readonly gravity: number
    /** A pull that grows with the distance: it keeps far groups near. */
    readonly strongGravity?: boolean
    /** The LinLog mode: the attraction grows with the log of the distance, clusters split. */
    readonly linLog?: boolean
    /** Divides the attraction of an edge by the mass of its larger end: hubs go to the edge. */
    readonly dissuadeHubs?: boolean
    /** The weight of each edge, by default 1. */
    readonly edgeWeight?: Float64Array
    readonly seed: number
    /** The power of the degree in the mass of a node: 1 in ForceAtlas2, 0.5 keeps hubs from emptying a ring around them. */
    readonly massPower?: number
    /** The start places, else a seeded square. */
    readonly start?: { x: Float64Array; y: Float64Array }
    /** The Barnes-Hut criterion. */
    readonly theta?: number
}

/**
 * ForceAtlas2 (Jacomy et al., 2014): a repulsion by the degree of the nodes
 * (mass = degree + 1, a force in 1 / d), an attraction along the edges
 * (linear, or the log of the distance in LinLog mode), a gravity, and the
 * adaptive speed of the paper (swing and traction), which settles the layout
 * in few steps.
 */
export function forceAtlas2(
    graph: Graph,
    options: ForceOptions
): { x: Float64Array; y: Float64Array } {
    const count = graph.count
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    if (count === 0) return { x, y }
    const random = seeded(options.seed)
    const spread = Math.sqrt(count) * 10
    for (let node = 0; node < count; node += 1) {
        x[node] = options.start?.x[node] ?? (random() - 0.5) * spread
        y[node] = options.start?.y[node] ?? (random() - 0.5) * spread
    }
    if (count === 1) return { x, y }
    const degree = degreesOf(graph)
    const mass = new Float64Array(count)
    const power = options.massPower ?? 1
    for (let node = 0; node < count; node += 1) mass[node] = ((degree[node] ?? 0) + 1) ** power
    const fx = new Float64Array(count)
    const fy = new Float64Array(count)
    const oldX = new Float64Array(count)
    const oldY = new Float64Array(count)
    const tree = new MassTree()
    const theta2 = (options.theta ?? 1.2) ** 2
    const stack = new Int32Array(4 * 64 + 8)
    const scaling = options.scaling
    const gravity = options.gravity
    let speed = 1
    let efficiency = 1
    for (let step = 0; step < options.iterations; step += 1) {
        oldX.set(fx)
        oldY.set(fy)
        fx.fill(0)
        fy.fill(0)
        // The repulsion, through the quadtree.
        tree.build(x, y, mass, count)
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
            // The gravity.
            const distance = Math.sqrt(nx * nx + ny * ny)
            if (distance > 0) {
                const pull = options.strongGravity
                    ? gravity * (mass[node] ?? 1)
                    : (gravity * (mass[node] ?? 1)) / distance
                sumX -= nx * pull
                sumY -= ny * pull
            }
            fx[node] = sumX
            fy[node] = sumY
        }
        // The attraction along the edges.
        for (let edge = 0; edge < graph.from.length; edge += 1) {
            const a = graph.from[edge] ?? 0
            const b = graph.to[edge] ?? 0
            const dx = (x[a] ?? 0) - (x[b] ?? 0)
            const dy = (y[a] ?? 0) - (y[b] ?? 0)
            let factor = -(options.edgeWeight?.[edge] ?? 1)
            if (options.dissuadeHubs) {
                factor /= Math.max(mass[a] ?? 1, mass[b] ?? 1)
            }
            if (options.linLog) {
                const distance = Math.sqrt(dx * dx + dy * dy)
                if (distance === 0) continue
                factor = (factor * Math.log(1 + distance)) / distance
            }
            fx[a] = (fx[a] ?? 0) + dx * factor
            fy[a] = (fy[a] ?? 0) + dy * factor
            fx[b] = (fx[b] ?? 0) - dx * factor
            fy[b] = (fy[b] ?? 0) - dy * factor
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
            swinging += m * Math.sqrt((ax - bx) ** 2 + (ay - by) ** 2)
            traction += m * 0.5 * Math.sqrt((ax + bx) ** 2 + (ay + by) ** 2)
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
            const swing =
                m * Math.sqrt((ax - (oldX[node] ?? 0)) ** 2 + (ay - (oldY[node] ?? 0)) ** 2)
            let factor = speed / (1 + Math.sqrt(speed * swing))
            // A cap of the move of one step, so a hub never jumps across the picture.
            const force = Math.sqrt(ax * ax + ay * ay)
            if (force * factor > 10 * Math.sqrt(count)) factor = (10 * Math.sqrt(count)) / force
            x[node] = (x[node] ?? 0) + ax * factor
            y[node] = (y[node] ?? 0) + ay * factor
        }
    }
    return { x, y }
}

/**
 * Moves the nodes apart until no two discs overlap (a gap between them): a
 * grid of cells, then a few passes that push each pair that overlaps, the
 * smaller node more than the larger one.
 */
export function removeOverlaps(
    x: Float64Array,
    y: Float64Array,
    radius: Float64Array,
    gap: number,
    passes: number
): number {
    const count = x.length
    let maxRadius = 0
    for (let node = 0; node < count; node += 1) maxRadius = Math.max(maxRadius, radius[node] ?? 0)
    const cellSize = maxRadius * 2 + gap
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
                        const need = ra + rb + gap
                        let ex = (x[other] ?? 0) - (x[node] ?? 0)
                        let ey = (y[other] ?? 0) - (y[node] ?? 0)
                        const squared = ex * ex + ey * ey
                        if (squared >= need * need) continue
                        left += 1
                        let distance = Math.sqrt(squared)
                        if (distance < 1e-6) {
                            // Two nodes at one place: a fixed direction from their indexes.
                            const angle = ((node * 7919 + other * 104729) % 360) * (Math.PI / 180)
                            ex = Math.cos(angle)
                            ey = Math.sin(angle)
                            distance = 1
                        } else {
                            ex /= distance
                            ey /= distance
                            distance = Math.min(distance, need)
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
export function centerAndMeasure(x: Float64Array, y: Float64Array, radius: Float64Array): number {
    const count = x.length
    let sumX = 0
    let sumY = 0
    let total = 0
    for (let node = 0; node < count; node += 1) {
        const weight = 1
        sumX += (x[node] ?? 0) * weight
        sumY += (y[node] ?? 0) * weight
        total += weight
    }
    const cx = total === 0 ? 0 : sumX / total
    const cy = total === 0 ? 0 : sumY / total
    let outer = 0
    for (let node = 0; node < count; node += 1) {
        x[node] = (x[node] ?? 0) - cx
        y[node] = (y[node] ?? 0) - cy
        outer = Math.max(outer, Math.hypot(x[node] ?? 0, y[node] ?? 0) + (radius[node] ?? 0))
    }
    return outer
}

/** Scales the places around 0 so that their discs fill about `fill` of the disc that holds them. */
export function scaleToDensity(
    x: Float64Array,
    y: Float64Array,
    radius: Float64Array,
    fill: number
): void {
    const count = x.length
    let area = 0
    for (let node = 0; node < count; node += 1) area += Math.PI * (radius[node] ?? 0) ** 2
    // The radius that holds 90 percent of the nodes measures the body, not its far nodes.
    const distances = new Float64Array(count)
    for (let node = 0; node < count; node += 1) {
        distances[node] = Math.hypot(x[node] ?? 0, y[node] ?? 0)
    }
    distances.sort()
    const body = distances[Math.floor(count * 0.9)] ?? 1
    const wanted = Math.sqrt(area / fill / Math.PI / 0.9)
    const factor = body === 0 ? 1 : wanted / body
    for (let node = 0; node < count; node += 1) {
        x[node] = (x[node] ?? 0) * factor
        y[node] = (y[node] ?? 0) * factor
    }
}

/**
 * Louvain communities (Blondel et al., 2008), deterministic: the nodes move
 * in their order, a tie keeps the current community or the first one met,
 * and the levels go on while a level merges something.
 */
export function louvain(graph: Graph, resolution: number): Int32Array {
    let count = graph.count
    // The edges of the current level, with their weights; self-loops are dropped (they never move a choice).
    let from = Array.from(graph.from)
    let to = Array.from(graph.to)
    let weight = new Array<number>(from.length).fill(1)
    const strength0 = new Float64Array(count)
    for (let edge = 0; edge < from.length; edge += 1) {
        strength0[from[edge] ?? 0] = (strength0[from[edge] ?? 0] ?? 0) + 1
        strength0[to[edge] ?? 0] = (strength0[to[edge] ?? 0] ?? 0) + 1
    }
    let strength = strength0
    const total = from.length * 2
    // The community of each original node.
    const member = new Int32Array(graph.count)
    for (let node = 0; node < graph.count; node += 1) member[node] = node
    for (let level = 0; level < 20; level += 1) {
        // The adjacency of the level.
        const start = new Int32Array(count + 1)
        for (let edge = 0; edge < from.length; edge += 1) {
            start[(from[edge] ?? 0) + 1] = (start[(from[edge] ?? 0) + 1] ?? 0) + 1
            start[(to[edge] ?? 0) + 1] = (start[(to[edge] ?? 0) + 1] ?? 0) + 1
        }
        for (let node = 0; node < count; node += 1) {
            start[node + 1] = (start[node + 1] ?? 0) + (start[node] ?? 0)
        }
        const next = start.slice(0, count)
        const list = new Int32Array(start[count] ?? 0)
        const listWeight = new Float64Array(start[count] ?? 0)
        for (let edge = 0; edge < from.length; edge += 1) {
            const a = from[edge] ?? 0
            const b = to[edge] ?? 0
            const w = weight[edge] ?? 1
            list[next[a] ?? 0] = b
            listWeight[next[a] ?? 0] = w
            next[a] = (next[a] ?? 0) + 1
            list[next[b] ?? 0] = a
            listWeight[next[b] ?? 0] = w
            next[b] = (next[b] ?? 0) + 1
        }
        const community = new Int32Array(count)
        const sum = new Float64Array(count)
        for (let node = 0; node < count; node += 1) {
            community[node] = node
            sum[node] = strength[node] ?? 0
        }
        const toCommunity = new Float64Array(count)
        const touched: number[] = []
        let movedAny = false
        for (let round = 0; round < 50; round += 1) {
            let moved = 0
            for (let node = 0; node < count; node += 1) {
                const own = community[node] ?? 0
                const k = strength[node] ?? 0
                touched.length = 0
                for (let slot = start[node] ?? 0; slot < (start[node + 1] ?? 0); slot += 1) {
                    const other = list[slot] ?? 0
                    if (other === node) continue
                    const c = community[other] ?? 0
                    if ((toCommunity[c] ?? 0) === 0) touched.push(c)
                    toCommunity[c] = (toCommunity[c] ?? 0) + (listWeight[slot] ?? 0)
                }
                sum[own] = (sum[own] ?? 0) - k
                let best = own
                let bestGain = (toCommunity[own] ?? 0) - (resolution * k * (sum[own] ?? 0)) / total
                for (const c of touched) {
                    const gain = (toCommunity[c] ?? 0) - (resolution * k * (sum[c] ?? 0)) / total
                    if (gain > bestGain + 1e-12) {
                        best = c
                        bestGain = gain
                    }
                }
                for (const c of touched) toCommunity[c] = 0
                toCommunity[own] = 0
                sum[best] = (sum[best] ?? 0) + k
                if (best !== own) {
                    community[node] = best
                    moved += 1
                }
            }
            if (moved === 0) break
            movedAny = true
        }
        if (!movedAny) break
        // Renumbers the communities and folds the graph.
        const renumber = new Int32Array(count).fill(-1)
        let communities = 0
        for (let node = 0; node < count; node += 1) {
            const c = community[node] ?? 0
            if (renumber[c] === -1) {
                renumber[c] = communities
                communities += 1
            }
        }
        for (let node = 0; node < graph.count; node += 1) {
            member[node] = renumber[community[member[node] ?? 0] ?? 0] ?? 0
        }
        const folded = new Map<number, number>()
        for (let edge = 0; edge < from.length; edge += 1) {
            const a = renumber[community[from[edge] ?? 0] ?? 0] ?? 0
            const b = renumber[community[to[edge] ?? 0] ?? 0] ?? 0
            if (a === b) continue
            const key = Math.min(a, b) * communities + Math.max(a, b)
            folded.set(key, (folded.get(key) ?? 0) + (weight[edge] ?? 1))
        }
        const keys = [...folded.keys()].sort((one, two) => one - two)
        from = keys.map((key) => Math.floor(key / communities))
        to = keys.map((key) => key % communities)
        weight = keys.map((key) => folded.get(key) ?? 0)
        const nextStrength = new Float64Array(communities)
        for (let node = 0; node < count; node += 1) {
            const c = renumber[community[node] ?? 0] ?? 0
            nextStrength[c] = (nextStrength[c] ?? 0) + (strength[node] ?? 0)
        }
        strength = nextStrength
        count = communities
    }
    return member
}

/**
 * A sunflower (Vogel's spiral) of discs: the first ones in the middle, each
 * next one at the golden angle on a radius that grows with the area used.
 */
export function sunflower(
    radius: readonly number[],
    gap: number
): { x: Float64Array; y: Float64Array } {
    const count = radius.length
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    const golden = Math.PI * (3 - Math.sqrt(5))
    let area = 0
    for (let at = 0; at < count; at += 1) {
        const r = (radius[at] ?? 1) + gap / 2
        // The packing of a sunflower fills about 0.8 of its disc.
        const reach = Math.sqrt((area + Math.PI * r * r * 0.5) / (Math.PI * 0.8))
        area += Math.PI * r * r
        x[at] = Math.cos(at * golden) * reach
        y[at] = Math.sin(at * golden) * reach
    }
    return { x, y }
}

/** A group placed as a disc: its radius and its links to the other groups. */
export interface Disc {
    readonly radius: number
    /** The weight of the links to each other group. */
    readonly links: ReadonlyMap<number, number>
}

/**
 * Places discs so that none overlaps another (a gap between them) and the
 * groups with many links sit near each other: a small force layout (a pull
 * along the links, a weak pull to the middle) with a hard separation of the
 * discs at each step. Gives the center of each disc.
 */
export function placeDiscs(
    discs: readonly Disc[],
    gap: number,
    seed: number,
    stretch = 1
): { x: Float64Array; y: Float64Array } {
    const count = discs.length
    const radius = Float64Array.from(discs.map((disc) => disc.radius))
    // The start: a sunflower of the discs, the largest in the middle.
    const order = [...discs.keys()].sort(
        (one, two) => (radius[two] ?? 0) - (radius[one] ?? 0) || one - two
    )
    const start = sunflower(
        order.map((index) => radius[index] ?? 0),
        gap
    )
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    // A stretch below 1 gives a tall arrangement (a phone held upright): a stronger pull on x than on y.
    order.forEach((index, at) => {
        x[index] = (start.x[at] ?? 0) * Math.sqrt(stretch)
        y[index] = (start.y[at] ?? 0) / Math.sqrt(stretch)
    })
    const random = seeded(seed)
    let maxLink = 1
    for (const disc of discs)
        for (const weight of disc.links.values()) maxLink = Math.max(maxLink, weight)
    const vx = new Float64Array(count)
    const vy = new Float64Array(count)
    const steps = 600
    for (let step = 0; step < steps; step += 1) {
        const heat = 1 - step / steps
        vx.fill(0)
        vy.fill(0)
        discs.forEach((disc, a) => {
            for (const [b, weight] of disc.links) {
                if (b <= a) continue
                const dx = (x[b] ?? 0) - (x[a] ?? 0)
                const dy = (y[b] ?? 0) - (y[a] ?? 0)
                const distance = Math.hypot(dx, dy) || 1
                const rest = (radius[a] ?? 0) + (radius[b] ?? 0) + gap
                const pull = (0.08 * Math.log(1 + weight)) / Math.log(1 + maxLink)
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
                    let distance = Math.hypot(dx, dy)
                    const ra = radius[a] ?? 0
                    const rb = radius[b] ?? 0
                    const need = ra + rb + gap
                    if (distance >= need - 0.01) continue
                    overlapping = true
                    if (distance < 1e-6) {
                        const angle = random() * Math.PI * 2
                        dx = Math.cos(angle)
                        dy = Math.sin(angle)
                        distance = 1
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
