import type { Box, CanvasNode } from './canvas.ts'

// The layout that the build computes for a canvas (prototype of issue 82):
// the frame of the picture, and the order in which a screen reader, a phone
// and the keyboard go through the nodes. A canvas has no order of its own:
// its file lists the nodes from the lowest to the highest.

/** The margin around the nodes, in the pixels of the canvas. It holds the label above a group. */
export const FRAME_MARGIN = 48

/** The box of the picture of a canvas: every node, and a margin. */
export function frameOf(nodes: readonly Box[], margin = FRAME_MARGIN): Box {
    if (nodes.length === 0) {
        return { x: -margin, y: -margin, width: 2 * margin, height: 2 * margin }
    }
    const left = Math.min(...nodes.map((node) => node.x))
    const top = Math.min(...nodes.map((node) => node.y))
    const right = Math.max(...nodes.map((node) => node.x + node.width))
    const bottom = Math.max(...nodes.map((node) => node.y + node.height))
    return {
        x: left - margin,
        y: top - margin,
        width: right - left + 2 * margin,
        height: bottom - top + 2 * margin
    }
}

/**
 * The size of the letters of a label, in the pixels of the canvas. A canvas
 * shows whole in its box, so on a large canvas a label of a fixed size is too
 * small to read: a label takes a share of the width of the canvas, and never
 * less than its usual size.
 *
 * @param share how many times the size goes into the width of the canvas
 */
export function labelSize(usual: number, canvasWidth: number, share: number): number {
    return Math.max(usual, Math.round(canvasWidth / share))
}

/** A node in the reading order, with the nodes inside it when it is a group. */
export interface Placed {
    readonly node: CanvasNode
    readonly inside: readonly Placed[]
}

function area(box: Box): number {
    return box.width * box.height
}

/** True when the middle of `node` is inside `group`, and the group is the larger one. */
function holds(group: CanvasNode, node: CanvasNode): boolean {
    const x = node.x + node.width / 2
    const y = node.y + node.height / 2
    return (
        group.type === 'group' &&
        group.id !== node.id &&
        area(group) > area(node) &&
        x >= group.x &&
        x <= group.x + group.width &&
        y >= group.y &&
        y <= group.y + group.height
    )
}

/** By the top, then the left, then the id: an order that the same canvas always gives. */
function byPlace(one: CanvasNode, two: CanvasNode): number {
    return one.y - two.y || one.x - two.x || (one.id < two.id ? -1 : one.id > two.id ? 1 : 0)
}

/**
 * The nodes in rows: a node whose top is in the upper half of the first node
 * of a row is in that row. A row goes from the left to the right.
 */
function inRows(nodes: readonly CanvasNode[]): CanvasNode[] {
    const left = [...nodes].sort(byPlace)
    const ordered: CanvasNode[] = []
    while (left.length > 0) {
        const [first] = left
        if (first === undefined) break
        const limit = first.y + first.height / 2
        const row = left.filter((node) => node.y < limit || node === first)
        row.sort((one, two) => one.x - two.x || byPlace(one, two))
        ordered.push(...row)
        for (const node of row) left.splice(left.indexOf(node), 1)
    }
    return ordered
}

/**
 * The reading order of a canvas: from the top to the bottom and from the
 * left to the right, a group with the nodes inside it. A node is in the
 * smallest group that holds its middle: JSON Canvas does not say which nodes
 * a group holds, the places do.
 */
export function readingOrder(nodes: readonly CanvasNode[]): Placed[] {
    const groups = nodes.filter((node) => node.type === 'group')
    const parentOf = new Map<string, string>()
    for (const node of nodes) {
        const parent = groups
            .filter((group) => holds(group, node))
            .sort((one, two) => area(one) - area(two) || byPlace(one, two))[0]
        if (parent !== undefined) parentOf.set(node.id, parent.id)
    }
    const place = (parent: string | undefined): Placed[] =>
        inRows(nodes.filter((node) => parentOf.get(node.id) === parent)).map((node) => ({
            node,
            inside: node.type === 'group' ? place(node.id) : []
        }))
    return place(undefined)
}

function overlap(one: Box, two: Box): boolean {
    return (
        one.x < two.x + two.width &&
        two.x < one.x + one.width &&
        one.y < two.y + two.height &&
        two.y < one.y + one.height
    )
}

/**
 * The order in which the board draws its cards: the reading order, but where
 * two cards overlap, the lower one of the file comes first, so the upper one
 * is drawn over it (JSON Canvas lists the nodes from the lowest to the
 * highest). A small card on a large one is often a label of it.
 *
 * @param reading the cards in the reading order
 * @param layers the same cards in the order of the file
 */
export function drawingOrder<T extends Box>(reading: readonly T[], layers: readonly T[]): T[] {
    const layer = new Map(layers.map((node, index) => [node, index]))
    const left = [...reading]
    const ordered: T[] = []
    while (left.length > 0) {
        // The first card of the reading order that no card still to come lies under.
        const next =
            left.find((node) =>
                left.every(
                    (other) =>
                        other === node ||
                        !overlap(node, other) ||
                        (layer.get(other) ?? 0) > (layer.get(node) ?? 0)
                )
            ) ?? left[0]
        if (next === undefined) break
        ordered.push(next)
        left.splice(left.indexOf(next), 1)
    }
    return ordered
}
