import { describe, expect, test } from 'bun:test'
import { expectLinear } from './speed.ts'
import { rejectionOf } from './test-stores.ts'

// The check of the growth of a time (issue 308), on work of a known growth.

/** Work of `steps` steps, which the compiler cannot leave out. */
function work(steps: number): number {
    let sum = 0
    for (let step = 0; step < steps; step += 1) {
        sum = (sum * 31 + step) % 1_000_003
    }
    return sum
}

describe('the check of the growth of a time (issue 308)', () => {
    test('passes work that grows with its size, also when it waits', async () => {
        await expectLinear((scale) => work(scale * 4_000_000))
        await expectLinear(async (scale) => {
            await Bun.sleep(1)
            return work(scale * 4_000_000)
        })
    })

    test('fails work that grows with the square of its size', async () => {
        expect(
            await rejectionOf(expectLinear((scale) => work(scale * scale * 6_000_000)))
        ).toContain('the time grows faster than the work')
    })
})
