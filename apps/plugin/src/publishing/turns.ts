// The turns of the interface in a long loop of a check (issue 151, decision
// R124). Obsidian runs the plugin in the thread of its window: a loop over
// 20,000 entries with no await holds the window for seconds. Such a loop
// gives the window its turn after each part of its items. Nothing that a
// loop gives depends on the turns: only when it runs.

/** Gives the interface its turn: the loop goes on after the tasks that wait (a draw, a key). */
export type Turn = () => Promise<void>

/** A turn of the event loop: a timer of no delay, after the tasks that wait. */
export const nextTurn: Turn = () =>
    new Promise((resolve) => {
        setTimeout(resolve, 0)
    })

/**
 * The items of one part: about 0.15 ms an entry of the manifest in the
 * window of Obsidian, so a part stays well under 100 ms.
 */
export const PART_SIZE = 400

/** Counts the items of a long loop, and gives the interface its turn after each part. */
export class Parts {
    #count = 0

    constructor(
        readonly turn: Turn = nextTurn,
        readonly size: number = PART_SIZE
    ) {}

    /** Counts one item; after each `size` items, waits for a turn of the interface. */
    async item(): Promise<void> {
        this.#count += 1
        if (this.#count % this.size === 0) {
            await this.turn()
        }
    }
}
