import { refreshLinesOf } from './frozen.ts'

// The notes whose list can change after a run (decision R131, issue 186):
// rule 11 of "The frozen lists of a note". The refresh after a run (R84) asks
// the serializer only about them. A strict reader recognizes one safe shape
// of a query, a `FROM` that is a conjunction with a link `[[X]]`, and sends
// everything else to "ask": the rule fails to the side of a refresh. In the
// plugin only, outside the parity rule (PUB-101).

/** What the refresh reads in a line of a query: the links of its `FROM`, or "ask". */
export type QueryShape =
    { readonly kind: 'linked'; readonly targets: readonly string[] } | { readonly kind: 'ask' }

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
/** A term of a safe `FROM`: a tag, or a link with no heading, block or alias. */
const TERM = /#[\p{L}\p{N}_/-]+|\[\[([^[\]|#^]+)\]\]/uy
const AND = /\s+AND\s+/iuy
/** The words outside the `FROM` that make a query unsafe: another clause, or a read of another note. */
const UNSAFE_WORDS = wordPattern('FROM|FLATTEN|GROUP|this|outlinks|inlinks')
const UNSAFE_CALLS = new RegExp(`(?<!${WORD})(?:link|elink|embed|meta|outgoing)\\s*\\(`, 'iu')

/**
 * True when the part of a query outside its `FROM` reads no other note and
 * adds no clause that changes its rows: no `[` or `]`, no unsafe word or
 * call, and no dot but the dot of a plain number (digits on both sides, and
 * no letter, `_` or dot glued to it) or the dot of `file.<name>`.
 */
function readsOnlyItsRows(text: string): boolean {
    if (/[[\]]/u.test(text) || UNSAFE_WORDS.test(text) || UNSAFE_CALLS.test(text)) {
        return false
    }
    const rest = text
        .replace(/(?<![\p{L}\p{N}_.])file\.[\p{L}\p{N}_]+/giu, '')
        .replace(/(?<![\p{L}\p{N}_.])\p{N}+\.\p{N}+(?![\p{L}\p{N}_.])/gu, '')
    return !rest.includes('.')
}

/** The links of a safe `FROM` part and the tail after it, or undefined. */
function fromOf(text: string): { readonly targets: string[]; readonly tail: string } | undefined {
    const targets: string[] = []
    let at = 0
    for (;;) {
        TERM.lastIndex = at
        const term = TERM.exec(text)
        if (term === null) {
            return undefined
        }
        const target = term[1]
        if (target !== undefined) {
            if (target.trim() !== target || target.length === 0) {
                return undefined
            }
            targets.push(target)
        }
        at = TERM.lastIndex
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
    return targets.length === 0 ? undefined : { targets, tail: tail.trim() }
}

/**
 * The shape of the query of a line of a note (rule 11 of "The frozen lists
 * of a note"): the targets of the links of its `FROM` when the line is of the
 * safe shape, else "ask".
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
    return { kind: 'linked', targets: found.targets }
}

/** The links of the notes as Obsidian resolves them, for the refresh after a run (R131). */
export interface NoteLinks {
    /** The vault path of the file that a link names from a note, or undefined when it resolves to none. */
    resolve(link: string, from: string): string | undefined
    /**
     * The vault paths of the files that a note links to (its text, its
     * properties and its embeds), or undefined when Obsidian does not know them.
     */
    linksOf(path: string): ReadonlySet<string> | undefined
}

/** A note of the refresh after a run, with its text read just before the call. */
export interface ListNote {
    readonly path: string
    readonly text: string
}

/**
 * The notes to ask and the notes that the rule leaves out (rule 11), in the
 * order of `candidates`. `written` are the notes whose state property the run
 * set or removed. A note is left out only when every line of rule 4 that it
 * holds (every marker, whatever the line names) is a closed query of the safe
 * shape on one line, its own state property was not written, and no written
 * note links to a target of these lines.
 */
export function changedLists(
    candidates: readonly ListNote[],
    written: readonly string[],
    links: NoteLinks
): {
    readonly asked: string[]
    readonly leftOut: string[]
    /** A written note whose links Obsidian does not know for sure: every note is asked. */
    readonly linksUnknown?: string
} {
    let reached: Set<string> | undefined = new Set()
    let linksUnknown: string | undefined
    for (const path of written) {
        const targets = links.linksOf(path)
        if (targets === undefined) {
            reached = undefined
            linksUnknown = path
            break
        }
        for (const target of targets) {
            reached.add(target)
        }
    }
    const writtenNotes = new Set(written)
    const asked: string[] = []
    const leftOut: string[] = []
    for (const note of candidates) {
        if (canChange(note, reached, writtenNotes, links)) {
            asked.push(note.path)
        } else {
            leftOut.push(note.path)
        }
    }
    return linksUnknown === undefined ? { asked, leftOut } : { asked, leftOut, linksUnknown }
}

function canChange(
    note: ListNote,
    reached: ReadonlySet<string> | undefined,
    written: ReadonlySet<string>,
    links: NoteLinks
): boolean {
    if (reached === undefined || written.has(note.path)) {
        return true
    }
    // Every line of rule 4, whatever it names: a query over several lines
    // opens on a line that is not closed, so it is asked.
    const lines = refreshLinesOf(note.text)
    if (lines.length === 0) {
        return true
    }
    for (const line of lines) {
        const shape = queryShape(line)
        if (shape.kind === 'ask') {
            return true
        }
        for (const target of shape.targets) {
            const path = links.resolve(target, note.path)
            if (path === undefined || reached.has(path)) {
                return true
            }
        }
    }
    return false
}
