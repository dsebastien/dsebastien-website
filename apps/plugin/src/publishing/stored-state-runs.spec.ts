import { describe, expect, test } from 'bun:test'
import {
    copyFile,
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    utimes,
    writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    gitEnvironment,
    makeContentStoreCopy,
    makeMemoryStores,
    memoryGit,
    pastTestRacyMargin,
    sealHead,
    TEST_RACY_MARGIN,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import { toCanonicalJson } from './canonical.ts'
import type { CanonicalValue } from './canonical.ts'
import { fileNoteTypes } from './node/device.ts'
import { compareCodePoints } from './order.ts'
import type { Device, FileStat, LocalStore, Vault } from './ports.ts'
import type { Progress } from './queue.ts'
import { plan, publish, statusWithEdits } from './tool.ts'
import type { Status } from './tool.ts'

// The output of the tool is the same with a stored state of a check, with
// none, and with one that an earlier run wrote before files changed (issue
// 151, R121): `status`, `plan` and `publish`, at each step of a sequence of
// changes of the vault, in the style of the random parity cases of issue
// 112. Each case runs two worlds with the same changes: world A checks with
// the stored state of its device and publishes with it, world B never keeps
// one. In world A, each check is also compared with a check of the same
// files with no stored state.
//
// The changes include the hard ones: an edit that keeps the size and the
// time of a note and changes a guard, a swap of two files, a copy that keeps
// the times. A file whose times are not older than the start of a check by
// the margin of R121 gets no record, so each case waits past the margin
// after its changes: the next check takes every file that it can from the
// stored state, and must see the changes through the size, the times and the
// file number alone. The devices have the short margin of a test
// (`TEST_RACY_MARGIN`): the waits are short.

const TIME = '2031-04-01T08:00:00Z'
const RUN = { time: TIME, device: 'garden-shed', face: 'plugin' } as const

/** The time of the files of the vault at the start: one day ago. */
const BASE = Date.now() - 24 * 60 * 60 * 1000

/** The folder of the deny list that the cases add and take away. */
const MUSIC = '20 Library/20.03 Music'

/** A random number generator from a seed (mulberry32): the same seed gives the same case. */
function randomOf(seed: number): () => number {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

/** Waits past the margin of a racy time: the files changed before it get records. */
async function pastTheMargin(world: World): Promise<void> {
    await pastTestRacyMargin(world.stored)
}

interface World {
    readonly stores: TestStores
    readonly vault: string
    readonly copy: string
    /** The device with the stored state of a check. */
    readonly stored: Device
    /** The device of the same folders that keeps no stored state. */
    readonly none: Device
}

async function git(...args: string[]): Promise<void> {
    // A copy or a content store in memory answers as git (issue 247).
    if ((await memoryGit(args)) !== undefined) {
        return
    }
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'ignore' })
    expect(await child.exited).toBe(0)
}

/** The same local store with no stored state: the methods of the stored state left out. */
function withoutState(local: LocalStore): LocalStore {
    return Object.fromEntries(
        Object.entries(local).filter(([name]) => !name.endsWith('CheckState'))
    ) as unknown as LocalStore
}

async function worldOf(stores: TestStores): Promise<World> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    const device = testDevice({
        vault,
        contentStore: copy,
        attachmentStorage: stores.attachmentStorage,
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        racyMargin: TEST_RACY_MARGIN
    })
    await setTimes(vault, BASE)
    return {
        stores,
        vault,
        copy,
        stored: device,
        none: { ...device, local: withoutState(device.local) }
    }
}

/** Every file of the vault, by its vault path, in the order of the code points. */
async function filesOf(vault: string): Promise<string[]> {
    const entries = await readdir(vault, { recursive: true, withFileTypes: true })
    return entries
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
        .map((entry) =>
            join(entry.parentPath, entry.name)
                .slice(vault.length + 1)
                .replaceAll('\\', '/')
        )
        .filter((path) => !path.startsWith('.'))
        .sort(compareCodePoints)
}

async function setTimes(vault: string, time: number): Promise<void> {
    for (const path of await filesOf(vault)) {
        await setTime(vault, path, time)
    }
}

async function setTime(vault: string, path: string, time: number): Promise<void> {
    await utimes(join(vault, path), time / 1000, time / 1000)
}

/** Writes the text of a note and gives it back the time that it had: the same size and time, another text. */
async function writeKeepingTime(vault: string, path: string, text: string): Promise<void> {
    const before = await stat(join(vault, path))
    await writeFile(join(vault, path), text, 'utf8')
    await utimes(join(vault, path), before.atime, before.mtime)
}

/** The status as text: its maps as lists of pairs. */
function textOf(status: Status): string {
    return toCanonicalJson({
        ...status,
        sources: [...status.sources],
        openHashes: [...status.openHashes].map(([path, hashes]) => [path, [...hashes]]),
        twins: [...status.twins]
    })
}

/** A check of the publication center, with the last count of the notes read. */
async function check(device: Device): Promise<{ text: string; status: Status; notes?: Progress }> {
    let notes: Progress | undefined
    const status = await statusWithEdits(device, {
        fetch: 'try',
        progress: (progress) => {
            if (progress.step === 'reading the notes') {
                notes = progress
            }
        }
    })
    return { text: textOf(status), status, ...(notes === undefined ? {} : { notes }) }
}

/** One change of a world, made the same way in both worlds. */
type Change = (world: World, time: number) => Promise<void>

/** The text of a note with one changed character, of the same size. */
function sameSize(text: string, letter: number): string {
    const index = text.lastIndexOf('e')
    if (index < 0) {
        return `${text.slice(0, -1)}x`
    }
    return `${text.slice(0, index)}${letter < 0.5 ? 'a' : 'o'}${text.slice(index + 1)}`
}

/**
 * The text of a note with the ignore property in place of a line of its
 * properties of at least the same length, padded to the same size: the
 * guard of the note changes, and its size does not. The text as it is when
 * it has no such line.
 */
function withIgnoreProperty(text: string): string {
    if (!text.startsWith('---\n')) {
        return text
    }
    const end = text.indexOf('\n---', 3)
    const lines = text.slice(4, end).split('\n')
    const index = lines.findIndex(
        (line) => line.length >= 'publish_ignore: x'.length && !line.startsWith(' ')
    )
    const line = lines[index]
    if (line === undefined) {
        return text
    }
    lines[index] = `publish_ignore: ${'x'.repeat(line.length - 'publish_ignore: '.length)}`
    return `---\n${lines.join('\n')}${text.slice(end)}`
}

/** Writes the configuration of the copy with the deny list, as another device would, sealed and pushed. */
async function writeDenyList(copy: string, denyList: readonly string[]): Promise<void> {
    await writeFile(join(copy, 'configuration.json'), `${JSON.stringify({ denyList })}\n`, 'utf8')
    await git('-C', copy, 'add', 'configuration.json')
    await git('-C', copy, 'commit', '--quiet', '--message', 'Another deny list')
    await sealHead(copy)
    await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

/** A random change of the vault or of the deny list: its reason and the change itself. */
async function changeOf(
    random: () => number,
    vault: string,
    index: number
): Promise<{ why: string; change: Change }> {
    const notes = (await filesOf(vault)).filter(
        (path) =>
            path.endsWith('.md') && !path.startsWith('80 Templates') && !path.startsWith('90 ')
    )
    const pickOne = () => notes[Math.floor(random() * notes.length)] ?? 'Welcome.md'
    const pick = pickOne()
    const other = pickOne()
    const name = (path: string) => path.slice(path.lastIndexOf('/') + 1)
    const kind = Math.floor(random() * 15)
    const letter = random()
    const write = async (root: string, path: string, text: string, time: number) => {
        await mkdir(dirname(join(root, path)), { recursive: true })
        await writeFile(join(root, path), text, 'utf8')
        await setTime(root, path, time)
    }
    const read = (root: string, path: string) => readFile(join(root, path), 'utf8')
    switch (kind) {
        case 0:
            return {
                why: `new note ${String(index)}`,
                change: ({ vault: root }, time) =>
                    write(
                        root,
                        `10 Garden/New note ${String(index)}.md`,
                        `# New note ${String(index)}\n\nA link to [[${name(pick).slice(0, -3)}]].\n`,
                        time
                    )
            }
        case 1:
            return {
                why: `edit of ${pick}`,
                change: async ({ vault: root }, time) => {
                    await write(root, pick, `${await read(root, pick)}\nOne more line.\n`, time)
                }
            }
        case 2:
            return { why: `removal of ${pick}`, change: ({ vault: root }) => rm(join(root, pick)) }
        case 3:
            return {
                why: `rename of ${pick}`,
                change: async ({ vault: root }) => {
                    await mkdir(join(root, '40 Writing/Moved'), { recursive: true })
                    await rename(join(root, pick), join(root, '40 Writing/Moved', name(pick)))
                }
            }
        case 4:
            return {
                why: `another letter case for ${pick}`,
                change: async ({ vault: root }) => {
                    const file = name(pick)
                    const cased =
                        file === file.toLowerCase() ? file.toUpperCase() : file.toLowerCase()
                    const folder = pick.slice(0, pick.length - file.length)
                    // Through a name between the two: a system that ignores letter case.
                    await rename(join(root, pick), join(root, `${folder}.case-${file}`))
                    await rename(join(root, `${folder}.case-${file}`), join(root, folder, cased))
                }
            }
        case 5:
            return {
                why: `same size, new time for ${pick}`,
                change: async ({ vault: root }, time) => {
                    await write(root, pick, sameSize(await read(root, pick), letter), time)
                }
            }
        case 6:
            return {
                why: `same size, time set back for ${pick}`,
                change: async ({ vault: root }, time) => {
                    await write(
                        root,
                        pick,
                        sameSize(await read(root, pick), letter),
                        2 * BASE - time
                    )
                }
            }
        case 7:
            return {
                why: `only updated of ${pick}`,
                change: async ({ vault: root }, time) => {
                    const text = await read(root, pick)
                    const changed = text.replace(
                        /^updated: .*$/mu,
                        `updated: 2031-05-0${String((index % 9) + 1)}T09:00`
                    )
                    await write(root, pick, changed, time)
                }
            }
        case 8:
            return {
                why: `the ignore property in ${pick}, with the same size and time`,
                change: async ({ vault: root }) => {
                    await writeKeepingTime(root, pick, withIgnoreProperty(await read(root, pick)))
                }
            }
        case 9:
            return {
                why: `another value of public_note in ${pick}, with the same size and time`,
                change: async ({ vault: root }) => {
                    const text = await read(root, pick)
                    await writeKeepingTime(
                        root,
                        pick,
                        text.replace(/^public_note: true$/mu, 'public_note: nope')
                    )
                }
            }
        case 10:
            return {
                why: `a swap of ${pick} and ${other}, with one time`,
                change: async ({ vault: root }) => {
                    if (pick === other) {
                        return
                    }
                    const aside = join(root, '.swap')
                    await rename(join(root, pick), aside)
                    await rename(join(root, other), join(root, pick))
                    await rename(aside, join(root, other))
                    await setTime(root, pick, BASE)
                    await setTime(root, other, BASE)
                }
            }
        case 11:
            return {
                why: `${pick} into a folder of the deny list`,
                change: async ({ vault: root }) => {
                    await rename(join(root, pick), join(root, '90 Locked Shed', name(pick)))
                }
            }
        case 12:
            return {
                why: `the deny list with or without ${MUSIC}`,
                change: async ({ copy }) => {
                    const text = await readFile(join(copy, 'configuration.json'), 'utf8')
                    await writeDenyList(
                        copy,
                        text.includes(MUSIC)
                            ? ['80 Templates', '90 Locked Shed']
                            : ['80 Templates', '90 Locked Shed', MUSIC]
                    )
                }
            }
        case 13:
            return {
                why: `removal of ${pick}, and ${other} moved onto its path`,
                change: async ({ vault: root }) => {
                    if (pick === other) {
                        return
                    }
                    await rm(join(root, pick))
                    await rename(join(root, other), join(root, pick))
                }
            }
        default:
            return {
                why: `a copy of ${other} onto ${pick} that keeps the times of ${pick}`,
                change: async ({ vault: root }) => {
                    if (pick === other) {
                        return
                    }
                    const before = await stat(join(root, pick))
                    await copyFile(join(root, other), join(root, pick))
                    await utimes(join(root, pick), before.atime, before.mtime)
                }
            }
    }
}

/** The text of the result of a run, or of its refusal. */
async function outcomeOf(run: () => Promise<unknown>): Promise<string> {
    try {
        return toCanonicalJson((await run()) as CanonicalValue)
    } catch (error) {
        return `refused: ${error instanceof Error ? error.message : String(error)}`
    }
}

/** Plans the notes in both worlds (and with no stored state in world A), and publishes them. */
async function publishBoth(one: World, two: World, include: readonly string[]): Promise<void> {
    if (include.length === 0) {
        return
    }
    const ids = { one: '', none: '', two: '' }
    const planOf = (device: Device, key: keyof typeof ids) => async () => {
        const planned = await plan(device, { include: [...include] })
        ids[key] = planned.id
        return planned.plan
    }
    const planned = await outcomeOf(planOf(one.stored, 'one'))
    expect(await outcomeOf(planOf(one.none, 'none'))).toBe(planned)
    expect(await outcomeOf(planOf(two.none, 'two'))).toBe(planned)
    expect(ids.one).toBe(ids.none)
    expect(ids.one).toBe(ids.two)
    if (ids.one === '') {
        return
    }
    const report = await outcomeOf(() => publish(one.stored, ids.one, RUN))
    expect(await outcomeOf(() => publish(two.none, ids.two, RUN))).toBe(report)
}

/**
 * A vault whose stat says of these notes what it said the first time,
 * whatever their bytes are now: a file system that keeps the size, the times
 * and the file number of an edit. Only a full read can see the edit.
 */
function frozenStats(vault: Vault, paths: readonly string[]): Vault {
    const kept = new Map<string, FileStat | undefined>()
    const frozen = (inner: Vault): Vault => ({
        ...inner,
        stat: async (path) => {
            if (!paths.includes(path)) {
                return await inner.stat?.(path)
            }
            if (!kept.has(path)) {
                kept.set(path, await inner.stat?.(path))
            }
            return kept.get(path)
        },
        forRun: () => frozen(inner.forRun())
    })
    return frozen(vault)
}

describe('the stored state of a check (issue 151, R121)', () => {
    test.each([1, 2, 3, 4])(
        'seed %d: status, plan and publish are the same with the stored state and without',
        async (seed) => {
            await using storesOne = await makeMemoryStores()
            await using storesTwo = await makeMemoryStores()
            const one = await worldOf(storesOne)
            const two = await worldOf(storesTwo)
            await pastTheMargin(one)
            const random = randomOf(seed)
            let taken = 0
            let read = 0
            // The first check writes the stored state; the first publication
            // publishes every candidate.
            const first = await check(one.stored)
            expect(first.text).toBe((await check(two.none)).text)
            await publishBoth(one, two, [...first.status.queue.new])
            await pastTheMargin(one)
            for (let step = 1; step <= 12; step += 1) {
                const time = BASE + step * 10_000
                const { why, change } = await changeOf(random, one.vault, step)
                await change(one, time)
                await change(two, time)
                await pastTheMargin(one)
                const withState = await check(one.stored)
                const withNone = await check(one.none)
                const other = await check(two.none)
                expect({ why, text: withState.text }).toEqual({ why, text: withNone.text })
                expect({ why, text: withState.text }).toEqual({ why, text: other.text })
                taken += withState.notes?.stored ?? 0
                read += withState.notes?.read ?? 0
                if (random() < 0.35) {
                    const { queue } = withState.status
                    await publishBoth(one, two, [...queue.new, ...queue.changed])
                    await pastTheMargin(one)
                }
            }
            // The cases used the stored state, and read the files that changed.
            expect(taken).toBeGreaterThan(0)
            expect(read).toBeGreaterThan(0)
        },
        300_000
    )

    // Issue 160: a canvas is no attachment now. The stored state keeps the
    // link paths of a note and the facts of the bytes of a file, never the
    // targets of the links, so a state that an older build kept, with a
    // record of a canvas, cannot make the canvas an attachment again.
    test('a stored state that holds a record of a canvas, as an older build kept it, gives no attachment item (issue 160)', async () => {
        const EMBED = '50 Field guide/Embeds/Embed of a canvas.md'
        const CANVAS = '50 Field guide/Bed layout.canvas'
        const CANVAS_KEY = 'fd4bd178fbad7f98a3c17cf6c3b96409a06b46f284a6f8c11aa48faebdc7dad6'
        await using stores = await makeMemoryStores()
        const world = await worldOf(stores)
        await pastTheMargin(world)
        await check(world.stored)
        const first = await plan(world.stored, { include: [EMBED] })
        await publish(world.stored, first.id, RUN)
        // The entry and the storage that an older version left: the entry
        // lists the canvas, and the storage has its bytes under its key.
        const folder = join(world.copy, 'manifest')
        for (const name of await readdir(folder)) {
            const text = await readFile(join(folder, name), 'utf8')
            await writeFile(
                join(folder, name),
                text.replace(
                    '"attachments": [],',
                    `"attachments": [
    {
      "hash": "sha256:${CANVAS_KEY}",
      "link": "Bed layout.canvas",
      "path": "${CANVAS}",
      "size": 206
    }
  ],`
                )
            )
        }
        await git('-C', world.copy, 'add', '--all')
        await git(
            '-C',
            world.copy,
            'commit',
            '--quiet',
            '--message',
            'An entry of an older version'
        )
        await sealHead(world.copy)
        await git('-C', world.copy, 'push', '--quiet', 'origin', 'HEAD:main')
        await copyFile(join(world.vault, CANVAS), join(stores.attachmentStorage, CANVAS_KEY))
        await pastTheMargin(world)
        await check(world.stored)
        // The record of the canvas that an older build kept: its stat and
        // the facts of its bytes, in the stored state of the device.
        const local = world.stored.local
        const files = JSON.parse((await local.loadCheckState?.('files')) ?? '') as {
            files: unknown[]
        }
        const canvasStat = await world.stored.vault.stat?.(CANVAS)
        expect(canvasStat).toBeDefined()
        files.files = [
            ...files.files.filter((row) => !(Array.isArray(row) && row[0] === CANVAS)),
            [
                CANVAS,
                canvasStat?.size,
                canvasStat?.mtime,
                canvasStat?.ctime,
                canvasStat?.file,
                { hash: `sha256:${CANVAS_KEY}` }
            ]
        ]
        const filesText = JSON.stringify(files)
        const header = JSON.parse((await local.loadCheckState?.('state')) ?? '') as {
            parts: { files: string }
        }
        header.parts.files = new Bun.CryptoHasher('sha256').update(filesText).digest('hex')
        await local.saveCheckState?.('files', filesText)
        await local.saveCheckState?.('state', JSON.stringify(header))

        const stored = await check(world.stored)
        const full = await check(world.none)
        const planned = await plan(world.stored, { include: [] })
        const report = await publish(world.stored, planned.id, RUN)

        // The check took notes from the stored state, and gives what a full check gives.
        expect(stored.notes?.stored ?? 0).toBeGreaterThan(0)
        expect(stored.text).toBe(full.text)
        expect(stored.status.queue.technicalUpdates).toEqual([EMBED])
        expect(planned.plan.update).toEqual([EMBED])
        expect(report.updated).toEqual([EMBED])
        expect(report.attachmentsDeleted).toEqual([CANVAS_KEY])
        for (const name of await readdir(folder)) {
            expect(await readFile(join(folder, name), 'utf8')).not.toContain(CANVAS)
        }
        expect(await readdir(stores.attachmentStorage)).toEqual([])
        expect(await readFile(join(world.copy, 'withdrawn.json'), 'utf8')).toBe(
            `{
  "keys": [
    "${CANVAS_KEY}"
  ]
}
`
        )
    }, 120_000)

    test('an edit that keeps the size and the time of a published note and adds the ignore property is a forced removal', async () => {
        await using stores = await makeMemoryStores()
        const world = await worldOf(stores)
        const note = '10 Garden/Compost basics.md'
        await pastTheMargin(world)
        await check(world.stored)
        const planned = await plan(world.stored, { include: [note] })
        await publish(world.stored, planned.id, RUN)
        await setTimes(world.vault, BASE)
        await pastTheMargin(world)
        const published = await check(world.stored)
        expect(published.status.queue.unchanged).toContain(note)

        const text = await readFile(join(world.vault, note), 'utf8')
        expect(text).toContain('created: 2031-03-01T09:10')
        await writeKeepingTime(
            world.vault,
            note,
            text.replace('created: 2031-03-01T09:10', 'publish_ignore: xxxxxxxxx')
        )
        await pastTheMargin(world)
        const edited = await check(world.stored)
        expect(edited.status.queue.toRemove).toEqual([note])
        expect(edited.text).toBe((await check(world.none)).text)
    }, 120_000)

    test('a swap of two notes of one size and one time, and a copy that keeps the times, are read again', async () => {
        await using stores = await makeMemoryStores()
        const world = await worldOf(stores)
        const [one, two, three] = [
            '10 Garden/Twin A.md',
            '10 Garden/Twin B.md',
            '10 Garden/Twin C.md'
        ]
        await writeFile(join(world.vault, one), '# Twin\n\nThe first.\n', 'utf8')
        await writeFile(join(world.vault, two), '# Twin\n\nOther one.\n', 'utf8')
        await writeFile(
            join(world.vault, three),
            '---\npublish_ignore: true\n---\nPrivate\n',
            'utf8'
        )
        await setTimes(world.vault, BASE)
        await pastTheMargin(world)
        await check(world.stored)

        await rename(join(world.vault, one), join(world.vault, '.aside'))
        await rename(join(world.vault, two), join(world.vault, one))
        await rename(join(world.vault, '.aside'), join(world.vault, two))
        await setTime(world.vault, one, BASE)
        await setTime(world.vault, two, BASE)
        await pastTheMargin(world)
        const swapped = await check(world.stored)
        expect(swapped.status.sources.get(one)).not.toBe(swapped.status.sources.get(two))
        expect(swapped.text).toBe((await check(world.none)).text)

        // A copy of the ignored note onto the first twin that keeps its times.
        const before = await stat(join(world.vault, one))
        await writeFile(join(world.vault, three), '---\npublish_ignore: 1\n---\nPrivate.\n')
        await copyFile(join(world.vault, three), join(world.vault, one))
        await utimes(join(world.vault, one), before.atime, before.mtime)
        await pastTheMargin(world)
        const copied = await check(world.stored)
        expect(copied.status.queue.new).not.toContain(one)
        expect(copied.text).toBe((await check(world.none)).text)
    }, 120_000)

    test('a plan takes the guard of a note from its full read, also when a file record says otherwise: a new note', async () => {
        await using stores = await makeMemoryStores()
        const world = await worldOf(stores)
        const note = '10 Garden/Compost basics.md'
        await pastTheMargin(world)
        const frozen: Device = {
            ...world.stored,
            vault: frozenStats(world.stored.vault, [note])
        }
        await check(frozen)
        const text = await readFile(join(world.vault, note), 'utf8')
        await writeKeepingTime(
            world.vault,
            note,
            text.replace('created: 2031-03-01T09:10', 'publish_ignore: xxxxxxxxx')
        )
        await pastTheMargin(world)
        const withState = await outcomeOf(() => plan(frozen, { include: [note] }))
        expect(withState).toContain('publish_ignore')
        expect(withState).toBe(await outcomeOf(() => plan(world.none, { include: [note] })))
    }, 120_000)

    test('a plan takes the guard of a note from its full read, also when a file record says otherwise: a published note', async () => {
        await using stores = await makeMemoryStores()
        const world = await worldOf(stores)
        const note = '10 Garden/Compost basics.md'
        await pastTheMargin(world)
        await check(world.stored)
        const planned = await plan(world.stored, { include: [note] })
        await publish(world.stored, planned.id, RUN)
        await setTimes(world.vault, BASE)
        await pastTheMargin(world)
        const frozen: Device = {
            ...world.stored,
            vault: frozenStats(world.stored.vault, [note])
        }
        await check(frozen)
        const text = await readFile(join(world.vault, note), 'utf8')
        await writeKeepingTime(
            world.vault,
            note,
            text.replace('created: 2031-03-01T09:10', 'publish_ignore: xxxxxxxxx')
        )
        await pastTheMargin(world)
        // The selection names the note as changed: the plan must find the guard.
        const withState = await outcomeOf(
            async () => (await plan(frozen, { include: [note] })).plan
        )
        const withNone = await outcomeOf(
            async () => (await plan(world.none, { include: [note] })).plan
        )
        expect(withState).toBe(withNone)
        expect(withState).not.toContain(`"update":["${note}"]`)
    }, 120_000)

    // A change of updated alone is no change (issue 230): the note is in no list.
    test('a change of updated alone reads one note and lists it as unchanged; a change of the list of the fingerprint reads every note (R108)', async () => {
        await using stores = await makeMemoryStores()
        const world = await worldOf(stores)
        const note = '10 Garden/Frost dates explained.md'
        await pastTheMargin(world)
        const first = await check(world.stored)
        const planned = await plan(world.stored, { include: [note] })
        await publish(world.stored, planned.id, RUN)
        // The publication wrote the state property: the times go back again.
        await setTimes(world.vault, BASE)
        await pastTheMargin(world)
        const settled = await check(world.stored)
        expect(settled.text).toBe((await check(world.none)).text)
        expect(first.notes?.read).toBeGreaterThan(0)

        const text = await readFile(join(world.vault, note), 'utf8')
        await writeFile(
            join(world.vault, note),
            text.replace(/^updated: .*$/mu, 'updated: 2031-05-02T09:00'),
            'utf8'
        )
        await setTime(world.vault, note, BASE + 60_000)
        const edited = await check(world.stored)
        expect(edited.notes?.read).toBe(1)
        expect(edited.text).toBe((await check(world.none)).text)
        expect(edited.status.queue.olderThanPublished).toEqual([])
        expect(edited.status.queue.changed).toEqual([])
        expect(edited.status.queue.unchanged).toContain(note)

        // Another list of the fingerprint in the configuration of the content store.
        await writeFile(
            join(world.copy, 'configuration.json'),
            `${JSON.stringify({ denyList: ['80 Templates', '90 Locked Shed'], fingerprintIgnoredProperties: ['created'] })}\n`,
            'utf8'
        )
        await git('-C', world.copy, 'add', 'configuration.json')
        await git('-C', world.copy, 'commit', '--quiet', '--message', 'Another fingerprint list')
        await sealHead(world.copy)
        await git('-C', world.copy, 'push', '--quiet', 'origin', 'HEAD:main')
        const listed = await check(world.stored)
        expect(listed.notes?.stored).toBe(0)
        expect(listed.text).toBe((await check(world.none)).text)
    }, 120_000)

    // Issue 239: the correction after a push writes a note only when its text
    // changes, also when a file record says that the property is not set.
    test('the correction after a push does not write a published note whose text it would not change', async () => {
        await using stores = await makeMemoryStores()
        const world = await worldOf(stores)
        const note = '10 Garden/Frost dates explained.md'
        const other = '10 Garden/Compost basics.md'
        await pastTheMargin(world)
        await check(world.stored)
        const first = await plan(world.stored, { include: [note] })
        await publish(world.stored, first.id, RUN)
        await setTimes(world.vault, BASE)
        await pastTheMargin(world)
        await check(world.stored)
        // The record of the published note says that its property is not set.
        const local = world.stored.local
        const files = JSON.parse((await local.loadCheckState?.('files')) ?? '') as {
            notes: unknown[][]
        }
        const row = files.notes.find((one) => one[0] === note)
        const facts = row?.[5] as { stateIsSet: boolean } | undefined
        expect(facts?.stateIsSet).toBe(true)
        if (facts !== undefined) {
            facts.stateIsSet = false
        }
        const filesText = JSON.stringify(files)
        const header = JSON.parse((await local.loadCheckState?.('state')) ?? '') as {
            parts: { files: string }
        }
        header.parts.files = new Bun.CryptoHasher('sha256').update(filesText).digest('hex')
        await local.saveCheckState?.('files', filesText)
        await local.saveCheckState?.('state', JSON.stringify(header))
        const text = await readFile(join(world.vault, note), 'utf8')
        const writes: string[] = []
        const written = (vault: Vault): Vault => ({
            ...vault,
            write: (path, wanted, before) => {
                writes.push(path)
                return vault.write(path, wanted, before)
            },
            forRun: () => written(vault.forRun())
        })
        const device: Device = { ...world.stored, vault: written(world.stored.vault) }

        const planned = await plan(device, { include: [other] })
        const report = await publish(device, planned.id, RUN)

        expect(report.published).toEqual([other])
        expect(report.propertySet).toEqual([other])
        expect(writes).toEqual([other])
        expect(await readFile(join(world.vault, note), 'utf8')).toBe(text)
    }, 120_000)
})
