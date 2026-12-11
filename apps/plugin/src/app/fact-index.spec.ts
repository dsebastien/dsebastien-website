import { describe, expect, test } from 'bun:test'
import { appendFile, readdir, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeTestStores
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { contentHash } from '../publishing/hash.ts'
import { fileNoteTypes, nodeDevice } from '../publishing/node/device.ts'
import type { Device } from '../publishing/ports.ts'
import { RACY_MARGIN } from '../publishing/stored-state.ts'
import { statusWithEdits } from '../publishing/tool.ts'
import { FACT_INDEX_VERSION, FactIndex } from './fact-index.ts'

// The index of facts (issue 232, item 4b, slice S1): per note of the vault,
// its size and time and what the scan derives from its text, with its note
// type. A check fills it, the events of Obsidian keep it up to date, and the
// device keeps it with the copy of the content store, never in the vault.

const NOTE = '10 Garden/Frost dates explained.md'
const SECOND = '10 Garden/Compost basics.md'
const MOVED = '10 Garden/Frost dates, explained again.md'

/** Sets the time of every file of the vault one day back: files that the author edited a while ago. */
async function ageVault(vault: string): Promise<void> {
    const day = (Date.now() - 24 * 60 * 60 * 1000) / 1000
    for (const entry of await readdir(vault, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) {
            await utimes(join(entry.parentPath, entry.name), day, day)
        }
    }
}

/** A device on a copy of the fixture vault, checked once: the index is filled from that check. */
async function checked(stores: TestStores): Promise<{ vault: string; device: () => Device }> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await ageVault(vault)
    // Past the margin of a racy time: the files get records (R121).
    await Bun.sleep(RACY_MARGIN + 200)
    const device = (): Device =>
        nodeDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
    await statusWithEdits(device(), { fetch: 'try' })
    return { vault, device }
}

/** The size and the time of a note, as the plugin reads them for an event of Obsidian. */
async function statOf(vault: string, path: string): Promise<{ size: number; mtime: number }> {
    const facts = await stat(join(vault, path))
    return { size: facts.size, mtime: facts.mtimeMs }
}

describe('the index of facts (issue 232, item 4b)', () => {
    test('a check fills one entry per note: its size, its time and the facts of its text', async () => {
        await using stores = await makeTestStores()
        const { vault, device } = await checked(stores)
        const index = await FactIndex.load(device().local, vault)

        await index.fill()

        const entry = index.note(NOTE)
        const text = await Bun.file(join(vault, NOTE)).text()
        const now = await statOf(vault, NOTE)
        expect(entry?.size).toBe(now.size)
        // To the millisecond: Node rounds the same time in two ways.
        expect(Math.abs((entry?.mtime ?? 0) - now.mtime)).toBeLessThan(1)
        expect(entry?.facts?.textHash).toBe(contentHash(text))
        expect(entry?.facts?.stateIsSet).toBe(false)
        expect(entry?.facts?.ignoreProperty).toBe(false)
        expect(index.notes).toBeGreaterThan(10)
    }, 60_000)

    test('an edit event updates the entry of its note, and no other one', async () => {
        await using stores = await makeTestStores()
        const { vault, device } = await checked(stores)
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        const before = new Map(index.entries())

        await appendFile(join(vault, NOTE), 'A line written after the check.\n')
        const text = await Bun.file(join(vault, NOTE)).text()
        index.changed(NOTE, await statOf(vault, NOTE), text)

        const after = new Map(index.entries())
        expect(after.get(NOTE)?.facts?.textHash).toBe(contentHash(text))
        expect(after.get(NOTE)?.size).toBe((await statOf(vault, NOTE)).size)
        const others = [...after].filter(([path]) => path !== NOTE)
        expect(new Map(others)).toEqual(new Map([...before].filter(([path]) => path !== NOTE)))
    }, 60_000)

    test('a rename moves the entry, and a delete removes it', async () => {
        await using stores = await makeTestStores()
        const { vault, device } = await checked(stores)
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        const facts = index.note(NOTE)?.facts

        index.renamed(NOTE, MOVED)
        index.deleted(SECOND)

        expect(index.note(NOTE)).toBeUndefined()
        expect(index.note(MOVED)?.facts).toEqual(facts)
        expect(index.note(SECOND)).toBeUndefined()
    }, 60_000)

    test('keeps the note type that the Starter Kit gave, until an event of the note', async () => {
        await using stores = await makeTestStores()
        const { vault, device } = await checked(stores)
        const index = await FactIndex.load(device().local, vault)
        const port = index.recording(fileNoteTypes(FIXTURE_NOTE_TYPES))
        await port.recognize([NOTE, SECOND])

        await index.fill()

        expect(index.note(NOTE)?.noteType).toBeDefined()
        expect(index.note(SECOND)?.noteType).toBeDefined()
        const text = await Bun.file(join(vault, NOTE)).text()
        index.changed(NOTE, await statOf(vault, NOTE), text)
        expect(index.note(NOTE)?.noteType).toBeUndefined()
        expect(index.note(SECOND)?.noteType).toBeDefined()
    }, 60_000)

    test('a restart reads the stored index, with the edits of its events', async () => {
        await using stores = await makeTestStores()
        const { vault, device } = await checked(stores)
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        await appendFile(join(vault, NOTE), 'A line written after the check.\n')
        index.changed(NOTE, await statOf(vault, NOTE), await Bun.file(join(vault, NOTE)).text())
        await index.save()

        // The plugin after a restart of Obsidian: a new device on the same folders.
        const again = await FactIndex.load(device().local, vault)

        expect(new Map(again.entries())).toEqual(new Map(index.entries()))
        expect(again.notes).toBe(index.notes)
    }, 60_000)

    test('a change of the build of the plugin, or another vault, drops the stored index', async () => {
        await using stores = await makeTestStores()
        const { vault, device } = await checked(stores)
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        await index.save()

        const otherBuild = await FactIndex.load(
            device().local,
            vault,
            `${FACT_INDEX_VERSION}-another-build`
        )
        const otherVault = await FactIndex.load(device().local, join(vault, 'elsewhere'))

        // The version holds the build of the plugin: the sources run with no build here.
        expect(FACT_INDEX_VERSION.endsWith('.source')).toBe(true)
        expect(index.notes).toBeGreaterThan(0)
        expect(otherBuild.notes).toBe(0)
        expect(otherVault.notes).toBe(0)
    }, 60_000)
})
