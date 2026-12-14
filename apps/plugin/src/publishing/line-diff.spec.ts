import { describe, expect, test } from 'bun:test'
import { DIFF_LIMIT, lineDiff, withContext } from './line-diff.ts'
import type { DiffLine, LineDiff } from './line-diff.ts'

// The line diff of the publication center (issue 213): the published text of
// a note against its text in the vault, line by line, with a limit so that a
// very large change never holds the window of Obsidian. The expected lines
// are written by hand.

/** The lines of a diff as `  same`, `- removed` and `+ added`, a line with no line end marked `(no end)`. */
function shown(diff: LineDiff): string[] {
    if (diff.kind !== 'lines') {
        return [diff.kind]
    }
    return diff.lines.map(
        (line) =>
            `${line.kind === 'same' ? ' ' : line.kind === 'added' ? '+' : '-'} ${line.text}${line.noEnd === true ? ' (no end)' : ''}`
    )
}

describe('the line diff (issue 213)', () => {
    test('two equal texts give their lines, none changed', () => {
        expect(shown(lineDiff('One\nTwo\n', 'One\nTwo\n'))).toEqual(['  One', '  Two'])
        expect(shown(lineDiff('', ''))).toEqual([])
    })

    test('an added line shows where it was added', () => {
        expect(shown(lineDiff('One\nThree\n', 'One\nTwo\nThree\n'))).toEqual([
            '  One',
            '+ Two',
            '  Three'
        ])
        expect(shown(lineDiff('', 'One\n'))).toEqual(['+ One'])
    })

    test('a removed line shows where it was', () => {
        expect(shown(lineDiff('One\nTwo\nThree\n', 'One\nThree\n'))).toEqual([
            '  One',
            '- Two',
            '  Three'
        ])
        expect(shown(lineDiff('One\n', ''))).toEqual(['- One'])
    })

    test('a changed line is the old line removed, then the new line added', () => {
        expect(shown(lineDiff('One\nTwo\nThree\n', 'One\nTwo, edited\nThree\n'))).toEqual([
            '  One',
            '- Two',
            '+ Two, edited',
            '  Three'
        ])
    })

    test('the fewest changes: lines that both texts keep stay unchanged', () => {
        // The classic case of the Myers method: 5 changes, not 7.
        expect(shown(lineDiff('A\nB\nC\nA\nB\nB\nA\n', 'C\nB\nA\nB\nA\nC\n'))).toEqual([
            '- A',
            '- B',
            '  C',
            '+ B',
            '  A',
            '  B',
            '- B',
            '  A',
            '+ C'
        ])
    })

    test('changes at the start and at the end of a text', () => {
        expect(
            shown(lineDiff('Old start\nMiddle\nOld end\n', 'New start\nMiddle\nNew end\n'))
        ).toEqual(['- Old start', '+ New start', '  Middle', '- Old end', '+ New end'])
    })

    test('line ends: a carriage return before a line feed is no change', () => {
        expect(shown(lineDiff('One\r\nTwo\r\n', 'One\nTwo\n'))).toEqual(['  One', '  Two'])
    })

    test('line ends: a last line with no line end differs from the same line with one', () => {
        expect(shown(lineDiff('One\nTwo', 'One\nTwo\n'))).toEqual([
            '  One',
            '- Two (no end)',
            '+ Two'
        ])
        expect(shown(lineDiff('One\nTwo\n', 'One\nTwo\nThree'))).toEqual([
            '  One',
            '  Two',
            '+ Three (no end)'
        ])
    })

    test('an empty line is a line', () => {
        expect(shown(lineDiff('One\nTwo\n', 'One\n\nTwo\n'))).toEqual(['  One', '+ ', '  Two'])
    })

    test('the limit of the changes: at the limit the diff shows, one more is too large', () => {
        const limit = { characters: 1_000, lines: 100, changes: 4 }
        // Two lines changed: 2 removed and 2 added, 4 changes.
        expect(shown(lineDiff('A\nB\nC\nD\n', 'A\nX\nY\nD\n', limit))).toEqual([
            '  A',
            '- B',
            '- C',
            '+ X',
            '+ Y',
            '  D'
        ])
        // Three lines changed: 6 changes.
        expect(lineDiff('A\nB\nC\nD\n', 'X\nY\nZ\nD\n', limit)).toEqual({ kind: 'tooLarge' })
        // One more line: 5 changes.
        expect(lineDiff('A\nB\nC\nD\n', 'A\nX\nY\nZ\nD\n', limit)).toEqual({ kind: 'tooLarge' })
    })

    test('the limit of the lines: the lines between the same start and the same end count', () => {
        const limit = { characters: 1_000, lines: 4, changes: 100 }
        // The same first and last lines are not counted: 2 + 2 lines between them.
        expect(shown(lineDiff('Start\nA\nB\nEnd\n', 'Start\nX\nY\nEnd\n', limit))).toEqual([
            '  Start',
            '- A',
            '- B',
            '+ X',
            '+ Y',
            '  End'
        ])
        // 2 + 3 lines between them.
        expect(lineDiff('Start\nA\nB\nEnd\n', 'Start\nX\nY\nZ\nEnd\n', limit)).toEqual({
            kind: 'tooLarge'
        })
        // A long text with one changed line in its middle is no large change.
        const many = Array.from({ length: 10_000 }, (_, index) => `Line ${String(index)}`)
        const before = `${many.join('\n')}\n`
        const after = before.replace('Line 5000\n', 'Line 5000, edited\n')
        const diff = lineDiff(before, after)
        expect(diff.kind).toBe('lines')
        expect(
            diff.kind === 'lines' ? diff.lines.filter((line) => line.kind !== 'same') : []
        ).toEqual([
            { kind: 'removed', text: 'Line 5000' },
            { kind: 'added', text: 'Line 5000, edited' }
        ])
    })

    test('the limit of the characters: the two texts together, also with no change', () => {
        const limit = { characters: 12, lines: 100, changes: 100 }
        // 8 + 4 characters.
        expect(shown(lineDiff('One\nTwo\n', 'One\n', limit))).toEqual(['  One', '- Two'])
        // 8 + 5 characters.
        expect(lineDiff('One\nTwo\n', 'One\nTw\n', limit)).toEqual({ kind: 'tooLarge' })
        // 6 + 6, then 7 + 7 characters.
        expect(shown(lineDiff('Seven\n', 'Seven\n', limit))).toEqual(['  Seven'])
        expect(lineDiff('Seven.\n', 'Seven.\n', limit)).toEqual({ kind: 'tooLarge' })
    })

    test('the default limit', () => {
        expect(DIFF_LIMIT).toEqual({ characters: 500_000, lines: 20_000, changes: 500 })
    })
})

describe('the unchanged lines around the changes (issue 213)', () => {
    const line = (kind: DiffLine['kind'], text: string): DiffLine => ({ kind, text })

    test('keeps the lines near a change and counts the others', () => {
        const lines = [
            line('same', '1'),
            line('same', '2'),
            line('same', '3'),
            line('same', '4'),
            line('removed', '5'),
            line('added', '5, edited'),
            line('same', '6'),
            line('same', '7'),
            line('same', '8'),
            line('same', '9'),
            line('same', '10'),
            line('same', '11'),
            line('added', '12'),
            line('same', '13')
        ]
        expect(withContext(lines, 2)).toEqual([
            { kind: 'skipped', count: 2 },
            line('same', '3'),
            line('same', '4'),
            line('removed', '5'),
            line('added', '5, edited'),
            line('same', '6'),
            line('same', '7'),
            { kind: 'skipped', count: 2 },
            line('same', '10'),
            line('same', '11'),
            line('added', '12'),
            line('same', '13')
        ])
    })

    test('a gap of one line is shown, not counted', () => {
        const lines = [
            line('added', 'A'),
            line('same', '1'),
            line('same', '2'),
            line('same', '3'),
            line('added', 'B')
        ]
        expect(withContext(lines, 1)).toEqual(lines)
    })

    test('no change: every line is counted', () => {
        expect(withContext([line('same', '1'), line('same', '2')], 3)).toEqual([
            { kind: 'skipped', count: 2 }
        ])
        expect(withContext([], 3)).toEqual([])
    })
})
