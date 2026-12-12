import { refreshLinesOf } from './frozen.ts'

// The notes whose list can change after a run (decision R131, issue 186):
// rule 11 of "The frozen lists of a note". The refresh after a run (R84) asks
// the serializer only about them. A strict reader recognizes one safe shape
// of a query, a `FROM` that is a conjunction with a plain tag or a link
// (`[[X]]`, or the self link `[[]]`), and sends everything else to "ask": the
// rule fails to the side of a refresh. In the plugin only, outside the parity
// rule (PUB-101).

/**
 * What the refresh reads in a line of a query: the link targets and the
 * plain tags of its `FROM` (`''` for the self link `[[]]`), or "ask".
 */
export type QueryShape =
    | {
          readonly kind: 'narrowed'
          readonly links: readonly string[]
          readonly tags: readonly string[]
      }
    | { readonly kind: 'ask' }

const ASK: QueryShape = { kind: 'ask' }

/** The markers of the block queries that the serializer runs again (rule 4); the inline and JS markers are asked. */
const BLOCK_MARKERS: readonly string[] = [
    '<!-- QueryToSerialize:',
    '<!-- dataview-serializer-query:'
]

/** A character of a word of a query. */
const WORD = '[\\p{L}\\p{N}_-]'

/** A keyword or a name as a whole word, in any letter case. */
function wordPattern(names: string): RegExp {
    return new RegExp(`(?<!${WORD})(?:${names})(?!${WORD})`, 'iu')
}

const KIND = new RegExp(`^(?:LIST|TABLE|TASK)(?!${WORD})`, 'iu')
const FROM = wordPattern('FROM')
const TAIL_START = new RegExp(`^(?:WHERE|SORT|LIMIT)(?!${WORD})`, 'iu')
const TAG = '#[\\p{L}\\p{N}_/-]+'
/** A plain tag, or a link with no heading, block or alias, or the self link `[[]]`. */
const PLAIN = new RegExp(`(${TAG})|\\[\\[([^[\\]|#^]*)\\]\\]`, 'uy')
/** A negated tag: `!` or `-` right before a tag. */
const NEGATED = new RegExp(`[!-]${TAG}`, 'uy')
/** A group of tags joined by `OR` in parentheses. */
const GROUP = new RegExp(`\\(\\s*${TAG}(?:\\s+OR\\s+${TAG})*\\s*\\)`, 'iuy')
const AND = /\s+AND\s+/iuy
/** The words outside the `FROM` that make a query unsafe: another clause, or a read of another note. */
const UNSAFE_WORDS = wordPattern('FROM|FLATTEN|GROUP|this|outlinks|inlinks')
const UNSAFE_CALLS = new RegExp(`(?<!${WORD})(?:link|elink|embed|meta|outgoing)\\s*\\(`, 'iu')

/**
 * The text with each string literal (`"..."`, with `\` escapes) emptied: a
 * string reads no note, whatever it holds. Undefined when a quote is left
 * open.
 */
function withoutStrings(text: string): string | undefined {
    const emptied = text.replace(/"(?:[^"\\]|\\.)*"/gu, '""')
    return emptied.replaceAll('""', '').includes('"') ? undefined : emptied
}

/** A call of `link` or `embed`, which builds a value and reads no note by itself. */
const SAFE_CALL = new RegExp(`(?<!${WORD})(?:link|embed)\\s*\\(`, 'giu')

/**
 * The text with each call of `link(` or `embed(` whose result is not read
 * further (no `.` and no `[` after its closing parenthesis) renamed, so that
 * the check of the calls accepts it; its arguments stay to be checked.
 * Undefined when such a call is not closed or its result is read.
 */
function withoutSafeCalls(text: string | undefined): string | undefined {
    if (text === undefined) {
        return undefined
    }
    let result = text
    for (const call of text.matchAll(SAFE_CALL)) {
        let depth = 0
        let end = -1
        for (let at = call.index + call[0].length - 1; at < text.length; at += 1) {
            const character = text.charAt(at)
            depth += character === '(' ? 1 : character === ')' ? -1 : 0
            if (depth === 0) {
                end = at
                break
            }
        }
        if (end === -1 || /^\s*[.[]/u.test(text.slice(end + 1))) {
            return undefined
        }
        // The same length: the later indexes stay right.
        result = `${result.slice(0, call.index)}${'_'.repeat(call[0].length - 1)}(${result.slice(call.index + call[0].length)}`
    }
    return result
}

/**
 * `this.file.link`, `this.file.name` and `this.file.path`, in small letters:
 * they read the note that holds the query, which the run did not write (else
 * it is asked). A `.` or a `[` after one stays in the text and fails the check.
 */
const THIS_FILE = /(?<![\p{L}\p{N}_.-])this\.file\.(?:link|name|path)(?![\p{L}\p{N}_-])/gu

/**
 * True when the part of a query outside its `FROM` reads no other note and
 * adds no clause that changes its rows. Its string literals are not read,
 * a call of `link(` or `embed(` whose result is not read further is
 * accepted, and so are `this.file.link`, `this.file.name` and
 * `this.file.path`. Then: no `[` or `]`, no unsafe word or call, and no dot but the
 * dot of a plain number (digits on both sides, and no letter, `_` or dot
 * glued to it) or the dot of `file.<name>`.
 */
function readsOnlyItsRows(query: string): boolean {
    const text = withoutSafeCalls(withoutStrings(query))?.replace(THIS_FILE, '_')
    if (
        text === undefined ||
        /[[\]]/u.test(text) ||
        UNSAFE_WORDS.test(text) ||
        UNSAFE_CALLS.test(text)
    ) {
        return false
    }
    const rest = text
        .replace(/(?<![\p{L}\p{N}_.])file\.[\p{L}\p{N}_]+/giu, '')
        .replace(/(?<![\p{L}\p{N}_.])\p{N}+\.\p{N}+(?![\p{L}\p{N}_.])/gu, '')
    return !rest.includes('.')
}

/** The term at `at` of a `FROM`: its end, and its plain tag or link target, or undefined. */
function termAt(
    text: string,
    at: number
): { readonly end: number; readonly tag?: string; readonly link?: string } | undefined {
    PLAIN.lastIndex = at
    const plain = PLAIN.exec(text)
    if (plain !== null) {
        const [, tag, link] = plain
        if (tag !== undefined) {
            return { end: PLAIN.lastIndex, tag }
        }
        // `[[]]` is the self link; any other target is read whole.
        if (link === undefined || link.trim() !== link || (link === '' && plain[0] !== '[[]]')) {
            return undefined
        }
        return { end: PLAIN.lastIndex, link }
    }
    for (const pattern of [NEGATED, GROUP]) {
        pattern.lastIndex = at
        if (pattern.exec(text) !== null) {
            return { end: pattern.lastIndex }
        }
    }
    return undefined
}

/** The links and the plain tags of a safe `FROM` part and the tail after it, or undefined. */
function fromOf(
    text: string
): { readonly links: string[]; readonly tags: string[]; readonly tail: string } | undefined {
    const links: string[] = []
    const tags: string[] = []
    let at = 0
    for (;;) {
        const term = termAt(text, at)
        if (term === undefined) {
            return undefined
        }
        if (term.tag !== undefined) {
            tags.push(term.tag)
        }
        if (term.link !== undefined) {
            links.push(term.link)
        }
        at = term.end
        AND.lastIndex = at
        if (AND.exec(text) === null) {
            break
        }
        at = AND.lastIndex
    }
    const tail = text.slice(at)
    if (tail.length > 0 && !/^\s/u.test(tail)) {
        return undefined
    }
    // Negated tags and groups only narrow the result: something must name it.
    return links.length === 0 && tags.length === 0 ? undefined : { links, tags, tail: tail.trim() }
}

/**
 * The shape of the query of a line of a note (rule 11 of "The frozen lists
 * of a note"): the link targets and the plain tags of its `FROM` when the
 * line is of the safe shape, else "ask".
 */
export function queryShape(line: string): QueryShape {
    if (line.split('<!--').length !== 2) {
        return ASK
    }
    const marker = BLOCK_MARKERS.find((one) => line.includes(one))
    if (marker === undefined) {
        return ASK
    }
    const rest = line.slice(line.indexOf(marker) + marker.length)
    const end = rest.indexOf('-->')
    if (end === -1 || !/^[ \t\r]*$/u.test(rest.slice(end + 3))) {
        return ASK
    }
    const query = rest.slice(0, end).trim()
    const kind = KIND.exec(query)
    const from = FROM.exec(query)
    if (kind === null || from === null) {
        return ASK
    }
    const head = query.slice(kind[0].length, from.index)
    const found = fromOf(query.slice(from.index + from[0].length).replace(/^\s+/u, ''))
    if (
        found === undefined ||
        (found.tail.length > 0 && !TAIL_START.test(found.tail)) ||
        !readsOnlyItsRows(head) ||
        !readsOnlyItsRows(found.tail)
    ) {
        return ASK
    }
    return { kind: 'narrowed', links: found.links, tags: found.tags }
}

/** The links and the tags of the notes as Obsidian knows them, for the refresh after a run (R131). */
export interface NoteLinks {
    /** The vault path of the file that a link names from a note, or undefined when it resolves to none. */
    resolve(link: string, from: string): string | undefined
    /**
     * The vault paths of the files that a note links to (its text, its
     * properties and its embeds), or undefined when Obsidian does not know them.
     */
    linksOf(path: string): ReadonlySet<string> | undefined
    /**
     * The tags of a note (its properties and its text, with `#`), or
     * undefined when Obsidian does not know them.
     */
    tagsOf(path: string): ReadonlySet<string> | undefined
}

/** The link targets and the plain tags of the `FROM` of a line of the safe shape. */
export interface ListShape {
    readonly links: readonly string[]
    readonly tags: readonly string[]
}

/**
 * The lists of a note as the rule reads them: the shape of each line of rule
 * 4, in order, or `ask` when one line is not of the safe shape or the note
 * has no such line. The index of facts keeps it (issue 186), so the refresh
 * decides with no read of the text.
 */
export type ListShapes = readonly ListShape[] | 'ask'

/** The shapes of the lists of a note (rule 11 of "The frozen lists of a note"). */
export function listShapesOf(text: string): ListShapes {
    // Every line of rule 4, whatever it names, also inside a fence: a query
    // over several lines opens on a line that is not closed, so it is asked.
    const lines = refreshLinesOf(text)
    if (lines.length === 0) {
        return 'ask'
    }
    const shapes: ListShape[] = []
    for (const line of lines) {
        const shape = queryShape(line)
        if (shape.kind === 'ask') {
            return 'ask'
        }
        shapes.push({ links: shape.links, tags: shape.tags })
    }
    return shapes
}

/** True when the value is a form of `ListShapes`, as the stored state keeps it. */
export function isListShapes(value: unknown): value is ListShapes {
    const isTexts = (items: unknown): boolean =>
        Array.isArray(items) && items.every((item) => typeof item === 'string')
    return (
        value === 'ask' ||
        (Array.isArray(value) &&
            value.every(
                (shape: unknown) =>
                    typeof shape === 'object' &&
                    shape !== null &&
                    Object.keys(shape).length === 2 &&
                    isTexts((shape as Record<string, unknown>)['links']) &&
                    isTexts((shape as Record<string, unknown>)['tags'])
            ))
    )
}

/**
 * A note of the refresh after a run: with its text read just before the
 * call, or with the shapes of its lists from the index of facts (issue 186).
 */
export type ListNote =
    | { readonly path: string; readonly text: string }
    | { readonly path: string; readonly lists: ListShapes }

/** What a written note is, for the rule: the files that it links to and its folded tags. */
interface WrittenNote {
    readonly links: ReadonlySet<string>
    readonly tags: readonly string[]
}

/** A tag as the rule compares it: in the Unicode form NFC, in small letters. */
function foldedTag(tag: string): string {
    return tag.normalize('NFC').toLowerCase()
}

/** True when a note carries this tag or a sub-tag of it, compared in small letters after NFC. */
function carries(note: WrittenNote, tag: string): boolean {
    const wanted = foldedTag(tag)
    return note.tags.some((one) => one === wanted || one.startsWith(`${wanted}/`))
}

/**
 * The notes to ask and the notes that the rule leaves out (rule 11), in the
 * order of `candidates`, each with its text or the shapes of its lists. `written` are the notes whose state property the run
 * set or removed. A note is left out only when every line of rule 4 that it
 * holds (every marker, whatever the line names) is a closed query of the safe
 * shape on one line, its own state property was not written, and, for each
 * line, no written note both carries all its plain tags and links to all its
 * link targets.
 */
export function changedLists(
    candidates: readonly ListNote[],
    written: readonly string[],
    links: NoteLinks
): {
    readonly asked: string[]
    readonly leftOut: string[]
    /** A written note whose links or tags Obsidian does not know for sure: every note is asked. */
    readonly linksUnknown?: string
} {
    let notes: WrittenNote[] | undefined = []
    let linksUnknown: string | undefined
    for (const path of written) {
        const targets = links.linksOf(path)
        const tags = links.tagsOf(path)
        if (targets === undefined || tags === undefined) {
            notes = undefined
            linksUnknown = path
            break
        }
        notes.push({ links: targets, tags: [...tags].map(foldedTag) })
    }
    const writtenNotes = new Set(written)
    const asked: string[] = []
    const leftOut: string[] = []
    for (const note of candidates) {
        if (canChange(note, notes, writtenNotes, links)) {
            asked.push(note.path)
        } else {
            leftOut.push(note.path)
        }
    }
    return linksUnknown === undefined ? { asked, leftOut } : { asked, leftOut, linksUnknown }
}

function canChange(
    note: ListNote,
    notes: readonly WrittenNote[] | undefined,
    written: ReadonlySet<string>,
    links: NoteLinks
): boolean {
    if (notes === undefined || written.has(note.path)) {
        return true
    }
    const shapes = 'text' in note ? listShapesOf(note.text) : note.lists
    if (shapes === 'ask') {
        return true
    }
    for (const shape of shapes) {
        const targets: string[] = []
        for (const link of shape.links) {
            // The self link `[[]]` is the note that holds the query.
            const path = link === '' ? note.path : links.resolve(link, note.path)
            if (path === undefined) {
                return true
            }
            targets.push(path)
        }
        // A written note can enter or leave the result only when it is in it.
        if (
            notes.some(
                (one) =>
                    shape.tags.every((tag) => carries(one, tag)) &&
                    targets.every((target) => one.links.has(target))
            )
        ) {
            return true
        }
    }
    return false
}
