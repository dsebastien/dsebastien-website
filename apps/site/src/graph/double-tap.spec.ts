import { describe, expect, test } from 'bun:test'
import { DOUBLE_TAP_MS, DOUBLE_TAP_SLOP, isSecondTap } from './double-tap.ts'

// Issue 206: a double click or a double tap on a node opens its note.
describe('the second tap of a double tap', () => {
    const first = { node: 3, time: 1_000, x: 100, y: 80 }

    test('is on the same node, soon and near', () => {
        expect(isSecondTap(first, { node: 3, time: 1_300, x: 104, y: 83 })).toBe(true)
        expect(isSecondTap(first, { node: 3, time: 1_000 + DOUBLE_TAP_MS, x: 100, y: 80 })).toBe(
            true
        )
    })

    test('is not a tap on another node, too late, too far, or with no first tap', () => {
        expect(isSecondTap(first, { node: 4, time: 1_200, x: 100, y: 80 })).toBe(false)
        expect(isSecondTap(first, { node: 3, time: 1_001 + DOUBLE_TAP_MS, x: 100, y: 80 })).toBe(
            false
        )
        expect(
            isSecondTap(first, { node: 3, time: 1_200, x: 100 + DOUBLE_TAP_SLOP + 1, y: 80 })
        ).toBe(false)
        expect(isSecondTap(undefined, { node: 3, time: 1_200, x: 100, y: 80 })).toBe(false)
    })

    test('is not a tap from before the first one', () => {
        expect(isSecondTap(first, { node: 3, time: 900, x: 100, y: 80 })).toBe(false)
    })
})
