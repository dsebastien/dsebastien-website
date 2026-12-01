import { describe, expect, test } from 'bun:test'
import {
    canZoom,
    fingersMove,
    fit,
    kept,
    limitsOf,
    moved,
    resized,
    viewBoxOf,
    wheelFactor,
    wheelZooms,
    zoomAt
} from './view.ts'

const frame = { x: -100, y: -50, width: 2000, height: 1000 }
const box = { width: 1000, height: 800 }
const limits = limitsOf(frame, box)

describe('the view of a board', () => {
    test('the first view shows the whole canvas in the middle of its box', () => {
        const view = fit(frame, box)
        expect(view.scale).toBe(0.5)
        // 2000 wide at half size fills the box; 1000 high leaves 300 px, half above.
        expect(viewBoxOf(view, box)).toBe('-100 -350 2000 1600')
    })

    test('a small canvas is never larger than its own size', () => {
        const view = fit({ x: 0, y: 0, width: 400, height: 200 }, box)
        expect(view.scale).toBe(1)
        expect(viewBoxOf(view, box)).toBe('-300 -300 1000 800')
    })

    test('a very large canvas shows whole too: no smallest scale cuts it', () => {
        const large = { x: 0, y: 0, width: 20_000, height: 10_000 }
        expect(fit(large, box).scale).toBe(0.05)
        expect(limitsOf(large, box)).toEqual({ minimum: 0.05, maximum: 4 })
    })

    test('a zoom keeps the point under the pointer in its place', () => {
        const view = fit(frame, box)
        const point = { x: 250, y: 200 }
        const before = { x: view.x + point.x / view.scale, y: view.y + point.y / view.scale }
        const zoomed = zoomAt(view, point, 2, limits)
        expect(zoomed.scale).toBe(1)
        expect({
            x: zoomed.x + point.x / zoomed.scale,
            y: zoomed.y + point.y / zoomed.scale
        }).toEqual(before)
    })

    test('the scale stays between the whole canvas and four times its size', () => {
        const view = fit(frame, box)
        expect(zoomAt(view, { x: 0, y: 0 }, 100, limits).scale).toBe(4)
        expect(zoomAt(view, { x: 0, y: 0 }, 0.001, limits).scale).toBe(0.5)
    })

    test('a move of 100 px of the screen moves the canvas by 100 px of the screen', () => {
        const view = moved(fit(frame, box), 100, -50)
        expect(viewBoxOf(view, box)).toBe('-300 -250 2000 1600')
    })

    test('a drag never loses the canvas: a fifth of the box still shows it', () => {
        const far = kept(moved(fit(frame, box), 50_000, -50_000), frame, box)
        // The box is 2000 by 1600 px of the canvas: 400 px of the frame stay at its right, 320 at its top.
        expect(far.x).toBe(-100 - 1600)
        expect(far.y).toBe(-50 + 1000 - 320)
        const near = moved(fit(frame, box), 30, 30)
        expect(kept(near, frame, box)).toEqual(near)
    })

    test('a box that grows keeps the middle of the view in its middle', () => {
        const view = fit(frame, box)
        const larger = { width: 1400, height: 1000 }
        const middle = (size: typeof box, of: typeof view) => ({
            x: of.x + size.width / (2 * of.scale),
            y: of.y + size.height / (2 * of.scale)
        })
        expect(middle(larger, resized(view, box, larger))).toEqual(middle(box, view))
    })
})

describe('the gestures of a board', () => {
    const still = { focused: false, fullScreen: false, control: false }

    test('on the page of a canvas the wheel zooms at once, with no press of a button', () => {
        expect(wheelZooms({ form: 'page', ...still })).toBe(true)
    })

    test('in a note the wheel scrolls the page: an embed is no scroll trap', () => {
        expect(wheelZooms({ form: 'embed', ...still })).toBe(false)
    })

    test('in a note the wheel zooms with the focus, with the control key or in the full screen', () => {
        expect(wheelZooms({ form: 'embed', ...still, focused: true })).toBe(true)
        expect(wheelZooms({ form: 'embed', ...still, control: true })).toBe(true)
        expect(wheelZooms({ form: 'embed', ...still, fullScreen: true })).toBe(true)
    })

    test('a turn of the wheel up zooms in, a turn down zooms out, by the same step', () => {
        expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1.2)
        expect(wheelFactor(-100, 0, false) * wheelFactor(100, 0, false)).toBeCloseTo(1)
        // A wheel that counts in lines, and one step of a pinch on a trackpad.
        expect(wheelFactor(-3, 1, false)).toBeCloseTo(wheelFactor(-99, 0, false))
        expect(wheelFactor(-5, 0, true)).toBeCloseTo(Math.exp(0.05))
    })

    test('at an end of its range the wheel is for the page, so it is never stuck', () => {
        const whole = fit(frame, box)
        expect(canZoom(whole, wheelFactor(100, 0, false), limits)).toBe(false)
        expect(canZoom(whole, wheelFactor(-100, 0, false), limits)).toBe(true)
        const closest = zoomAt(whole, { x: 0, y: 0 }, 100, limits)
        expect(canZoom(closest, wheelFactor(-100, 0, false), limits)).toBe(false)
        expect(canZoom(closest, wheelFactor(100, 0, false), limits)).toBe(true)
    })

    test('two fingers move the board, one finger scrolls the page', () => {
        expect(fingersMove(1, false)).toBe('page')
        expect(fingersMove(2, false)).toBe('board')
    })

    test('in the full screen one finger moves the board', () => {
        expect(fingersMove(1, true)).toBe('board')
    })
})
