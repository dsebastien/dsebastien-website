import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { FIXTURE_VAULT, listFixtureVaultFiles } from '@dsebastien-website/testing'
import { factsOf } from './attachments.ts'
import { toCanonicalJson } from './canonical.ts'
import type { CanonicalValue } from './canonical.ts'
import { CLEANING_VERSION } from './clean.ts'
import { sha256Hex } from './hash.ts'
import { nodeDevice } from './node/device.ts'
import type { CheckStateFile, FileStat, LocalStore } from './ports.ts'
import {
    CheckRecords,
    noteFactsOf,
    RACY_MARGIN,
    racyMarginOf,
    SCAN_RULES_VERSION,
    StoredState,
    STORED_STATE_VERSION
} from './stored-state.ts'
import type { Turns } from './turns.ts'

// The stored state of a check (issue 151, R121): the file records that a
// check takes again when the file system says the same of a file. The output
// of the tool with and without it is compared in `stored-state-runs.spec.ts`.

/**
 * What the scan derives from each file of the fixture vault, by version of
 * the rules of the scan: 16 hexadecimal digits of the hash of its record, in
 * `stored-state-rules.json`. A change of a derived fact changes a hash: add
 * a table under a new version (`SCAN_RULES_VERSION` + 1), never change one.
 * A new file of the fixture vault gets its line in the table of the current
 * version.
 */
const RULES = join(import.meta.dir, 'stored-state-rules.json')

/** The record that the scan derives from a file of the fixture vault, with the default list of the fingerprint (R108). */
async function derivedOf(path: string): Promise<string> {
    const bytes = await Bun.file(join(FIXTURE_VAULT, path)).bytes()
    const derived = path.endsWith('.md')
        ? noteFactsOf(new TextDecoder().decode(bytes), ['created', 'updated'])
        : factsOf(path, bytes)
    return sha256Hex(toCanonicalJson(derived as unknown as CanonicalValue)).slice(0, 16)
}

describe('the version of the rules of the scan', () => {
    test('the records of the files of the fixture vault are the ones of the current version: a change of a fact raises it', async () => {
        const tables = (await Bun.file(RULES).json()) as Record<string, Record<string, string>>
        const table = tables[String(SCAN_RULES_VERSION)] ?? {}
        const files = await listFixtureVaultFiles()
        const now: Record<string, string> = {}
        for (const path of files) {
            now[path] = await derivedOf(path)
        }
        expect(now).toEqual(table)
    })

    test('the version of the state holds the rules of the scan and the version of the cleaning step', () => {
        expect(STORED_STATE_VERSION.split('.').slice(1, 3)).toEqual([
            String(SCAN_RULES_VERSION),
            String(CLEANING_VERSION)
        ])
        // The sources run with no build here.
        expect(STORED_STATE_VERSION.endsWith('.source')).toBe(true)
    })

    test('the fixture vault reaches the facts of a note', async () => {
        const facts = []
        for (const path of (await listFixtureVaultFiles()).filter((one) => one.endsWith('.md'))) {
            facts.push(
                noteFactsOf(await Bun.file(join(FIXTURE_VAULT, path)).text(), [
                    'created',
                    'updated'
                ])
            )
        }
        expect(facts.some((one) => one.ignoreProperty)).toBe(true)
        expect(facts.some((one) => one.linkPaths.length > 1)).toBe(true)
        expect(facts.some((one) => one.namesState)).toBe(true)
    })

    test('the facts of a note hold the shapes of its lists when one reads the state property (issue 186)', () => {
        const query = (from: string): string =>
            `<!-- QueryToSerialize: LIST FROM ${from} WHERE public_note -->\n<!-- SerializedQuery END -->\n`
        expect(noteFactsOf(`# A list\n\n${query('#garden AND [[]]')}`, []).lists).toEqual([
            { links: [''], tags: ['#garden'] }
        ])
        expect(noteFactsOf(`# A list\n\n${query('"10 Garden"')}`, []).lists).toBe('ask')
        // A note with no list that reads it keeps no shape: the refresh never asks it.
        expect(noteFactsOf('# A note\n\n[[Seed library]]\n', []).lists).toEqual([])
    })
})

/** A local store in memory, with a clock of the file system that the test sets. */
function memoryStore(clock: { now: number }): LocalStore & { files: Map<CheckStateFile, string> } {
    const files = new Map<CheckStateFile, string>()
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
        loadCheckState: (name) => Promise.resolve(files.get(name)),
        saveCheckState: (name, text) => {
            files.set(name, text)
            return Promise.resolve()
        },
        clearCheckState: () => {
            files.clear()
            return Promise.resolve()
        },
        fileClock: () => Promise.resolve(clock.now)
    }
}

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

const PLACE = { vault: 'C:/vaults/garden', origin: 'https://example.invalid/store.git' }
const LIST = ['created', 'updated']
const NOTE = 'Notes/Frost dates.md'
const IMAGE = 'Attachments/a.png'
const FACTS = noteFactsOf('# Frost dates\n', LIST)
const IMAGE_FACTS = { hash: `sha256:${'a'.repeat(64)}` }

/** What the file system says of a file: a time, and a change time and a file number like it. */
function statAt(time: number, change: Partial<FileStat> = {}): FileStat {
    return { size: 14, mtime: time, ctime: time, file: '7:42', ...change }
}

/** A device for `StoredState.open`, with a vault that has the stats of its files. */
function deviceOf(local: LocalStore, vault = PLACE.vault) {
    return { local, vaultLocation: vault, vault: { stat: () => undefined } }
}

/** Opens the stored state of the store at the clock of now. */
async function opened(local: LocalStore, vault = PLACE.vault, full = false) {
    const state = await StoredState.open(deviceOf(local, vault), full)
    if (state === undefined) {
        throw new Error('no stored state')
    }
    return state
}

/** Writes a stored state with a note and an image of this stat, by a check that started at `start`. */
async function stateWith(stat: FileStat, start: number) {
    const clock = { now: start }
    const local = memoryStore(clock)
    const first = await opened(local)
    const records = first.records(PLACE.origin, LIST)
    records.keepNote(NOTE, stat, FACTS, false)
    records.keepFile(IMAGE, stat, IMAGE_FACTS)
    await first.save(records, [IMAGE], { lists: true }, false)
    clock.now = start + 60_000
    return local
}

describe('the file records', () => {
    test('a note with the same size, times and file number is taken from the stored state', async () => {
        const local = await stateWith(statAt(1_000), 1_000 + RACY_MARGIN + 1)
        const records = (await opened(local)).records(PLACE.origin, LIST)
        expect(records.note(NOTE, statAt(1_000))).toEqual(FACTS)
        expect(records.file(IMAGE, statAt(1_000))).toEqual(IMAGE_FACTS)
    })

    test('a news note that the Ghost Publish plugin skips keeps that fact through the stored state (issue 191)', async () => {
        const facts = noteFactsOf(
            '---\npublic_ghost_blog_news_ignore: true\n---\n# A news post\n',
            LIST
        )
        expect(facts.post.newsIgnored).toBe(true)
        expect(noteFactsOf('# Frost dates\n', LIST).post.newsIgnored).toBeUndefined()
        const clock = { now: 1_000 + RACY_MARGIN + 1 }
        const local = memoryStore(clock)
        const first = await opened(local)
        const written = first.records(PLACE.origin, LIST)
        written.keepNote(NOTE, statAt(1_000), facts, false)
        await first.save(written, [], { lists: true }, false)
        clock.now += 60_000
        const records = (await opened(local)).records(PLACE.origin, LIST)
        expect(records.note(NOTE, statAt(1_000))).toEqual(facts)
    })

    test('another size, time, change time or file number, or another letter case, is read again', async () => {
        const local = await stateWith(statAt(10_000), 20_000)
        const records = (await opened(local)).records(PLACE.origin, LIST)
        for (const stat of [
            statAt(10_000, { size: 15 }),
            statAt(10_000, { mtime: 10_001 }),
            statAt(10_000, { mtime: 9_000 }),
            // A write or a utimes that set the time back: the change time moves.
            statAt(10_000, { ctime: 12_000 }),
            // A swap, or a copy that kept the times.
            statAt(10_000, { file: '7:43' })
        ]) {
            expect(records.note(NOTE, stat)).toBeUndefined()
            expect(records.file(IMAGE, stat)).toBeUndefined()
        }
        expect(records.note('notes/frost dates.md', statAt(10_000))).toBeUndefined()
    })

    test('a file whose times are not older than the start of the check by the margin gets no record', async () => {
        const start = 10_000
        for (const stat of [
            statAt(start - RACY_MARGIN),
            statAt(start - RACY_MARGIN - 1, { ctime: start - 10 }),
            statAt(start + 50_000)
        ]) {
            const local = await stateWith(stat, start)
            const records = (await opened(local)).records(PLACE.origin, LIST)
            expect(records.note(NOTE, stat)).toBeUndefined()
            expect(records.file(IMAGE, stat)).toBeUndefined()
        }
    })

    test('the margin of a racy time is RACY_MARGIN when the local store gives none, else the margin of the store', async () => {
        const start = 10_000
        const stat = statAt(start - RACY_MARGIN + 100)
        for (const [margin, facts] of [
            [undefined, undefined],
            [RACY_MARGIN - 200, FACTS]
        ] as const) {
            const clock = { now: start }
            // The key of the margin of a test device (`testDevice()` of packages/testing).
            const local = {
                ...memoryStore(clock),
                ...(margin === undefined
                    ? {}
                    : { [Symbol.for('vault-publish.test-racy-margin')]: margin })
            }
            const first = await opened(local)
            const written = first.records(PLACE.origin, LIST)
            written.keepNote(NOTE, stat, FACTS, false)
            await first.save(written, [], { lists: true }, false)
            clock.now = start + 60_000
            const records = (await opened(local)).records(PLACE.origin, LIST)
            expect(records.note(NOTE, stat)).toEqual(facts)
        }
        // The records of a check with no margin given keep the real one.
        const recordedAt = (time: number) =>
            new CheckRecords(PLACE, LIST, start, {
                notes: new Map([[NOTE, { stat: statAt(time), facts: FACTS }]]),
                files: new Map(),
                start
            }).note(NOTE, statAt(time))
        expect(recordedAt(start - RACY_MARGIN)).toBeUndefined()
        expect(recordedAt(start - RACY_MARGIN - 1)).toEqual(FACTS)
        // The device of the plugin and of the program gives no margin: the real one holds.
        const device = nodeDevice({
            vault: 'C:/vaults/garden',
            contentStore: 'C:/vaults/copy',
            attachmentStorage: 'C:/vaults/attachments'
        })
        expect(racyMarginOf(device.local)).toBe(RACY_MARGIN)
    })

    test('a time in the future of the clock of now is never taken', async () => {
        const local = await stateWith(statAt(10_000), 20_000)
        // The clock of the file system went back before the record.
        const clock = { now: 10_500 }
        const back = memoryStore(clock)
        for (const [name, text] of local.files) {
            back.files.set(name, text)
        }
        expect(
            (await opened(back)).records(PLACE.origin, LIST).note(NOTE, statAt(10_000))
        ).toBeUndefined()
    })

    test('a state of another vault, another content store, another version, or a broken set is dropped', async () => {
        const local = await stateWith(statAt(1_000), 10_000)
        expect(
            (await opened(local, 'C:/vaults/other'))
                .records(PLACE.origin, LIST)
                .note(NOTE, statAt(1_000))
        ).toBeUndefined()
        expect(
            (await opened(local))
                .records('https://example.invalid/other.git', LIST)
                .note(NOTE, statAt(1_000))
        ).toBeUndefined()
        const header = local.files.get('state') ?? ''
        const files = local.files.get('files') ?? ''
        for (const [name, broken] of [
            ['state', header.replace(STORED_STATE_VERSION, '0.0.0.0')],
            ['state', header.slice(0, -2)],
            // A part of another check: its hash is not the one of the header.
            ['files', files.replace('"7:42"', '"7:43"')],
            ['files', '[]']
        ] as const) {
            local.files.set(name, broken)
            expect(
                (await opened(local)).records(PLACE.origin, LIST).note(NOTE, statAt(1_000))
            ).toBeUndefined()
            local.files.set('state', header)
            local.files.set('files', files)
        }
    })

    test('another list of the fingerprint drops the records of the notes, not of the other files (R108)', async () => {
        const local = await stateWith(statAt(1_000), 10_000)
        const records = (await opened(local)).records(PLACE.origin, ['created'])
        expect(records.note(NOTE, statAt(1_000))).toBeUndefined()
        expect(records.file(IMAGE, statAt(1_000))).toEqual(IMAGE_FACTS)
    })

    test('a full check holds no record', async () => {
        const local = await stateWith(statAt(1_000), 10_000)
        expect(
            (await opened(local, PLACE.vault, true))
                .records(PLACE.origin, LIST)
                .note(NOTE, statAt(1_000))
        ).toBeUndefined()
    })

    test('a file that the check did not look at keeps its record while the vault has it', async () => {
        const local = await stateWith(statAt(1_000), 10_000)
        const state = await opened(local)
        await state.save(state.records(PLACE.origin, LIST), [IMAGE], {}, false)
        const kept = (await opened(local)).records(PLACE.origin, LIST)
        expect(kept.file(IMAGE, statAt(1_000))).toEqual(IMAGE_FACTS)
        // A note that the check did not find is gone from the state.
        expect(kept.note(NOTE, statAt(1_000))).toBeUndefined()
        const again = await opened(local)
        await again.save(again.records(PLACE.origin, LIST), [], {}, false)
        expect(
            (await opened(local)).records(PLACE.origin, LIST).file(IMAGE, statAt(1_000))
        ).toBeUndefined()
    })

    test('a part whose text did not change is not written again', async () => {
        const local = await stateWith(statAt(1_000), 10_000)
        const writes: CheckStateFile[] = []
        const { files } = local
        local.saveCheckState = (name, text) => {
            writes.push(name)
            files.set(name, text)
            return Promise.resolve()
        }
        const state = await opened(local)
        const records = state.records(PLACE.origin, LIST)
        records.keepNote(NOTE, statAt(1_000), FACTS, true)
        records.keepFile(IMAGE, statAt(1_000))
        await state.save(records, [IMAGE], { lists: true }, false)
        expect(writes).toEqual(['state'])
        const next = await opened(local)
        await next.save(next.records(PLACE.origin, LIST), [IMAGE], { lists: false }, false)
        expect(writes).toEqual(['state', 'files', 'lists', 'state'])
    })
})

/** The git object id of a text, as `git hash-object` gives it. */
function blobOf(text: string): string {
    const bytes = Buffer.from(text, 'utf8')
    return new Bun.CryptoHasher('sha1')
        .update(`blob ${String(bytes.length)}\0`)
        .update(bytes)
        .digest('hex')
}

describe('the stored manifest', () => {
    const COMMIT = 'a'.repeat(40)
    const TEXTS = [
        ['manifest/one.json', '{"one":1}\n'],
        ['manifest/two.json', '{"two":2}\n']
    ] as const
    const BLOBS = new Map(TEXTS.map(([file, text]) => [file, blobOf(text)]))

    async function stored() {
        const local = memoryStore({ now: 5_000 })
        const state = await opened(local)
        state.keepManifest(COMMIT, TEXTS)
        await state.save(state.records(PLACE.origin, LIST), [], {}, true)
        return local
    }

    test('is taken again for the same commit when each text has the object id of the commit', async () => {
        const local = await stored()
        expect(await (await opened(local)).manifestOf(PLACE.origin, COMMIT, BLOBS)).toEqual(TEXTS)
    })

    test('is read again for another commit, another place, a text or a set of files that the commit does not have', async () => {
        const local = await stored()
        const state = await opened(local)
        expect(await state.manifestOf(PLACE.origin, 'b'.repeat(40), BLOBS)).toBeUndefined()
        expect(
            await state.manifestOf('https://example.invalid/other.git', COMMIT, BLOBS)
        ).toBeUndefined()
        expect(
            await (await opened(local, 'C:/vaults/other')).manifestOf(PLACE.origin, COMMIT, BLOBS)
        ).toBeUndefined()
        // An edit of the stored text that still parses.
        const edited = new Map(BLOBS)
        edited.set('manifest/two.json', blobOf('{"two":3}\n'))
        expect(await state.manifestOf(PLACE.origin, COMMIT, edited)).toBeUndefined()
        // The same text with the line ends of Windows in the copy.
        const crlf = new Map(BLOBS)
        crlf.set('manifest/two.json', blobOf('{"two":2}\r\n'))
        expect(await state.manifestOf(PLACE.origin, COMMIT, crlf)).toBeUndefined()
        // A file more, or a file less, in the commit.
        expect(
            await state.manifestOf(
                PLACE.origin,
                COMMIT,
                new Map([...BLOBS, ['manifest/three.json', blobOf('{}')]])
            )
        ).toBeUndefined()
        expect(
            await state.manifestOf(PLACE.origin, COMMIT, new Map([...BLOBS].slice(0, 1)))
        ).toBeUndefined()
        expect(await state.manifestOf(PLACE.origin, COMMIT, undefined)).toBeUndefined()
    })

    test('the object ids of a large manifest are checked in parts: the window gets its turn after each part (R124)', async () => {
        const many: [string, string][] = []
        for (let index = 0; index < 401; index += 1) {
            many.push([
                `manifest/${String(index)}.json`,
                `{"n":${String(index)}}
`
            ])
        }
        const local = memoryStore({ now: 5_000 })
        const state = await opened(local)
        state.keepManifest(COMMIT, many)
        await state.save(state.records(PLACE.origin, LIST), [], {}, true)
        const turns = tickingTurns()
        const blobs = new Map(many.map(([file, text]) => [file, blobOf(text)]))

        expect(await (await opened(local)).manifestOf(PLACE.origin, COMMIT, blobs, turns)).toEqual(
            many
        )
        expect(turns.given).toBeGreaterThanOrEqual(2)
        // One line per file after the line of the commit: no parse of the whole manifest.
        expect(local.files.get('manifest')?.split('\n').length).toBe(many.length + 1)
    })

    test('a check that does not allow the manifest leaves the stored one as it is', async () => {
        const local = await stored()
        const state = await opened(local)
        state.keepManifest('c'.repeat(40), [])
        await state.save(new CheckRecords(PLACE, LIST, 6_000), [], {}, false)
        expect(await (await opened(local)).manifestOf(PLACE.origin, COMMIT, BLOBS)).toEqual(TEXTS)
    })
})
