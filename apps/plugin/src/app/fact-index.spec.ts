import { describe, expect, test } from 'bun:test'
import { statSync } from 'node:fs'
import { appendFile, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    ageVault,
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeMemoryStores,
    pastTestRacyMargin,
    TEST_RACY_MARGIN,
    testDevice
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { contentHash } from '../publishing/hash.ts'
import { fileNoteTypes, fileNoteTypesWithMatchingRules } from '../publishing/node/device.ts'
import type { Device } from '../publishing/ports.ts'
import { storedFileRecords } from '../publishing/stored-state.ts'
import { plan, prepare, publish, statusWithEdits } from '../publishing/tool.ts'
import { FACT_INDEX_VERSION, FactIndex } from './fact-index.ts'
import type { FileTree, IndexStat } from './fact-index.ts'

// The index of facts (issue 232, item 4b, slice S1): per note of the vault,
// its size and time and what the scan derives from its text, with its note
// type. A check fills it, the events of Obsidian keep it up to date, and the
// device keeps it with the copy of the content store, never in the vault.

const NOTE = '10 Garden/Frost dates explained.md'
const SECOND = '10 Garden/Compost basics.md'
const MOVED = '10 Garden/Frost dates, explained again.md'
const PLAN = '10 Garden/Garden plan.md'
const RAIN = '10 Garden/Rain barrel.md'
const CANVAS = '50 Field guide/Garden board.canvas'
const FILE = 'Attachments/garden-plan.png'
const TICKED = '50 Field guide/Shade map.canvas'
const CHANGED = '10 Garden/Herb bed/Herb rows.canvas'
const RUN = { time: '2031-04-01T08:00:00Z', device: 'garden-shed', face: 'plugin' } as const

/** A device on a copy of the fixture vault, checked once: the index is filled from that check. */
async function checked(
    stores: TestStores,
    before: (device: Device) => Promise<void> = async () => {},
    /** With it, the Starter Kit gives its matching rules and writes each question to this file. */
    asked?: string
): Promise<{ vault: string; device: () => Device }> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    // The short margin of a racy time of a test: the waits are short.
    const device = (): Device =>
        testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes:
                asked === undefined
                    ? fileNoteTypes(FIXTURE_NOTE_TYPES)
                    : fileNoteTypesWithMatchingRules(FIXTURE_NOTE_TYPES, asked),
            racyMargin: TEST_RACY_MARGIN
        })
    await before(device())
    await ageVault(vault)
    // Past the margin of a racy time: the files get records (R121).
    await pastTestRacyMargin(device())
    await statusWithEdits(device(), { fetch: 'try' })
    return { vault, device }
}

/** The file tree of Obsidian over a folder: the size and the time of a file only, no listing. */
function obsidianTree(vault: string): FileTree {
    return {
        stat: (path) => {
            const found = statSync(join(vault, path), { throwIfNoEntry: false })
            return found === undefined ? undefined : { size: found.size, mtime: found.mtimeMs }
        },
        list: () => undefined
    }
}

/** The size and the time of a note, as the plugin reads them for an event of Obsidian. */
async function statOf(vault: string, path: string): Promise<{ size: number; mtime: number }> {
    const facts = await stat(join(vault, path))
    return { size: facts.size, mtime: facts.mtimeMs }
}

/**
 * A device checked after a publication of three notes, its index filled,
 * and an edit with its event that gives one of them the ignore property.
 */
async function guardable(stores: TestStores): Promise<{
    vault: string
    device: () => Device
    index: FactIndex
    guard: () => Promise<void>
}> {
    const { vault, device } = await checked(stores, async (first) => {
        const published = await plan(first, { include: [NOTE, SECOND, PLAN] })
        await publish(first, published.id, RUN)
    })
    const index = await FactIndex.load(device().local, vault)
    await index.fill()
    const guard = async (): Promise<void> => {
        const text = await Bun.file(join(vault, SECOND)).text()
        await writeFile(join(vault, SECOND), text.replace('---\n', '---\npublish_ignore: true\n'))
        const now = await device().vault.stat?.(SECOND)
        if (now === undefined) {
            throw new Error(`no stat of ${SECOND}`)
        }
        index.changed(SECOND, now, await Bun.file(join(vault, SECOND)).text())
    }
    return { vault, device, index, guard }
}

describe('the index of facts (issue 232, item 4b)', () => {
    test('a check fills one entry per note: its size, its time and the facts of its text', async () => {
        await using stores = await makeMemoryStores()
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
        await using stores = await makeMemoryStores()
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
        await using stores = await makeMemoryStores()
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

    test('a click takes the note types that the check kept, and asks only a note whose text changed (S6)', async () => {
        await using stores = await makeMemoryStores()
        const asked = join(stores.root, 'asked.jsonl')
        const { vault, device } = await checked(
            stores,
            async (first) => {
                const published = await plan(first, { include: [NOTE, SECOND, PLAN] })
                await publish(first, published.id, RUN)
            },
            asked
        )
        /** The questions to the Starter Kit since the last call. */
        const questions = async (): Promise<string[][]> => {
            const text = await readFile(asked, 'utf8').catch(() => '')
            await writeFile(asked, '')
            return text
                .split('\n')
                .filter((line) => line !== '')
                .map((line) => JSON.parse(line) as string[])
        }
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        await questions()
        await appendFile(join(vault, NOTE), 'A line written after the check.\n')
        const now = await device().vault.stat?.(NOTE)
        if (now === undefined) {
            throw new Error(`no stat of ${NOTE}`)
        }
        index.changed(NOTE, now, await Bun.file(join(vault, NOTE)).text())
        await pastTestRacyMargin(device())
        const selection = { include: [RAIN], hold: [NOTE] }
        const clicked = async (from: FactIndex): Promise<string[][]> => {
            const click = from.click(device(), undefined, [RAIN])
            await prepare(click.device, selection, RUN, { records: click.records })
            click.learn()
            return await questions()
        }

        // The published note whose text changed, then the new note of the plan.
        expect(await clicked(index)).toEqual([[NOTE], [RAIN]])
        // The click kept the type of the text of now, also after a restart.
        expect(await clicked(index)).toEqual([[RAIN]])
        await index.save()
        expect(await clicked(await FactIndex.load(device().local, vault))).toEqual([[RAIN]])
    }, 120_000)

    test('the index gives the note type of a published note, and the types that it holds (issue 248)', async () => {
        await using stores = await makeMemoryStores()
        const asked = join(stores.root, 'asked.jsonl')
        const { vault, device } = await checked(
            stores,
            async (first) => {
                const published = await plan(first, { include: [NOTE, SECOND] })
                await publish(first, published.id, RUN)
            },
            asked
        )
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        await index.save()

        expect(index.noteType(NOTE)?.name).toBe('permanent-notes')
        // A note that was never published is not asked: it has no type here.
        expect(index.noteType(RAIN)).toBeUndefined()
        expect(index.noteType('No/Such note.md')).toBeUndefined()
        expect(index.noteTypeList().map((type) => type.name)).toContain('permanent-notes')
        // The types come back after a restart.
        const again = await FactIndex.load(device().local, vault)
        expect(again.noteType(NOTE)?.name).toBe('permanent-notes')
    }, 60_000)

    test('a restart reads the stored index, with the edits of its events', async () => {
        await using stores = await makeMemoryStores()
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
        await using stores = await makeMemoryStores()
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

    test('a click reads a canvas from the disk when it is ticked or changed, and from the index else', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device } = await checked(stores)
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        // Each canvas gets its bytes in the index from an event of Obsidian.
        for (const path of [CANVAS, TICKED, CHANGED]) {
            const now = await device().vault.stat?.(path)
            if (now === undefined) {
                throw new Error(`no stat of ${path}`)
            }
            index.changed(path, now, await Bun.file(join(vault, path)).text())
        }
        // An edit that gives no event: the stat says that it changed.
        await appendFile(join(vault, CHANGED), ' ')
        const reads: string[] = []
        const counted = (): Device => {
            const given = device()
            const counting = (vault: Device['vault']): Device['vault'] => ({
                ...vault,
                readBytes: async (path) => {
                    reads.push(path)
                    return await vault.readBytes(path)
                },
                forRun: () => counting(vault.forRun())
            })
            return { ...given, vault: counting(given.vault) }
        }
        const click = index.click(counted(), undefined, [TICKED])

        const bytes = new Map<string, string>()
        for (const path of [CANVAS, TICKED, CHANGED]) {
            const read = await click.device.vault.readBytes(path)
            bytes.set(path, new TextDecoder().decode(read))
        }

        expect(reads.sort()).toEqual([CHANGED, TICKED].sort())
        for (const path of [CANVAS, TICKED, CHANGED]) {
            expect(bytes.get(path)).toBe(await Bun.file(join(vault, path)).text())
        }
    }, 60_000)

    test('keeps the change time and the file number of a record, and a click finds a record stale when the stat gives another one (R121)', async () => {
        await using stores = await makeMemoryStores()
        // A published note: the check looks at its attachments.
        const { vault, device } = await checked(stores, async (first) => {
            const published = await plan(first, { include: [PLAN] })
            await publish(first, published.id, RUN)
        })
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        await index.save()
        const stored = await storedFileRecords(device().local, vault)
        const kept = index.file(FILE)
        const disk = await device().vault.stat?.(FILE)
        if (stored === undefined || kept === undefined || disk === undefined) {
            throw new Error(`no record of ${FILE}`)
        }
        expect(kept.ctime).toBe(disk.ctime)
        expect(kept.file).toBe(disk.file)
        // A restart reads them back.
        expect((await FactIndex.load(device().local, vault)).file(FILE)).toEqual(kept)

        /** The stored facts that a click takes for the file when the file tree gives this stat. */
        const factsWith = async (stat: IndexStat | undefined) => {
            const tree: FileTree = {
                stat: (path) => (path === FILE ? stat : undefined),
                list: () => undefined
            }
            const click = index.click(device(), stat === undefined ? undefined : tree, [])
            const records = await click.records(stored.origin, stored.fingerprintIgnored, new Set())
            const now = await click.device.vault.stat?.(FILE)
            return now === undefined ? undefined : records?.file(FILE, now)
        }
        const { size, mtime } = disk
        expect(await factsWith(undefined)).toBeDefined()
        expect(await factsWith({ size, mtime, ctime: disk.ctime, file: disk.file })).toBeDefined()
        // The same size and time, with another change time or another file number: stale.
        expect(
            await factsWith({ size, mtime, ctime: disk.ctime + 1000, file: disk.file })
        ).toBeUndefined()
        expect(
            await factsWith({ size, mtime, ctime: disk.ctime, file: `${disk.file}0` })
        ).toBeUndefined()
        // The file tree of Obsidian gives neither: the record is compared on its size and time.
        expect(await factsWith({ size, mtime })).toBeDefined()
    }, 60_000)

    test('a check keeps the events that came in while it ran: a guard of an event is not undone by the fill', async () => {
        await using stores = await makeMemoryStores()
        const { device, index, guard } = await guardable(stores)
        // The check reads the note; the event comes after that read, before the fill.
        await statusWithEdits(index.recording(device()), { fetch: 'try' })
        await guard()
        await index.fill()
        await pastTestRacyMargin(device())
        const selection = { include: [RAIN] }
        const click = index.click(device(), undefined, [RAIN])

        const prepared = await prepare(click.device, selection, RUN, { records: click.records })

        expect(index.note(SECOND)?.facts?.ignoreProperty).toBe(true)
        expect(prepared.stored.plan.forcedRemove).toEqual([SECOND])
        expect(prepared.stored.plan.forcedRemove).toEqual(
            (await plan(device(), selection)).plan.forcedRemove
        )
    }, 120_000)

    test('a click keeps the events that came in while it prepared: learn() does not write an older entry back', async () => {
        await using stores = await makeMemoryStores()
        const { device, index, guard } = await guardable(stores)
        await pastTestRacyMargin(device())
        const selection = { include: [RAIN] }
        const click = index.click(device(), undefined, [RAIN])
        await prepare(click.device, selection, RUN, { records: click.records })
        // The author edits another note while the click prepares.
        await guard()
        click.learn()
        await pastTestRacyMargin(device())
        const next = index.click(device(), undefined, [RAIN])

        const prepared = await prepare(next.device, selection, RUN, { records: next.records })

        expect(index.note(SECOND)?.facts?.ignoreProperty).toBe(true)
        expect(prepared.stored.plan.forcedRemove).toEqual([SECOND])
        expect(prepared.stored.plan.forcedRemove).toEqual(
            (await plan(device(), selection)).plan.forcedRemove
        )
    }, 120_000)

    test('a check that could not save its stored state leaves no index: a click compares the stat of each note', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, index } = await guardable(stores)
        // An edit whose event Obsidian dropped, which the next check reads.
        const text = await Bun.file(join(vault, SECOND)).text()
        await writeFile(join(vault, SECOND), text.replace('---\n', '---\npublish_ignore: true\n'))
        await pastTestRacyMargin(device())
        const given = device()
        const failing: Device = {
            ...given,
            local: {
                ...given.local,
                saveCheckState: () => Promise.reject(new Error('the disk is full'))
            }
        }
        await statusWithEdits(index.recording(failing), { fetch: 'try' })
        await index.fill()
        await index.save()
        const selection = { include: [RAIN] }
        const click = index.click(device(), undefined, [RAIN])

        const prepared = await prepare(click.device, selection, RUN, { records: click.records })

        expect(index.notes).toBe(0)
        expect((await FactIndex.load(device().local, vault)).notes).toBe(0)
        expect(prepared.stored.plan.forcedRemove).toEqual([SECOND])
    }, 120_000)

    test('with no index, a click with the file tree of Obsidian takes the stat of the disk, and reads only what changed', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, index } = await guardable(stores)
        const text = await Bun.file(join(vault, SECOND)).text()
        await writeFile(join(vault, SECOND), text.replace('---\n', '---\npublish_ignore: true\n'))
        await pastTestRacyMargin(device())
        const given = device()
        const failing: Device = {
            ...given,
            local: {
                ...given.local,
                saveCheckState: () => Promise.reject(new Error('the disk is full'))
            }
        }
        await statusWithEdits(index.recording(failing), { fetch: 'try' })
        await index.fill()
        const reads: string[] = []
        const counted = (): Device => {
            const device0 = device()
            const counting = (vault: Device['vault']): Device['vault'] => ({
                ...vault,
                read: async (path) => {
                    reads.push(path)
                    return await vault.read(path)
                },
                forRun: () => counting(vault.forRun())
            })
            return { ...device0, vault: counting(device0.vault) }
        }
        const selection = { include: [RAIN] }
        const click = index.click(counted(), obsidianTree(vault), [RAIN])

        const prepared = await prepare(click.device, selection, RUN, { records: click.records })

        expect(index.notes).toBe(0)
        expect(prepared.stored.plan.forcedRemove).toEqual([SECOND])
        // The ticked note and the note that changed, not every note of the vault.
        expect([...new Set(reads)].sort()).toEqual([RAIN, SECOND].sort())
    }, 120_000)

    test('a click sees a file of a ticked note replaced with the same size and time, also with the file tree (R121)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device } = await checked(stores, async (first) => {
            const published = await plan(first, { include: [PLAN] })
            await publish(first, published.id, RUN)
        })
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        // The image of the note gets other bytes, with its size and its time kept.
        const image = join(vault, FILE)
        const before = await stat(image)
        const bytes = new Uint8Array(await Bun.file(image).arrayBuffer())
        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1
        await writeFile(image, bytes)
        await utimes(image, before.atime, before.mtime)
        await pastTestRacyMargin(device())
        // The file tree of Obsidian gives the size and the time only.
        const tree = obsidianTree(vault)
        const selection = { include: [PLAN] }
        const click = index.click(device(), tree, [PLAN])

        const prepared = await prepare(click.device, selection, RUN, { records: click.records })

        const full = await plan(device(), selection)
        expect(full.plan.update).toEqual([PLAN])
        expect(prepared.stored.plan.update).toEqual([PLAN])
        expect(prepared.stored.id).toBe(full.id)
    }, 120_000)

    test('prepare() of a click stores the same plan as the plan of a full scan, with a held note and a forced removal', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device } = await checked(stores, async (first) => {
            const published = await plan(first, { include: [NOTE, SECOND, PLAN] })
            await publish(first, published.id, RUN)
        })
        const index = await FactIndex.load(device().local, vault)
        await index.fill()
        // Two edits with their events: a published note changed and not
        // ticked (held), and a published note that gets the ignore property
        // (a forced removal).
        const recorded = async (path: string): Promise<void> => {
            const now = await device().vault.stat?.(path)
            if (now === undefined) {
                throw new Error(`no stat of ${path}`)
            }
            index.changed(path, now, await Bun.file(join(vault, path)).text())
        }
        await appendFile(join(vault, NOTE), 'A line written after the check.\n')
        await recorded(NOTE)
        const ignored = await Bun.file(join(vault, SECOND)).text()
        await writeFile(
            join(vault, SECOND),
            ignored.replace('---\n', '---\npublish_ignore: true\n')
        )
        await recorded(SECOND)
        await pastTestRacyMargin(device())
        const selection = { include: [RAIN], hold: [NOTE] }
        const click = index.click(device(), undefined, [RAIN])

        const prepared = await prepare(click.device, selection, RUN, { records: click.records })
        const planned = await plan(device(), selection)

        expect(prepared.stored.plan.forcedRemove).toEqual([SECOND])
        expect(prepared.stored.plan.publish).toEqual([RAIN])
        expect(prepared.stored.id).toBe(planned.id)
        expect(await device().local.load(prepared.stored.id)).toBe(
            await device().local.load(planned.id)
        )
    }, 120_000)
})
