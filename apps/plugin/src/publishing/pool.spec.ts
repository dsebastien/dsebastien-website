import { describe, expect, test } from 'bun:test'
import { rejectionOf } from '@dsebastien-website/testing'
import { eachInPool, mapInPool, mapWithinWeight, POOL_LIMIT } from './pool.ts'

// The pool of the reads of a run (issue 151): a file operation costs about
// 0.5 ms in Obsidian, so the reads of a check run side by side, with the
// results in the order of the inputs.

/** A task whose end the test decides, and a count of the tasks that run at once. */
function gate() {
    const waiting = new Map<number, () => void>()
    let running = 0
    let most = 0
    const started: number[] = []
    const task = async (item: number): Promise<string> => {
        started.push(item)
        running += 1
        most = Math.max(most, running)
        await new Promise<void>((resolve) => waiting.set(item, resolve))
        running -= 1
        return `result ${String(item)}`
    }
    return {
        task,
        started,
        most: () => most,
        end: (item: number) => waiting.get(item)?.(),
        endAll: () => {
            for (const resolve of waiting.values()) {
                resolve()
            }
        }
    }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('mapInPool', () => {
    test('gives the results in the order of the inputs, also when the tasks end in another order', async () => {
        const items = [1, 2, 3, 4, 5]
        const result = mapInPool(
            items,
            async (item) => {
                await new Promise((resolve) => setTimeout(resolve, (6 - item) * 5))
                return item * 10
            },
            3
        )

        expect(await result).toEqual([10, 20, 30, 40, 50])
    })

    test('runs at most the limit at once, and starts the next task when one ends', async () => {
        const items = Array.from({ length: 10 }, (_, index) => index)
        const { task, started, most, end, endAll } = gate()

        const result = mapInPool(items, task, 4)
        await tick()
        expect(started).toEqual([0, 1, 2, 3])
        end(0)
        await tick()
        await tick()
        expect(started).toEqual([0, 1, 2, 3, 4])
        const ending = setInterval(endAll, 1)
        await result
        clearInterval(ending)

        expect(most()).toBe(4)
    })

    test('the limit of the runs is about 32', () => {
        expect(POOL_LIMIT).toBe(32)
    })

    test('the first error in the order of the inputs stops the rest, and is thrown', async () => {
        const items = Array.from({ length: 100 }, (_, index) => index)
        const started: number[] = []
        const result = mapInPool(
            items,
            async (item) => {
                started.push(item)
                // A later item fails first in time: the error of item 3 is
                // the one that a loop of one read at a time throws.
                await new Promise((resolve) => setTimeout(resolve, item === 3 ? 20 : 1))
                if (item === 3 || item === 5) {
                    throw new Error(`item ${String(item)} failed`)
                }
                return item
            },
            8
        )

        expect(await rejectionOf(result)).toContain('item 3 failed')
        await result.catch(() => undefined)
        // No task starts after the error: the pool waits for the running ones.
        expect(Math.max(...started)).toBeLessThan(20)
    })

    test('a task that throws at once is an error of its item', async () => {
        const result = mapInPool([1, 2], (item) => {
            if (item === 2) {
                throw new Error('at once')
            }
            return Promise.resolve(item)
        })

        expect(await rejectionOf(result)).toContain('at once')
    })

    test('an empty list gives an empty list', async () => {
        expect(await mapInPool([], () => Promise.resolve(1))).toEqual([])
    })
})

describe('eachInPool', () => {
    test('gives each result in the order of the inputs, and holds at most the limit of results', async () => {
        const items = Array.from({ length: 20 }, (_, index) => index)
        let ended = 0
        let consumed = 0
        let held = 0
        const order: number[] = []

        await eachInPool(
            items,
            async (item) => {
                await new Promise((resolve) => setTimeout(resolve, (item * 7) % 5))
                ended += 1
                held = Math.max(held, ended - consumed)
                return item
            },
            (result, index) => {
                expect(result).toBe(index)
                order.push(result)
                consumed += 1
            },
            4
        )

        expect(order).toEqual(items)
        // The results that wait for their turn, with the one taken now.
        expect(held).toBeLessThanOrEqual(5)
    })

    test('an error of the taker stops the rest and is thrown', async () => {
        const items = Array.from({ length: 50 }, (_, index) => index)
        let last = -1
        const result = eachInPool(
            items,
            (item) => {
                last = Math.max(last, item)
                return Promise.resolve(item)
            },
            (item) => {
                if (item === 2) {
                    throw new Error('two entries have the path')
                }
            },
            4
        )

        expect(await rejectionOf(result)).toContain('two entries have the path')
        await result.catch(() => undefined)
        expect(last).toBeLessThan(10)
    })
})

// An attachment can have 100 MB (issue 151): the hashes are read with a bound
// on the bytes that the reads hold at once, one file alone always allowed.
describe('mapWithinWeight', () => {
    test('holds at most the weight of the bound at once, and a heavier item alone', async () => {
        const weights = [30, 30, 30, 100, 10, 10, 50, 5]
        let held = 0
        let most = 0
        let alone = true
        const result = await mapWithinWeight(
            weights.map((weight, index) => ({ weight, index })),
            (item) => item.weight,
            64,
            async (item) => {
                held += item.weight
                most = Math.max(most, held)
                if (item.weight > 64 && held !== item.weight) {
                    alone = false
                }
                await new Promise((resolve) => setTimeout(resolve, 5))
                held -= item.weight
                return item.index
            }
        )

        expect(result).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
        expect(alone).toBe(true)
        expect(most).toBe(100)
    })

    test('never holds more than the bound for items under it', async () => {
        let held = 0
        let most = 0
        await mapWithinWeight(
            Array.from({ length: 40 }, (_, index) => (index % 4) * 10 + 5),
            (weight) => weight,
            64,
            async (weight) => {
                held += weight
                most = Math.max(most, held)
                await new Promise((resolve) => setTimeout(resolve, 2))
                held -= weight
                return weight
            }
        )

        expect(most).toBeLessThanOrEqual(64)
        expect(most).toBeGreaterThan(35)
    })
})
