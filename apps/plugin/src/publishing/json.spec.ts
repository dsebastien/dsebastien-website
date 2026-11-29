import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { inexactNumberOf, parseJson } from './json.ts'
import { parseManifestEntry } from './manifest.ts'

// The JSON files of the content store are read in the same way by both
// implementations. The Rust tests read the same cases (`cli/src/json.rs`,
// `cli/src/manifest.rs`).
const CASES = fileURLToPath(new URL('../../../../fixtures/canonical/cases.json', import.meta.url))

interface Cases {
    json: { name: string; text: string; valid: boolean }[]
    cleaningVersions: { cases: { text: string; valid: boolean }[] }
    formerPaths: { cases: { text: string; valid: boolean }[] }
    fingerprints: { cases: { text: string; valid: boolean }[] }
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const { json, cleaningVersions, formerPaths, fingerprints } = (await Bun.file(
    CASES
).json()) as Cases

/** True when the reader takes the text. */
function accepts(text: string): boolean {
    try {
        parseJson(text)
        return true
    } catch {
        return false
    }
}

/** A manifest entry whose `cleaningVersion` is the number as it is written. */
function entryWith(cleaningVersion: string, formerPaths = '[]'): string {
    return `{"aliases":[],"attachments":[],"cleanedHash":"sha256:00","cleaningVersion":${cleaningVersion},"firstPublished":"2031-04-01T08:00:00Z","formerPaths":${formerPaths},"id":"00000000000000aa","lastPublished":"2031-04-01T08:00:00Z","links":[],"path":"A.md","sourceHash":"sha256:00","state":"published"}`
}

describe('reading of a JSON file of the store', () => {
    test.each(json.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        expect(accepts(entry.text)).toBe(entry.valid)
    })

    test('has cases of each kind', () => {
        expect(json.filter((entry) => entry.valid).length).toBeGreaterThan(5)
        expect(json.filter((entry) => !entry.valid).length).toBeGreaterThan(5)
    })
})

describe('the version of the cleaning step in a manifest entry', () => {
    test.each(cleaningVersions.cases.map((entry) => [entry.text, entry] as const))(
        '%s',
        (_text, entry) => {
            const read = (): unknown => parseManifestEntry(entryWith(entry.text), 'manifest/x.json')
            if (entry.valid) {
                expect(read).not.toThrow()
            } else {
                expect(read).toThrow()
            }
        }
    )
})

describe('the former paths of a manifest entry', () => {
    test.each(formerPaths.cases.map((entry) => [entry.text, entry] as const))(
        '%s',
        (_text, entry) => {
            const read = (): unknown =>
                parseManifestEntry(entryWith('2', entry.text), 'manifest/x.json')
            if (entry.valid) {
                expect(read).not.toThrow()
            } else {
                expect(read).toThrow()
            }
        }
    )
})

describe('the fingerprints of a manifest entry (R108)', () => {
    /** An entry with the key `fingerprints` as it is written. */
    const withFingerprints = (text: string): string =>
        entryWith('5').replace('"formerPaths"', `"fingerprints":${text},"formerPaths"`)

    test.each(fingerprints.cases.map((entry) => [entry.text, entry] as const))(
        '%s',
        (_text, entry) => {
            const read = (): unknown =>
                parseManifestEntry(withFingerprints(entry.text), 'manifest/x.json')
            if (entry.valid) {
                expect(read).not.toThrow()
            } else {
                expect(read).toThrow()
            }
        }
    )

    test('an entry with no key has no fingerprint yet, and the key is kept as it is read', () => {
        expect(parseManifestEntry(entryWith('5'), 'manifest/x.json').fingerprints).toBeUndefined()
        const hashes = [`sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`]
        const text = JSON.stringify({ hashes, ignoredProperties: ['created', 'updated'] })
        expect(parseManifestEntry(withFingerprints(text), 'manifest/x.json').fingerprints).toEqual({
            hashes,
            ignoredProperties: ['created', 'updated']
        })
    })

    test('the shared file has valid and refused texts', () => {
        expect(fingerprints.cases.filter((entry) => entry.valid).length).toBeGreaterThan(3)
        expect(fingerprints.cases.filter((entry) => !entry.valid).length).toBeGreaterThan(10)
    })
})

describe('a number that both implementations cannot write again with the same bytes', () => {
    test.each([
        ['{"a": 1.0}', '1.0'],
        ['{"a": 1e3}', '1e3'],
        ['{"a": [2, -2.5E-1]}', '-2.5E-1'],
        ['{"a": -0}', '-0'],
        ['{"a": -0.0}', '-0.0'],
        ['{"a": 9007199254740992}', '9007199254740992'],
        ['{"a": -9007199254740992}', '-9007199254740992'],
        ['{"a": 9007199254740991, "b": -9007199254740991}', undefined],
        ['{"a": 10, "b": -3, "c": [0]}', undefined],
        ['{"a": "1.0 and 1e3 in a text", "b\\"1.5": 2}', undefined],
        ['{"denyList": ["Folder 1.5"]}', undefined]
    ])('%s: %p', (text, expected) => {
        expect(inexactNumberOf(text)).toBe(expected)
    })
})
