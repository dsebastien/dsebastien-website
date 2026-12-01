// The turns of the interface in a long loop of a check (issue 151, decision
// R124). Obsidian runs the plugin in the thread of its window: a loop over
// 20,000 entries with no await holds the window for seconds. Such a loop
// gives the window its turn when a part of it lasted `TURN_TIME`. Nothing
// that a loop gives depends on the turns or on the clock: only when it runs.

/** Gives the interface its turn: the loop goes on after the tasks that wait (a draw, a key). */
export type Turn = () => Promise<void>

/** A clock in milliseconds, for the length of a part only. */
export type Clock = () => number

/** How a long loop gives its turns: the tests give their own. */
export interface Turns {
    readonly turn: Turn
    readonly clock: Clock
}

/**
 * A turn of the event loop: a message of a channel, which a hidden or
 * minimized window does not slow as it slows a timer; a timer of no delay
 * where there is no channel.
 */
export const nextTurn: Turn = () =>
    new Promise((resolve) => {
        if (typeof MessageChannel !== 'function') {
            setTimeout(resolve, 0)
            return
        }
        const channel = new MessageChannel()
        channel.port1.onmessage = () => {
            channel.port1.close()
            resolve()
        }
        channel.port2.postMessage(null)
    })

/** The turns of a check: the turn of the event loop and the clock of the window. */
export const WINDOW_TURNS: Turns = { turn: nextTurn, clock: () => performance.now() }

/** The time of one part of a loop, in milliseconds: a block stays well under 100 ms. */
export const TURN_TIME = 50

/** Counts the items of a long loop, and gives the interface its turn when a part lasted `TURN_TIME`. */
export class Parts {
    #last: number

    constructor(readonly turns: Turns = WINDOW_TURNS) {
        this.#last = turns.clock()
    }

    /** One item done; when the part lasted `TURN_TIME`, waits for a turn of the interface. */
    async item(): Promise<void> {
        if (this.turns.clock() - this.#last >= TURN_TIME) {
            await this.turns.turn()
            this.#last = this.turns.clock()
        }
    }
}
