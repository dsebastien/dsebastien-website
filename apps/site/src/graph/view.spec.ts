import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { GraphView, type ViewColors, type ViewGraph } from './view.ts'

// The picture of a graph (issue 152): a change of the size of the canvas
// clears it, so the view draws again in the same callback, before the
// browser paints, and never leaves a cleared canvas waiting for a frame. A
// returning visitor of the preview host got an empty graph when no frame came
// after that change. The canvas, its context and the observers are fakes.

/** A context that accepts every call and every property. */
function fakeContext(): CanvasRenderingContext2D {
    const call = (): { width: number } => ({ width: 10 })
    const own: Record<string, unknown> = {}
    return new Proxy(own, {
        get: (target, key): unknown =>
            typeof key === 'string' && key in target ? target[key] : call,
        set: (target, key, value: unknown) => {
            if (typeof key === 'string') target[key] = value
            return true
        }
    }) as unknown as CanvasRenderingContext2D
}

let box = { width: 800, height: 400 }
let resize: (() => void) | undefined
let frames: (() => void)[] = []
const saved = new Map<string, unknown>()

beforeEach(() => {
    box = { width: 800, height: 400 }
    resize = undefined
    frames = []
    const globals: Record<string, unknown> = {
        window: { devicePixelRatio: 1 },
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame: (callback: () => void) => frames.push(callback),
        cancelAnimationFrame: () => undefined,
        Path2D: class {
            moveTo(): void {}
            lineTo(): void {}
            arc(): void {}
        },
        ResizeObserver: class {
            constructor(callback: () => void) {
                resize = callback
            }
            observe(): void {}
            disconnect(): void {}
        }
    }
    for (const [name, value] of Object.entries(globals)) {
        saved.set(name, Reflect.get(globalThis, name))
        Reflect.set(globalThis, name, value)
    }
})

afterEach(() => {
    for (const [name, value] of saved) Reflect.set(globalThis, name, value)
    saved.clear()
})

/** A canvas of the size of `box`. */
function fakeCanvas(): HTMLCanvasElement {
    const context = fakeContext()
    return {
        width: 0,
        height: 0,
        dataset: {},
        style: {},
        getContext: () => context,
        getBoundingClientRect: () => ({ ...box, left: 0, top: 0 }),
        addEventListener: () => undefined
    } as unknown as HTMLCanvasElement
}

const COLORS: ViewColors = {
    families: ['#000001'],
    edge: '#000002',
    text: '#000003',
    halo: '#000004',
    selected: '#000005',
    disc: '#000006',
    surface: '#000007'
}

/** Three nodes in a line, in one cluster: a map, as the global graph. */
const GRAPH: ViewGraph = {
    count: 3,
    x: Float32Array.from([-100, 0, 100]),
    y: Float32Array.from([0, 0, 0]),
    color: new Uint8Array(3),
    edges: Uint32Array.from([0, 1, 1, 2]),
    label: (node) => `Note ${String(node)}`,
    clusters: {
        of: new Uint16Array(3),
        discs: [{ label: 1, x: 0, y: 0, radius: 120, tallX: 0, tallY: 0 }],
        label: () => 'Cluster',
        tallX: Float32Array.from([0, 0, 0]),
        tallY: Float32Array.from([-100, 0, 100])
    }
}

describe('the picture of a graph', () => {
    test('draws again at once when the canvas changes its size, with no frame', () => {
        const canvas = fakeCanvas()
        new GraphView(canvas, GRAPH, { movable: true, colors: () => COLORS })
        const first = canvas.dataset['graphZoom']
        expect(first).toBeDefined()
        // The page settles: the canvas grows, which clears it.
        box = { width: 1600, height: 870 }
        resize?.()
        expect(canvas.width).toBe(1600)
        expect(canvas.dataset['graphZoom']).not.toBe(first)
        // Nothing waits for a frame that may never come.
        for (const frame of frames.splice(0)) frame()
        expect(Number(canvas.dataset['graphZoom'])).toBeGreaterThan(Number(first))
    })
})
