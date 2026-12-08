import { describe, expect, test } from 'bun:test'
import { rejectionOf } from '@dsebastien-website/testing'
import { contentHash } from './hash.ts'
import {
    fingerprintsAfter,
    isPublishedFingerprint,
    KEPT_FINGERPRINTS,
    keepsOlderFingerprint,
    manifestFile,
    manifestOfTexts,
    noteId,
    readManifestWithHash
} from './manifest.ts'
import type { ContentStore } from './ports.ts'
import type { Turns } from './turns.ts'

// The fingerprints of a manifest entry after a publication (decision R108).
// The Rust twin has the same tests (`cli/src/manifest.rs`).

/** A hash in the form of the manifest, from one digit. */
const hash = (digit: string): string => `sha256:${digit.repeat(64)}`
const DEFAULT = ['created', 'updated']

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

describe('a fingerprint that an entry keeps (R108, issue 230)', () => {
    const entry = { fingerprints: { hashes: [hash('a'), hash('b')], ignoredProperties: DEFAULT } }

    test('the last kept fingerprint is the published text, and only that one', () => {
        expect(isPublishedFingerprint(entry, hash('b'), DEFAULT)).toBe(true)
        expect(isPublishedFingerprint(entry, hash('a'), DEFAULT)).toBe(false)
        expect(isPublishedFingerprint(entry, hash('c'), DEFAULT)).toBe(false)
    })

    test('an older text is a kept fingerprint before the last one, never the published text', () => {
        expect(keepsOlderFingerprint(entry, hash('a'), DEFAULT)).toBe(true)
        expect(keepsOlderFingerprint(entry, hash('b'), DEFAULT)).toBe(false)
        expect(keepsOlderFingerprint(entry, hash('c'), DEFAULT)).toBe(false)
    })

    test('a fingerprint made with another list of properties does not count', () => {
        expect(isPublishedFingerprint(entry, hash('b'), ['updated'])).toBe(false)
        expect(keepsOlderFingerprint(entry, hash('a'), ['updated'])).toBe(false)
    })

    test('an entry with no fingerprint yet keeps none', () => {
        expect(isPublishedFingerprint({}, hash('a'), DEFAULT)).toBe(false)
        expect(keepsOlderFingerprint({}, hash('a'), DEFAULT)).toBe(false)
    })
})

// The manifest of a check is read once (issue 151): the hash that the record
// of a plan holds comes from the same read, with the value of the second
// read that it replaces.
describe('the read of the manifest and its hash', () => {
    const TIME = '2031-04-01T08:00:00Z'

    function entryText(path: string): { file: string; text: string } {
        const id = noteId(path, TIME)
        return {
            file: manifestFile(id),
            text: `${JSON.stringify({
                aliases: [],
                attachments: [],
                cleanedHash: hash('c'),
                cleaningVersion: 1,
                firstPublished: TIME,
                formerPaths: [],
                id,
                lastPublished: TIME,
                links: [],
                path,
                sourceHash: hash('s'),
                state: 'published'
            })}\n`
        }
    }

    /** A content store in memory: only `list` and `read` are asked. */
    function storeOf(files: Map<string, string | undefined>): ContentStore {
        return {
            list: () => Promise.resolve([...files.keys()]),
            read: (file: string) => Promise.resolve(files.get(file))
        } as unknown as ContentStore
    }

    test('the hash is each file with the hash of its text, in the order of the listing', async () => {
        const one = entryText('One.md')
        const two = entryText('Two.md')
        const files = new Map<string, string | undefined>(
            [one, two].map(({ file, text }) => [file, text])
        )
        // A file that went away since the listing counts with an empty text.
        files.set('manifest/gone.json', undefined)

        const { entries, hash: manifestHash } = await readManifestWithHash(storeOf(files))

        const lines = [...files].map(([file, text]) => `${file}\n${contentHash(text ?? '')}\n`)
        expect(manifestHash).toBe(contentHash(lines.join('')))
        expect([...entries.keys()]).toEqual(['One.md', 'Two.md'])
    })

    test('an empty manifest has the hash of no line', async () => {
        expect((await readManifestWithHash(storeOf(new Map()))).hash).toBe(contentHash(''))
    })

    test('the first file in the order of the listing that is not an entry stops the read', async () => {
        const files = new Map<string, string | undefined>()
        for (let index = 0; index < 100; index += 1) {
            const { file, text } = entryText(`Note ${String(index)}.md`)
            files.set(file, text)
        }
        const keys = [...files.keys()]
        files.set(keys[40] as string, 'not json')
        files.set(keys[70] as string, 'not json either')

        expect(await rejectionOf(readManifestWithHash(storeOf(files)))).toBe(
            `${String(keys[40])} is not a manifest entry`
        )
    })

    test('the manifest of stored texts is the one of the read, and the window gets its turn after each part (R124)', async () => {
        const files = new Map<string, string | undefined>()
        for (let index = 0; index < 401; index += 1) {
            const { file, text } = entryText(`Note ${String(index)}.md`)
            files.set(file, text)
        }
        files.set('manifest/gone.json', undefined)
        const turns = tickingTurns()

        const read = await readManifestWithHash(storeOf(files))
        const stored = await manifestOfTexts(read.texts, turns)

        expect(stored.hash).toBe(read.hash)
        expect([...stored.entries]).toEqual([...read.entries])
        expect(turns.given).toBeGreaterThanOrEqual(2)
    })
})
