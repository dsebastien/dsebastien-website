import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { isNamePattern, matchesName, nameOfPath, patternOfPath } from './glob.ts'

// The name patterns (issue 262, R175). The Rust implementation reads the same
// cases (`cli/src/glob.rs`), so both guard the same paths.
const CASES = fileURLToPath(new URL('../../../../fixtures/canonical/names.json', import.meta.url))

interface Cases {
    glob: { name: string; pattern: string; path: string; matches: boolean }[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const cases = (await Bun.file(CASES).json()) as Cases

describe('the name patterns of the shared cases', () => {
    test.each(cases.glob.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(patternOfPath(entry.path, [entry.pattern]) !== undefined).toBe(entry.matches)
    })

    test('the shared file has cases of each kind', () => {
        expect(cases.glob.length).toBeGreaterThan(20)
        expect(cases.glob.some((entry) => entry.matches)).toBe(true)
        expect(cases.glob.some((entry) => !entry.matches)).toBe(true)
    })
})

describe('the name of a path', () => {
    test('a note has no folder and no .md', () => {
        expect(nameOfPath('A/B/Note.md')).toBe('Note')
        expect(nameOfPath('Note.md')).toBe('Note')
    })

    test('a canvas has no .canvas', () => {
        expect(nameOfPath('A/Board.canvas')).toBe('Board')
    })

    test('another file has no name', () => {
        expect(nameOfPath('A/Picture.png')).toBeUndefined()
        expect(nameOfPath('A/Note.MD')).toBeUndefined()
    })
})

describe('a pattern', () => {
    test('is not empty and has no slash', () => {
        expect(isNamePattern('Draft *')).toBe(true)
        expect(isNamePattern('')).toBe(false)
        expect(isNamePattern('a/b')).toBe(false)
        expect(isNamePattern('/')).toBe(false)
    })

    test('the first pattern that matches is given', () => {
        expect(patternOfPath('A/Draft one.md', ['Zed*', 'Draft *', '*'])).toBe('Draft *')
        expect(patternOfPath('A/Draft one.md', [])).toBeUndefined()
    })

    test('a long run of stars on a long name ends at once', () => {
        const name = 'a'.repeat(5000)
        expect(matchesName('*a*a*a*a*a*a*a*a*a*a*b', name)).toBe(false)
        expect(matchesName('*a*a*a*a*a*a*a*a*a*a', name)).toBe(true)
    })
})
