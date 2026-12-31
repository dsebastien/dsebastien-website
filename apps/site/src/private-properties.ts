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
    type Alias,
    type Scalar,
    type YAMLMap
} from 'yaml'
import { smallLetters } from '@dsebastien-website/resolver'
import { marksOf } from '../../plugin/src/publishing/frontmatter.ts'
import { foldedForm } from '../../plugin/src/publishing/names.ts'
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
// read again: it must have the properties of the note without the private ones,
// and name a private key nowhere else than in their values.
// A note that names a private key and that cannot be read this way is refused
// (`PrivatePropertiesError`), never given as it is.
//
// The names come from the configuration of the content store
// (`readPrivateProperties()` of `content-store.ts`). A name of the list is
// compared as it is: its signs are a part of it, and only the signs around the
// name that a note has are passed over.
//
// No script of a page imports this module: a page never holds the keys.

/** A name with a letter in it: what stands around it can be signs only. */
const WITH_LETTER = /[\p{L}\p{N}_]/u

/** The letters of a name that YAML can write in another way: a space, a quote and a slash. */
const WITH_FORMS = /[\s'"\\/]/u

/** The expression that finds a name in YAML, also in a text in quotes: `it''s`, `\"`, a space that is a line end. */
function formsOf(name: string): string {
    return Array.from(name, (letter) => {
        if (/\s/u.test(letter)) return '(?:\\\\?\\s|\\\\[_lp])+'
        if (letter === "'") return "''?"
        const same = RegExp.escape(letter)
        return WITH_FORMS.test(letter) ? `\\\\?${same}` : same
    }).join('')
}

/**
 * The text in the folded form (`foldedForm()`), but for the letters that an
 * expression with the flag `i` takes as the same: the ASCII capitals and the
 * two small forms of sigma. The folded form reads each letter in a table,
 * which is slow for the properties of all the notes.
 */
function foldedText(text: string): string {
    if (/^[\0-\x7f]*$/u.test(text)) return text
    return text
        .normalize('NFC')
        .replace(/[A-Z](?=[^\0-\x7f])|[^\0-\x7f]+/gu, smallLetters)
        .normalize('NFC')
}

/** The names of the private properties, and the questions about them. */
class PrivateKeys {
    /**
     * True when a name holds a double quote or a backslash. `JSON.stringify()`
     * adds these signs to the public values, so the count of a name in them is
     * not sure then (`parsedText()`).
     */
    readonly haveForms: boolean
    readonly #name: RegExp
    readonly #anywhere: RegExp
    readonly #asWord: RegExp

    constructor(keys: readonly string[]) {
        const folded = keys.map(foldedForm)
        this.haveForms = folded.some((name) => /["\\]/u.test(name))
        // With a sign too many around it (`lent_to::`), a private property is still private.
        const names = folded.map((name) => {
            const around = WITH_LETTER.test(name) ? '[^\\p{L}\\p{N}_]*' : '\\s*'
            return `${around}${RegExp.escape(name)}${around}`
        })
        this.#name = new RegExp(`^(?:${names.join('|')})$`, 'iu')
        // A letter before the name makes a longer name, but not the one of an escape (`\nlent_to`).
        const forms = folded.map(formsOf).join('|')
        this.#anywhere = new RegExp(
            `(?:(?<=\\\\.)|(?<![\\p{L}\\p{N}_]))(?:${forms})(?![\\p{L}\\p{N}_])`,
            'iu'
        )
        this.#asWord = new RegExp(
            `(?:(?<=\\\\.)|(?<![\\p{L}\\p{N}_]-*))(?:${forms})(?!-*[\\p{L}\\p{N}_])`,
            'giu'
        )
    }

    /** True when a property of this name is private, in any letter case and Unicode form. */
    has(name: string): boolean {
        return this.#name.test(foldedForm(name))
    }

    /** True when the YAML holds a private name anywhere, also behind the escapes of a text in double quotes. */
    areIn(yaml: string): boolean {
        if (this.#anywhere.test(foldedText(yaml))) return true
        return yaml.includes('\\') && this.#anywhere.test(foldedText(unescaped(yaml)))
    }

    /** How often a text names a private property, and not only a longer name that holds it. */
    countIn(text: string): number {
        return [...foldedText(unescaped(text)).matchAll(this.#asWord)].length
    }
}

/** The names of each list, made one time: a build reads each note with the same list. */
const madeKeys = new WeakMap<readonly string[], PrivateKeys>()

function keysOf(list: readonly string[]): PrivateKeys {
    const made = madeKeys.get(list) ?? new PrivateKeys(list)
    madeKeys.set(list, made)
    return made
}

/** The text with its joined lines and the escapes of YAML that can stand for a letter of a key read. */
function unescaped(text: string): string {
    return text.replace(
        /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|\r?\n[ \t]*|\\)/gu,
        (escape: string, two?: string, four?: string, eight?: string) => {
            if (escape === '\\\\') return escape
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

/** A line that is only `---`, also when a lone carriage return ends it. */
const FENCE = /---[ \t]*(?:[\r\n]|$)/uy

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

/**
 * A property on one line at column 0: no value, a text in quotes with no
 * escape, or a plain text. A plain text starts with a letter, a number or a
 * picture such as a star, which is no sign of YAML.
 */
const REGULAR_LINE =
    /^([\p{L}\p{N}_][^\s:"'#]*):(?:[ \t]+(?:"[^"\\]*"|'[^']*'|[\p{L}\p{N}\p{So}](?:(?!:[ \t]|[ \t]#)[^\r])*)?)?[ \t]*\r?$/u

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
        if (!ends || !keys.has(REGULAR_LINE.exec(line)?.[1] ?? '')) return undefined
    }
    const open = staying.join('\n')
    // A name with a space can be on two lines.
    return keys.areIn(open) ? undefined : open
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

/**
 * The YAML without the lines of the private properties at its top, and
 * without the comment lines that name one. The comment lines right below
 * either leave with it, as they can go on with it. The blank lines before the
 * next property stay, and so do the comments below them, but for a comment
 * that is indented more than the key: it belongs to the value.
 */
function withoutLines(
    yaml: string,
    map: YAMLMap.Parsed | null,
    keys: PrivateKeys,
    leavingNames: ReadonlySet<string>
): string {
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
        if (keys.countIn(lines[named] ?? '') === 0) continue
        for (let line = named; comments.has(line); line += 1) leaving.add(line)
    }
    const pairs = map === null || map.flow === true ? [] : map.items
    for (const [index, pair] of pairs.entries()) {
        if (!isScalar(pair.key) || !leavingNames.has(readName(pair.key))) continue
        const next = pairs[index + 1]
        const first = lineOf(pair.key.range[0])
        const end = next === undefined ? lines.length : lineOf(next.key.range[0])
        let last = end - 1
        while (last > first && (indentOf(last) === -1 || comments.has(last))) last -= 1
        for (let line = last + 1; line < end; line += 1) {
            const isRightBelow = line === last + 1
            const isInside = indentOf(line) > indentOf(first)
            if (comments.has(line) && (isRightBelow || isInside)) last = line
            else if (indentOf(line) !== -1) break
        }
        for (let line = first; line <= last; line += 1) leaving.add(line)
    }
    return lines.filter((_line, index) => !leaving.has(index)).join('')
}

/** The name of a property as the reader gives it: `1.0` is `1`, and `null` with no quotes is an empty name. */
function readName(key: Scalar): string {
    const value = key.value as string | number | bigint | boolean | null
    return value === null ? '' : String(value)
}

/**
 * The value of a property without the private keys at any depth. A value that
 * is no text, number, list or map of keys (a set, bytes) refuses the note.
 */
function publicValue(value: unknown, leavingNames: ReadonlySet<string>): unknown {
    if (Array.isArray(value)) return value.map((item) => publicValue(item, leavingNames))
    if (typeof value !== 'object' || value === null) return value
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new PrivatePropertiesError()
    return Object.fromEntries(
        Object.entries(value)
            .filter(([key]) => !leavingNames.has(key))
            .map(([key, item]) => [key, publicValue(item, leavingNames)])
    )
}

/**
 * These properties in YAML, with the line ends of the note. The form and the
 * comments of the note are lost, also the form of a number (`1.10` is `1.1`).
 * Each text is in double quotes, so no reader takes one for another value.
 */
function yamlOf(properties: unknown, yaml: string): string {
    const lineEnd = /\r?\n/u.exec(yaml)?.[0] ?? '\n'
    const text = isDeepStrictEqual(properties, {})
        ? ''
        : new Document(properties, YAML_OPTIONS).toString({
              lineWidth: 0,
              defaultStringType: 'QUOTE_DOUBLE',
              defaultKeyType: 'PLAIN'
          })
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
 * uses), or when a private key is still named outside of their values (a
 * comment at the end of a line, a pair that the reader does not show), the
 * properties are written again from their public values.
 */
function parsedText(text: string, block: Block, keys: PrivateKeys): string {
    const yaml = text.slice(block.start, block.end)
    const document = parseDocument(yaml, YAML_OPTIONS)
    const { contents } = document
    let isClear = contents === null || isMap(contents)
    const aliases: Alias[] = []
    const leavingNames = new Set<string>()
    visit(document, {
        Pair: (_place, pair) => {
            const key = isAlias(pair.key) ? pair.key.resolve(document) : pair.key
            // A list or a map as a key is a text for the reader, which could hold a private key.
            if (isCollection(key)) isClear = false
            if (!isScalar(key)) return
            const name = readName(key)
            if (keys.has(key.source ?? name) || keys.has(name)) leavingNames.add(name)
        },
        Alias: (_place, alias) => {
            aliases.push(alias)
        }
    })
    if (!isClear) throw new PrivatePropertiesError()
    const expected = publicValue(readProperties(text), leavingNames)
    // The public values can name a private key too. An alias repeats a value,
    // and `unescaped()` joins the line below a backslash also where it is only
    // a sign: the numbers cannot be compared then, and no name may be left.
    const isUncertain = aliases.length > 0 || /\\\r?\n/u.test(yaml)
    const allowed = isUncertain ? 0 : keys.countIn(JSON.stringify(expected))
    const lines = withoutLines(yaml, isMap(contents) ? contents : null, keys, leavingNames)
    const result = withYaml(text, block, lines)
    const isPublic = keys.countIn(lines) <= allowed && !(keys.haveForms && keys.areIn(lines))
    if (isPublic && hasProperties(result, expected)) return result
    const written = withYaml(text, block, yamlOf(expected, yaml))
    if (hasProperties(written, expected)) return written
    throw new PrivatePropertiesError()
}

/**
 * The public text of a cleaned note: the text without the properties of these
 * names, in any letter case and any Unicode form (`foldedForm()`), and with
 * any signs around them. A note that names none of them in its properties
 * comes back as the same string, and is not parsed.
 *
 * @param text the text of the cleaned note
 * @param keys the names of the private properties (`readPrivateProperties()`)
 * @throws PrivatePropertiesError when the note names one and cannot be read without it
 */
export function publicTextOf(text: string, keys: readonly string[]): string {
    if (keys.length === 0) return text
    const names = keysOf(keys)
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
