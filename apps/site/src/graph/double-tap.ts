// The double tap and the double click of a node of a graph (issue 206): a
// rule of its own module, so the board of a canvas, which shares
// `transform.ts`, loads none of its bytes.

/** A tap or a click on a node: the node, the time of the event and its place. */
export interface Tap {
    readonly node: number
    readonly time: number
    readonly x: number
    readonly y: number
}

/** The longest time, in milliseconds, between the two taps of a double tap. */
export const DOUBLE_TAP_MS = 500

/** The farthest distance, in CSS pixels, between the two taps of a double tap. */
export const DOUBLE_TAP_SLOP = 24

/**
 * True when a tap or a click is the second of a double tap or a double click
 * on one node (issue 206): the same node, soon enough and near enough.
 */
export function isSecondTap(first: Tap | undefined, second: Tap): boolean {
    return (
        first !== undefined &&
        first.node === second.node &&
        second.time - first.time >= 0 &&
        second.time - first.time <= DOUBLE_TAP_MS &&
        Math.hypot(second.x - first.x, second.y - first.y) <= DOUBLE_TAP_SLOP
    )
}
