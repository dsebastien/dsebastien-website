import { describe, expect, test } from 'bun:test'
import {
    fileName,
    linesOf,
    messageOf,
    numberMark,
    paintOf,
    pngLimits,
    pngSize,
    xml
} from './export-rules.ts'

describe('the size of the PNG of a canvas', () => {
    const desktop = pngLimits(false)
    const phone = pngLimits(true)

    test('a canvas that fits is drawn at two times its size', () => {
        expect(pngSize({ width: 1876, height: 1056 }, desktop)).toEqual({
            scale: 2,
            width: 3752,
            height: 2112,
            small: false
        })
    })

    test('a canvas of 12,000 px keeps the largest picture that every desktop browser draws', () => {
        const size = pngSize({ width: 12_854, height: 12_340 }, desktop)
        expect(size.width * size.height).toBeLessThanOrEqual(64_000_000)
        expect(size.width).toBe(8164)
        expect(size.scale).toBeCloseTo(0.635, 2)
        expect(size.small).toBe(false)
    })

    test('on a phone the same canvas is small, and the message will say it', () => {
        const size = pngSize({ width: 12_854, height: 12_340 }, phone)
        expect(size.width * size.height).toBeLessThanOrEqual(16_000_000)
        expect(size.scale).toBeCloseTo(0.318, 2)
        expect(size.small).toBe(true)
    })

    test('a long and thin canvas stops at the longest side of the browser', () => {
        const size = pngSize({ width: 40_000, height: 500 }, desktop)
        expect(size.width).toBe(16_384)
        expect(size.height).toBe(204)
    })
})

describe('the message of an export', () => {
    const size = { scale: 2, width: 3752, height: 2112, small: false }

    test('says what was copied, with the size of a PNG', () => {
        expect(messageOf({ kind: 'copied-png', size })).toBe('Copied as PNG (3,752 × 2,112 px).')
        expect(messageOf({ kind: 'downloaded-svg' })).toBe('Downloaded as SVG.')
    })

    test('says when a PNG is smaller than the canvas, and what keeps the details', () => {
        const message = messageOf({
            kind: 'downloaded-png',
            size: { scale: 0.318, width: 4087, height: 3924, small: true }
        })
        expect(message).toContain('at 32 percent of the size of the canvas')
        expect(message).toContain('The SVG keeps every detail.')
    })

    test('says that the source went to the clipboard when the browser copies no SVG picture', () => {
        expect(messageOf({ kind: 'copied-svg-source' })).toContain('as text')
    })

    test('says what to do when a copy cannot work', () => {
        expect(messageOf({ kind: 'no-clipboard', format: 'png' })).toContain('Use Download PNG.')
        expect(messageOf({ kind: 'copy-refused', format: 'svg' })).toContain('Use Download SVG.')
        expect(messageOf({ kind: 'too-large', format: 'png' })).toContain('Use the SVG.')
    })
})

describe('the parts of the picture', () => {
    test('a file name keeps the title, without what a file name cannot hold', () => {
        expect(fileName('Garden plan', 'svg')).toBe('Garden plan.svg')
        expect(fileName('Beds: north/south?', 'png')).toBe('Beds north south.png')
        expect(fileName('..', 'png')).toBe('canvas.png')
    })

    test('a text of a card is never markup of the picture', () => {
        expect(xml('<script>a && "b"</script>')).toBe(
            '&lt;script&gt;a &amp;&amp; &quot;b&quot;&lt;/script&gt;'
        )
        expect(xml(`a${String.fromCharCode(0)}b${String.fromCharCode(7)}c\td`)).toBe('abc\td')
    })

    test('a color becomes six hexadecimal digits and an opacity, which every program reads', () => {
        expect(paintOf('#1D2338')).toEqual({ color: '#1d2338', opacity: 1 })
        expect(paintOf('rgba(229, 0, 125, 0.09)')).toEqual({ color: '#e5007d', opacity: 0.09 })
        expect(paintOf('rgb(21, 26, 44)')).toEqual({ color: '#151a2c', opacity: 1 })
        // The result of `color-mix()`: a canvas writes it with shares from 0 to 1.
        expect(paintOf('color(srgb 0.290196 0.870588 0.501961 / 0.07)')).toEqual({
            color: '#4ade80',
            opacity: 0.07
        })
        expect(paintOf('color(srgb 1 0 0)')).toEqual({ color: '#ff0000', opacity: 1 })
    })

    test('a color that shows nothing gives no paint', () => {
        expect(paintOf('rgba(0, 0, 0, 0)')).toBeUndefined()
        expect(paintOf('color(srgb 1 0 0 / 0)')).toBeUndefined()
        expect(paintOf('oklch(0.7 0.1 200)')).toBeUndefined()
    })

    test('the words of a text make the lines of the page', () => {
        const word = (text: string, left: number, right: number, top: number) => ({
            text,
            left,
            right,
            top,
            bottom: top + 20
        })
        expect(
            linesOf([
                word('Full', 10, 40, 0),
                word('sun', 45, 70, 0),
                word('from', 10, 45, 24),
                word('April', 50, 90, 24.4)
            ])
        ).toEqual([
            { text: 'Full sun', left: 10, right: 70, top: 0, bottom: 20 },
            { text: 'from April', left: 10, right: 90, top: 24, bottom: 44.4 }
        ])
    })

    test('the mark of a numbered item', () => {
        expect(numberMark(3, 'decimal')).toBe('3.')
        expect(numberMark(2, 'lower-alpha')).toBe('b.')
    })
})
