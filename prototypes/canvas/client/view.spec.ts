import { describe, expect, test } from 'bun:test'
import { fit, moved, resized, SCALE_LIMITS, viewBoxOf, zoomAt } from './view.ts'

const frame = { x: -100, y: -50, width: 2000, height: 1000 }
const box = { width: 1000, height: 800 }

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

    test('a zoom keeps the point under the pointer in its place', () => {
        const view = fit(frame, box)
        const point = { x: 250, y: 200 }
        const before = { x: view.x + point.x / view.scale, y: view.y + point.y / view.scale }
        const zoomed = zoomAt(view, point, 2)
        expect(zoomed.scale).toBe(1)
        expect({
            x: zoomed.x + point.x / zoomed.scale,
            y: zoomed.y + point.y / zoomed.scale
        }).toEqual(before)
    })

    test('the scale stays inside its limits', () => {
        const view = fit(frame, box)
        expect(zoomAt(view, { x: 0, y: 0 }, 100).scale).toBe(SCALE_LIMITS.maximum)
        expect(zoomAt(view, { x: 0, y: 0 }, 0.001).scale).toBe(SCALE_LIMITS.minimum)
    })

    test('a move of 100 px of the screen moves the canvas by 100 px of the screen', () => {
        const view = moved(fit(frame, box), 100, -50)
        expect(viewBoxOf(view, box)).toBe('-300 -250 2000 1600')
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
