import { describe, expect, test } from 'bun:test'
import {
    fileName,
    linesOf,
    messageOf,
    paintOf,
    paintOfNumbers,
    pngLimits,
    pngSize,
    xml
} from './export-rules.ts'

// The rules of the picture of a canvas (issue 170, D29, point 12 of "The
// build" of the canonical form): plain values, no DOM. Invented names only.

describe('the size of the PNG (D29 point 4)', () => {
    test('two pixels for each unit of a canvas that the browser can draw', () => {
        expect(pngSize({ width: 1876, height: 1056 }, pngLimits(false))).toEqual({
            scale: 2,
            width: 3752,
            height: 2112,
            small: false
        })
    })

    test('a canvas of 12,000 units is drawn within 64 million pixels on a desktop, readable', () => {
        const size = pngSize({ width: 12_000, height: 8_000 }, pngLimits(false))

        expect(size.width * size.height).toBeLessThanOrEqual(64_000_000)
        expect(size.width).toBe(9797)
        expect(size.height).toBe(6531)
        expect(size.small).toBe(false)
    })

    test('a side is never above 16,384 px on a desktop', () => {
        const size = pngSize({ width: 30_000, height: 100 }, pngLimits(false))

        expect(size.width).toBe(16_384)
        expect(size.height).toBe(54)
        expect(size.small).toBe(false)
    })

    test('a screen with a coarse pointer has 16 million pixels and sides of 8,192 px', () => {
        const size = pngSize({ width: 12_000, height: 8_000 }, pngLimits(true))

        expect(size.width * size.height).toBeLessThanOrEqual(16_000_000)
        expect(size.width).toBe(4898)
        expect(size.small).toBe(true)
        expect(pngSize({ width: 9000, height: 10 }, pngLimits(true)).width).toBe(8192)
    })

    test('a tiny canvas is one pixel at least', () => {
        expect(pngSize({ width: 0.2, height: 0.2 }, pngLimits(false))).toMatchObject({
            width: 1,
            height: 1
        })
    })
})

describe('the messages (point 12 of the canonical form)', () => {
    const sharp = { scale: 2, width: 3752, height: 2112, small: false }
    const small = { scale: 0.408, width: 4898, height: 3265, small: true }

    test('a PNG says its size, with a comma for the thousands', () => {
        expect(messageOf({ kind: 'copied-png', size: sharp, missing: 0 })).toBe(
            'Copied as PNG (3,752 × 2,112 px).'
        )
        expect(messageOf({ kind: 'downloaded-png', size: sharp, missing: 0 })).toBe(
            'Downloaded as PNG (3,752 × 2,112 px).'
        )
    })

    test('a small PNG says that its text may be too small', () => {
        expect(messageOf({ kind: 'downloaded-png', size: small, missing: 0 })).toBe(
            'Downloaded as PNG (4,898 × 3,265 px), at 41 percent of the size of the canvas: this browser cannot make a larger picture, and the text may be too small to read. The SVG keeps every detail.'
        )
    })

    test('the SVG, the copy of its source, and the ways that fail', () => {
        expect(messageOf({ kind: 'copied-svg', missing: 0 })).toBe('Copied as SVG.')
        expect(messageOf({ kind: 'downloaded-svg', missing: 0 })).toBe('Downloaded as SVG.')
        expect(messageOf({ kind: 'copied-svg-source', missing: 0 })).toBe(
            'Copied the source of the SVG as text: this browser cannot copy an SVG as a picture. Paste it in an editor, or use Download SVG.'
        )
        expect(messageOf({ kind: 'no-clipboard', format: 'png' })).toBe(
            'This browser cannot copy a picture from this page (it needs a secure address). Use Download PNG.'
        )
        expect(messageOf({ kind: 'copy-refused', format: 'svg' })).toBe(
            'The browser refused the copy. Use Download SVG.'
        )
        expect(messageOf({ kind: 'too-large' })).toBe(
            'This canvas is too large for a PNG in this browser. Use the SVG.'
        )
        expect(messageOf({ kind: 'failed' })).toBe(
            'The picture could not be made. Try the other format.'
        )
    })

    test('the images of other sites that are left out are counted', () => {
        expect(messageOf({ kind: 'downloaded-svg', missing: 1 })).toBe(
            'Downloaded as SVG. One image of another site is not in the picture: this page cannot read it.'
        )
        expect(messageOf({ kind: 'copied-png', size: sharp, missing: 3 })).toBe(
            'Copied as PNG (3,752 × 2,112 px). 3 images of other sites are not in the picture: this page cannot read them.'
        )
    })

    // After the attack review: an image of this site that failed or did not
    // answer in time is not "an image of another site".
    test('the images of this site that are left out are counted apart', () => {
        expect(messageOf({ kind: 'downloaded-svg', missing: 0, lost: 1 })).toBe(
            'Downloaded as SVG. One image of this site did not load and is not in the picture.'
        )
        expect(messageOf({ kind: 'downloaded-png', size: sharp, missing: 1, lost: 2 })).toBe(
            'Downloaded as PNG (3,752 × 2,112 px). One image of another site is not in the picture: this page cannot read it. 2 images of this site did not load and are not in the picture.'
        )
    })

    test('a secure page of a browser that copies no picture: the message does not blame the address', () => {
        expect(messageOf({ kind: 'no-copy', format: 'png' })).toBe(
            'This browser cannot copy a picture. Use Download PNG.'
        )
        expect(messageOf({ kind: 'no-copy', format: 'svg' })).toBe(
            'This browser cannot copy a picture. Use Download SVG.'
        )
    })

    test('a scale that rounds to 0 percent is less than 1 percent', () => {
        const tiny = { scale: 0.004, width: 16_384, height: 3, small: true }
        expect(messageOf({ kind: 'copied-png', size: tiny, missing: 0 })).toBe(
            'Copied as PNG (16,384 × 3 px), at less than 1 percent of the size of the canvas: this browser cannot make a larger picture, and the text may be too small to read. The SVG keeps every detail.'
        )
    })
})

describe('the name of a downloaded file', () => {
    test('the name of the canvas, with the format', () => {
        expect(fileName('Garden board', 'png')).toBe('Garden board.png')
        expect(fileName('Garden board', 'svg')).toBe('Garden board.svg')
    })

    test('what a file name cannot hold goes', () => {
        expect(fileName('  ..Beds: north/south?  ', 'svg')).toBe('Beds north south.svg')
        expect(fileName('a\u0000b\u001Fc\u007Fd￾e', 'png')).toBe('abcde.png')
        expect(fileName('Rain\tbarrel\n plan.', 'png')).toBe('Rain barrel plan.png')
        expect(fileName('<"|*>', 'png')).toBe('canvas.png')
    })

    test('a name that Windows keeps for a device is "canvas"', () => {
        for (const name of ['CON', 'nul', 'Com1', 'lpt9', 'aux.board']) {
            expect(fileName(name, 'png'), name).toBe('canvas.png')
        }
        expect(fileName('Console', 'png')).toBe('Console.png')
    })

    test('a name is at most 200 bytes of UTF-8, cut between two characters as a reader sees them', () => {
        expect(fileName('\u{1F331}'.repeat(300), 'svg')).toBe(`${'\u{1F331}'.repeat(50)}.svg`)
        const farmer = '\u{1F469}\u200D\u{1F33E}'
        // 95 letters of 2 bytes are 190 bytes, and a farmer of 11 bytes would pass 200: it goes whole.
        expect(fileName(`${'é'.repeat(95)}${farmer}${farmer}`, 'png')).toBe(`${'é'.repeat(95)}.png`)
        expect(fileName(`${'é'.repeat(94)}${farmer}`, 'png')).toBe(`${'é'.repeat(94)}${farmer}.png`)
    })

    test('a long name keeps its first 100 characters as a reader sees them', () => {
        const name = fileName(`${'a'.repeat(99)}👩‍🌾 and more`, 'svg')

        expect(name).toBe(`${'a'.repeat(99)}👩‍🌾.svg`)
    })
})

describe('the text of the SVG', () => {
    test('a text of XML: the five marks are written as entities, a control character goes', () => {
        expect(xml('a & <b> "c"\u0001')).toBe('a &amp; &lt;b&gt; &quot;c&quot;')
    })

    test('a color is six hexadecimal digits and an opacity', () => {
        expect(paintOf('#AABBCC')).toEqual({ color: '#aabbcc', opacity: 1 })
        expect(paintOf('rgba(255, 0, 16, 0.5)')).toEqual({ color: '#ff0010', opacity: 0.5 })
        expect(paintOf('color(srgb 1 0.5 0 / 0.25)')).toEqual({ color: '#ff8000', opacity: 0.25 })
        expect(paintOf('rgba(0, 0, 0, 0)')).toBeUndefined()
        expect(paintOf('oklab(0.5 0 0)')).toBeUndefined()
        // A pixel that the page read: its numbers and its opacity.
        expect(paintOfNumbers(18, 52, 86, 1)).toEqual({ color: '#123456', opacity: 1 })
        expect(paintOfNumbers(0, 0, 0, 0)).toBeUndefined()
    })

    test('the words of a text on one line of the page are one line of the picture', () => {
        const word = (text: string, left: number, top: number) => ({
            text,
            left,
            right: left + 30,
            top,
            bottom: top + 20
        })

        expect(
            linesOf([word('Sow', 0, 0), word('the', 34, 0), word('beans', 0, 22)]).map((line) => [
                line.text,
                line.left,
                line.right
            ])
        ).toEqual([
            ['Sow the', 0, 64],
            ['beans', 0, 30]
        ])
    })
})
