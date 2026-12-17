// The name patterns (issue 262, R175): the guard of a list of globs on the
// name of a note or of a canvas. The rules are in `documentation/Business
// Rules.md` (rules 2 and 4) and `documentation/Canonical Form.md`, section
// "The name patterns". The Rust twin is `cli/src/glob.rs`. Change both in the
// same commit.

/**
 * True when the text can be a name pattern: it is not empty and it has no
 * `/`. A name has no `/`, so such a pattern would match nothing and give a
 * false sense of a guard.
 */
export function isNamePattern(text: string): boolean {
    return text !== '' && !text.includes('/')
}

/** The code points of a text in the composed Unicode form (NFC). */
function codePointsOf(text: string): string[] {
    return Array.from(text.normalize('NFC'))
}

/** The ends that a file of a note or of a canvas has. */
const NOTE_ENDS = ['.md', '.canvas']

/**
 * The name that the patterns read: the file name of a note or of a canvas
 * without its folder and without `.md` (`.canvas`). `undefined` for a file
 * that is neither: the patterns guard notes and canvases only.
 */
export function nameOfPath(path: string): string | undefined {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const end = NOTE_ENDS.find((one) => name.endsWith(one))
    return end === undefined ? undefined : name.slice(0, name.length - end.length)
}

/**
 * True when the glob matches the whole name: `*` stands for any characters
 * (none too), `?` for one character, and every other character for itself,
 * in its exact letter case. A character is a code point, and the pattern and
 * the name are both in the composed Unicode form first.
 */
export function matchesName(pattern: string, name: string): boolean {
    return matchCodePoints(codePointsOf(pattern), codePointsOf(name))
}

/** The match of two lists of code points: one pass with a return to the last `*`, so no pattern is slow. */
function matchCodePoints(pattern: readonly string[], name: readonly string[]): boolean {
    let at = 0
    let on = 0
    let star = -1
    let mark = 0
    while (on < name.length) {
        const letter = pattern[at]
        if (letter === '*') {
            star = at
            at += 1
            mark = on
        } else if (letter !== undefined && (letter === '?' || letter === name[on])) {
            at += 1
            on += 1
        } else if (star >= 0) {
            at = star + 1
            mark += 1
            on = mark
        } else {
            return false
        }
    }
    while (pattern[at] === '*') {
        at += 1
    }
    return at === pattern.length
}

/**
 * The code points of the name of a path in the composed form, or `undefined`
 * for a file that is no note and no canvas. A caller that matches many
 * patterns against the same names (the editor of the settings) keeps them.
 */
export function nameLettersOf(path: string): readonly string[] | undefined {
    const name = nameOfPath(path)
    return name === undefined ? undefined : codePointsOf(name)
}

/** The code points of a pattern in the composed form, for `matchesLetters`. */
export function patternLettersOf(pattern: string): readonly string[] {
    return codePointsOf(pattern)
}

/** True when the pattern, as `patternLettersOf` gives it, matches the name, as `nameLettersOf` gives it. */
export function matchesLetters(pattern: readonly string[], name: readonly string[]): boolean {
    return matchCodePoints(pattern, name)
}

/** The patterns in the composed form, kept for the list that was given (a list is read once and used for every path). */
const COMPOSED = new WeakMap<readonly string[], readonly (readonly string[])[]>()

function composedPatterns(patterns: readonly string[]): readonly (readonly string[])[] {
    let composed = COMPOSED.get(patterns)
    if (composed === undefined) {
        composed = patterns.map(codePointsOf)
        COMPOSED.set(patterns, composed)
    }
    return composed
}

/**
 * The first pattern of the list that matches the name of this vault path, or
 * `undefined`: no pattern, a file that is no note and no canvas, or no match.
 * A match is a guard (rule 4): the file is never published.
 */
export function patternOfPath(path: string, patterns: readonly string[]): string | undefined {
    if (patterns.length === 0) {
        return undefined
    }
    const name = nameOfPath(path)
    if (name === undefined) {
        return undefined
    }
    const letters = codePointsOf(name)
    const found = composedPatterns(patterns).findIndex((pattern) =>
        matchCodePoints(pattern, letters)
    )
    return found < 0 ? undefined : patterns[found]
}
