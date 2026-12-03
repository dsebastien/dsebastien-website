// The rules of the picture of a canvas that a reader copies or downloads
// (issue 170, D29, point 12 of "The build" of the canonical form). Plain
// values, no DOM: `export.ts` reads the board and writes the picture with them.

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
 * pixels with sides up to 16,384 px; the picture takes 4 bytes of memory per
 * pixel while it is made. Safari on a phone stops at 16.7 million pixels, so
 * a screen with a coarse pointer gets 16 million and sides up to 8,192 px.
 */
export function pngLimits(coarsePointer: boolean): PngLimits {
    return coarsePointer ? { area: 16_000_000, side: 8192 } : { area: 64_000_000, side: 16_384 }
}

/** The size of the PNG of a canvas. */
export interface PngSize extends Size {
    /** The pixels of the picture per unit of the canvas. */
    readonly scale: number
    /** True below a scale of 0.5: the text of a card is under 7 px. */
    readonly small: boolean
}

/** Two pixels for each unit of the canvas when the browser can draw that, else the largest picture within the limits. */
export function pngSize(canvas: Size, limits: PngLimits): PngSize {
    const scale = Math.min(
        2,
        Math.sqrt(limits.area / (canvas.width * canvas.height)),
        limits.side / Math.max(canvas.width, canvas.height)
    )
    // A product that should be whole can be a hair below it.
    const side = (length: number): number =>
        Math.max(1, Math.min(limits.side, Math.floor(length * scale + 1e-6)))
    return { scale, width: side(canvas.width), height: side(canvas.height), small: scale < 0.5 }
}

/**
 * What an export did, for the line under the bar. `missing`: the images of
 * other sites, which the page cannot read; `lost`: the images of this site
 * that failed or did not answer in time.
 */
export type Outcome =
    | {
          readonly kind: 'copied-png' | 'downloaded-png'
          readonly size: PngSize
          readonly missing: number
          readonly lost?: number
      }
    | {
          readonly kind: 'copied-svg' | 'copied-svg-source' | 'downloaded-svg'
          readonly missing: number
          readonly lost?: number
      }
    | { readonly kind: 'no-clipboard' | 'no-copy' | 'copy-refused'; readonly format: Format }
    | { readonly kind: 'too-large' | 'failed' }

function count(value: number): string {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',')
}

function made(outcome: Outcome): string {
    switch (outcome.kind) {
        case 'copied-png':
        case 'downloaded-png': {
            const done = outcome.kind === 'copied-png' ? 'Copied' : 'Downloaded'
            const size = `${count(outcome.size.width)} × ${count(outcome.size.height)} px`
            const percent = Math.round(outcome.size.scale * 100)
            return outcome.size.small
                ? `${done} as PNG (${size}), at ${percent > 0 ? String(percent) : 'less than 1'} percent of the size of the canvas: this browser cannot make a larger picture, and the text may be too small to read. The SVG keeps every detail.`
                : `${done} as PNG (${size}).`
        }
        case 'copied-svg':
            return 'Copied as SVG.'
        case 'copied-svg-source':
            return 'Copied the source of the SVG as text: this browser cannot copy an SVG as a picture. Paste it in an editor, or use Download SVG.'
        case 'downloaded-svg':
            return 'Downloaded as SVG.'
        case 'no-clipboard':
            return `This browser cannot copy a picture from this page (it needs a secure address). Use Download ${outcome.format.toUpperCase()}.`
        case 'no-copy':
            return `This browser cannot copy a picture. Use Download ${outcome.format.toUpperCase()}.`
        case 'copy-refused':
            return `The browser refused the copy. Use Download ${outcome.format.toUpperCase()}.`
        case 'too-large':
            return 'This canvas is too large for a PNG in this browser. Use the SVG.'
        case 'failed':
            return 'The picture could not be made. Try the other format.'
    }
}

/** The message of an export: what the reader has now, or why not and what to do. */
export function messageOf(outcome: Outcome): string {
    const missing = 'missing' in outcome ? outcome.missing : 0
    const lost = 'missing' in outcome ? (outcome.lost ?? 0) : 0
    const other =
        missing === 0
            ? ''
            : missing === 1
              ? ' One image of another site is not in the picture: this page cannot read it.'
              : ` ${String(missing)} images of other sites are not in the picture: this page cannot read them.`
    const own =
        lost === 0
            ? ''
            : lost === 1
              ? ' One image of this site did not load and is not in the picture.'
              : ` ${String(lost)} images of this site did not load and are not in the picture.`
    return made(outcome) + other + own
}

/** A text without the characters that a file name and XML 1.0 refuse. */
function printable(text: string): string {
    // eslint-disable-next-line no-control-regex -- the control characters are what goes
    return text.replace(/[\u0000-\u001F\u007F￾￿]/gu, '')
}

const GRAPHEMES = new Intl.Segmenter()
const BYTES = new TextEncoder()

/** The name of the file of a download: the name of the canvas, made safe for the systems of the readers. */
export function fileName(title: string, format: Format): string {
    // The format characters (marks of direction, invisible ones) go, but the joiners.
    const safe = printable(title.replace(/\s+/gu, ' '))
        .replace(/(?![‌‍])\p{Cf}/gu, '')
        .replace(/[\\/:*?"<>|]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .replace(/^[\s.]+|[\s.]+$/gu, '')
    // At most 100 graphemes and 200 bytes of UTF-8, cut between two graphemes.
    let cut = ''
    let count = 0
    for (const { segment } of GRAPHEMES.segment(safe)) {
        if (++count > 100 || BYTES.encode(cut + segment).length > 200) break
        cut += segment
    }
    cut = cut.replace(/[\s.]+$/u, '')
    const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu.test(cut)
    return `${cut === '' || device ? 'canvas' : cut}.${format}`
}

/** A text as the content or the value of an attribute of XML. */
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

/** The paint of the numbers of a color, from 0 to 255, and its opacity; none for a color that shows nothing. */
export function paintOfNumbers(
    red: number,
    green: number,
    blue: number,
    opacity: number
): Paint | undefined {
    if (!(opacity > 0)) return undefined
    const hex = (value: number): string =>
        Math.max(0, Math.min(255, Math.round(value)))
            .toString(16)
            .padStart(2, '0')
    return { color: `#${hex(red)}${hex(green)}${hex(blue)}`, opacity: Math.min(1, opacity) }
}

/**
 * The paint of a color as a 2D canvas writes it back: six hexadecimal digits,
 * three numbers from 0 to 255 and an opacity, or three shares of sRGB and an
 * opacity (a mix of colors). A computed color of CSS can have a form that only
 * a browser reads: the page gives it to a canvas first. A color that shows
 * nothing gives no paint.
 */
export function paintOf(normalized: string): Paint | undefined {
    if (/^#[0-9a-f]{6}$/iu.test(normalized)) return { color: normalized.toLowerCase(), opacity: 1 }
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
    return paintOfNumbers(
        Number(parts[1]) * times,
        Number(parts[2]) * times,
        Number(parts[3]) * times,
        parts[4] === undefined ? 1 : Number(parts[4])
    )
}

/** A word or a line of a text, at its place on the screen. */
export interface Word {
    readonly text: string
    readonly left: number
    readonly right: number
    readonly top: number
    readonly bottom: number
}

/**
 * The lines of the words of one text: a word whose middle is within the
 * height of the line before, and right of it, joins it. The picture then has
 * the line breaks of the page, whatever font another program has.
 */
export function linesOf(words: readonly Word[]): Word[] {
    const lines: Word[] = []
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
    const letter = (start: number): string => `${String.fromCharCode(start + ((index - 1) % 26))}.`
    if (type === 'lower-alpha' || type === 'lower-latin') return letter(97)
    if (type === 'upper-alpha' || type === 'upper-latin') return letter(65)
    return `${String(index)}.`
}
