// The motion of the graphs (issue 153, R127), for the canvas of `view.ts`:
// the durations, the easings, the move of the camera and the first picture
// of the global graph. A reader who asks for less motion gets none: the view
// asks `acceptsMotion()` before each animation, so a change of the setting
// counts at once. The wheel, a pinch and a finger stay direct: only the keys,
// the buttons, a filter and a search answer move the camera in a tween.

/** The durations of the motion of the graphs, in milliseconds. */
export const GRAPH_MOTION = {
    /** An eased zoom or pan of a key or a button, and the whole graph again. */
    ease: 260,
    /** The flight of the camera to a search answer: out, then in. */
    fly: 650,
    /** The light of a neighborhood, on and off. */
    lightOn: 140,
    lightOff: 220,
    /** The glide of the nodes when a phone turns. */
    turn: 520,
    /** The fade of the labels that a zoom shows. */
    labels: 180,
    /** The cross-fade of a change of a filter. */
    filter: 260,
    /** The first picture of the local graph: the neighbors spread out from the note. */
    localIntro: 420,
    /** The first picture of the global graph: the clusters start over this time, each grows in the next one. */
    introSpread: 450,
    introEach: 380
} as const

/** The setting of the reader, read once per page; its `matches` follows a change. */
let reduced: MediaQueryList | undefined

/** True when the reader accepts motion. */
export function acceptsMotion(): boolean {
    reduced ??= matchMedia('(prefers-reduced-motion: reduce)')
    return !reduced.matches
}

/** An exponential ease out, as the easing of the theme of Aurora. */
export function easeOut(part: number): number {
    return part >= 1 ? 1 : 1 - Math.pow(2, -10 * part)
}

/** An ease in and out, for a camera that flies. */
export function easeInOut(part: number): number {
    return part < 0.5 ? 4 * part * part * part : 1 - Math.pow(-2 * part + 2, 3) / 2
}

/** The value between 0 and 1. */
export function clamp01(value: number): number {
    return value < 0 ? 0 : value > 1 ? 1 : value
}

/** The value at a part of the way from one value to another. */
export function mix(from: number, to: number, part: number): number {
    return from + (to - from) * part
}

/** The place of the camera. */
export interface Camera {
    readonly scale: number
    readonly panX: number
    readonly panY: number
}

/** A move of the camera. */
export interface Tween {
    readonly from: Camera
    readonly to: Camera
    readonly start: number
    readonly duration: number
    /** True for a flight: the camera zooms out on the way, then in. */
    readonly fly: boolean
}

/**
 * The camera of a tween at a time, in a canvas of a size: the point of the
 * world in the middle moves in a line, the scale in its logarithm; a flight
 * zooms out so that both ends fit in the screen at its middle.
 */
export function cameraAt(
    tween: Tween,
    now: number,
    width: number,
    height: number
): { camera: Camera; done: boolean } {
    const part = clamp01((now - tween.start) / tween.duration)
    if (part >= 1) return { camera: tween.to, done: true }
    const eased = tween.fly ? easeInOut(part) : easeOut(part)
    const { from, to } = tween
    const middleX = width / 2
    const middleY = height / 2
    const fromX = (middleX - from.panX) / from.scale
    const fromY = (middleY - from.panY) / from.scale
    const toX = (middleX - to.panX) / to.scale
    const toY = (middleY - to.panY) / to.scale
    let logScale = mix(Math.log(from.scale), Math.log(to.scale), eased)
    if (tween.fly) {
        const distance = Math.hypot(toX - fromX, toY - fromY)
        const wide = Math.min(width, height) * 0.8
        const middle = Math.min(from.scale, to.scale, wide / Math.max(distance, 1e-6))
        const bump = Math.max(0, (Math.log(from.scale) + Math.log(to.scale)) / 2 - Math.log(middle))
        logScale -= bump * 4 * eased * (1 - eased)
    }
    const scale = Math.exp(logScale)
    return {
        camera: {
            scale,
            panX: middleX - mix(fromX, toX, eased) * scale,
            panY: middleY - mix(fromY, toY, eased) * scale
        },
        done: false
    }
}

/**
 * The first picture of the global graph at a time after its start: the part
 * of the whole, and the part of each cluster that has grown in, the largest
 * first (a cluster with no note shown stays out); nothing once it is whole.
 */
export function grownParts(
    sizes: readonly number[],
    elapsed: number
): { part: number; of: Float32Array } | undefined {
    const order = sizes
        .map((_, cluster) => cluster)
        .filter((cluster) => (sizes[cluster] ?? 0) > 0)
        .sort((one, two) => (sizes[two] ?? 0) - (sizes[one] ?? 0) || one - two)
    const step = order.length > 1 ? GRAPH_MOTION.introSpread / (order.length - 1) : 0
    const of = new Float32Array(sizes.length)
    order.forEach((cluster, index) => {
        of[cluster] = clamp01((elapsed - index * step) / GRAPH_MOTION.introEach)
    })
    const part = clamp01(elapsed / (GRAPH_MOTION.introSpread + GRAPH_MOTION.introEach))
    return part >= 1 ? undefined : { part, of }
}

/**
 * A tween after a change of the size of the canvas that is no turn of the
 * screen (the bar of the browser of a phone): both of its ends move as the
 * camera does (`resized()` of `transform.ts`), so the camera goes on from
 * where it shows and does not jump.
 */
export function reaimed(tween: Tween, move: (camera: Camera) => Camera): Tween {
    return { ...tween, from: move(tween.from), to: move(tween.to) }
}
