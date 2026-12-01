// The view of a board that a reader moves (prototype of issue 82): which
// part of the canvas its box shows, and the rules of the wheel, of a drag and
// of the fingers (decision D28 of the design note). Plain numbers, no DOM:
// the script of the page (`pan-zoom.ts`) writes the result as the `viewBox`
// of the picture.

export interface Size {
    readonly width: number
    readonly height: number
}

export interface Frame extends Size {
    readonly x: number
    readonly y: number
}

export interface Point {
    readonly x: number
    readonly y: number
}

/** A view: the point of the canvas at the top left of the box, and the pixels of the screen per pixel of the canvas. */
export interface View {
    readonly x: number
    readonly y: number
    readonly scale: number
}

/** The smallest and the largest scale of a view. */
export interface Limits {
    readonly minimum: number
    readonly maximum: number
}

/** The largest scale of a view: four times the size of the canvas. */
const LARGEST = 4

/** The view that shows the whole frame in the middle of the box, never larger than its own size. */
export function fit(frame: Frame, box: Size): View {
    const scale = Math.min(box.width / frame.width, box.height / frame.height, 1)
    return {
        x: frame.x - (box.width / scale - frame.width) / 2,
        y: frame.y - (box.height / scale - frame.height) / 2,
        scale
    }
}

/**
 * The limits of the scale: the whole canvas in its box is the smallest view
 * (a canvas of 12,000 px is then at one eighth of its size), and four times
 * the size of the canvas the largest.
 */
export function limitsOf(frame: Frame, box: Size): Limits {
    const whole = fit(frame, box).scale
    return { minimum: whole, maximum: Math.max(LARGEST, whole) }
}

/** The view after a zoom by `factor`: the point of the canvas under `point` of the box stays there. */
export function zoomAt(view: View, point: Point, factor: number, limits: Limits): View {
    const scale = Math.min(limits.maximum, Math.max(limits.minimum, view.scale * factor))
    return {
        x: view.x + point.x / view.scale - point.x / scale,
        y: view.y + point.y / view.scale - point.y / scale,
        scale
    }
}

/** The view after the picture moved by a distance of the screen. */
export function moved(view: View, dx: number, dy: number): View {
    return { x: view.x - dx / view.scale, y: view.y - dy / view.scale, scale: view.scale }
}

/**
 * The view with a part of the canvas still in its box: a drag never loses
 * the canvas. A fifth of the box, on each side, always shows the frame.
 */
export function kept(view: View, frame: Frame, box: Size): View {
    const width = box.width / view.scale
    const height = box.height / view.scale
    const within = (value: number, low: number, high: number): number =>
        Math.min(Math.max(value, Math.min(low, high)), Math.max(low, high))
    return {
        x: within(view.x, frame.x - width * 0.8, frame.x + frame.width - width * 0.2),
        y: within(view.y, frame.y - height * 0.8, frame.y + frame.height - height * 0.2),
        scale: view.scale
    }
}

/** The view in a box of another size: its middle stays in the middle. */
export function resized(view: View, from: Size, to: Size): View {
    return {
        x: view.x + (from.width - to.width) / (2 * view.scale),
        y: view.y + (from.height - to.height) / (2 * view.scale),
        scale: view.scale
    }
}

/** The `viewBox` of the picture for a view in a box. */
export function viewBoxOf(view: View, box: Size): string {
    const round = (value: number): string => String(Math.round(value * 100) / 100 + 0)
    return [view.x, view.y, box.width / view.scale, box.height / view.scale].map(round).join(' ')
}

// The rules of the gestures (D28), the same as the graphs of the site (R115, R122).

/** How far a pointer moves before its press is a drag, in pixels: a click on a link stays a click. */
export const DRAG_START = 5

/** What the board is on its page: the content of the page, or an embed in the text of a note. */
export type Form = 'page' | 'embed'

/** The state of a board when a wheel turns over it. */
export interface WheelState {
    readonly form: Form
    /** The board has the focus: a click gave it. */
    readonly focused: boolean
    readonly fullScreen: boolean
    /** The control key is held: a pinch on a trackpad comes so. */
    readonly control: boolean
}

/**
 * True when a wheel over the board zooms it. On the page of a canvas it
 * always does. In a note, the wheel scrolls the page, unless the board has
 * the focus, the control key is held or the board fills the screen: an embed
 * never traps the scroll of its page.
 */
export function wheelZooms(state: WheelState): boolean {
    return state.form === 'page' || state.focused || state.fullScreen || state.control
}

/** The factor of a zoom for one event of a wheel: a turn down is a step away from the canvas. */
export function wheelFactor(deltaY: number, deltaMode: number, control: boolean): number {
    const pixels = deltaY * (deltaMode === 1 ? 33 : deltaMode === 2 ? 400 : 1)
    // A pinch on a trackpad sends many small steps: each one counts more.
    const speed = control && Math.abs(pixels) < 50 ? 0.01 : 0.002
    return Math.exp(-Math.max(-300, Math.min(300, pixels)) * speed)
}

/**
 * True when a zoom by this factor changes the view. At an end of its range
 * the wheel is not for the board: the page scrolls, so the wheel is never
 * stuck over a board that cannot move.
 */
export function canZoom(view: View, factor: number, limits: Limits): boolean {
    return factor > 1 ? view.scale < limits.maximum : view.scale > limits.minimum
}

/**
 * What fingers on the board move: two fingers move and zoom the board; one
 * finger scrolls the page, but in the full screen, where no page is left to
 * scroll, it moves the board.
 */
export function fingersMove(fingers: number, fullScreen: boolean): 'board' | 'page' {
    return fingers >= 2 || (fingers === 1 && fullScreen) ? 'board' : 'page'
}
