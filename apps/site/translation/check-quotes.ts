import { childrenOf, nodesIn, stringOf, type Node, type Text } from './check-tree.ts'
import { wordsOf } from './check-language.ts'

// The quotes (point 2 of the contract): which block quote holds the words of
// another person, and what of it is text that needs a translation.

/** The note types whose block quotes are always quotes of another person. */
const QUOTE_TYPES: ReadonlySet<string> = new Set([
    'quotes',
    'own-quotes',
    'expressions',
    'book-notes',
    'literature-notes',
    'persons',
    'poems',
    'highlights'
])

/** The type of the callout that holds the translation of a quote. */
export const TRANSLATION = 'translation'

/** The type of a callout as the note writes it, in small letters. */
export function calloutType(node: Node): string {
    return stringOf(node, 'calloutType').toLowerCase()
}

/** True for a block quote, and for a callout that is one. */
export function isQuoteBlock(node: Node): boolean {
    return (
        node.type === 'blockquote' ||
        (node.type === 'callout' && ['quote', 'cite'].includes(calloutType(node)))
    )
}

/** The lines of a quote, without the signs of the quote, and with no empty line. */
function linesOf(quote: Node, text: Text): string[] {
    return text
        .slice(quote)
        .split('\n')
        .map((line) => line.replace(/^[ \t]*(?:>[ \t]*)+/u, '').trim())
        .filter((line) => line !== '' && !/^\[![^\]]*\]/u.test(line))
}

const QUOTATION_MARK = /^[*_=~\s]*["“”«„‟]/u
/** A mark that is an apostrophe too: it starts a quote when the same mark ends it. */
const SINGLE_MARK = /^[*_=~\s]*(?:‘|'.*['’][\s.!?,*_]*$)/su

const DASH = String.raw`(?:[—–―]|--+|-(?=\s))`
/** A name with a capital, a link or an account: what stands after the dash of an author. */
const NAME = String.raw`[*_\s]*(?:\[|@|\p{Lu})`

const QUOTED_SITE = /(?:^|[/.@])(?:x\.com|twitter\.com|reddit\.com)(?:[/?#:]|$)/iu

/** A line that is one wikilink, with a dash before it or not, and a name after it or not. */
const LINK_LINE = /^[*_]*(?:(?:[—–―]|--*)\s*)?\[\[[^\]]+\]\][*_]*(.*)$/u

/** What stands after the link of an author: a name, a year, a place. No verb can be seen, so few words only. */
function isShortRest(rest: string): boolean {
    return wordsOf(rest).length <= 6 && !/[.!?]\s*\S/u.test(rest)
}

/** True when a line of a quote only names its author. */
export function namesAuthor(line: string): boolean {
    const trimmed = line.trim()
    const link = LINK_LINE.exec(trimmed)
    if (link !== null) return isShortRest(link[1] ?? '')
    return new RegExp(String.raw`^[*_]*${DASH}\s*${NAME}`, 'u').test(trimmed)
}

/** The end of a line after a dash. */
const END_NAME = /\s[—–―]\s*([^—–―]+(?:[—–―][^—–―]+)?)$/u

/**
 * True for nothing, and for the name of an author: a few words with a
 * capital, with the small words that names have. After a comma or a bracket, a
 * few other words can follow: the work, the year.
 */
function isNameAfter(written: string | undefined): boolean {
    if (written === undefined) return false
    const rest = written.trim().replace(/^(?:[—–―]|-+)\s*/u, '')
    const [name = '', ...more] = rest.split(/[,(—–]/u)
    const words = wordsOf(name.replaceAll(/@\w+/gu, ' '))
    return (
        words.length <= 5 &&
        wordsOf(more.join(' ')).length <= 10 &&
        !/[.!?:;]\s*$/u.test(name) &&
        words.every(
            (word) =>
                /^\p{Lu}/u.test(word) ||
                /^(?:de|du|des|van|von|der|la|le|bin|al|of|et|and)$/u.test(word)
        )
    )
}

/** Whose words a block quote holds. `unclear`: the rule can be read in two ways. */
export type Owner = 'other' | 'author' | 'unclear'

/** Whose words a block quote holds, by the rule of the contract. */
export function ownerOf(quote: Node, text: Text, noteType: string | undefined): Owner {
    if (noteType !== undefined && QUOTE_TYPES.has(noteType)) return 'other'
    const lines = linesOf(quote, text)
    const first = lines[0] ?? ''
    const last = lines.at(-1) ?? ''
    if (QUOTATION_MARK.test(first)) return 'other'
    if (lines.some((line) => isNameAfter(LINK_LINE.exec(line)?.[1]))) return 'other'
    for (const node of nodesIn(quote)) {
        if (node.type === 'link' && QUOTED_SITE.test(stringOf(node, 'url'))) return 'other'
    }
    if (/^[*_]*(?:[—–―]|--)/u.test(last) || isNameAfter(END_NAME.exec(last)?.[1])) return 'other'
    // The forms that two readers can judge in two ways: a list of points ends
    // with a dash, a name can follow a dash in the middle of a sentence.
    const unclear =
        SINGLE_MARK.test(lines.join(' ')) ||
        lines.some((line) => LINK_LINE.test(line)) ||
        /^[*_]*-/u.test(last) ||
        /\s(?:[—–―]|--+|-)\s*[*_]*(?:\[|@|\p{Lu})[^.!?]{0,80}$/u.test(last) ||
        QUOTED_SITE.test(text.slice(quote))
    return unclear ? 'unclear' : 'author'
}

/** The parts of a node that hold text of their own. */
export const TEXT_BLOCKS: ReadonlySet<string> = new Set([
    'paragraph',
    'heading',
    'tableCell',
    'calloutTitle'
])

/** The text blocks of a quote. */
export function textBlocksOf(quote: Node): Node[] {
    return [...nodesIn(quote)].filter(
        ({ type }) => TEXT_BLOCKS.has(type) && type !== 'calloutTitle'
    )
}

/** The kinds of the paragraphs of a quote: its text, or only the name of its author. */
export function paragraphsOf(
    quote: Node,
    text: Text,
    proseOf: (node: Node) => string
): { readonly text: number; readonly unclear: number } {
    let sure = 0
    let unclear = 0
    for (const block of textBlocksOf(quote)) {
        const lines = text
            .slice(block)
            .split('\n')
            .map((line) => line.replace(/^[ \t]*(?:>[ \t]*)+/u, '').trim())
            .filter((line) => line !== '')
        if (lines.every(namesAuthor)) continue
        const words = wordsOf(proseOf(block)).length
        // A short line with no end of a sentence can be a name with no dash;
        // a line with links only has nothing to translate.
        if (words === 0 || (words <= 4 && !/[.!?…]["”»)*_]*$/u.test(lines.at(-1) ?? '')))
            unclear += 1
        else sure += 1
    }
    return { text: sure, unclear }
}

/** The text of a quote without the lines that only name its author. */
export function quotedText(quote: Node, proseOf: (node: Node) => string): string {
    return textBlocksOf(quote)
        .map((block) =>
            proseOf(block)
                .split('\n')
                .filter((line) => !namesAuthor(line))
                .join('\n')
        )
        .join('\n')
}

/** A word of a heading that says that quotes stand under it. */
const QUOTE_HEADING = /(?<![\p{L}\p{N}])(?:quotes?|citations?)(?![\p{L}\p{N}])/iu

/** A text that starts in quotation marks: the quote, and what stands after its last mark. */
const QUOTED_TEXT =
    /^[*_=]*(["“”«„‘'])(.+?)["”“»’'](?=[\s.,;:!?*_=)(—–-]|$)[.,!?]*[*_=]*([^"“”«»„]*)$/su

/** What a list item is, by the rule of the contract, with the words of its quote. */
export interface QuotedItem {
    readonly owner: Owner
    readonly quoted: string
}

/**
 * Whose words the list item holds. An item is a quote of another person when
 * its whole text is in quotation marks, with an author or a source after it or
 * not, under a heading that names quotes.
 *
 * @param headings the heading above the item first, then the headings that hold it
 */
export function itemOwnerOf(item: Node, text: Text, headings: readonly string[]): QuotedItem {
    const [first, ...more] = childrenOf(item)
    const nobody: QuotedItem = { owner: 'author', quoted: '' }
    if (first?.type !== 'paragraph') return nobody
    const found = QUOTED_TEXT.exec(
        text
            .slice(first)
            .replace(/\s\^[\w-]+\s*$/u, '')
            .trim()
    )
    if (found === null) return nobody
    const [, mark = '', quoted = '', rest = ''] = found
    const [nearest = '', ...above] = headings
    const under = QUOTE_HEADING.test(nearest)
    if (!under && !above.some((heading) => QUOTE_HEADING.test(heading))) return nobody
    // `"One" is a word` is no quote as a whole.
    const source = rest.trim()
    if (source !== '' && !/^(?:[—–―([,@]|-)/u.test(source)) return nobody
    const clear =
        under &&
        more.length === 0 &&
        !/["“”«»„]/u.test(quoted) &&
        mark !== "'" &&
        wordsOf(source).length <= 12 &&
        !source.includes(';')
    return { owner: clear ? 'other' : 'unclear', quoted }
}
