import { describe, expect, test } from 'bun:test'
import { nextTurn, Parts, TURN_TIME } from './turns.ts'
import type { Turns } from './turns.ts'

// The turns of the interface in a long loop of a check (issue 151, R124).

/** Turns with a clock that the test sets, and a count of the turns given. */
function countedTurns(): Turns & { now: number; given: number } {
    const turns = {
        now: 0,
        given: 0,
        clock: () => turns.now,
        turn: () => {
            turns.given += 1
            return Promise.resolve()
        }
    }
    return turns
}

describe('the parts of a long loop', () => {
    test('give no turn before the time of a part passed, and one after it', async () => {
        const turns = countedTurns()
        const parts = new Parts(turns)
        turns.now = TURN_TIME - 1
        await parts.item()
        await parts.item()
        expect(turns.given).toBe(0)
        turns.now = TURN_TIME
        await parts.item()
        expect(turns.given).toBe(1)
        // The time of the next part counts from that turn.
        turns.now = 2 * TURN_TIME - 1
        await parts.item()
        expect(turns.given).toBe(1)
        turns.now = 2 * TURN_TIME
        await parts.item()
        expect(turns.given).toBe(2)
    })

    test('a part lasts about 50 ms: well under the 100 ms of a long block', () => {
        expect(TURN_TIME).toBeGreaterThanOrEqual(20)
        expect(TURN_TIME).toBeLessThanOrEqual(60)
    })

    test('the turn lets a task that waits run first', async () => {
        const order: string[] = []
        setTimeout(() => order.push('timer'), 0)
        // A message of a channel is not slowed in a hidden window, as a timer is.
        const channel = new MessageChannel()
        channel.port1.onmessage = () => {
            order.push('message')
            channel.port1.close()
        }
        channel.port2.postMessage(null)
        await nextTurn()
        await nextTurn()
        order.push('after the turns')
        expect(order.at(-1)).toBe('after the turns')
        expect(order).toContain('message')
    })
})
