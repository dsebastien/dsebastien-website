import { isDroppedInline } from '../src/rendering/dropped.ts'
import { wikilinksOf } from '../../plugin/src/publishing/links.ts'

// The marks of a part: what the model must never change is taken out of the
// text before the request and put back after the answer.
//
// `<a1>text</a1>` a link, an image or an inline footnote: its text is
//                 translated, its target never leaves this module;
// `<k2>code</k2>` code, math or a tag: shown, because the sentence needs it,
//                 and always put back from the source;
// `<x3/>`         everything that says nothing to the sentence or must not
//                 leave: an address, a raw HTML tag, an embed, the bar of a
//                 table, a comment, a button, a query.

/** A piece of a part that the model cannot change. */
export type Mark =
    | { readonly kind: 'keep'; readonly source: string }
    | {
          readonly kind: 'hidden'
          readonly source: string
          /** The bar between two cells, with the spaces around it. */
          readonly isBar?: boolean
      }
    | {
          readonly kind: 'around'
          readonly before: string
          readonly after: string
          /** The text of the source in the mark, with the marks in it. */
          readonly inner: string
          /** A wikilink with no text of its own: the text is added only when it changes. */
          readonly bare?: { readonly target: string; readonly bar: string }
      }

export interface MarkedText {
    readonly text: string
    readonly marks: readonly Mark[]
}

const MARK_TAG = /<(\/?)([akx])(\d+)(\/?)>/gu

/** What starts a piece to protect, each with its own reader, in the order in which they are tried. */
const CODE = /^(`+)(?!`)([\s\S]*?[^`])\1(?!`)/u
const COMMENT = /^(?:%%[\s\S]*?%%|<!--[\s\S]*?-->)/u
const MATH = /^\$\$[^$]+\$\$|^\$(?![\s$])(?:[^$\\\n]|\\.)*?(?<!\s)\$(?![\d$])/u
const EMBED = /^!\[\[[^\]\n]+\]\]/u
const HTML = /^<\/?[a-zA-Z][^<>\n]*>/u
const AUTOLINK = /^<[a-z][a-z0-9+.-]*:[^<>\s]*>/iu
const ADDRESS = /^(?:https?:\/\/|www\.)[^\s<>|]+/iu
const TAG = /^#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*/u
const FOOTNOTE = /^\[\^[^\]\s]+\]/u
/** A name of a program with an underscore: `acpi_osi`, `GRUB_CMDLINE_LINUX`. */
const IDENTIFIER = /^[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)+/u
/** A path of Windows, with the words with a capital that a last folder can have. */
const PATH = /^[A-Za-z]:\\(?:[^\\\n<>|"]+\\)*[^\s\\]*(?: \p{Lu}[\p{L}\p{N}]*)*/u
/** The signs that a note writes as an entity of HTML and that the sentence needs. */
const ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }
const MAIL = /^[\w.+-]+@[\w-]+\.[\w.-]+\w/u

/** The longest code that the model reads. A longer one is hidden: it says nothing to the sentence. */
const LONGEST_SHOWN = 80

/** Where the bracket that opens at `start` closes, or -1. Code and escapes are passed over. */
function closing(text: string, start: number, open: string, close: string): number {
    let depth = 0
    for (let at = start; at < text.length; at += 1) {
        const letter = text[at]
        if (letter === '\\') at += 1
        else if (letter === '`') {
            const code = CODE.exec(text.slice(at))
            if (code !== null) at += code[0].length - 1
        } else if (letter === open) depth += 1
        else if (letter === close) {
            depth -= 1
            if (depth === 0) return at
        }
    }
    return -1
}

/** The words that a wikilink with no text shows: the name of its note, and its heading. */
export function shownTarget(target: string): string {
    const [path = '', ...fragments] = target.split('#')
    const name = (path.split('/').at(-1) ?? '').replace(/\.(?:md|canvas)$/iu, '')
    return [name, ...fragments.filter((part) => !part.startsWith('^'))]
        .filter((part) => part !== '')
        .join(' > ')
}

class Marker {
    readonly marks: Mark[] = []
    readonly #isRow: boolean

    constructor(isRow: boolean) {
        this.#isRow = isRow
    }

    #add(mark: Mark): number {
        this.marks.push(mark)
        return this.marks.length
    }

    hidden(source: string): string {
        return `<x${String(this.#add({ kind: 'hidden', source }))}/>`
    }

    keep(source: string, shown: string = source): string {
        if (shown.length > LONGEST_SHOWN || /<\/?[akx]\d|\n/u.test(shown)) {
            return this.hidden(source)
        }
        const number = String(this.#add({ kind: 'keep', source }))
        return `<k${number}>${shown}</k${number}>`
    }

    around(
        before: string,
        inside: string,
        after: string,
        bare?: { readonly target: string; readonly bar: string }
    ): string {
        // The number of the outer mark comes before the numbers inside it.
        const at = this.marks.length
        this.marks.push({ kind: 'hidden', source: '' })
        const inner = bare === undefined ? this.read(inside) : inside
        this.marks[at] = { kind: 'around', before, after, inner, ...(bare ? { bare } : {}) }
        return `<a${String(at + 1)}>${inner}</a${String(at + 1)}>`
    }

    /** One piece at the start of `rest`, with its length, or `undefined` for a plain letter. */
    #piece(rest: string, before: string): { length: number; text: string } | undefined {
        const whole = (match: RegExpExecArray | null, write: (source: string) => string) =>
            match === null ? undefined : { length: match[0].length, text: write(match[0]) }
        const hide = (source: string): string => this.hidden(source)
        switch (rest[0]) {
            case '\\': {
                // Code that the note escapes: it is text for the parser, and still code.
                const code = whole(/^\\`[^`\n]{1,200}\\`/u.exec(rest), hide)
                if (code !== undefined) return code
                // An escaped sign is the sign: the model would drop the backslash.
                return /^\\[!-/:-@[-`{-~]/u.test(rest)
                    ? { length: 2, text: this.hidden(rest.slice(0, 2)) }
                    : undefined
            }
            case '`':
                return (
                    whole(CODE.exec(rest), (source) => {
                        const value = source.replace(/^`+|`+$/gu, '').trim()
                        return isDroppedInline(value)
                            ? this.hidden(source)
                            : this.keep(source, value)
                    }) ?? whole(/^`+/u.exec(rest), hide)
                )
            case '&':
                return whole(/^&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/iu.exec(rest), (source) => {
                    const sign = ENTITIES[source]
                    return sign === undefined ? this.hidden(source) : this.keep(source, sign)
                })
            case '{':
                return whole(/^\{\{[^{}\n]+\}\}/u.exec(rest), (source) => this.keep(source))
            case '%':
                return whole(COMMENT.exec(rest), hide)
            case '$':
                return whole(MATH.exec(rest), (source) => this.keep(source))
            case '<':
                return whole(COMMENT.exec(rest) ?? AUTOLINK.exec(rest) ?? HTML.exec(rest), hide)
            case ' ':
            case '\t':
            case '|': {
                if (!this.#isRow) return undefined
                const bar = rest.length - rest.trimStart().length
                // Spaces with no bar after them are spaces, read one time: a cell can have 100,000.
                if (rest[bar] !== '|') return { length: bar, text: rest.slice(0, bar) }
                // Empty cells: their bars are one mark.
                const length = /^[ \t]*(?:\|[ \t]*)+/u.exec(rest)?.[0].length ?? bar + 1
                const source = rest.slice(0, length)
                const number = this.#add({ kind: 'hidden', source, isBar: true })
                return { length, text: `<x${String(number)}/>` }
            }
            case '#':
                // A name after a quotation mark is no tag, and the space of `« »` would make one of it.
                if (/["'“‘«]$/u.test(before)) {
                    return whole(TAG.exec(rest), (source) => this.keep(`\\${source}`, source))
                }
                if (!/(?:^|[\s(*~=])$/u.test(before)) return undefined
                return whole(TAG.exec(rest), (source) => this.keep(source))
            case '^': {
                if (rest[1] !== '[') return undefined
                const end = closing(rest, 1, '[', ']')
                return end < 0
                    ? undefined
                    : { length: end + 1, text: this.around('^[', rest.slice(2, end), ']') }
            }
            case '!':
                return (
                    whole(EMBED.exec(rest), (source) => this.#embed(source)) ??
                    this.#link(rest, '!')
                )
            case '[':
                return whole(FOOTNOTE.exec(rest), hide) ?? this.#wikilink(rest) ?? this.#link(rest)
            case 'h':
            case 'H':
            case 'w':
            case 'W': {
                if (/[\p{L}\p{N}]$/u.test(before)) return undefined
                const address = ADDRESS.exec(rest)?.[0].replace(/[.,;:!?'")\]*_]+$/u, '')
                return address === undefined
                    ? undefined
                    : { length: address.length, text: this.hidden(address) }
            }
            default:
                return undefined
        }
    }

    /** An embed is hidden, but for the alternative text of an image: `![[a.png|A red kite|300]]`. */
    #embed(source: string): string {
        const alternative =
            /^(!\[\[[^|\]]+\|)([^|\]]*\p{L}{2}[^|\]]*?)(\\?\|[^\]]*\]\]|\]\])$/u.exec(source)
        const [, before = '', text = '', after = ''] = alternative ?? []
        if (alternative === null || /^(?:left|right|center)$/u.test(text))
            return this.hidden(source)
        return this.around(before, text, after)
    }

    #wikilink(rest: string): { length: number; text: string } | undefined {
        if (!rest.startsWith('[[')) return undefined
        const end = rest.indexOf(']]')
        if (end < 0) return undefined
        const source = rest.slice(0, end + 2)
        const link = wikilinksOf(source)[0]
        if (link === undefined) return undefined
        const inside = source.slice(2, -2)
        const bar = /\\?\|/u.exec(inside)
        if (bar === null) {
            if (shownTarget(inside) === '') {
                return { length: source.length, text: this.hidden(source) }
            }
            const text = this.around('', shownTarget(inside), '', {
                target: inside,
                bar: this.#isRow ? '\\|' : '|'
            })
            return { length: source.length, text }
        }
        const before = `[[${inside.slice(0, bar.index + bar[0].length)}`
        const label = inside.slice(bar.index + bar[0].length)
        return {
            length: source.length,
            text: label.trim() === '' ? this.hidden(source) : this.around(before, label, ']]')
        }
    }

    #link(rest: string, sign = ''): { length: number; text: string } | undefined {
        const start = sign.length
        if (rest[start] !== '[') return undefined
        const end = closing(rest, start, '[', ']')
        if (end < 0 || rest[end + 1] !== '(') return undefined
        const last = closing(rest, end + 1, '(', ')')
        if (last < 0) return undefined
        const source = rest.slice(0, last + 1)
        const inside = rest.slice(start + 1, end)
        // An image in a link, an address as the text of its link, a size: there is nothing to translate.
        if (!/\p{L}/u.test(wordsOutside(marked(inside, this.#isRow).text, true))) {
            return { length: source.length, text: this.hidden(source) }
        }
        return {
            length: source.length,
            text: this.around(`${sign}[`, inside, rest.slice(end, last + 1))
        }
    }

    read(text: string): string {
        let out = ''
        let at = 0
        const hasMail = text.includes('@')
        while (at < text.length) {
            const rest = text.slice(at)
            const before = text.slice(Math.max(0, at - 2), at)
            const piece =
                this.#piece(rest, before) ??
                (/^\w/u.test(rest) && !/[\w.+-]$/u.test(before)
                    ? this.#word(rest, hasMail)
                    : undefined)
            if (piece === undefined) {
                out += text.charAt(at)
                at += 1
            } else {
                out += piece.text
                at += piece.length
            }
        }
        return out
    }

    /** A word that is an address of a mail, a path or a name of a program. */
    #word(rest: string, hasMail: boolean): { length: number; text: string } | undefined {
        const mail = hasMail ? MAIL.exec(rest)?.[0] : undefined
        if (mail !== undefined) return { length: mail.length, text: this.hidden(mail) }
        const name = (rest[1] === ':' ? PATH.exec(rest) : IDENTIFIER.exec(rest))?.[0]
        return name === undefined ? undefined : { length: name.length, text: this.keep(name) }
    }
}

/**
 * The text of a part with its marks.
 *
 * @param isRow true for a row of a table, whose bars are marks too
 */
export function marked(text: string, isRow = false): MarkedText {
    const marker = new Marker(isRow)
    return { text: marker.read(text), marks: marker.marks }
}

/** A text with each mark replaced by what a reader sees: for a quote, whose translation holds text only. */
export function plainOf({ text }: MarkedText): string {
    return text
        .replace(/<k\d+>([\s\S]*?)<\/k\d+>/gu, '$1')
        .replace(/<\/?[akx]\d+\/?>/gu, '')
        .replace(/ {2,}/gu, ' ')
        .trim()
}

/** The words of a text that are outside of its marks and of the kept pieces. */
export function wordsOutside(text: string, withLinks: boolean): string {
    const kept = text.replace(/<k(\d+)>[\s\S]*?<\/k\1>/gu, ' ').replace(/<x\d+\/>/gu, ' ')
    return withLinks
        ? kept.replace(/<\/?a\d+>/gu, ' ')
        : kept.replace(/<a(\d+)>[\s\S]*?<\/a\1>/gu, ' ')
}

/** A translated part whose marks are not the ones of its source. */
export class MarksError extends Error {}

/** The text of an answer with the pieces of the source in the place of the marks. */
export function unmarked(answer: string, { marks }: MarkedText): string {
    const seen = new Set<number>()
    const read = (text: string): string => {
        let out = ''
        let at = 0
        const tags = new RegExp(MARK_TAG.source, MARK_TAG.flags)
        for (;;) {
            tags.lastIndex = at
            const tag = tags.exec(text)
            if (tag === null) return out + text.slice(at)
            out += text.slice(at, tag.index)
            const [whole, slash, letter = '', digits = '', alone] = tag
            const number = Number(digits)
            const mark = marks[number - 1]
            if (slash !== '' || mark === undefined) {
                throw new MarksError(`the mark ${whole} has no place here`)
            }
            if (seen.has(number)) throw new MarksError(`the mark ${whole} is there two times`)
            seen.add(number)
            const wanted = { around: 'a', keep: 'k', hidden: 'x' }[mark.kind]
            if (wanted !== letter) throw new MarksError(`the mark ${whole} has another letter`)
            at = tags.lastIndex
            if (mark.kind === 'hidden') {
                if (alone === '') throw new MarksError(`the mark ${whole} is not closed`)
                out += mark.source
                if (mark.isBar === true) {
                    out = out.slice(0, -mark.source.length).trimEnd() + mark.source
                    while (/[ \t\u00A0]/u.test(text[at] ?? '')) at += 1
                }
                continue
            }
            const end = text.indexOf(`</${letter}${digits}>`, at)
            if (end < 0) throw new MarksError(`the mark ${whole} is not closed`)
            const inside = text.slice(at, end)
            at = end + letter.length + digits.length + 3
            if (mark.kind === 'keep') {
                out += mark.source
                continue
            }
            if (mark.bare === undefined) {
                const shown = read(inside)
                if (shown.trim() === '') throw new MarksError(`the mark ${whole} is empty`)
                out += `${mark.before}${shown}${mark.after}`
                continue
            }
            const shown = inside.trim()
            if (shown === '') throw new MarksError(`the mark ${whole} is empty`)
            if (/[[\]|\n]/u.test(shown)) throw new MarksError(`the mark ${whole} holds a bracket`)
            const { target, bar } = mark.bare
            out += shown === mark.inner ? `[[${target}]]` : `[[${target}${bar}${shown}]]`
        }
    }
    const result = read(answer)
    for (const [index, mark] of marks.entries()) {
        if (!seen.has(index + 1)) {
            const letter = { around: 'a', keep: 'k', hidden: 'x' }[mark.kind]
            throw new MarksError(`the mark <${letter}${String(index + 1)}> is missing`)
        }
    }
    return result
}
