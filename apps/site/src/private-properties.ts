import { isDeepStrictEqual } from 'node:util'
import { extractFrontmatter } from '@astrojs/markdown-remark'
import {
    Document,
    isAlias,
    isCollection,
    isMap,
    isScalar,
    parseDocument,
    Parser,
    visit,
    type Pair,
    type YAMLMap
} from 'yaml'
import { marksOf } from '../../plugin/src/publishing/frontmatter.ts'
import { PrivatePropertiesError, readProperties, YAML_OPTIONS } from './note-properties.ts'

// The public text of a cleaned note (issue 6, R217, business rule 14): the
// text without its private properties. The one read of a cleaned note
// (`readCleanedNote()` of `content-store.ts`) and the loader of the content
// collection (`notes-loader.ts`) give this text, so every output of the site
// derives from it and none needs a filter of its own. The vault and the
// content store keep the properties.
//
// Almost every private property is one line of a plain form, which leaves with
// no parser (`withoutRegularLines()`: a build reads thousands of them). Any
// other note goes through the YAML parser (`parsedText()`), and its result is
// read again: it must have the properties of the note without the private ones.
// A note that names a private key and that cannot be read this way is refused
// (`PrivatePropertiesError`), never given as it is.
//
// No script of a page imports this module: a page never holds the keys.

/** The private properties of the site: no output holds one of them, or its value. */
export const PRIVATE_PROPERTIES: readonly string[] = ['lent_to', 'pledged_via']

/** The text with its ASCII capital letters in small letters: Obsidian reads the name of a property so. */
function asciiLower(text: string): string {
    return text.replace(/[A-Z]/gu, (letter) => letter.toLowerCase())
}

/** The names of the private properties, and the questions about them. */
class PrivateKeys {
    readonly #names: ReadonlySet<string>
    readonly #anywhere: RegExp
    readonly #asWord: RegExp

    constructor(keys: readonly string[]) {
        this.#names = new Set(keys.map(asciiLower))
        const names = keys.map((key) => RegExp.escape(key)).join('|')
        this.#anywhere = new RegExp(names, 'iu')
        this.#asWord = new RegExp(`(?<![\\w-])(?:${names})(?![\\w-])`, 'iu')
    }

    has(name: string | undefined): boolean {
        return name !== undefined && this.#names.has(asciiLower(name.trim()))
    }

    /** True when the YAML holds a private name anywhere, also behind the escapes of a text in double quotes. */
    areIn(yaml: string): boolean {
        return this.#anywhere.test(yaml.includes('\\') ? unescaped(yaml) : yaml)
    }

    /** True when a comment names a private property, and not only a longer name that holds it. */
    areNamedIn(comment: string): boolean {
        return this.#asWord.test(comment)
    }
}

/** The text with its joined lines and the escapes of YAML that can stand for a letter of a key read. */
function unescaped(text: string): string {
    return text.replace(
        /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|\r?\n[ \t]*)/gu,
        (_escape, two?: string, four?: string, eight?: string) => {
            const code = Number.parseInt(two ?? four ?? eight ?? '', 16)
            return code <= 0x10ffff ? String.fromCodePoint(code) : ''
        }
    )
}

/** The text between two marks of a note: where it starts, and where the closing mark does. */
interface Block {
    readonly start: number
    readonly end: number
}

/** The length of an opening mark and of a closing mark. */
const MARK = '---'.length

/** The start of a note with properties, up to the end of the opening mark, by the rule of the reader of Astro. */
const OPENING = /^(?:\uFEFF?|\s*\n)(?:---|\+\+\+)/u

/** Lines from one that is only `---` to the next one that is. */
const FENCED = /---[ \t]*\r?\n(?:[\s\S]*?\n)??(?=---[ \t]*\r?(?:\n|$))/uy

/** A line that is only `---`. */
const FENCE = /---[ \t\r]*(?:\n|$)/uy

function matchAt(pattern: RegExp, text: string, at: number): string | undefined {
    pattern.lastIndex = at
    return pattern.exec(text)?.[0]
}

/** The block that the site reads as the properties of a note (`readProperties()`), or takes from its text. */
function blockOfSite(text: string): Block | undefined {
    const yaml = extractFrontmatter(text)
    const start = OPENING.exec(text)?.[0].length
    return yaml === undefined || start === undefined
        ? undefined
        : { start, end: start + yaml.length }
}

/** The block between the line at this place, when it is only `---`, and the next line that is only `---`. */
function blockOfLines(text: string, at: number): Block | undefined {
    const lines = matchAt(FENCED, text, at)
    return lines === undefined ? undefined : { start: at + MARK, end: at + lines.length }
}

/**
 * The properties of a note that names a private key in them, or `undefined`
 * when it names none. It refuses a note whose private key is where the
 * readers do not agree: in the block of the site and not in the lines between
 * `---` and `---`, or the other way round, or below a line `---` that no line
 * closes (every line of such a note counts, as for the guards of the tool).
 */
function propertiesWith(text: string, keys: PrivateKeys): Block | undefined {
    const site = blockOfSite(text)
    const opening = site === undefined ? marksOf(text).length : site.start - MARK
    const lines = blockOfLines(text, opening)
    if (site !== undefined && site.end === lines?.end) {
        return keys.areIn(text.slice(site.start, site.end)) ? site : undefined
    }
    const isOpen = lines === undefined && matchAt(FENCE, text, opening) !== undefined
    const end = isOpen ? text.length : Math.max(site?.end ?? opening, lines?.end ?? opening)
    if (keys.areIn(text.slice(opening, end))) throw new PrivatePropertiesError()
    return undefined
}

/**
 * The note with this YAML as its properties. When no property and no comment
 * is left, the two `---` lines leave too, unless the site or Obsidian would
 * then read the text below them as properties (as `dropEmptyProperties` of
 * the tool does).
 */
function withYaml(text: string, block: Block, yaml: string): string {
    if (yaml.trim() === '') {
        const below = /^---[^\n]*\n?/u.exec(text.slice(block.end))?.[0].length ?? 0
        const bare = `${text.slice(0, block.start - MARK)}${text.slice(block.end + below)}`
        const lines = blockOfLines(bare, marksOf(bare).length)
        if (blockOfSite(bare) === undefined && lines === undefined) return bare
    }
    return `${text.slice(0, block.start)}${yaml}${text.slice(block.end)}`
}

/** A property on one line at column 0: no value, a text in quotes with no escape, or a plain text. */
const REGULAR_LINE =
    /^([^\s:"'#]+):(?:[ \t]+(?:"[^"\\]*"|'[^']*'|[\p{L}\p{N}](?:(?!:[ \t]|[ \t]#)[^\r])*)?)?[ \t]*\r?$/u

/** A line at column 0 that starts a property. */
const KEY_LINE = /^\w[\w-]*:(?:[ \t\r]|$)/u

/** YAML that is not plain lines: an escape, or a line that starts a flow map, a tag, an anchor or block text. */
const IRREGULAR = /\\|^[ \t]*[{&!|>]/mu

/**
 * The YAML without its private properties when each line that holds a private
 * name is a regular line, else `undefined`.
 *
 * It is safe with no parser. A line at column 0 is never inside the value of
 * a property above it: block text, a text of several lines and a flow list
 * are all indented there. The value ends on its line, because it is closed or
 * plain and the next line starts another property. It holds no anchor, so no
 * other property needs it. And as every line with a private name is one of
 * these lines, no private key stays anywhere else.
 */
function withoutRegularLines(yaml: string, keys: PrivateKeys): string | undefined {
    if (IRREGULAR.test(yaml)) return undefined
    const lines = yaml.split('\n')
    const staying: string[] = []
    for (const [index, line] of lines.entries()) {
        if (!keys.areIn(line)) {
            staying.push(line)
            continue
        }
        // The last item is the empty text after the last line end.
        const isLast = index + 2 === lines.length
        const ends = isLast || KEY_LINE.test(lines[index + 1] ?? '')
        if (!ends || !keys.has(REGULAR_LINE.exec(line)?.[1])) return undefined
    }
    return staying.join('\n')
}

/** The places of the comments of the YAML: a `#` inside a text is none. */
function commentsOf(yaml: string): number[] {
    const found: number[] = []
    const read = (token: unknown): void => {
        if (typeof token !== 'object' || token === null) return
        const { type, offset } = token as { type?: unknown; offset?: number }
        if (type === 'comment' && offset !== undefined) found.push(offset)
        Object.values(token).forEach(read)
    }
    read([...new Parser().parse(yaml)])
    return found
}

/** The start of a property: its key, or what stands before the key (`?`, an anchor, a tag). */
function startOf(pair: Pair): number {
    const before = pair.srcToken?.start.find(
        ({ type }) => type !== 'space' && type !== 'newline' && type !== 'comment'
    )
    return before?.offset ?? (isScalar(pair.key) ? pair.key.range?.[0] : undefined) ?? 0
}

/**
 * The YAML without the lines of the private properties at its top, and
 * without the comment lines that name one (with the comment lines right below
 * them). A property ends above the blank lines and the comments that stand
 * before the next one: those stay, but for a comment that is indented more
 * than the key.
 */
function withoutLines(yaml: string, map: YAMLMap | null, keys: PrivateKeys): string {
    const lines = yaml.split(/(?<=\n)/u)
    const lineOf = (at: number): number => yaml.slice(0, at).split('\n').length - 1
    const indentOf = (line: number): number => lines[line]?.search(/\S/u) ?? 0
    const comments = new Set(
        commentsOf(yaml)
            .map(lineOf)
            .filter((line) => lines[line]?.[indentOf(line)] === '#')
    )
    const leaving = new Set<number>()
    for (const named of comments) {
        if (!keys.areNamedIn(lines[named] ?? '')) continue
        for (let line = named; comments.has(line); line += 1) leaving.add(line)
    }
    const pairs = map === null || map.flow === true ? [] : map.items
    for (const [index, pair] of pairs.entries()) {
        if (!isScalar(pair.key) || !keys.has(String(pair.key.value))) continue
        const next = pairs[index + 1]
        const first = lineOf(startOf(pair))
        let last = (next === undefined ? lines.length : lineOf(startOf(next))) - 1
        while (last > first && (indentOf(last) === -1 || comments.has(last))) last -= 1
        // An indented comment below the value belongs to it.
        for (let line = last + 1; line < lines.length; line += 1) {
            const isInside = comments.has(line) && indentOf(line) > indentOf(first)
            if (isInside) last = line
            else if (indentOf(line) !== -1) break
        }
        for (let line = first; line <= last; line += 1) leaving.add(line)
    }
    return lines.filter((_line, index) => !leaving.has(index)).join('')
}

/**
 * The value of a property without the private keys at any depth. A value that
 * is no text, number, list or map of keys (a set, bytes) refuses the note.
 */
function publicValue(value: unknown, keys: PrivateKeys): unknown {
    if (Array.isArray(value)) return value.map((item) => publicValue(item, keys))
    if (typeof value !== 'object' || value === null) return value
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new PrivatePropertiesError()
    return Object.fromEntries(
        Object.entries(value)
            .filter(([key]) => !keys.has(key))
            .map(([key, item]) => [key, publicValue(item, keys)])
    )
}

/** These properties in YAML, with the line ends of the note. The form and the comments of the note are lost. */
function yamlOf(properties: unknown, yaml: string): string {
    const lineEnd = /\r?\n/u.exec(yaml)?.[0] ?? '\n'
    const text = isDeepStrictEqual(properties, {})
        ? ''
        : new Document(properties, YAML_OPTIONS).toString({ lineWidth: 0 })
    return `\n${text}`.replaceAll('\n', lineEnd)
}

function hasProperties(text: string, properties: unknown): boolean {
    try {
        return isDeepStrictEqual(readProperties(text), properties)
    } catch {
        return false
    }
}

/**
 * The public text of a note through the YAML parser. A private property at
 * the top leaves with its lines, and every other line stays byte for byte.
 * When that does not give the public properties (a private key inside another
 * property, the flow form, an anchor of a private value that another property
 * uses), the properties are written again from their public values.
 */
function parsedText(text: string, block: Block, keys: PrivateKeys): string {
    const yaml = text.slice(block.start, block.end)
    const document = parseDocument(yaml, { ...YAML_OPTIONS, keepSourceTokens: true })
    const { contents } = document
    let isClear = document.errors.length === 0 && (contents === null || isMap(contents))
    visit(document, {
        // A list or a map as a key is a text for the reader, which could hold a private key.
        Pair: (_place, { key }) => {
            if (isCollection(isAlias(key) ? key.resolve(document) : key)) isClear = false
        }
    })
    if (!isClear) throw new PrivatePropertiesError()
    const expected = publicValue(readProperties(text), keys)
    const map = isMap(contents) ? contents : null
    for (const make of [() => withoutLines(yaml, map, keys), () => yamlOf(expected, yaml)]) {
        const result = withYaml(text, block, make())
        if (hasProperties(result, expected)) return result
    }
    throw new PrivatePropertiesError()
}

/**
 * The public text of a cleaned note: the text without the properties of these
 * keys, in any case of their ASCII letters. A note that names none of them in
 * its properties comes back as the same string, and is not parsed.
 *
 * @param text the text of the cleaned note
 * @param keys the names of the private properties
 * @throws PrivatePropertiesError when the note names one and cannot be read without it
 */
export function publicTextOf(text: string, keys: readonly string[]): string {
    if (keys.length === 0) return text
    const names = new PrivateKeys(keys)
    const block = propertiesWith(text, names)
    if (block === undefined) return text
    const regular = withoutRegularLines(text.slice(block.start, block.end), names)
    if (regular !== undefined) return withYaml(text, block, regular)
    try {
        return parsedText(text, block, names)
    } catch {
        // The messages of the parser quote the lines of the note.
        throw new PrivatePropertiesError()
    }
}

/**
 * The note with only the attachments that its public text links to: the
 * manifest entry also lists a file that only a private property links.
 *
 * @param note a published note
 * @param linkPaths the link paths of its public text, as the tool reads them
 * (`linkPathsOf()`), or `undefined` for a note that had no private property
 */
export function withLinkedAttachments<
    Note extends { readonly attachments: { readonly link: string }[] }
>(note: Note, linkPaths: ReadonlySet<string> | undefined): Note {
    if (linkPaths === undefined) return note
    return { ...note, attachments: note.attachments.filter(({ link }) => linkPaths.has(link)) }
}
