// The line diff of the publication center (issue 213): the published text of
// a note against its text in the vault, line by line. It is the Myers method
// (the fewest added and removed lines), with no dependency. It is a part of
// the plugin, outside the parity rule (TOOL-30): it writes nothing.
//
// A limit keeps a very large change from holding the window of Obsidian: the
// work of the method grows with the lines that it compares times the changes
// that it finds. Over the limit, the diff is `tooLarge`, and the center says
// so in one plain line (rule 23).

/** One line of a diff. */
export interface DiffLine {
    readonly kind: 'same' | 'added' | 'removed'
    /** The line, without its line end. */
    readonly text: string
    /** True for a last line with no line end: it differs from the same line with one. */
    readonly noEnd?: true
}

/** The limit of a diff. */
export interface DiffLimit {
    /** The most characters of the two texts together: a larger text is not even cut in lines. */
    readonly characters: number
    /** The most lines that it compares: the lines of both texts between the lines that they start and end with. */
    readonly lines: number
    /** The most changes: the added and the removed lines. */
    readonly changes: number
}

/**
 * The limit of the center (a choice of the builder, issue 213), measured in
 * Node, the engine of Obsidian, on the changes of a note (`noteChanges` of
 * `center.ts`: the removals of the fingerprint, then this diff): the worst
 * shapes of two texts at the limits (every line different, long runs of the
 * same line, two or three distinct lines, a note of 500,000 characters with
 * scattered edits) took about 15 to 20 ms at best and about 30 ms with the
 * pauses of the garbage collector. The removals of the fingerprint take about
 * 15 ms for a megabyte of text, so the characters stop at half of that. The
 * view then stays under about 50 ms, with its render of at most 500 changed
 * lines.
 */
export const DIFF_LIMIT: DiffLimit = { characters: 500_000, lines: 20_000, changes: 500 }

/** The diff of two texts: its lines, or `tooLarge` over the limit. */
export type LineDiff =
    { readonly kind: 'lines'; readonly lines: readonly DiffLine[] } | { readonly kind: 'tooLarge' }

/** A run of unchanged lines that the view does not show: their count. */
export interface SkippedLines {
    readonly kind: 'skipped'
    readonly count: number
}

/** The lines of a text, each with its line end; a carriage return before a line feed is no part of it. */
function piecesOf(text: string): string[] {
    const pieces = text.replaceAll('\r\n', '\n').split('\n')
    const last = pieces.pop() ?? ''
    const lines = pieces.map((piece) => `${piece}\n`)
    if (last !== '') {
        lines.push(last)
    }
    return lines
}

function lineOf(kind: DiffLine['kind'], piece: string): DiffLine {
    return piece.endsWith('\n')
        ? { kind, text: piece.slice(0, -1) }
        : { kind, text: piece, noEnd: true }
}

/**
 * The diff of the text `before` (the published text) against `after` (the
 * text of the vault): every line of both, in order, as `same`, `removed` or
 * `added`, with the fewest changes; a changed line is its old line removed,
 * then its new line added.
 */
export function lineDiff(before: string, after: string, limit: DiffLimit = DIFF_LIMIT): LineDiff {
    if (before.length + after.length > limit.characters) {
        return { kind: 'tooLarge' }
    }
    const a = piecesOf(before)
    const b = piecesOf(after)
    // The lines that both texts start and end with cost nothing.
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) {
        start += 1
    }
    let end = 0
    while (
        end < a.length - start &&
        end < b.length - start &&
        a[a.length - 1 - end] === b[b.length - 1 - end]
    ) {
        end += 1
    }
    const n = a.length - start - end
    const m = b.length - start - end
    if (n + m > limit.lines) {
        return { kind: 'tooLarge' }
    }
    // Each distinct line gets a number: the method compares numbers.
    const ids = new Map<string, number>()
    const idOf = (piece: string): number => {
        let id = ids.get(piece)
        if (id === undefined) {
            id = ids.size
            ids.set(piece, id)
        }
        return id
    }
    const x0 = Int32Array.from(a.slice(start, start + n), idOf)
    const y0 = Int32Array.from(b.slice(start, start + m), idOf)
    const middle = editsOf(x0, y0, Math.min(n + m, limit.changes))
    if (middle === undefined) {
        return { kind: 'tooLarge' }
    }
    const lines: DiffLine[] = a.slice(0, start).map((piece) => lineOf('same', piece))
    for (const edit of middle) {
        const piece = edit.kind === 'added' ? b[start + edit.at] : a[start + edit.at]
        lines.push(lineOf(edit.kind, piece ?? ''))
    }
    for (const piece of a.slice(a.length - end)) {
        lines.push(lineOf('same', piece))
    }
    return { kind: 'lines', lines }
}

/** One step of the edits: a line of `before` (`same`, `removed`) or of `after` (`added`), by its index. */
interface Edit {
    readonly kind: DiffLine['kind']
    readonly at: number
}

/**
 * The edits from `x` to `y` with the fewest changes (Myers, "An O(ND)
 * difference algorithm and its variations", 1986): the furthest point on each
 * diagonal after `d` changes, for each `d` up to `most`. `undefined` when it
 * needs more changes.
 */
function editsOf(x: Int32Array, y: Int32Array, most: number): Edit[] | undefined {
    const n = x.length
    const m = y.length
    const offset = most + 1
    const furthest = new Int32Array(2 * most + 3)
    // The furthest points after each count of changes, for the way back.
    const trace: Int32Array[] = []
    for (let d = 0; d <= most; d += 1) {
        for (let k = -d; k <= d; k += 2) {
            const down =
                k === -d ||
                (k !== d && (furthest[offset + k - 1] ?? 0) < (furthest[offset + k + 1] ?? 0))
            let i = down ? (furthest[offset + k + 1] ?? 0) : (furthest[offset + k - 1] ?? 0) + 1
            let j = i - k
            while (i < n && j < m && x[i] === y[j]) {
                i += 1
                j += 1
            }
            furthest[offset + k] = i
            if (i >= n && j >= m) {
                return backtrack(trace, d, n, m)
            }
        }
        trace.push(furthest.slice(offset - d, offset + d + 1))
    }
    return undefined
}

/** The edits, from the end back to the start, through the furthest points of each count of changes. */
function backtrack(trace: readonly Int32Array[], changes: number, n: number, m: number): Edit[] {
    const edits: Edit[] = []
    let i = n
    let j = m
    for (let d = changes; d > 0; d -= 1) {
        // The points after `d - 1` changes, from the diagonal `-(d - 1)`.
        const before = trace[d - 1] ?? new Int32Array(0)
        const at = (k: number): number => before[k + d - 1] ?? 0
        const k = i - j
        const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
        const previousK = down ? k + 1 : k - 1
        const previousI = at(previousK)
        const previousJ = previousI - previousK
        while (i > previousI && j > previousJ) {
            i -= 1
            j -= 1
            edits.push({ kind: 'same', at: i })
        }
        if (down) {
            j -= 1
            edits.push({ kind: 'added', at: j })
        } else {
            i -= 1
            edits.push({ kind: 'removed', at: i })
        }
    }
    while (i > 0 && j > 0) {
        i -= 1
        j -= 1
        edits.push({ kind: 'same', at: i })
    }
    return edits.reverse()
}

/**
 * The lines that the view shows: each change with `context` unchanged lines
 * before and after it; every other run of unchanged lines is its count. A run
 * of one line is shown: its count would take its place.
 */
export function withContext(
    lines: readonly DiffLine[],
    context: number
): (DiffLine | SkippedLines)[] {
    const near = new Array<boolean>(lines.length).fill(false)
    for (const [index, line] of lines.entries()) {
        if (line.kind !== 'same') {
            const from = Math.max(0, index - context)
            const to = Math.min(lines.length - 1, index + context)
            for (let at = from; at <= to; at += 1) {
                near[at] = true
            }
        }
    }
    const shown: (DiffLine | SkippedLines)[] = []
    let index = 0
    while (index < lines.length) {
        if (near[index] === true) {
            const line = lines[index]
            if (line !== undefined) {
                shown.push(line)
            }
            index += 1
            continue
        }
        let run = index
        while (run < lines.length && near[run] !== true) {
            run += 1
        }
        const count = run - index
        if (count === 1) {
            const line = lines[index]
            if (line !== undefined) {
                shown.push(line)
            }
        } else {
            shown.push({ kind: 'skipped', count })
        }
        index = run
    }
    return shown
}
