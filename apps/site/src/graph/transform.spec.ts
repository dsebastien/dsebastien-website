import { describe, expect, test } from 'bun:test'
import { resized, wheelZooms, type Frame } from './transform.ts'

// The transform of a graph picture (issue 150, R122): invented sizes.

describe('a change of the size of the canvas', () => {
    // The local graph in the rail, then full screen; the whole graph fits at 1.1, then at 4.
    const rail: Frame = { width: 300, height: 288, fit: 1.1 }
    const full: Frame = { width: 1920, height: 1080, fit: 4 }
    const start = { scale: 2.2, panX: 120, panY: 160 }

    test('keeps the zoom against the scale that shows the whole graph', () => {
        expect(resized(start, rail, full).scale).toBeCloseTo((2.2 / 1.1) * 4)
    })

    test('keeps the point in the middle in the middle', () => {
        const after = resized(start, rail, full)
        const middle = (frame: Frame, transform: typeof start): [number, number] => [
            (frame.width / 2 - transform.panX) / transform.scale,
            (frame.height / 2 - transform.panY) / transform.scale
        ]
        const [x0, y0] = middle(rail, start)
        const [x1, y1] = middle(full, after)
        expect(x1).toBeCloseTo(x0)
        expect(y1).toBeCloseTo(y0)
    })

    test('and its way back give the same scale and the same center', () => {
        const back = resized(resized(start, rail, full), full, rail)
        expect(back.scale).toBeCloseTo(start.scale, 10)
        expect(back.panX).toBeCloseTo(start.panX, 10)
        expect(back.panY).toBeCloseTo(start.panY, 10)
    })

    test('a turn of a phone and back give the same transform', () => {
        const portrait: Frame = { width: 390, height: 700, fit: 0.05 }
        const landscape: Frame = { width: 844, height: 300, fit: 0.03 }
        const back = resized(resized(start, portrait, landscape), landscape, portrait)
        expect(back.scale).toBeCloseTo(start.scale, 10)
        expect(back.panX).toBeCloseTo(start.panX, 10)
    })
})

describe('a wheel over a picture', () => {
    const none = { always: false, focused: false, ctrl: false, full: false }

    test('zooms the global graph always', () => {
        expect(wheelZooms({ ...none, always: true })).toBe(true)
    })

    test('scrolls the page over the local graph, unless the reader chose the picture', () => {
        expect(wheelZooms(none)).toBe(false)
        expect(wheelZooms({ ...none, focused: true })).toBe(true)
        expect(wheelZooms({ ...none, ctrl: true })).toBe(true)
        expect(wheelZooms({ ...none, full: true })).toBe(true)
    })
})
