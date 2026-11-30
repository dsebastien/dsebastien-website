import { describe, expect, test } from 'bun:test'
import { factsOf } from './attachments.ts'
import { toCanonicalJson } from './canonical.ts'
import type { CanonicalValue } from './canonical.ts'
import { sha256Hex } from './hash.ts'
import type { CheckStateFile, LocalStore } from './ports.ts'
import {
    CheckRecords,
    noteFactsOf,
    RACY_MARGIN,
    SCAN_RULES_VERSION,
    StoredState,
    STORED_STATE_VERSION
} from './stored-state.ts'

// The stored state of a check (issue 151, R121): the records of the files
// that a check takes again when their size and time did not change. The
// output of the tool with and without it is compared in
// `stored-state-runs.spec.ts`.

/** Invented notes that reach every fact that the scan derives from a text. */
const SAMPLE_NOTES = [
    '# Only a title\n',
    '---\npublic_note: true\ncreated: 2031-01-01T08:00\nupdated: 2031-01-02T08:00\n---\n\nA [[Linked note]] and ![[garden-plan.png]] and [text](Other%20note.md).\n',
    '---\npublish_ignore: false\npublic_note: "true"\n---\nNo link.\n',
    '---\npublish_ignore: true\n---\nPrivate.\n',
    '---\npublic_ghost_blog_news_url: https://www.dsebastien.net/frost-dates/\nurl: https://www.dsebastien.net/frost-dates-old/\n---\nA post.\n',
    '---\ntags:\n  - type/note\n---\n\n```dataview\nLIST WHERE public_note = true\n```\n<!-- QueryToSerialize: LIST WHERE public_note = true -->\n<!-- SerializedQuery: LIST WHERE public_note = true -->\n- [[One]]\n<!-- SerializedQuery END -->\n'
]

/** The first bytes of a PNG file of 16 by 12 pixels, and bytes with no size. */
const SAMPLE_FILES = [
    Buffer.from('89504e470d0a1a0a0000000d49484452000000100000000c0802000000', 'hex'),
    Buffer.from('plain text, not an image\n', 'utf8')
]

/** What the scan derives from the samples, with the default list of the fingerprint (R108). */
function derived(): string {
    return toCanonicalJson({
        notes: SAMPLE_NOTES.map((text) => noteFactsOf(text, ['created', 'updated'])),
        files: SAMPLE_FILES.map((bytes) => factsOf('Attachments/sample.bin', bytes))
    } as unknown as CanonicalValue)
}

/**
 * The hash of what the scan derives from the samples, for each version of
 * the rules of the scan. A change of a derived fact changes the hash: add the
 * new hash under a new version (`SCAN_RULES_VERSION` + 1), never replace one.
 */
const DERIVED_BY_VERSION: Readonly<Record<number, string>> = {
    1: '33aad3d0f98e8e137cff564c85ce395538ef346a7e46da3d21adf2d89ec9644f'
}

describe('the version of the rules of the scan', () => {
    test('the records of the samples are the ones of the current version: a change of a fact raises it', () => {
        expect({ version: SCAN_RULES_VERSION, hash: sha256Hex(derived()) }).toEqual({
            version: SCAN_RULES_VERSION,
            hash: DERIVED_BY_VERSION[SCAN_RULES_VERSION] ?? 'no hash for this version'
        })
    })

    test('each version has its own hash, and the version of the state holds it', () => {
        const hashes = Object.values(DERIVED_BY_VERSION)
        expect(new Set(hashes).size).toBe(hashes.length)
        expect(STORED_STATE_VERSION.endsWith(`.${String(SCAN_RULES_VERSION)}`)).toBe(true)
    })

    test('the samples reach every fact of a note', () => {
        const facts = SAMPLE_NOTES.map((text) => noteFactsOf(text, ['created', 'updated']))
        expect(facts.some((one) => one.stateIsSet)).toBe(true)
        expect(facts.some((one) => one.namesState && !one.stateIsSet)).toBe(true)
        expect(facts.some((one) => one.ignoreProperty)).toBe(true)
        expect(facts.some((one) => one.linkPaths.length > 1)).toBe(true)
        expect(facts.some((one) => one.post.ghostNamed && one.post.url !== undefined)).toBe(true)
        expect(facts.some((one) => one.readsPublication)).toBe(true)
        expect(new Set(facts.map((one) => one.fingerprint)).size).toBe(facts.length)
    })
})

/** A local store in memory, with the time of each write from a clock that the test sets. */
function memoryStore(clock: { now: number }): LocalStore & { files: Map<CheckStateFile, string> } {
    const files = new Map<CheckStateFile, string>()
    const written = new Map<CheckStateFile, number>()
    const unused = (): never => {
        throw new Error('not used')
    }
    return {
        files,
        save: unused,
        load: unused,
        lock: unused,
        release: unused,
        readLock: unused,
        unlock: unused,
        saveJournal: unused,
        loadJournal: unused,
        removeJournal: unused,
        loadCheckState: (name) => {
            const text = files.get(name)
            return Promise.resolve(
                text === undefined ? undefined : { text, written: written.get(name) ?? 0 }
            )
        },
        saveCheckState: (name, text) => {
            files.set(name, text)
            written.set(name, clock.now)
            return Promise.resolve()
        },
        clearCheckState: () => {
            files.delete('files')
            files.delete('manifest')
            return Promise.resolve()
        }
    }
}

const PLACE = { vault: 'C:/vaults/garden', origin: 'https://example.invalid/store.git' }
const LIST = ['created', 'updated']
const NOTE = 'Notes/Frost dates.md'
const FACTS = noteFactsOf('# Frost dates\n', LIST)

/** A device for `StoredState.open`, with a vault that has the times of its files. */
function deviceOf(local: LocalStore, vault = PLACE.vault) {
    return { local, vaultLocation: vault, vault: { stat: () => undefined } }
}

/** Writes a stored state with one note record at this time, written at `writtenAt`. */
async function stateWithNote(mtime: number, writtenAt: number) {
    const clock = { now: writtenAt }
    const local = memoryStore(clock)
    const first = await StoredState.open(deviceOf(local))
    const records = first?.records(PLACE.origin, LIST)
    records?.keepNote(NOTE, { size: 14, mtime }, FACTS, false)
    records?.keepFile('Attachments/a.png', { size: 3, mtime }, { hash: `sha256:${'a'.repeat(64)}` })
    if (first === undefined || records === undefined) {
        throw new Error('no stored state')
    }
    await first.save(records, ['Attachments/a.png'], {}, false)
    return local
}

describe('the file records', () => {
    test('a note with the same size and time is taken from the stored state', async () => {
        const local = await stateWithNote(1_000, 1_000 + RACY_MARGIN)
        const records = (await StoredState.open(deviceOf(local)))?.records(PLACE.origin, LIST)
        expect(records?.note(NOTE, { size: 14, mtime: 1_000 })).toEqual(FACTS)
        expect(records?.file('Attachments/a.png', { size: 3, mtime: 1_000 })).toEqual({
            hash: `sha256:${'a'.repeat(64)}`
        })
    })

    test('another size, another time, or a time set back is read again', async () => {
        const local = await stateWithNote(10_000, 20_000)
        const records = (await StoredState.open(deviceOf(local)))?.records(PLACE.origin, LIST)
        expect(records?.note(NOTE, { size: 15, mtime: 10_000 })).toBeUndefined()
        expect(records?.note(NOTE, { size: 14, mtime: 10_001 })).toBeUndefined()
        expect(records?.note(NOTE, { size: 14, mtime: 9_000 })).toBeUndefined()
        expect(records?.note('notes/frost dates.md', { size: 14, mtime: 10_000 })).toBeUndefined()
    })

    test('a time that is not older than the write by the margin is racy: the file is read again', async () => {
        const local = await stateWithNote(1_000, 1_000 + RACY_MARGIN - 1)
        const records = (await StoredState.open(deviceOf(local)))?.records(PLACE.origin, LIST)
        expect(records?.note(NOTE, { size: 14, mtime: 1_000 })).toBeUndefined()
        expect(records?.file('Attachments/a.png', { size: 3, mtime: 1_000 })).toBeUndefined()
    })

    test('a state of another vault, another content store, another version or another form is dropped', async () => {
        const local = await stateWithNote(1_000, 10_000)
        const other = await StoredState.open(deviceOf(local, 'C:/vaults/other'))
        expect(
            other?.records(PLACE.origin, LIST).note(NOTE, { size: 14, mtime: 1_000 })
        ).toBeUndefined()
        const state = await StoredState.open(deviceOf(local))
        expect(
            state
                ?.records('https://example.invalid/other.git', LIST)
                .note(NOTE, { size: 14, mtime: 1_000 })
        ).toBeUndefined()
        const text = local.files.get('files') ?? ''
        for (const broken of [
            text.replace(STORED_STATE_VERSION, '0.0'),
            text.slice(0, -2),
            text.replace('"textHash":"sha256:', '"textHash":"md5:'),
            '[]'
        ]) {
            local.files.set('files', broken)
            const reread = await StoredState.open(deviceOf(local))
            expect(
                reread?.records(PLACE.origin, LIST).note(NOTE, { size: 14, mtime: 1_000 })
            ).toBeUndefined()
        }
    })

    test('another list of the fingerprint drops the records of the notes, not of the other files (R108)', async () => {
        const local = await stateWithNote(1_000, 10_000)
        const records = (await StoredState.open(deviceOf(local)))?.records(PLACE.origin, [
            'created'
        ])
        expect(records?.note(NOTE, { size: 14, mtime: 1_000 })).toBeUndefined()
        expect(records?.file('Attachments/a.png', { size: 3, mtime: 1_000 })).toBeDefined()
    })

    test('a full check holds no record', async () => {
        const local = await stateWithNote(1_000, 10_000)
        const records = (await StoredState.open(deviceOf(local), true))?.records(PLACE.origin, LIST)
        expect(records?.note(NOTE, { size: 14, mtime: 1_000 })).toBeUndefined()
    })

    test('a file that the check did not look at keeps its record while the vault has it', async () => {
        const local = await stateWithNote(1_000, 10_000)
        const state = await StoredState.open(deviceOf(local))
        const records = state?.records(PLACE.origin, LIST) ?? new CheckRecords(PLACE, LIST)
        await state?.save(records, ['Attachments/a.png'], {}, false)
        const kept = (await StoredState.open(deviceOf(local)))?.records(PLACE.origin, LIST)
        expect(kept?.file('Attachments/a.png', { size: 3, mtime: 1_000 })).toBeDefined()
        // A note that the check did not find is gone from the state.
        expect(kept?.note(NOTE, { size: 14, mtime: 1_000 })).toBeUndefined()
        await state?.save(records, [], {}, false)
        const gone = (await StoredState.open(deviceOf(local)))?.records(PLACE.origin, LIST)
        expect(gone?.file('Attachments/a.png', { size: 3, mtime: 1_000 })).toBeUndefined()
    })

    test('the manifest is taken again only for the same commit, the same vault and the same content store', async () => {
        const clock = { now: 5_000 }
        const local = memoryStore(clock)
        const state = await StoredState.open(deviceOf(local))
        if (state === undefined) {
            throw new Error('no stored state')
        }
        const commit = 'a'.repeat(40)
        state.keepManifest(commit, [
            ['manifest/one.json', '{}'],
            ['manifest/two.json', undefined]
        ])
        await state.save(state.records(PLACE.origin, LIST), [], {}, true)
        const again = await StoredState.open(deviceOf(local))
        expect(again?.manifestOf(PLACE.origin, commit)).toEqual([
            ['manifest/one.json', '{}'],
            ['manifest/two.json', undefined]
        ])
        expect(again?.manifestOf(PLACE.origin, 'b'.repeat(40))).toBeUndefined()
        expect(again?.manifestOf('https://example.invalid/other.git', commit)).toBeUndefined()
        expect(
            (await StoredState.open(deviceOf(local, 'C:/vaults/other')))?.manifestOf(
                PLACE.origin,
                commit
            )
        ).toBeUndefined()
        // A check that does not allow the manifest leaves the stored one as it is.
        const third = await StoredState.open(deviceOf(local))
        third?.keepManifest('c'.repeat(40), [])
        await third?.save(new CheckRecords(PLACE, LIST), [], {}, false)
        expect(
            (await StoredState.open(deviceOf(local)))?.manifestOf(PLACE.origin, commit)
        ).toBeDefined()
    })
})
