import { describe, expect, test } from 'bun:test'
import { fingerprintsAfter, KEPT_FINGERPRINTS, keepsFingerprint } from './manifest.ts'

// The fingerprints of a manifest entry after a publication (decision R108).
// The Rust twin has the same tests (`cli/src/manifest.rs`).

/** A hash in the form of the manifest, from one digit. */
const hash = (digit: string): string => `sha256:${digit.repeat(64)}`
const DEFAULT = ['created', 'updated']

describe('the fingerprints of an entry after a publication (R108)', () => {
    test('an entry with no fingerprint yet keeps the one of the published text', () => {
        expect(fingerprintsAfter(undefined, hash('a'), DEFAULT)).toEqual({
            hashes: [hash('a')],
            ignoredProperties: DEFAULT
        })
    })

    test('a new text comes last, after the texts that were published before it', () => {
        const before = { hashes: [hash('a'), hash('b')], ignoredProperties: DEFAULT }
        expect(fingerprintsAfter(before, hash('c'), DEFAULT).hashes).toEqual([
            hash('a'),
            hash('b'),
            hash('c')
        ])
    })

    test('the same text again changes nothing, and an older text moves to the end', () => {
        const before = { hashes: [hash('a'), hash('b')], ignoredProperties: DEFAULT }
        expect(fingerprintsAfter(before, hash('b'), DEFAULT)).toEqual(before)
        expect(fingerprintsAfter(before, hash('a'), DEFAULT).hashes).toEqual([hash('b'), hash('a')])
    })

    test('the entry keeps the last 10 texts', () => {
        const digits = '0123456789'.split('')
        const before = { hashes: digits.map(hash), ignoredProperties: DEFAULT }
        const after = fingerprintsAfter(before, hash('a'), DEFAULT)
        expect(after.hashes).toHaveLength(KEPT_FINGERPRINTS)
        expect(after.hashes).toEqual([...digits.slice(1).map(hash), hash('a')])
    })

    test('another list of properties clears the kept fingerprints', () => {
        const before = { hashes: [hash('a'), hash('b')], ignoredProperties: DEFAULT }
        expect(fingerprintsAfter(before, hash('c'), ['updated'])).toEqual({
            hashes: [hash('c')],
            ignoredProperties: ['updated']
        })
    })
})

describe('a fingerprint that an entry keeps (R108)', () => {
    const entry = { fingerprints: { hashes: [hash('a'), hash('b')], ignoredProperties: DEFAULT } }

    test('each kept fingerprint counts, the current one included', () => {
        expect(keepsFingerprint(entry, hash('a'), DEFAULT)).toBe(true)
        expect(keepsFingerprint(entry, hash('b'), DEFAULT)).toBe(true)
        expect(keepsFingerprint(entry, hash('c'), DEFAULT)).toBe(false)
    })

    test('a fingerprint made with another list of properties does not count', () => {
        expect(keepsFingerprint(entry, hash('a'), ['updated'])).toBe(false)
    })

    test('an entry with no fingerprint yet keeps none', () => {
        expect(keepsFingerprint({}, hash('a'), DEFAULT)).toBe(false)
    })
})
