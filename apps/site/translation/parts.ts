import { isMap, isScalar, parseDocument } from 'yaml'
import { isDroppedBlock } from '../src/rendering/dropped.ts'
import { languageOfText } from './language.ts'
import { marked, plainOf, unmarked, wordsOutside, type MarkedText } from './marks.ts'
import type { CanvasData, Language, SourceNote } from './source.ts'
import { frenchSigns } from './typography.ts'

// A note as parts: the texts that the model translates, and the rest, which
// never leaves this module. The cut is made line by line, so a structure can
// not change: the signs of a heading, a list, a table or a callout, the code,
// the properties and the comments are put back from the source.

export type PartKind =
    | 'title'
    | 'property'
    | 'heading'
    | 'text'
    | 'item'
    | 'row'
    | 'callout'
    | 'quote'
    | 'diagram'
    | 'label'

export interface Part {
    /** The place of the part in the note, from 0. */
    readonly index: number
    readonly kind: PartKind
    /** What the model reads: the text with its marks. */
    readonly text: string
    /**
     * What its translation is stored by: the text. A line that stands again
     * under another heading has the heading in its key too, because the same
     * words can need another translation there.
     */
    readonly key: string
}

/** Stands between the text and the heading in a key. */
const KEY_SIGN = '\uE001'

/** The text of a key. */
export function textOfKey(key: string): string {
    return key.split(KEY_SIGN)[0] ?? ''
}

/** A note, cut into the parts to translate. */
export interface CutNote {
    readonly parts: readonly Part[]
    /**
     * The translated note.
     *
     * @param texts the translation of each part, by its place, as the model gives it
     * @throws PartError when a part is missing or its marks are wrong
     */
    restore(texts: ReadonlyMap<number, string>): string
    /** The part that each line of the translated note holds, by the number of the line from 1. Empty for a canvas. */
    partsByLine(texts: ReadonlyMap<number, string>): Map<number, number[]>
    /** The translated text of one part as it goes into the note: throws when its marks are wrong. */
    checkPart(index: number, text: string): void
    /** The other method: the note as one text with marks, and the way back (see `whole.ts`). */
    readonly pieces: readonly Piece[]
    sourceOf(index: number): MarkedText | undefined
}

/** The translation of a part cannot go into the note. */
export class PartError extends Error {
    constructor(
        readonly part: number,
        message: string
    ) {
        super(`part ${String(part)}: ${message}`)
    }
}

/** The properties that hold a text for a reader. Every other property stays as it is. */
const TEXT_PROPERTIES = ['title', 'subtitle', 'description', 'tagline', 'excerpt']

/** The note types whose title is the name of a work, a person or a thing: it stays (decision 6). */
const NAMED_TYPES = new Set([
    'anime',
    'board-game-items',
    'board-games',
    'book-notes',
    'comic-issues',
    'comic-series',
    'comics',
    'guitar-arrangements',
    'manga',
    'movies',
    'music-albums',
    'music-artists',
    'music-works',
    'own-books',
    'persons',
    'piano-arrangements',
    'tv-seasons',
    'tv-shows',
    'video-games'
])

/** The note types whose block quotes are quotes, whatever they say. */
const QUOTE_TYPES = new Set([
    'quotes',
    'own-quotes',
    'expressions',
    'book-notes',
    'literature-notes',
    'persons',
    'poems',
    'highlights'
])

/** The two titles at the end of a note: the author keeps them in English in his French notes (70 of 70). */
const KEPT_HEADINGS = new Set(['related', 'references'])

const TRANSLATION_TITLE: Record<Language, string> = { en: 'Translation', fr: 'Traduction' }

/** A piece of the note: a text that stays, or the place of a part. */
export type Piece =
    | string
    | {
          readonly part: number
          /** Turns the translated text into what the note holds. */
          readonly write: (text: string) => string
      }

const inPlace = (text: string): string => text
/** A text that stays text: a tag that a quote names is no tag of the translation. */
const asText = (text: string): string => text.replace(/<(?=[\p{L}/!?])/gu, '\\<')

/** For the tests: a note that goes through the cut and comes back must be the same text. */
export interface CutOptions {
    /** Adds no translation under a quote and changes no sign. */
    readonly unchanged?: boolean
}

class Cutter {
    readonly parts: Part[] = []
    readonly #marked: MarkedText[] = []
    readonly #byText = new Map<string, number>()
    readonly #sections: string[] = []
    readonly pieces: Piece[] = []
    readonly note: SourceNote

    readonly unchanged: boolean
    /** The last heading above the text that is read. */
    section = ''

    constructor(note: SourceNote, { unchanged = false }: CutOptions) {
        this.note = note
        this.unchanged = unchanged
    }

    keep(text: string): void {
        if (text !== '') this.pieces.push(text)
    }

    /** A text that is translated when it has words, and stays when it has none. */
    translate(
        kind: PartKind,
        text: string,
        write: (text: string) => string = inPlace,
        original: string = text
    ): void {
        const part = this.partOf(kind, text)
        if (part === undefined) this.keep(original)
        else this.pieces.push({ part, write })
    }

    /** The part of a text, or `undefined` when there is nothing to translate in it. The same text under one heading is one part. */
    partOf(kind: PartKind, source: string, given?: MarkedText): number | undefined {
        const text = given ?? marked(source, kind === 'row')
        if (!needsTranslation(text.text, source)) return undefined
        const first = this.#byText.get(source)
        const isApart =
            first !== undefined &&
            (kind === 'item' || kind === 'text') &&
            this.#sections[first] !== this.section
        const name = isApart ? `${source}${KEY_SIGN}${this.section}` : source
        const known = this.#byText.get(name)
        if (known !== undefined) return known
        const index = this.parts.length
        const key = isApart ? `${text.text}${KEY_SIGN}${this.section}` : text.text
        this.parts.push({ index, kind, text: text.text, key })
        this.#marked.push(text)
        this.#sections.push(this.section)
        this.#byText.set(name, index)
        return index
    }

    sourceOf(index: number): MarkedText | undefined {
        return this.#marked[index]
    }

    textOf(index: number, texts: ReadonlyMap<number, string>): string {
        const answer = texts.get(index)
        const source = this.#marked[index]
        if (answer === undefined || source === undefined) {
            throw new PartError(index, 'it has no translation')
        }
        const text = answer.replace(/\s*\n\s*/gu, ' ').trim()
        if (text === '') throw new PartError(index, 'its translation is empty')
        const isFrench = this.note.to === 'fr' && !this.unchanged
        try {
            return unmarked(isFrench ? frenchSigns(text, source.text) : text, source)
        } catch (error) {
            throw new PartError(index, error instanceof Error ? error.message : String(error))
        }
    }
}

/**
 * True when a text has words to translate. A text that is only links with the
 * names of their notes has none: the site shows the title of each note in the
 * language of the page.
 */
function needsTranslation(text: string, source: string): boolean {
    if (/\p{L}{2}/u.test(wordsOutside(text, false))) return true
    if (!/\p{L}{2}/u.test(wordsOutside(text, true))) return false
    // Words in links only: a link with a text of its own.
    return /\[\[[^\]]*\|[^\]]*\]\]|\]\(|\^\[/u.test(source)
}

/** The properties between the two lines `---`, and where the body starts. */
function propertiesOf(text: string): { yaml: string; body: number } | undefined {
    const match = /^---\n([\s\S]*?\n)?---[ \t]*(?:\n|$)/u.exec(text)
    return match === null ? undefined : { yaml: match[1] ?? '', body: match[0].length }
}

/** A text as a YAML scalar on one line: a text in double quotes of JSON is one. */
function yamlText(text: string): string {
    return JSON.stringify(text)
}

function cutProperties(cutter: Cutter, yaml: string, hasTopHeading: boolean): void {
    const { note } = cutter
    const document = parseDocument(yaml, { keepSourceTokens: true })
    const pairs = isMap(document.contents) ? document.contents.items : []
    const isNamed = NAMED_TYPES.has(note.noteType ?? '')
    let at = 0
    let hasTitle = false
    let hasLanguage = false
    for (const pair of pairs) {
        if (!isScalar(pair.key) || typeof pair.key.value !== 'string') continue
        const key = pair.key.value
        const { value } = pair
        if (!isScalar(value)) continue
        const [start, end] = value.range
        if (key === 'language') {
            hasLanguage = true
            cutter.keep(yaml.slice(at, start))
            cutter.keep(note.to)
            at = end
            continue
        }
        if (typeof value.value !== 'string' || value.value.trim() === '') continue
        if (key === 'title') hasTitle = true
        if (!TEXT_PROPERTIES.includes(key)) continue
        if (isNamed && (key === 'title' || key === 'subtitle')) continue
        const source = value.value.replace(/\s*\n\s*/gu, ' ').trim()
        const affixes = key === 'title' ? affixesOf(source, note) : { before: '', after: '' }
        const inside = source.slice(
            affixes.before.length,
            source.length - affixes.after.length || undefined
        )
        const original = yaml.slice(start, end)
        const line = original.endsWith('\n') ? '\n' : ''
        cutter.keep(yaml.slice(at, start))
        cutter.translate(
            key === 'title' ? 'title' : 'property',
            inside,
            (text) => `${yamlText(withAffixes(text, affixes))}${line}`,
            original
        )
        at = end
    }
    cutter.keep(yaml.slice(at))
    if (!hasTitle && !hasTopHeading) {
        const name = nameOf(note)
        const { before, after } = affixesOf(name, note)
        cutter.keep('title: ')
        const write = (text: string): string => yamlText(withAffixes(text, { before, after }))
        if (isNamed) cutter.keep(write(name))
        else {
            const inside = name.slice(before.length, name.length - after.length || undefined)
            cutter.translate('title', inside, write, write(inside))
        }
        cutter.keep('\n')
    }
    if (!hasLanguage) cutter.keep(`language: ${note.to}\n`)
}

function nameOf(note: SourceNote): string {
    return (note.path.split('/').at(-1) ?? '').replace(/\.(?:md|canvas)$/u, '')
}

/** A title with its affixes, each one time: the model can add one that it saw in the name of the note. */
function withAffixes(text: string, { before, after }: { before: string; after: string }): string {
    const start = before.trim() !== '' && text.startsWith(before.trim()) ? '' : before
    const end = after.trim() !== '' && text.endsWith(after.trim()) ? '' : after
    return `${start}${text}${end}`
}

/** The prefix and the suffix of the note type that a title carries: `(Movie)`. The site reads them, so they stay. */
function affixesOf(text: string, note: SourceNote): { before: string; after: string } {
    const { prefix = '', suffix = '' } = note
    const before = prefix !== '' && text.startsWith(prefix) ? prefix : ''
    const rest = text.slice(before.length)
    const after =
        suffix !== '' && rest.length > suffix.length && rest.endsWith(suffix) ? suffix : ''
    return { before, after }
}

const LIST_ITEM = /^([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[^\]\n]\][ \t]+)?)(.*)$/u
const QUOTE_SIGNS = /^[ \t]*(?:>[ \t]?)+/u
const FENCE = /^(`{3,}|~{3,})(.*)$/u
const HEADING = /^(#{1,6}[ \t]+)(.*?)([ \t]+#+)?$/u
const CALLOUT = /^(\[![^\]\n]+\][+-]?[ \t]*)(.*)$/u
const RULE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|=+)$/u
const DELIMITER = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/u
const FOOTNOTE_NAME = /^\[\^[^\]\s]+\]:[ \t]*/u
const BLOCK_ID = /(?:^|(?<![ \t])[ \t]+)\^[A-Za-z0-9-]+[ \t]*$/u
const RAW_BLOCK = /^<(pre|script|style|textarea)\b/iu
/** A line of a link card that is broken over many lines: `[`, `](address)`, `](address)[`. */
const CARD_LINE = /^(?:\]\([^)\n]*\))?\[?$/u
/** The keyword of a link card, which the site reads. */
const CARD_KEYWORD = /^LINKS?:?(?=\s|$)[ \t]*/u
/** A line that is only a keyword in capitals and one address: `GIST: https://…`. */
const KEYWORD_ADDRESS = /^[A-Z]{3,}:?[ \t]*<?https?:\/\/\S+$/u
/** One link to an address: a card of it shows the title of a page, in the language of that page. */
const ONLY_ADDRESS = /^(?:https?:\/\/\S+|\[[^\]\n]*\]\(<?https?:\/\/[^\s]+\))$/u
const QUOTED_ITEM = /^["“«]\s*([^"“”«»]{10,}?)\s*["”»][.,]?(?:[ \t]*[—–(-].*)?$/u
const NAME_LINE = /^(?:[—–-]{1,2}|by\b|par\b)[ \t]*\S.{0,90}$/u

/** A line of a block quote without its signs. */
function unquoted(line: string): string {
    return line.replace(QUOTE_SIGNS, '').trim()
}

/** True when a line only names the author of a quote. */
function isAuthorLine(line: string): boolean {
    return NAME_LINE.test(line) && !/[.!?]["”»]?$/u.test(line)
}

/** The rule of the README: whose words a block quote holds. */
export function isQuoteOfOther(lines: readonly string[], noteType: string | undefined): boolean {
    const texts = lines.map(unquoted).filter((line) => line !== '')
    const first = texts[0]
    if (first === undefined) return false
    if (QUOTE_TYPES.has(noteType ?? '')) return true
    return (
        /^[*_]*["“«]/u.test(first) ||
        texts.some((line) => /^["“]?\[\[[^\]]+\]\][".”]?(?:[ \t]*(?:[—–-]|\().*)?$/u.test(line)) ||
        /[ \t][—–][ \t]+[[*_]*\p{Lu}[^.!?]{1,80}(?:\([^()]*\))?$/u.test(texts.at(-1) ?? '') ||
        (texts.length > 1 && isAuthorLine(texts.at(-1) ?? '')) ||
        /(?:\/\/|\.)(?:x|twitter|reddit)\.com\//u.test(texts.join('\n'))
    )
}

class BodyCutter {
    #isFirstHeading = true
    #section = ''
    #inList = false
    readonly #cutter: Cutter
    readonly #lines: readonly string[]

    constructor(cutter: Cutter, body: string) {
        this.#cutter = cutter
        this.#lines = body.split('\n')
    }

    run(): void {
        const lines = this.#lines
        let at = 0
        while (at < lines.length) {
            const next = this.#block(at)
            at = next
        }
    }

    #line(at: number): string {
        return this.#lines[at] ?? ''
    }

    /** Keeps the lines from `from` to before `to`. */
    #keepLines(from: number, to: number): number {
        for (let at = from; at < to; at += 1) this.#keepLine(this.#line(at), at)
        return to
    }

    #keepLine(line: string, at: number): void {
        this.#cutter.keep(line)
        this.#end(at)
    }

    #end(at: number): void {
        if (at < this.#lines.length - 1) this.#cutter.keep('\n')
    }

    /** Reads what starts at a line, and gives the line after it. */
    #block(at: number): number {
        const line = this.#line(at)
        if (line.trim() === '') return this.#keepLines(at, at + 1)
        const signs = QUOTE_SIGNS.exec(line)?.[0] ?? ''
        const quoted = signs.includes('>')
        const item = LIST_ITEM.exec(quoted ? line.slice(signs.length) : line)
        const inner = item?.[3] ?? line.slice(signs.length).trimStart()
        // A block that stays: code, math, a comment, raw HTML.
        const end = this.#keptBlock(at, inner, quoted)
        if (end !== undefined) return end
        // A line in the middle of a callout or of a quote starts no quote of its own.
        const isStart = at === 0 || !/^[ \t]*>/u.test(this.#line(at - 1))
        if (quoted && isStart && !CALLOUT.test(inner)) {
            const quote = this.#quote(at, /^[ \t]*/u.exec(line)?.[0] ?? '')
            if (quote !== undefined) return quote
        }
        if (quoted && /^\[!(?:quote|cite)\b/iu.test(inner)) {
            const quote = this.#quote(at, /^[ \t]*/u.exec(line)?.[0] ?? '', true)
            if (quote !== undefined) return quote
        }
        if (item === null && !quoted && inner.startsWith('>')) return this.#keepLines(at, at + 1)
        const indent = /^(?: {4}|\t| {0,3}\t)/u.test(line)
        if (!quoted && item === null && indent && !this.#inList && this.#isAfterEmpty(at)) {
            return this.#keepLines(at, at + 1)
        }
        if (this.#isTable(at)) return this.#table(at)
        this.#plainLine(at, line, signs, item)
        return at + 1
    }

    #isAfterEmpty(at: number): boolean {
        for (let before = at - 1; before >= 0; before -= 1) {
            const line = this.#line(before)
            if (line.trim() === '') return true
            // A line of the same indented code.
            if (!/^(?: {4}|\t)/u.test(line)) return false
        }
        return true
    }

    /** The line after a block that is never translated, or `undefined` when none starts here. */
    #keptBlock(at: number, inner: string, quoted: boolean): number | undefined {
        const inQuote = (line: string): boolean => !quoted || /^[ \t]*>/u.test(line)
        const bare = (line: string): string => line.replace(quoted ? QUOTE_SIGNS : /^/u, '').trim()
        const fence = FENCE.exec(inner)
        if (fence !== null && !(fence[1]?.startsWith('`') === true && fence[2]?.includes('`'))) {
            const mark = fence[1] ?? ''
            let end = at + 1
            while (end < this.#lines.length && inQuote(this.#line(end))) {
                const text = bare(this.#line(end))
                if (text.startsWith(mark) && /^(`+|~+)$/u.test(text)) break
                end += 1
            }
            const isClosed = end < this.#lines.length && inQuote(this.#line(end))
            const language = (fence[2] ?? '').trim().split(/\s/u)[0] ?? ''
            const last = isClosed ? end + 1 : end
            if (language.toLowerCase() === 'mermaid' && !isDroppedBlock(language)) {
                this.#diagram(at, last)
                return last
            }
            return this.#keepLines(at, last)
        }
        const raw = RAW_BLOCK.exec(inner)?.[1]
        if (raw !== undefined) {
            let end = at
            while (end < this.#lines.length - 1 && !this.#line(end).includes(`</${raw}`)) end += 1
            return this.#keepLines(at, end + 1)
        }
        for (const [open, close] of [
            ['$$', '$$'],
            ['%%', '%%'],
            ['<!--', '-->']
        ] as const) {
            const start = inner.indexOf(open)
            if (start < 0 || (open !== '%%' && start > 0)) continue
            if (open === '%%' && countOf(withoutCode(inner), '%%') % 2 === 0) continue
            if (open !== '%%' && inner.includes(close, start + open.length)) {
                // The block opens and closes on its line.
                return inner.trim().endsWith(close) &&
                    countOf(inner, open) === (open === close ? 2 : 1)
                    ? this.#keepLines(at, at + 1)
                    : undefined
            }
            let end = at + 1
            while (end < this.#lines.length && !this.#line(end).includes(close)) end += 1
            return this.#keepLines(at, Math.min(end + 1, this.#lines.length))
        }
        return undefined
    }

    /** A quote of another person: it stays, and its translation follows it. */
    #quote(at: number, indent: string, isCallout = false): number | undefined {
        let end = at
        while (end < this.#lines.length && this.#isInQuote(end, at)) end += 1
        const lines = this.#lines.slice(at, end)
        const body = isCallout ? lines.slice(1) : lines
        if (!isCallout && !isQuoteOfOther(lines, this.#cutter.note.noteType)) return undefined
        // A quote with a callout in it is no plain quote.
        if (body.some((line) => CALLOUT.test(unquoted(line)))) return undefined
        this.#keepLines(at, end)
        if (!this.#cutter.unchanged) this.#translationOf(body.map(unquoted), indent, end - 1)
        return end
    }

    /** True for a line with the sign of a quote, and for a line of text right after one: it goes on without the sign. */
    #isInQuote(at: number, start: number): boolean {
        const line = this.#line(at)
        if (/^[ \t]*>/u.test(line)) return true
        return (
            at > start &&
            unquoted(this.#line(at - 1)) !== '' &&
            line.trim() !== '' &&
            !/^[ \t]*(?:[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|`{3}|~{3}|\$\$|%%|<|!\[\[)/u.test(
                line
            ) &&
            !RULE.test(line.trim())
        )
    }

    /** Adds the translation of the lines of a quote after the line `last`. */
    #translationOf(lines: readonly string[], indent: string, last: number, isInItem = false): void {
        const texts = [...lines]
        const isName = (line: string): boolean =>
            line === '' || isAuthorLine(line) || /^(?:[—–-]+[ \t]*)?\[\[[^\]]+\]\]$/u.test(line)
        while (texts.length > 1 && isName(texts.at(-1) ?? '')) texts.pop()
        // A quote that is only the link of a note shows the title of its page, in the language of the page.
        if (!texts.some((line) => /\p{L}{2}/u.test(wordsOutside(marked(line).text, false)))) return
        const plain = texts.map((line) => plainOf(marked(line)))
        const words = plain.join(' ')
        if (languageOfText(words) === this.#cutter.note.to) return
        if (last >= this.#lines.length - 1) this.#cutter.keep('\n')
        if (!isInItem) this.#cutter.keep('\n')
        const title = TRANSLATION_TITLE[this.#cutter.note.to]
        // The one or two spaces that a note can have before a quote say nothing.
        if (!this.#inList && indent.length < 4 && !indent.includes('\t')) indent = ''
        this.#cutter.keep(`${indent}> [!translation] ${title}\n`)
        for (const [index, text] of plain.entries()) {
            this.#cutter.keep(text === '' ? `${indent}>` : `${indent}> `)
            if (text !== '') {
                const given = { text, marks: [] }
                const part = this.#cutter.partOf('quote', text, given)
                if (part === undefined) this.#cutter.keep(text)
                else this.#cutter.pieces.push({ part, write: asText })
            }
            if (index < plain.length - 1) this.#cutter.keep('\n')
        }
        if (last < this.#lines.length - 1) this.#cutter.keep('\n')
    }

    #isTable(at: number): boolean {
        const line = this.#line(at)
        const next = this.#line(at + 1)
            .replace(QUOTE_SIGNS, '')
            .trim()
        return (
            line.includes('|') && next.includes('-') && DELIMITER.test(next) && next.includes('|')
        )
    }

    #table(at: number): number {
        let end = at
        while (end < this.#lines.length) {
            const line = this.#line(end)
            const inner = line.replace(QUOTE_SIGNS, '')
            if (inner.trim() === '' || (end > at + 1 && !inner.includes('|'))) break
            const before = line.slice(0, line.length - inner.trimStart().length)
            const text = inner.trim()
            this.#cutter.keep(before)
            if (end === at + 1) this.#cutter.keep(text)
            else this.#cutter.translate('row', text)
            this.#cutter.keep(spacesAfter(line))
            this.#end(end)
            end += 1
        }
        return end
    }

    #plainLine(at: number, line: string, signs: string, item: RegExpExecArray | null): void {
        const quoted = signs.includes('>')
        if (item !== null) this.#inList = true
        else if (!/^[ \t]/u.test(line)) this.#inList = false
        let text = item?.[3] ?? line.slice(signs.length)
        let before = line.slice(0, line.length - text.length)
        before += /^\s*/u.exec(text)?.[0] ?? ''
        text = text.trimStart()
        const id = BLOCK_ID.exec(text)?.[0] ?? ''
        const body = text.slice(0, text.length - id.length)
        const after = `${spacesAfter(body)}${id}`
        text = body.trimEnd()
        const put = (kind: PartKind, value: string): void => {
            this.#cutter.keep(before)
            this.#cutter.translate(kind, value)
            this.#cutter.keep(after)
            this.#end(at)
        }
        if (text === '' || RULE.test(text) || CARD_LINE.test(text) || KEYWORD_ADDRESS.test(text)) {
            this.#keepLine(line, at)
            return
        }
        const keyword = CARD_KEYWORD.exec(text)?.[0] ?? ''
        if (keyword !== '') {
            before += keyword
            text = text.slice(keyword.length)
            if (ONLY_ADDRESS.test(text)) {
                this.#keepLine(line, at)
                return
            }
        }
        const heading = HEADING.exec(text)
        if (heading !== null) {
            this.#heading(at, line, before, heading, after)
            return
        }
        const note = FOOTNOTE_NAME.exec(text)?.[0]
        if (note !== undefined) {
            before += note
            put('text', text.slice(note.length))
            return
        }
        const callout = quoted ? CALLOUT.exec(text) : null
        if (callout !== null) {
            before += callout[1] ?? ''
            const title = callout[2] ?? ''
            if (title === '') this.#keepLine(line, at)
            else put('callout', title)
            return
        }
        if (item !== null) {
            if (this.#isReference(text)) {
                this.#keepLine(line, at)
                return
            }
            const quote =
                !quoted && /\b(?:quotes?|citations?)\b/u.test(this.#section)
                    ? QUOTED_ITEM.exec(text)?.[1]
                    : undefined
            if (quote !== undefined && !this.#cutter.unchanged) {
                this.#quotedItem(at, line, quote, item)
                return
            }
            put('item', text)
            return
        }
        put('text', text)
    }

    /** An item that is a quote in quotation marks, in a list of quotes: it stays, and its translation goes under it. */
    #quotedItem(at: number, line: string, quote: string, item: RegExpExecArray): void {
        const indent = `${item[1] ?? ''}${' '.repeat((item[2] ?? '').length)}`
        const { to } = this.#cutter.note
        const text = plainOf(marked(quote))
        this.#cutter.keep(line)
        const part =
            languageOfText(text) === to
                ? undefined
                : this.#cutter.partOf('quote', text, { text, marks: [] })
        if (part !== undefined) {
            this.#cutter.keep(`\n${indent}> [!translation] ${TRANSLATION_TITLE[to]}\n${indent}> `)
            const write = (answer: string): string => {
                const bare = asText(answer).replace(/^["“«\s]+|["”»\s]+$/gu, '')
                return to === 'fr' ? `«\u00A0${bare}\u00A0»` : `"${bare}"`
            }
            this.#cutter.pieces.push({ part, write })
        }
        this.#end(at)
    }

    /** An item of the references that is only a link or an address: the title of a page of somebody else. */
    #isReference(text: string): boolean {
        if (!KEPT_HEADINGS.has(this.#section)) return false
        return !/\p{L}{2}/u.test(wordsOutside(marked(text).text, false))
    }

    #heading(
        at: number,
        line: string,
        before: string,
        heading: RegExpExecArray,
        after: string
    ): void {
        const [, signs = '', text = '', end = ''] = heading
        const { note } = this.#cutter
        const isFirst = this.#isFirstHeading && signs.trim() === '#'
        this.#section = text.trim().toLowerCase()
        this.#cutter.section = this.#section
        if (isFirst) this.#isFirstHeading = false
        if (
            (isFirst && NAMED_TYPES.has(note.noteType ?? '')) ||
            (KEPT_HEADINGS.has(this.#section) && note.from === 'en')
        ) {
            this.#keepLine(line, at)
            return
        }
        const affixes = isFirst ? affixesOf(text, note) : { before: '', after: '' }
        this.#cutter.keep(before + signs)
        this.#cutter.translate(
            isFirst ? 'title' : 'heading',
            text.slice(affixes.before.length, text.length - affixes.after.length || undefined),
            (title) => withAffixes(title, affixes),
            text
        )
        this.#cutter.keep(end + after)
        this.#end(at)
    }

    /** A Mermaid block: only the labels in quotes and in brackets are translated. */
    #diagram(from: number, to: number): void {
        const kind = this.#lines
            .slice(from + 1, to)
            .map((line) => line.trim())
            .find((line) => line !== '' && !line.startsWith('%%'))
        if (!/^(?:graph|flowchart)\b/u.test(kind ?? '')) {
            this.#keepLines(from, to)
            return
        }
        for (let at = from; at < to; at += 1) {
            const line = this.#line(at)
            if (
                at > from &&
                !/^\s*(?:%%|classDef|class|style|click|linkStyle|direction)/u.test(line)
            ) {
                let last = 0
                for (const label of line.matchAll(DIAGRAM_LABEL)) {
                    const text =
                        label.slice(1).find((group: string | undefined) => group !== undefined) ??
                        ''
                    const start = label.index + label[0].indexOf(text)
                    if (text.trim() === '') continue
                    this.#cutter.keep(line.slice(last, start))
                    this.#label(text)
                    last = start + text.length
                }
                this.#cutter.keep(line.slice(last))
                this.#end(at)
            } else this.#keepLine(line, at)
        }
    }

    #label(text: string): void {
        // A label keeps its line breaks (`<br/>`, marks) and takes no sign that Mermaid reads.
        this.#cutter.translate('diagram', text, (label) => {
            const signs = /["[\](){}|;#]/u
            if (signs.test(label) && !signs.test(text)) {
                return label.replace(/["[\](){}|;#]/gu, '').replace(/ {2,}/gu, ' ')
            }
            return label
        })
    }
}

/** The labels of a flowchart: in quotes, in brackets of each kind, between bars. */
const DIAGRAM_LABEL =
    /"([^"\n]+)"|\[+(?![("[])([^"[\](){}\n]+)\]+|\{+(?!["{])([^"[\](){}\n]+)\}+|\((?![("[])([^"[\](){}\n]+)\)|\|([^"|\n]+)\|/gu

/** The spaces at the end of a line. */
function spacesAfter(line: string): string {
    return line.slice(line.trimEnd().length)
}

function countOf(text: string, part: string): number {
    return text.split(part).length - 1
}

function withoutCode(text: string): string {
    return text.replace(/(`+)(?!`)[^\n]*?[^`]\1(?!`)/gu, '')
}

/** True when the body has a heading of level 1 outside of its code. */
function hasTopHeading(body: string): boolean {
    let fence = ''
    for (const line of body.split('\n')) {
        const mark = /^[ \t]*(`{3,}|~{3,})/u.exec(line)?.[1]
        if (mark !== undefined) {
            if (fence === '') fence = mark
            else if (mark.startsWith(fence)) fence = ''
        } else if (fence === '' && /^#[ \t]+\S/u.test(line)) return true
    }
    return false
}

function cutText(cutter: Cutter, text: string): void {
    const properties = propertiesOf(text)
    const body = text.slice(properties?.body ?? 0)
    cutter.keep('---\n')
    cutProperties(cutter, properties?.yaml ?? '', hasTopHeading(body))
    cutter.keep(
        properties === undefined
            ? '---\n'
            : text.slice('---\n'.length + properties.yaml.length, properties.body)
    )
    new BodyCutter(cutter, body).run()
}

function cutCanvas(cutter: Cutter, text: string): (texts: ReadonlyMap<number, string>) => string {
    const canvas = JSON.parse(text) as CanvasData
    const writes: ((texts: ReadonlyMap<number, string>) => void)[] = []
    for (const node of canvas.nodes ?? []) {
        if (node.type === 'text' && typeof node.text === 'string') {
            const from = cutter.pieces.length
            new BodyCutter(cutter, node.text).run()
            const pieces = cutter.pieces.slice(from)
            writes.push((texts) => {
                node.text = written(cutter, pieces, texts)
            })
        }
    }
    for (const item of [...(canvas.nodes ?? []), ...(canvas.edges ?? [])]) {
        if (typeof item.label !== 'string') continue
        const { label } = item
        const part = cutter.partOf('label', label)
        if (part === undefined) continue
        writes.push((texts) => {
            const before = label.slice(0, label.length - label.trimStart().length)
            item.label = `${before}${cutter.textOf(part, texts)}${spacesAfter(label)}`
        })
    }
    return (texts) => {
        for (const write of writes) write(texts)
        return `${JSON.stringify(canvas, null, 2)}${text.endsWith('\n') ? '\n' : ''}`
    }
}

function written(
    cutter: Cutter,
    pieces: readonly Piece[],
    texts: ReadonlyMap<number, string>
): string {
    return pieces
        .map((piece) =>
            typeof piece === 'string' ? piece : piece.write(cutter.textOf(piece.part, texts))
        )
        .join('')
}

/** Cuts a note or a canvas into its parts. */
export function cutNote(note: SourceNote, options: CutOptions = {}): CutNote {
    const cutter = new Cutter(note, options)
    const checkPart = (index: number, text: string): void => {
        cutter.textOf(index, new Map([[index, text]]))
    }
    const sourceOf = (index: number): MarkedText | undefined => cutter.sourceOf(index)
    if (note.kind === 'canvas') {
        const restore = cutCanvas(cutter, note.text)
        const partsByLine = (): Map<number, number[]> => new Map()
        return { parts: cutter.parts, restore, checkPart, partsByLine, pieces: [], sourceOf }
    }
    cutText(cutter, note.text)
    return {
        parts: cutter.parts,
        restore: (texts) => written(cutter, cutter.pieces, texts),
        checkPart,
        partsByLine: (texts) => {
            const lines = new Map<number, number[]>()
            let line = 1
            for (const piece of cutter.pieces) {
                if (typeof piece === 'string') line += piece.split('\n').length - 1
                else {
                    lines.set(line, [...(lines.get(line) ?? []), piece.part])
                    line += written(cutter, [piece], texts).split('\n').length - 1
                }
            }
            return lines
        },
        pieces: cutter.pieces,
        sourceOf
    }
}
