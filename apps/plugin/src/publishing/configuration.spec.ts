import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { ConfigurationError, parseConfiguration } from './configuration.ts'

// The configuration of the content store (GATE-04, R103). The Rust
// implementation reads the same cases (`cli/src/configuration.rs`), so both
// accept and refuse the same texts, with the same messages.
const CASES = fileURLToPath(
    new URL('../../../../fixtures/canonical/configuration.json', import.meta.url)
)

interface Cases {
    cases: {
        name: string
        text: string | null
        denyList?: string[]
        noindexFolders?: string[]
        fingerprintIgnoredProperties?: string[]
        ignoredPaths?: string[]
        homeTopics?: string[]
        namePatterns?: string[]
        excludedNoteTypes?: string[]
        thirdPartyNoteTypes?: string[]
        allRightsReservedNoteTypes?: string[]
        error?: string
        kind?: string
    }[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const cases = (await Bun.file(CASES).json()) as Cases

describe('the configuration of the content store', () => {
    test.each(cases.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const read = () => parseConfiguration(entry.text ?? undefined)
        if (entry.error !== undefined) {
            expect(read).toThrow(entry.error)
            // The build prints the kind only: no entry of a list, no key.
            let kind = ''
            try {
                read()
            } catch (error) {
                kind = error instanceof ConfigurationError ? error.kind : ''
            }
            expect(kind).toBe(entry.kind ?? '')
            return
        }
        expect(read()).toEqual({
            denyList: entry.denyList ?? [],
            noindexFolders: entry.noindexFolders ?? [],
            // No key: the default list (R108).
            fingerprintIgnoredProperties: entry.fingerprintIgnoredProperties ?? [
                'created',
                'updated'
            ],
            // No key: an empty list (R129).
            ignoredPaths: entry.ignoredPaths ?? [],
            // No key: an empty list, and the home page keeps its automatic topics (R153).
            homeTopics: entry.homeTopics ?? [],
            // No key: an empty list (R175).
            namePatterns: entry.namePatterns ?? [],
            // No key: an empty list, and no question about the new notes (R176).
            excludedNoteTypes: entry.excludedNoteTypes ?? [],
            // No key: an empty list, and every note is the text of the author (R179).
            thirdPartyNoteTypes: entry.thirdPartyNoteTypes ?? [],
            // No key: an empty list, and no note is all rights reserved (R182).
            allRightsReservedNoteTypes: entry.allRightsReservedNoteTypes ?? []
        })
    })

    test('the shared file has valid and refused texts of the excluded note types (R176)', () => {
        expect(
            cases.cases.filter((entry) => (entry.excludedNoteTypes ?? []).length > 0).length
        ).toBe(1)
        expect(
            cases.cases.filter((entry) => entry.error?.includes('excluded note types') === true)
                .length
        ).toBeGreaterThan(8)
    })

    test('the shared file has valid and refused texts of the third-party note types (R179)', () => {
        expect(
            cases.cases.filter((entry) => (entry.thirdPartyNoteTypes ?? []).length > 0).length
        ).toBe(2)
        expect(
            cases.cases.filter((entry) => entry.error?.includes('third-party note types') === true)
                .length
        ).toBeGreaterThan(6)
    })

    test('the shared file has valid and refused texts of the all-rights-reserved note types (R182)', () => {
        expect(
            cases.cases.filter((entry) => (entry.allRightsReservedNoteTypes ?? []).length > 0)
                .length
        ).toBe(2)
        expect(
            cases.cases.filter(
                (entry) => entry.error?.includes('all-rights-reserved note types') === true
            ).length
        ).toBeGreaterThan(6)
        // A type on both lists is valid: the build gives it the third-party class.
        expect(
            cases.cases.some(
                (entry) =>
                    entry.error === undefined &&
                    (entry.allRightsReservedNoteTypes ?? []).some((name) =>
                        (entry.thirdPartyNoteTypes ?? []).includes(name)
                    )
            )
        ).toBe(true)
    })

    test('the shared file has valid and refused texts of the home topics (R153)', () => {
        expect(cases.cases.filter((entry) => (entry.homeTopics ?? []).length > 0).length).toBe(2)
        expect(
            cases.cases.filter((entry) => entry.error?.includes('home topics') === true).length
        ).toBeGreaterThan(10)
    })

    test('the shared file has valid and refused texts of the name patterns (R175)', () => {
        expect(cases.cases.filter((entry) => (entry.namePatterns ?? []).length > 0).length).toBe(3)
        expect(
            cases.cases.filter((entry) => entry.error?.includes('name pattern') === true).length
        ).toBeGreaterThan(6)
    })

    test('the shared file has valid and refused texts of the ignored paths (R129)', () => {
        expect(cases.cases.filter((entry) => (entry.ignoredPaths ?? []).length > 0)).not.toEqual([])
        expect(
            cases.cases.filter((entry) => entry.error?.includes('ignored paths') === true).length
        ).toBeGreaterThan(10)
    })

    test('the shared file has valid and refused texts of the noindex folders', () => {
        expect(cases.cases.filter((entry) => (entry.noindexFolders ?? []).length > 0)).not.toEqual(
            []
        )
        expect(
            cases.cases.filter((entry) => entry.error?.includes('noindex folders') === true).length
        ).toBeGreaterThan(3)
    })

    test('the shared file has valid and refused texts of the properties of the fingerprint (R108)', () => {
        expect(
            cases.cases.filter((entry) => entry.fingerprintIgnoredProperties !== undefined).length
        ).toBeGreaterThan(2)
        expect(
            cases.cases.filter(
                (entry) => entry.error?.includes('fingerprint ignored properties') === true
            ).length
        ).toBeGreaterThan(3)
    })
})
