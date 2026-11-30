import { describe, expect, test } from 'bun:test'
import { fixedCos, fixedLog, fixedSin } from './fixed-math.ts'

// The logarithm, the sine and the cosine of the layout (issue 152): the four
// operations only, so every engine gives the same bits.

describe('the fixed functions of the layout', () => {
    test('give the natural logarithm', () => {
        for (const value of [1e-9, 0.001, 0.5, 1, 1.5, 2, Math.E, 10, 1234.5, 119_488, 1e12]) {
            expect(Math.abs(fixedLog(value) - Math.log(value))).toBeLessThan(1e-12)
        }
        expect(fixedLog(1)).toBe(0)
        expect(fixedLog(0)).toBe(-Infinity)
        expect(Number.isNaN(fixedLog(-1))).toBe(true)
    })

    test('give the sine and the cosine, also of a large angle', () => {
        for (let step = -400; step <= 400; step += 1) {
            const angle = step * 0.137
            expect(Math.abs(fixedSin(angle) - Math.sin(angle))).toBeLessThan(1e-12)
            expect(Math.abs(fixedCos(angle) - Math.cos(angle))).toBeLessThan(1e-12)
        }
        expect(fixedSin(0)).toBe(0)
        expect(fixedCos(0)).toBe(1)
    })

    test('give the same value for the same input', () => {
        expect(fixedLog(7.25)).toBe(fixedLog(7.25))
        expect(fixedSin(20_731 * 2.399963229728653)).toBe(fixedSin(20_731 * 2.399963229728653))
    })
})
