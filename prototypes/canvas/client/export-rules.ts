// The rules of the picture of a canvas that a reader copies or downloads
// (prototype of issue 82, decision D29 of the design note). Plain values, no
// DOM: `export.ts` reads the page and writes the picture with them.

export type Format = 'png' | 'svg'
export type Way = 'copy' | 'download'

export interface Size {
    readonly width: number
    readonly height: number
}

/** The largest PNG that a browser makes: the pixels of its picture, and of one side. */
export interface PngLimits {
    readonly area: number
    readonly side: number
}

/**
 * The limits of a PNG. Every desktop browser draws a canvas of 64 million
 * pixels with sides up to 16,384 px (Chrome and Safari stop at 268 million,
 * Firefox near 124 million); the picture takes 4 bytes of memory per pixel
 * while it is made. Safari on a phone stops at 16.7 million pixels, so a
 * screen with a coarse pointer gets 16 million and sides up to 8,192 px.
 */
export function pngLimits(coarsePointer: boolean): PngLimits {
    return coarsePointer ? { area: 16_000_000, side: 8192 } : { area: 64_000_000, side: 16_384 }
}

/** The scale of a PNG that is easy to read: two pixels of the picture for one of the canvas. */
const SHARP = 2

/** Below this scale the text of a card is under 8 px: the message says so. */
const READABLE = 0.5

/** The size of the PNG of a canvas. */
export interface PngSize extends Size {
    /** The pixels of the picture per pixel of the canvas. */
    readonly scale: number
    /** True when the limits of the browser made the picture smaller than the canvas, so its text is small. */
    readonly small: boolean
}

/**
 * The size of the PNG of a whole canvas: two times its size when the browser
 * can draw that, else the largest picture inside the limits.
 */
export function pngSize(canvas: Size, limits: PngLimits): PngSize {
    const scale = Math.min(
        SHARP,
        Math.sqrt(limits.area / (canvas.width * canvas.height)),
        limits.side / Math.max(canvas.width, canvas.height)
    )
    return {
        scale,
        width: Math.max(1, Math.floor(canvas.width * scale)),
        height: Math.max(1, Math.floor(canvas.height * scale)),
        small: scale < READABLE
    }
}

/** What an export did, for the message under the buttons. */
export type Outcome =
    | { readonly kind: 'copied-png' | 'downloaded-png'; readonly size: PngSize }
    | { readonly kind: 'copied-svg' | 'copied-svg-source' | 'downloaded-svg' }
    | { readonly kind: 'no-clipboard' | 'copy-refused' | 'too-large'; readonly format: Format }
    | { readonly kind: 'failed' }

function count(value: number): string {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',')
}

/** The message of an export: what the reader has now, or why not and what to do. */
export function messageOf(outcome: Outcome): string {
    switch (outcome.kind) {
        case 'copied-png':
        case 'downloaded-png': {
            const done = outcome.kind === 'copied-png' ? 'Copied as PNG' : 'Downloaded as PNG'
            const size = `${count(outcome.size.width)} × ${count(outcome.size.height)} px`
            return outcome.size.small
                ? `${done} (${size}), at ${String(Math.round(outcome.size.scale * 100))} percent of the size of the canvas: this browser cannot make a larger picture, and the text may be too small to read. The SVG keeps every detail.`
                : `${done} (${size}).`
        }
        case 'copied-svg':
            return 'Copied as SVG.'
        case 'copied-svg-source':
            return 'Copied the source of the SVG as text: this browser cannot copy an SVG as a picture. Paste it in an editor, or use Download.'
        case 'downloaded-svg':
            return 'Downloaded as SVG.'
        case 'no-clipboard':
            return `This browser cannot copy a picture from this page (it needs a secure address). Use Download ${outcome.format.toUpperCase()}.`
        case 'copy-refused':
            return `The browser refused the copy. Use Download ${outcome.format.toUpperCase()}.`
        case 'too-large':
            return 'This canvas is too large for a PNG in this browser. Use the SVG.'
        case 'failed':
            return 'The picture could not be made. Try the other format.'
    }
}

/** A text without the characters that a file name and an XML file refuse: the control characters. */
function printable(text: string): string {
    let kept = ''
    for (const character of text) {
        const code = character.codePointAt(0) ?? 0
        // A tab, a line feed and a carriage return are text; the two last code points of the plane are not.
        if (
            (code >= 32 || code === 9 || code === 10 || code === 13) &&
            code !== 65_534 &&
            code !== 65_535
        ) {
            kept += character
        }
    }
    return kept
}

/** The name of the file of a download: the title of the canvas, without what a file name cannot hold. */
export function fileName(title: string, format: Format): string {
    const name = printable(title)
        .replace(/[\\/:*?"<>|]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .replace(/^\.+/u, '')
    return `${name === '' ? 'canvas' : name}.${format}`
}

/** A text as the content or the value of an attribute of XML. A character that XML 1.0 refuses is left out. */
export function xml(text: string): string {
    return printable(text)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
}

/** A color with no transparency, and its opacity apart: every program reads the two. */
export interface Paint {
    readonly color: string
    readonly opacity: number
}

/**
 * The paint of a color as a 2D canvas writes it back: `#rrggbb`,
 * `rgba(r, g, b, a)`, or `color(srgb r g b / a)` for the result of
 * `color-mix()`. A computed color of CSS can have a form that only a browser
 * reads: the page gives it to a canvas first, and the picture gets six
 * hexadecimal digits and an opacity. A color that shows nothing gives no paint.
 */
export function paintOf(normalized: string): Paint | undefined {
    if (/^#[0-9a-f]{6}$/iu.test(normalized)) return { color: normalized.toLowerCase(), opacity: 1 }
    const hex = (value: number): string =>
        Math.max(0, Math.min(255, Math.round(value)))
            .toString(16)
            .padStart(2, '0')
    const bytes = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/u.exec(
        normalized
    )
    const shares =
        /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.e-]+))?\)$/u.exec(
            normalized
        )
    const parts = bytes ?? shares
    if (parts === null) return undefined
    const times = bytes === null ? 255 : 1
    const opacity = parts[4] === undefined ? 1 : Number(parts[4])
    if (!(opacity > 0)) return undefined
    return {
        color: `#${hex(Number(parts[1]) * times)}${hex(Number(parts[2]) * times)}${hex(Number(parts[3]) * times)}`,
        opacity: Math.min(1, opacity)
    }
}

/** A word of a text as the page laid it out. */
export interface Word {
    readonly text: string
    readonly left: number
    readonly right: number
    readonly top: number
    readonly bottom: number
}

/** A line of a text: its words in one `text` element, at the place and with the width of the page. */
export interface Line {
    readonly text: string
    readonly left: number
    readonly right: number
    readonly top: number
    readonly bottom: number
}

/**
 * The lines of the words of one text: words whose boxes overlap in height
 * are on one line, in the order of the text. The picture then has the line
 * breaks of the page, whatever font another program has.
 */
export function linesOf(words: readonly Word[]): Line[] {
    const lines: Line[] = []
    for (const word of words) {
        const last = lines.at(-1)
        const middle = (word.top + word.bottom) / 2
        if (
            last !== undefined &&
            middle > last.top &&
            middle < last.bottom &&
            word.left >= last.right - 0.5
        ) {
            lines[lines.length - 1] = {
                text: `${last.text} ${word.text}`,
                left: last.left,
                right: word.right,
                top: Math.min(last.top, word.top),
                bottom: Math.max(last.bottom, word.bottom)
            }
        } else {
            lines.push({ ...word })
        }
    }
    return lines
}

/** The mark of an item of a numbered list. */
export function numberMark(index: number, type: string): string {
    if (type === 'lower-alpha' || type === 'lower-latin') {
        return `${String.fromCharCode(97 + ((index - 1) % 26))}.`
    }
    if (type === 'upper-alpha' || type === 'upper-latin') {
        return `${String.fromCharCode(65 + ((index - 1) % 26))}.`
    }
    return `${String(index)}.`
}
