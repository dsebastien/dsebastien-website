import { describe, expect, test } from 'bun:test'
import { fileName, messageOf, pngLimits, pngSize, xml, type Outcome } from './export-rules.ts'

// Attacks on the rules of the picture of a canvas (issue 170, D29, point 11 of
// "The build" of the canonical form), by a reviewer: the name of the file, the
// text of the SVG and the size of the PNG, with hostile inputs. Plain values,
// no DOM. Invented names only.

/** The characters that reorder or hide the text of a name on the screen of a reader. */
const BIDI_AND_HIDDEN = new RegExp(
    `[${[
        0x61c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
        0x2066, 0x2067, 0x2068, 0x2069, 0xfeff
    ]
        .map((code) => String.fromCodePoint(code))
        .join('')}]`,
    'u'
)

/** A character by its code point, so that no invisible character is in this file. */
const char = (code: number): string => String.fromCodePoint(code)

describe('the name of a downloaded file, with hostile canvas names', () => {
    test('a name with ../ and \\ stays one file name in the folder of the downloads', () => {
        for (const title of ['../../Garden board', '..\\..\\Garden board', 'a/../../b', '..']) {
            const name = fileName(title, 'svg')
            expect(name).not.toMatch(/[\\/]/u)
            expect(name.startsWith('.')).toBe(false)
            expect(name.endsWith('.svg')).toBe(true)
        }
        expect(fileName('../../Garden board', 'png')).toBe('Garden board.png')
    })

    test('only dots, only spaces, only forbidden characters: the name is canvas', () => {
        for (const title of ['.', '...', '. . .', '   ', '\\/:*?"<>|', char(1) + char(2), '']) {
            expect(fileName(title, 'png')).toBe('canvas.png')
        }
    })

    test('the device names of Windows, in any case and before a dot, give canvas', () => {
        for (const title of ['CON', 'con', 'Nul', 'aux.board', 'COM1', 'lpt9', 'PRN.x']) {
            expect(fileName(title, 'svg')).toBe('canvas.svg')
        }
    })

    // FAILS on f0527ba6: COM and LPT with a superscript 1, 2 or 3, CONIN$ and
    // CONOUT$ are device names of Windows too (the page "Naming Files, Paths, and
    // Namespaces" of Microsoft), and the rule lets them through.
    test('the other device names of Windows (superscript digits, CONIN$, CONOUT$) give canvas', () => {
        for (const title of [
            'COM' + char(0xb9),
            'LPT' + char(0xb2),
            `com${char(0xb3)}.board`,
            'CONIN$',
            'conout$'
        ]) {
            expect(fileName(title, 'svg')).toBe('canvas.svg')
        }
    })

    // FAILS on f0527ba6: a right-to-left override stays in the name, so
    // "Seeds<RLO>gnp.exe" shows as "Seedsexe.png" in a list of files; the
    // other marks of direction and the invisible characters stay too.
    test('a right-to-left override and the other invisible marks do not stay in the name', () => {
        for (const title of [
            `Seeds${char(0x202e)}gnp.exe`,
            `Seeds${char(0x2067)}lla${char(0x2069)}`,
            `Seeds${char(0x200f)}plan`,
            `Seeds${char(0x200b)}plan`,
            `${char(0xfeff)}Seeds`
        ]) {
            expect(fileName(title, 'png')).not.toMatch(BIDI_AND_HIDDEN)
        }
    })

    test('300 characters: 100 characters as a reader sees them, never a broken pair', () => {
        const name = fileName('Bean row '.repeat(34), 'png')
        expect(Array.from(new Intl.Segmenter().segment(name)).length).toBeLessThanOrEqual(104)
        expect(name.endsWith(' .png')).toBe(false)
        // After the review: at most 200 bytes of UTF-8 too, so 50 emoji of 4 bytes.
        const emoji = fileName('\u{1F331}'.repeat(300), 'svg')
        expect(emoji).toBe(`${'\u{1F331}'.repeat(50)}.svg`)
        expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u)
    })

    // FAILS on f0527ba6: 100 graphemes of a family emoji are 2,500 bytes of
    // UTF-8, and most file systems refuse a name above 255 bytes; the browser
    // then cuts or renames the file by its own rules.
    test('a name of 100 long graphemes stays within 255 bytes of UTF-8', () => {
        const family = [0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467, 0x200d, 0x1f466]
            .map(char)
            .join('')
        const name = fileName(family.repeat(300), 'png')
        expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255)
    })

    test('an emoji name keeps its emoji', () => {
        expect(fileName('\u{1F955} Carrot bed', 'svg')).toBe('\u{1F955} Carrot bed.svg')
    })
})

describe('the text of the SVG, with hostile text of a card', () => {
    /** Each hostile text, written as the content of a text element. */
    const hostile = [
        '</text><script>alert(1)</script>',
        ']]><script>alert(2)</script>',
        '<![CDATA[ x ]]>',
        'Beans & peas "quoted" \'single\'',
        [0, 1, 8, 0xb, 0xc, 0x1b, 0x7f, 0xfffe, 0xffff].map(char).join(''),
        '&amp;&lt;&#x26;',
        '<?xml-stylesheet href="http://example.net/x.css"?>',
        '<!-- a comment -->'
    ]

    test('no hostile text opens a tag, a comment, a CDATA section or an entity', () => {
        for (const text of hostile) {
            const written = xml(text)
            expect(written).not.toMatch(/[<>"]/u)
            // Every & starts one of the four entities that xml() writes.
            expect(written.replaceAll(/&(?:amp|lt|gt|quot);/gu, '')).not.toContain('&')
        }
    })

    test('no character that XML 1.0 refuses stays', () => {
        // The characters below U+0020 but tab, line feed and return, and U+FFFE and U+FFFF.
        const refused = (text: string): boolean =>
            Array.from(text, (one) => one.codePointAt(0) ?? 0).some((code) => {
                return (
                    (code < 0x20 && ![9, 10, 13].includes(code)) ||
                    code === 0xfffe ||
                    code === 0xffff
                )
            })
        for (const text of hostile) expect(refused(xml(text))).toBe(false)
    })
})

describe('the size of the PNG at the limits (D29 point 4)', () => {
    const area = (size: { width: number; height: number }): number => size.width * size.height

    test('a desktop: never above 64 million pixels nor 16,384 px a side, for any shape', () => {
        const limits = pngLimits(false)
        for (const canvas of [
            { width: 1, height: 1 },
            { width: 8192, height: 8192 },
            { width: 8193, height: 8193 },
            { width: 16_384, height: 3906 },
            { width: 2_000_000, height: 400 },
            { width: 400, height: 2_000_000 },
            { width: 99_999, height: 99_999 }
        ]) {
            const size = pngSize(canvas, limits)
            expect(area(size)).toBeLessThanOrEqual(64_000_000)
            expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(16_384)
            expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(1)
            expect(size.small).toBe(size.scale < 0.5)
        }
    })

    test('a coarse pointer: never above 16 million pixels nor 8,192 px a side', () => {
        const limits = pngLimits(true)
        for (const canvas of [
            { width: 4096, height: 4096 },
            { width: 4097, height: 1953 },
            { width: 2_000_000, height: 400 },
            { width: 50_000, height: 50_000 }
        ]) {
            const size = pngSize(canvas, limits)
            expect(area(size)).toBeLessThanOrEqual(16_000_000)
            expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(8192)
        }
    })

    test('a canvas of one card: two pixels for each unit', () => {
        expect(pngSize({ width: 496, height: 296 }, pngLimits(false))).toEqual({
            scale: 2,
            width: 992,
            height: 592,
            small: false
        })
    })

    test('the message of a small text says the scale, and of a large one says nothing of it', () => {
        const small = pngSize({ width: 2_000_000, height: 400 }, pngLimits(false))
        const message = messageOf({ kind: 'downloaded-png', size: small, missing: 0 })
        expect(message).toContain('the text may be too small to read')
        expect(message).toContain('at 1 percent of the size of the canvas')
        const large = pngSize({ width: 3000, height: 2000 }, pngLimits(false))
        expect(messageOf({ kind: 'copied-png', size: large, missing: 0 })).toBe(
            'Copied as PNG (6,000 × 4,000 px).'
        )
    })
})

describe('the messages hold no markup and never say copied when nothing was', () => {
    const size = pngSize({ width: 100, height: 100 }, pngLimits(false))
    const outcomes: Outcome[] = [
        { kind: 'copied-png', size, missing: 2 },
        { kind: 'downloaded-png', size, missing: 1 },
        { kind: 'copied-svg', missing: 0 },
        { kind: 'copied-svg-source', missing: 3 },
        { kind: 'downloaded-svg', missing: 0 },
        { kind: 'no-clipboard', format: 'png' },
        { kind: 'no-clipboard', format: 'svg' },
        { kind: 'copy-refused', format: 'png' },
        { kind: 'copy-refused', format: 'svg' },
        { kind: 'too-large' },
        { kind: 'failed' }
    ]

    test('no message has a tag or an entity', () => {
        for (const outcome of outcomes) expect(messageOf(outcome)).not.toMatch(/[<>&]/u)
    })

    test('only the outcomes of a copy that happened say Copied', () => {
        for (const outcome of outcomes) {
            const copied = /^Copied/u.test(messageOf(outcome))
            expect(copied).toBe(outcome.kind.startsWith('copied'))
        }
    })
})
