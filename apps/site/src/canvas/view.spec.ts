import { describe, expect, test } from 'bun:test'
import { ZOOM_STEP } from '../graph/transform.ts'
import {
    canZoom,
    fingersMove,
    fitOf,
    keptOf,
    limitsOf,
    movedBy,
    viewBoxOf,
    zoomedAt,
    type Box,
    type CanvasFrame
} from './view.ts'

// The rules of the view of a board (issue 167, D15, D28), with invented sizes:
// a canvas of 2,000 by 1,000 px in a box of 800 by 400 px.

const FRAME: CanvasFrame = { x: -100, y: -50, width: 2000, height: 1000 }
const BOX: Box = { width: 800, height: 400 }

/** The point of the canvas at a point of the box. */
function canvasAt(view: { scale: number; panX: number; panY: number }, x: number, y: number) {
    return { x: (x - view.panX) / view.scale, y: (y - view.panY) / view.scale }
}

describe('the whole canvas', () => {
    test('fills the box, in its middle: the first view is the static board', () => {
        const view = fitOf(FRAME, BOX)

        expect(view.scale).toBeCloseTo(0.4)
        expect(viewBoxOf(view, BOX)).toBe('-100 -50 2000 1000')
    })

    test('is the smallest view, and four times the size of the canvas the largest', () => {
        expect(limitsOf(FRAME, BOX)).toEqual({ minimum: 0.4, maximum: 4 })
        // A small canvas that the box shows larger than its size: it cannot zoom out.
        expect(limitsOf({ x: 0, y: 0, width: 100, height: 50 }, BOX)).toEqual({
            minimum: 8,
            maximum: 8
        })
    })
})

describe('a zoom', () => {
    const limits = limitsOf(FRAME, BOX)

    test('keeps the point of the canvas under the pointer', () => {
        const view = fitOf(FRAME, BOX)
        const before = canvasAt(view, 600, 100)
        const after = zoomedAt(view, { x: 600, y: 100 }, 2, FRAME, BOX)

        expect(after.scale).toBeCloseTo(0.8)
        expect(canvasAt(after, 600, 100).x).toBeCloseTo(before.x)
        expect(canvasAt(after, 600, 100).y).toBeCloseTo(before.y)
    })

    test('stops at four times the size of the canvas', () => {
        const view = zoomedAt(fitOf(FRAME, BOX), { x: 0, y: 0 }, 1000, FRAME, BOX)

        expect(view.scale).toBe(4)
        expect(canZoom(view, ZOOM_STEP, limits)).toBe(false)
        expect(canZoom(view, 1 / ZOOM_STEP, limits)).toBe(true)
    })

    test('out to the smallest view shows the whole canvas again, wherever the pointer is', () => {
        const near = zoomedAt(fitOf(FRAME, BOX), { x: 700, y: 300 }, 3, FRAME, BOX)
        const back = zoomedAt(near, { x: 10, y: 10 }, 0.01, FRAME, BOX)

        expect(back).toEqual(fitOf(FRAME, BOX))
        expect(canZoom(back, 1 / ZOOM_STEP, limits)).toBe(false)
        expect(canZoom(back, ZOOM_STEP, limits)).toBe(true)
    })
})

describe('a move', () => {
    test('moves the canvas with the pointer', () => {
        const view = movedBy(fitOf(FRAME, BOX), 30, -20)

        expect(view.panX - fitOf(FRAME, BOX).panX).toBe(30)
        expect(view.panY - fitOf(FRAME, BOX).panY).toBe(-20)
    })

    test('never loses the canvas: a fifth of the box still shows it', () => {
        const near = zoomedAt(fitOf(FRAME, BOX), { x: 400, y: 200 }, 4, FRAME, BOX)
        const far = keptOf(movedBy(near, 100_000, 100_000), FRAME, BOX)
        // The left edge of the canvas is at most at four fifths of the box.
        const left = FRAME.x * far.scale + far.panX
        const top = FRAME.y * far.scale + far.panY

        expect(left).toBeCloseTo(BOX.width * 0.8)
        expect(top).toBeCloseTo(BOX.height * 0.8)
    })
})

describe('the viewBox', () => {
    test('has the shape of the box, so the picture keeps its height', () => {
        const view = zoomedAt(fitOf(FRAME, BOX), { x: 123, y: 45 }, 1.7, FRAME, BOX)
        const [, , width = 0, height = 0] = viewBoxOf(view, BOX).split(' ').map(Number)

        expect(width / height).toBeCloseTo(BOX.width / BOX.height, 3)
    })
})

describe('the fingers on a touch screen', () => {
    test('two move the board, one scrolls the page, but in the full screen', () => {
        expect(fingersMove(2, false)).toBe('board')
        expect(fingersMove(1, false)).toBe('page')
        expect(fingersMove(1, true)).toBe('board')
        expect(fingersMove(0, true)).toBe('page')
    })
})
