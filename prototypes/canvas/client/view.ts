// The view of a board that a reader moves (prototype of issue 82): which
// part of the canvas its box shows. Plain numbers, no DOM: the script of the
// page (`pan-zoom.ts`) writes the result as the `viewBox` of the picture.

export interface Size {
    readonly width: number
    readonly height: number
}

export interface Frame extends Size {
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
export const SCALE_LIMITS = { minimum: 0.1, maximum: 4 } as const

function limited(scale: number): number {
    return Math.min(SCALE_LIMITS.maximum, Math.max(SCALE_LIMITS.minimum, scale))
}

/** The view that shows the whole frame in the middle of the box, never larger than its own size. */
export function fit(frame: Frame, box: Size): View {
    const scale = limited(Math.min(box.width / frame.width, box.height / frame.height, 1))
    return {
        x: frame.x - (box.width / scale - frame.width) / 2,
        y: frame.y - (box.height / scale - frame.height) / 2,
        scale
    }
}

/** The view after a zoom by `factor`: the point of the canvas under `point` of the box stays there. */
export function zoomAt(view: View, point: { x: number; y: number }, factor: number): View {
    const scale = limited(view.scale * factor)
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
