import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import {
    foldedForm,
    isChangedByObsidian,
    isChangedByWindows,
    isRefusedByWindows,
    isReservedRootName,
    obsidianPath,
    obsidianTwins,
    reservedPartOf
} from './names.ts'

// The root names of the site (documentation/Canonical Form.md). The Rust
// implementation reads the same cases (`cli/src/names.rs`).
const CASES = fileURLToPath(new URL('../../../../fixtures/canonical/names.json', import.meta.url))

interface Cases {
    reserved: { name: string; text: string; reserved: boolean }[]
    reservedParts: { name: string; text: string; part: 'file name' | 'first folder' | null }[]
    folded: { name: string; one: string; two: string; equal: boolean }[]
    obsidian: { name: string; text: string; path: string }[]
    twins: { name: string; paths: string[]; twins: Record<string, string> }[]
    windows: { name: string; text: string; refused: boolean }[]
    windowsNames: { name: string; text: string; changed: boolean }[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const cases = (await Bun.file(CASES).json()) as Cases

describe('the paths that Windows cannot hold', () => {
    test.each(cases.windows.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(isRefusedByWindows(entry.text)).toBe(entry.refused)
    })
})

describe('the names that Windows opens as another entry', () => {
    test.each(cases.windowsNames.map((entry) => [entry.name, entry] as const))(
        '%s',
        (_name, entry) => {
            expect(isChangedByWindows(entry.text)).toBe(entry.changed)
        }
    )
})

describe('reserved root names', () => {
    test.each(cases.reserved.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(isReservedRootName(entry.text)).toBe(entry.reserved)
    })

    test.each(cases.reservedParts.map((entry) => [entry.name, entry] as const))(
        'the part of a path: %s',
        (_name, entry) => {
            expect(reservedPartOf(entry.text)?.part ?? null).toBe(entry.part)
        }
    )

    test('the part comes with its name, as the path has it', () => {
        expect(reservedPartOf('Fr/Deep/Page')).toEqual({ part: 'first folder', name: 'Fr' })
        expect(reservedPartOf('Notes/Robots.txt')).toEqual({
            part: 'file name',
            name: 'Robots.txt'
        })
    })
})

describe('folded form', () => {
    test.each(cases.folded.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(foldedForm(entry.one) === foldedForm(entry.two)).toBe(entry.equal)
    })

    test('the shared file has cases of each kind', () => {
        expect(cases.reserved.length).toBeGreaterThan(10)
        expect(cases.reservedParts.length).toBeGreaterThan(10)
        expect(cases.folded.length).toBeGreaterThan(5)
        expect(cases.obsidian.length).toBeGreaterThan(10)
    })
})

describe('the path that Obsidian gives a vault path', () => {
    test.each(cases.obsidian.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(obsidianPath(entry.text)).toBe(entry.path)
        expect(isChangedByObsidian(entry.text)).toBe(entry.path !== entry.text)
    })
})

describe('the paths with one Obsidian path', () => {
    test.each(cases.twins.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(Object.fromEntries(obsidianTwins(entry.paths))).toEqual(entry.twins)
    })
})
