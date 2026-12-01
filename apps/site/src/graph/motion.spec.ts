import { describe, expect, test } from 'bun:test'
import { cameraAt, easeInOut, easeOut, GRAPH_MOTION, grownParts, type Tween } from './motion.ts'

// The motion of the graphs (issue 153, R127): the easings, the move of the
// camera (eased, or a flight that zooms out on the way) and the first picture
// of the global graph, each cluster in turn from the largest.

const close = (value: number, expected: number): void => {
    expect(Math.abs(value - expected)).toBeLessThan(1e-6)
}

describe('the easings', () => {
    test('start at 0, end at 1 and only rise', () => {
        for (const ease of [easeOut, easeInOut]) {
            close(ease(0), 0)
            close(ease(1), 1)
            let last = 0
            for (let step = 1; step <= 20; step += 1) {
                const value = ease(step / 20)
                expect(value).toBeGreaterThanOrEqual(last)
                last = value
            }
        }
        close(easeInOut(0.5), 0.5)
        // An ease out has done most of the way at half its time.
        expect(easeOut(0.5)).toBeGreaterThan(0.9)
    })
})

describe('the move of the camera', () => {
    const tween = (fly: boolean): Tween => ({
        from: { scale: 2, panX: 0, panY: 0 },
        to: { scale: 2, panX: -2_000, panY: -1_000 },
        start: 100,
        duration: fly ? GRAPH_MOTION.fly : GRAPH_MOTION.ease,
        fly
    })

    test('starts where the camera was and ends where it goes, then says so', () => {
        for (const fly of [false, true]) {
            const start = cameraAt(tween(fly), 100, 800, 600)
            expect(start.done).toBe(false)
            close(start.camera.scale, 2)
            close(start.camera.panX, 0)
            const end = cameraAt(tween(fly), 100 + tween(fly).duration, 800, 600)
            expect(end.done).toBe(true)
            expect(end.camera).toEqual({ scale: 2, panX: -2_000, panY: -1_000 })
        }
    })

    test('a flight zooms out on the way, so both ends fit in the screen at its middle', () => {
        const middle = cameraAt(tween(true), 100 + GRAPH_MOTION.fly / 2, 800, 600)
        expect(middle.camera.scale).toBeLessThan(1)
        const eased = cameraAt(tween(false), 100 + GRAPH_MOTION.ease / 2, 800, 600)
        close(eased.camera.scale, 2)
    })
})

describe('the first picture of the global graph', () => {
    test('grows each cluster in turn from the largest, and ends', () => {
        const sizes = [10, 300, 0, 40]
        const first = grownParts(sizes, 1)
        expect(first).toBeDefined()
        // The largest starts first; an empty cluster never shows.
        expect(first?.of[1]).toBeGreaterThan(0)
        expect(first?.of[0]).toBe(0)
        expect(first?.of[2]).toBe(0)
        const later = grownParts(sizes, GRAPH_MOTION.introSpread)
        expect(later?.of[1]).toBe(1)
        expect(later?.of[3]).toBeGreaterThan(0)
        expect(later?.of[0]).toBe(0)
        expect(grownParts(sizes, GRAPH_MOTION.introSpread + GRAPH_MOTION.introEach)).toBeUndefined()
    })
})
