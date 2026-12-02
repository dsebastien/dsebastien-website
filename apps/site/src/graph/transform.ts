// The rules of the transform of a graph picture (issue 150, R122), apart
// from the canvas so that a test can run them.

/** The transform of a picture: a screen point is (x * scale + panX, y * scale + panY). */
export interface Transform {
    readonly scale: number
    readonly panX: number
    readonly panY: number
}

/** A size of the canvas, in CSS pixels, with the scale that shows the whole graph in it. */
export interface Frame {
    readonly width: number
    readonly height: number
    readonly fit: number
}

/**
 * The transform after a change of the size of the canvas (a full screen, a
 * turn of a phone, a bar of the browser): the zoom stays the same against
 * the scale that shows the whole graph, and the point of the graph in the
 * middle stays in the middle. A change and its way back give the same
 * transform.
 */
export function resized(transform: Transform, before: Frame, after: Frame): Transform {
    const middleX = (before.width / 2 - transform.panX) / transform.scale
    const middleY = (before.height / 2 - transform.panY) / transform.scale
    const scale = (transform.scale / before.fit) * after.fit
    return {
        scale,
        panX: after.width / 2 - middleX * scale,
        panY: after.height / 2 - middleY * scale
    }
}

/** What a wheel over a picture can see. */
export interface WheelState {
    /** True when the picture zooms on every wheel (the global graph). */
    readonly always: boolean
    /** True when the canvas has the focus (a click gives it). */
    readonly focused: boolean
    /** True when Ctrl is held: a pinch of a trackpad sends it. */
    readonly ctrl: boolean
    /** True when the picture is full screen or covers the window. */
    readonly full: boolean
}

/**
 * True when a wheel zooms the picture. The local graph sits in the page: a
 * wheel over it scrolls the page, unless the reader chose the picture.
 */
export function wheelZooms(state: WheelState): boolean {
    return state.always || state.focused || state.ctrl || state.full
}

/** One step of a zoom of a key or a button: in by this factor, out by its inverse. */
export const ZOOM_STEP = 1.25

/** One step of an arrow key, in pixels of the screen. */
export const PAN_STEP = 60

/** The factor of a zoom for one event of a wheel: a turn down is a step away. */
export function wheelFactor(deltaY: number, deltaMode: number): number {
    return Math.exp(-deltaY * (deltaMode === 1 ? 0.05 : 0.002))
}
