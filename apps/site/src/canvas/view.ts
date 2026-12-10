import type { Transform } from '../graph/transform.ts'

// The view of a board that a reader moves (issue 167, D15, D28): which part
// of the canvas its picture shows. Plain numbers, no DOM: the module of the
// board (`board.ts`) writes the result as the `viewBox` of the picture, so
// the cards stay sharp at every scale and no `style` attribute is written.
// A view is the transform of the graphs (`graph/transform.ts`): a point of
// the canvas is at (x * scale + panX, y * scale + panY) in the box of the
// picture, so the rule of a resize of the graphs holds for a board too.

/** The frame of a canvas: the `viewBox` of its static board. */
export interface CanvasFrame {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
}

/** The size of the picture on the screen, in CSS pixels. */
export interface Box {
    readonly width: number
    readonly height: number
}

export interface Point {
    readonly x: number
    readonly y: number
}

/** The smallest and the largest scale of a view. */
export interface Limits {
    readonly minimum: number
    readonly maximum: number
}

/** The largest view: four times the size of the canvas. */
const LARGEST = 4

/** How far a pointer moves before its press is a drag (D28): a click on a link stays a click. */
export const DRAG_START = 5

/**
 * How long the hint of one finger shows, in milliseconds (issue 189, a
 * decision of the author): after a drag of one finger out of the full
 * screen, which scrolls the page, a line over the board says to use two
 * fingers or the full screen, as maps do.
 */
export const HINT_MS = 3000

/** The text of the hint of one finger (issue 189). */
export const HINT = 'Use two fingers to move the canvas, or open it in full screen'

/** The view that shows the whole canvas in the middle of the box: the static board. */
export function fitOf(frame: CanvasFrame, box: Box): Transform {
    const scale = Math.min(box.width / frame.width, box.height / frame.height)
    return {
        scale,
        panX: box.width / 2 - (frame.x + frame.width / 2) * scale,
        panY: box.height / 2 - (frame.y + frame.height / 2) * scale
    }
}

/** The smallest view is the whole canvas, the largest four times its size. */
export function limitsOf(frame: CanvasFrame, box: Box): Limits {
    const whole = fitOf(frame, box).scale
    return { minimum: whole, maximum: Math.max(LARGEST, whole) }
}

/**
 * The view after a zoom by a factor: the point of the canvas under `point`
 * stays there. At the smallest scale the view is the whole canvas again.
 */
export function zoomedAt(
    view: Transform,
    point: Point,
    factor: number,
    frame: CanvasFrame,
    box: Box
): Transform {
    const limits = limitsOf(frame, box)
    const scale = Math.min(limits.maximum, Math.max(limits.minimum, view.scale * factor))
    if (scale <= limits.minimum) return fitOf(frame, box)
    return {
        scale,
        panX: point.x - ((point.x - view.panX) * scale) / view.scale,
        panY: point.y - ((point.y - view.panY) * scale) / view.scale
    }
}

/** The view after the picture moved by a distance of the screen. */
export function movedBy(view: Transform, dx: number, dy: number): Transform {
    return { scale: view.scale, panX: view.panX + dx, panY: view.panY + dy }
}

/** The view with a part of the canvas still in its box: a fifth of the box, on each side, shows it. */
export function keptOf(view: Transform, frame: CanvasFrame, box: Box): Transform {
    const within = (pan: number, start: number, size: number, room: number): number => {
        // The canvas spans [start * scale + pan, (start + size) * scale + pan] on the screen.
        const low = room * 0.2 - (start + size) * view.scale
        const high = room * 0.8 - start * view.scale
        return Math.min(Math.max(pan, Math.min(low, high)), Math.max(low, high))
    }
    return {
        scale: view.scale,
        panX: within(view.panX, frame.x, frame.width, box.width),
        panY: within(view.panY, frame.y, frame.height, box.height)
    }
}

/** True when a zoom by this factor changes the view: at an end of the range the wheel scrolls the page. */
export function canZoom(view: Transform, factor: number, limits: Limits): boolean {
    return factor > 1 ? view.scale < limits.maximum : view.scale > limits.minimum
}

/** The `viewBox` of the picture for a view in a box. */
export function viewBoxOf(view: Transform, box: Box): string {
    const round = (value: number): string => String(Math.round(value * 100) / 100 + 0)
    return [
        -view.panX / view.scale,
        -view.panY / view.scale,
        box.width / view.scale,
        box.height / view.scale
    ]
        .map(round)
        .join(' ')
}

/**
 * What fingers on a board move (D28): two fingers move and zoom the board;
 * one finger scrolls the page, but in the full screen, where no page is left
 * to scroll, it moves the board.
 */
export function fingersMove(fingers: number, full: boolean): 'board' | 'page' {
    return fingers >= 2 || (fingers === 1 && full) ? 'board' : 'page'
}

/**
 * The scale from which a card shows its text (D22): the text of a card, of
 * 14 units, is then about 10 px on the screen. Below it, the far view: the
 * title of each card.
 */
export const NEAR = 0.7

/**
 * The view that flies to a card (D22): the card fits the box with a margin,
 * at least near (its text shows) and at most the largest view. A card that is
 * then larger than the box shows its top and its left side.
 */
export function flownTo(card: CanvasFrame, frame: CanvasFrame, box: Box): Transform {
    const scale = Math.min(
        limitsOf(frame, box).maximum,
        Math.max(NEAR, 0.9 * Math.min(box.width / card.width, box.height / card.height))
    )
    const place = (start: number, size: number, room: number): number =>
        size * scale > room ? room * 0.05 - start * scale : room / 2 - (start + size / 2) * scale
    return {
        scale,
        panX: place(card.x, card.width, box.width),
        panY: place(card.y, card.height, box.height)
    }
}
