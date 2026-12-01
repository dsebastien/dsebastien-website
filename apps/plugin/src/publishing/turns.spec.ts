import { describe, expect, test } from 'bun:test'
import { nextTurn, PART_SIZE, Parts } from './turns.ts'

// The turns of the interface in a long loop of a check (issue 151, R124).

describe('the parts of a long loop', () => {
    test('give the interface its turn after each part of items, and not before', async () => {
        let turns = 0
        const parts = new Parts(() => {
            turns += 1
            return Promise.resolve()
        }, 3)
        for (let index = 0; index < 7; index += 1) {
            await parts.item()
        }
        expect(turns).toBe(2)
    })

    test('a part is small enough for 20,000 notes in parts of about 100 ms', () => {
        expect(PART_SIZE).toBeGreaterThanOrEqual(100)
        expect(PART_SIZE).toBeLessThanOrEqual(1000)
    })

    test('the turn lets a timer that waits run first', async () => {
        const order: string[] = []
        setTimeout(() => order.push('timer'), 0)
        await nextTurn()
        order.push('after the turn')
        expect(order).toEqual(['timer', 'after the turn'])
    })
})
