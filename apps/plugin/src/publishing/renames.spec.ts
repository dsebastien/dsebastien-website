import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import type { ManifestEntry } from './manifest.ts'
import { applyMoves } from './queue.ts'
import { foldMoves, parseMarkers, readJournals } from './renames.ts'
import type { RenameJournals } from './ports.ts'
import type { Turns } from './turns.ts'

// The read marker and the lines of a rename journal (issue 37, R66). The
// cases are the lists `markers` and `journalLines` of
// `fixtures/canonical/cases.json`, which the Rust tests read too
// (`cli/src/renames.rs`). The moves themselves are the shared queue
// scenarios of `fixtures/canonical/queue.json`.
const CASES = fileURLToPath(new URL('../../../../fixtures/canonical/cases.json', import.meta.url))

interface Case {
    name: string
    text: string
    valid: boolean
}

// The file is test data of this repository. The cast is the boundary.
const { markers, journalLines } = (await Bun.file(CASES).json()) as {
    markers: Case[]
    journalLines: Case[]
}

/** One journal in memory, with this text. */
function oneJournal(text: string): RenameJournals {
    return {
        list: () => Promise.resolve(['00000000000000aa.jsonl']),
        read: () => Promise.resolve(new TextEncoder().encode(text))
    }
}

describe('read marker of the content store', () => {
    test('the file has cases of each kind', () => {
        expect(markers.some((entry) => entry.valid)).toBe(true)
        expect(markers.filter((entry) => !entry.valid).length).toBeGreaterThan(5)
    })

    test.each(markers.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        if (entry.valid) {
            expect(() => parseMarkers(entry.text)).not.toThrow()
        } else {
            expect(() => parseMarkers(entry.text)).toThrow('renames.json')
        }
    })
})

describe('line of a rename journal', () => {
    test('the file has cases of each kind', () => {
        expect(journalLines.filter((entry) => entry.valid).length).toBeGreaterThan(3)
        expect(journalLines.filter((entry) => !entry.valid).length).toBeGreaterThan(10)
    })

    test.each(journalLines.map((entry) => [entry.name, entry] as const))(
        '%s',
        async (_name, entry) => {
            const state = await readJournals(oneJournal(`${entry.text}\n`), {})
            expect(state.lines.length).toBe(entry.valid ? 1 : 0)
            expect(state.warnings.length).toBe(entry.valid ? 0 : 1)
            // A line is counted, valid or not.
            expect(state.markers['00000000000000aa.jsonl']?.lines).toBe(1)
        }
    )

    test('the bytes after the last line feed are not read and not counted', async () => {
        const state = await readJournals(oneJournal(journalLines[0]?.text ?? ''), {})
        expect(state.lines).toEqual([])
        expect(state.warnings).toEqual([])
        expect(state.read).toBe(false)
    })
})

/** Turns whose clock moves one millisecond at each read, with a count of the turns given (R124). */
function tickingTurns(): Turns & { given: number } {
    let now = 0
    const turns = {
        given: 0,
        clock: () => (now += 1),
        turn: () => {
            turns.given += 1
            return Promise.resolve()
        }
    }
    return turns
}

describe('the moves of a large manifest (R124)', () => {
    const TIME = '2031-04-01T08:00:00Z'
    const LATER = '2031-04-02T08:00:00Z'

    function entryAt(path: string, state: string): ManifestEntry {
        return {
            path,
            state,
            firstPublished: TIME,
            formerPaths: [],
            sourceHash: `sha256:${path.length.toString(16).padStart(64, '0')}`
        } as unknown as ManifestEntry
    }

    test('are the moves of the journal, the same with and without turns, and the window gets its turns', async () => {
        const entries = new Map<string, ManifestEntry>()
        for (let index = 0; index < 400; index += 1) {
            const path = `Notes/${String(index)}.md`
            entries.set(path, entryAt(path, 'published'))
        }
        // A published note moved into the path that an unpublished note left.
        entries.set('Old.md', entryAt('Old.md', 'unpublished'))
        entries.set('Moved.md', entryAt('Moved.md', 'published'))
        const moved = entries.get('Moved.md')
        const folded = foldMoves(
            entries.keys(),
            [{ from: 'Moved.md', kind: 'note', time: LATER, to: 'Old.md' }],
            new Set(['Old.md'])
        )
        const vault = {
            underGuard: () => false,
            inVault: (path: string) => path !== 'Moved.md',
            sourceHashAt: (path: string) =>
                path === 'Old.md' ? moved?.sourceHash : entries.get(path)?.sourceHash,
            isVaultName: () => true,
            twinOf: () => undefined
        }
        const turns = tickingTurns()
        // A clock that never moves: no turn at all.
        const none = { clock: () => 0, turn: () => Promise.reject(new Error('no turn')) }

        const result = await applyMoves(entries, folded, vault, turns)
        const withoutTurns = await applyMoves(entries, folded, vault, none)

        expect(result).toEqual(withoutTurns)
        expect(result.moves).toEqual([{ from: 'Moved.md', to: 'Old.md' }])
        expect(result.displaced.map((entry) => entry.path)).toEqual(['Old.md'])
        expect(result.manifest.get('Old.md')?.formerPaths).toEqual([
            { path: 'Moved.md', time: LATER }
        ])
        expect(result.manifest.size).toBe(401)
        expect(result.warnings.map((warning) => warning.path)).toEqual(['Old.md'])
        expect(turns.given).toBeGreaterThanOrEqual(2)
    })
})
