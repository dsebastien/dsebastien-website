import type { Box, Side } from './canvas.ts'

// The line of an edge of a canvas, as Obsidian draws it. The rule and the
// numbers of the tests come from `@quartz-community/canvas-page` 1.1.7
// (`src/components/edgePath.ts`, MIT License, Copyright (c) 2026 Quartz
// Community), which measured them on Obsidian 1.15.1; the code here is
// written for this prototype:
//
// - Each end is on the border of its node, in the middle of its side, and
//   runs 7 px straight out of that side. A cubic curve joins the two stubs.
// - Each control point is on the line out of its side, at half the distance
//   between the two stub ends, kept from 70 to 150 px.
// - An end with no side takes the side through which the line from the
//   middle of its node to the middle of the other node leaves the node.

export interface Point {
    readonly x: number
    readonly y: number
}

const STUB = 7
const CONTROL_MINIMUM = 70
const CONTROL_MAXIMUM = 150

/** The length and the half width of an arrow head, in the pixels of the canvas. */
const ARROW_LENGTH = 12
const ARROW_HALF_WIDTH = 6

/** The direction out of a side. */
const OUT: Readonly<Record<Side, Point>> = {
    top: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 }
}

/** The side of `node` that faces `other`. */
export function facingSide(node: Box, other: Box): Side {
    const dx = other.x + other.width / 2 - (node.x + node.width / 2)
    const dy = other.y + other.height / 2 - (node.y + node.height / 2)
    if (Math.abs(dx) / (node.width / 2) > Math.abs(dy) / (node.height / 2)) {
        return dx > 0 ? 'right' : 'left'
    }
    return dy > 0 ? 'bottom' : 'top'
}

function middleOf(node: Box, side: Side): Point {
    switch (side) {
        case 'top':
            return { x: node.x + node.width / 2, y: node.y }
        case 'bottom':
            return { x: node.x + node.width / 2, y: node.y + node.height }
        case 'left':
            return { x: node.x, y: node.y + node.height / 2 }
        case 'right':
            return { x: node.x + node.width, y: node.y + node.height / 2 }
    }
}

function rounded(value: number): number {
    return Math.round(value * 100) / 100 + 0
}

function written(point: Point): string {
    return `${String(rounded(point.x))} ${String(rounded(point.y))}`
}

function moved(point: Point, direction: Point, distance: number): Point {
    return { x: point.x + direction.x * distance, y: point.y + direction.y * distance }
}

export interface EdgeGeometry {
    /** The path data of the line, from the border of the first node to the border of the second. */
    readonly path: string
    /** The point on the border of the first node. */
    readonly start: Point
    /** The point on the border of the second node. */
    readonly end: Point
    /** The middle of the curve: the place of the label. */
    readonly middle: Point
    readonly fromSide: Side
    readonly toSide: Side
    /** A box that holds the whole line: the frame of the picture must hold it too. */
    readonly bounds: Box
}

/** The line of an edge between two nodes. */
export function edgeGeometry(from: Box, to: Box, fromSide?: Side, toSide?: Side): EdgeGeometry {
    const sideFrom = fromSide ?? facingSide(from, to)
    const sideTo = toSide ?? facingSide(to, from)
    const start = middleOf(from, sideFrom)
    const end = middleOf(to, sideTo)
    const stubStart = moved(start, OUT[sideFrom], STUB)
    const stubEnd = moved(end, OUT[sideTo], STUB)
    const reach = Math.min(
        CONTROL_MAXIMUM,
        Math.max(CONTROL_MINIMUM, Math.hypot(stubEnd.x - stubStart.x, stubEnd.y - stubStart.y) / 2)
    )
    const controlStart = moved(stubStart, OUT[sideFrom], reach)
    const controlEnd = moved(stubEnd, OUT[sideTo], reach)
    // A curve never leaves the box of its ends and of its control points.
    const points = [start, end, controlStart, controlEnd]
    const left = Math.min(...points.map((point) => point.x))
    const top = Math.min(...points.map((point) => point.y))
    return {
        bounds: {
            x: left,
            y: top,
            width: Math.max(...points.map((point) => point.x)) - left,
            height: Math.max(...points.map((point) => point.y)) - top
        },
        path: `M ${written(start)} L ${written(stubStart)} C ${written(controlStart)}, ${written(controlEnd)}, ${written(stubEnd)} L ${written(end)}`,
        start,
        end,
        middle: {
            x: rounded((stubStart.x + 3 * controlStart.x + 3 * controlEnd.x + stubEnd.x) / 8),
            y: rounded((stubStart.y + 3 * controlStart.y + 3 * controlEnd.y + stubEnd.y) / 8)
        },
        fromSide: sideFrom,
        toSide: sideTo
    }
}

/**
 * The path data of an arrow head whose tip is at `point` on `side` of a node:
 * it points into the node. A plain triangle, so a canvas needs no marker and
 * no id for it.
 */
export function arrowHead(point: Point, side: Side): string {
    const out = OUT[side]
    const base = moved(point, out, ARROW_LENGTH)
    // The direction along the side: the direction out of it, turned by a quarter.
    const along = { x: -out.y, y: out.x }
    return `M ${written(point)} L ${written(moved(base, along, ARROW_HALF_WIDTH))} L ${written(moved(base, along, -ARROW_HALF_WIDTH))} Z`
}
