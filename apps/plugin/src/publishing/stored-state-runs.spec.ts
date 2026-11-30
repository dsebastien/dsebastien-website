import { describe, expect, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    sealHead,
    type TestStores
} from '@dsebastien-website/testing'
import { toCanonicalJson } from './canonical.ts'
import type { CanonicalValue } from './canonical.ts'
import { fileNoteTypes, nodeDevice } from './node/device.ts'
import { compareCodePoints } from './order.ts'
import type { Device, LocalStore } from './ports.ts'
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
// The times of the files are set into the past, as for files that an author
// edited a while ago: a time that is not older than the write of the stored
// state by the margin of R121 is racy, and the file is read again. The
// rehearsal of the racy rule itself is in `stored-state.spec.ts`.

const TIME = '2031-04-01T08:00:00Z'
const RUN = { time: TIME, device: 'garden-shed', face: 'plugin' } as const

/** The time of the files of the vault at the start: one day ago. */
const BASE = Date.now() - 24 * 60 * 60 * 1000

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
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'ignore' })
    expect(await child.exited).toBe(0)
}

async function worldOf(stores: TestStores): Promise<World> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        vault,
        contentStore: copy,
        attachmentStorage: stores.attachmentStorage,
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
    })
    // The same local store with no stored state: the methods of the stored state left out.
    const local = Object.fromEntries(
        Object.entries(device.local).filter(([name]) => !name.endsWith('CheckState'))
    ) as unknown as LocalStore
    await setTimes(vault, BASE)
    return { stores, vault, copy, stored: device, none: { ...device, local } }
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

/** One change of the vault, made the same way in both worlds. */
type Change = (vault: string, time: number) => Promise<void>

/** The text of a note with one changed character, of the same size. */
function sameSize(text: string, random: () => number): string {
    const index = text.lastIndexOf('e')
    if (index < 0) {
        return `${text.slice(0, -1)}x`
    }
    return `${text.slice(0, index)}${random() < 0.5 ? 'a' : 'o'}${text.slice(index + 1)}`
}

/** A random change of the vault: its reason and the change itself. */
async function changeOf(
    random: () => number,
    vault: string,
    index: number
): Promise<{ why: string; change: Change }> {
    const notes = (await filesOf(vault)).filter(
        (path) =>
            path.endsWith('.md') && !path.startsWith('80 Templates') && !path.startsWith('90 ')
    )
    const pick = notes[Math.floor(random() * notes.length)] ?? 'Welcome.md'
    const kind = Math.floor(random() * 9)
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
                change: (root, time) =>
                    write(
                        root,
                        `10 Garden/New note ${String(index)}.md`,
                        `# New note ${String(index)}\n\nA link to [[${pick.slice(pick.lastIndexOf('/') + 1, -3)}]].\n`,
                        time
                    )
            }
        case 1:
            return {
                why: `edit of ${pick}`,
                change: async (root, time) => {
                    await write(root, pick, `${await read(root, pick)}\nOne more line.\n`, time)
                }
            }
        case 2:
            return { why: `removal of ${pick}`, change: (root) => rm(join(root, pick)) }
        case 3:
            return {
                why: `rename of ${pick}`,
                change: async (root) => {
                    await mkdir(join(root, '40 Writing/Moved'), { recursive: true })
                    await rename(
                        join(root, pick),
                        join(root, '40 Writing/Moved', pick.slice(pick.lastIndexOf('/') + 1))
                    )
                }
            }
        case 4:
            return {
                why: `another letter case for ${pick}`,
                change: async (root) => {
                    const name = pick.slice(pick.lastIndexOf('/') + 1)
                    const other =
                        name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase()
                    const folder = pick.slice(0, pick.length - name.length)
                    // Through a name between the two: a system that ignores letter case.
                    await rename(join(root, pick), join(root, `${folder}.case-${name}`))
                    await rename(join(root, `${folder}.case-${name}`), join(root, folder, other))
                }
            }
        case 5: {
            const letter = random()
            return {
                why: `same size, new time for ${pick}`,
                change: async (root, time) => {
                    const text = await read(root, pick)
                    await write(
                        root,
                        pick,
                        sameSize(text, () => letter),
                        time
                    )
                }
            }
        }
        case 6: {
            const letter = random()
            return {
                why: `same size, time set back for ${pick}`,
                change: async (root, time) => {
                    const text = await read(root, pick)
                    await write(
                        root,
                        pick,
                        sameSize(text, () => letter),
                        BASE - time + BASE
                    )
                }
            }
        }
        case 7:
            return {
                why: `only updated of ${pick}`,
                change: async (root, time) => {
                    const text = await read(root, pick)
                    const changed = text.replace(
                        /^updated: .*$/mu,
                        `updated: 2031-05-0${String(index % 9)}T09:00`
                    )
                    await write(
                        root,
                        pick,
                        changed === text
                            ? text.replace(/^---\n/u, '---\nupdated: 2031-05-01T09:00\n')
                            : changed,
                        time
                    )
                }
            }
        default:
            return {
                why: 'the bytes of the garden plan, same size, new time',
                change: async (root, time) => {
                    const path = 'Attachments/garden-plan.png'
                    const bytes = await readFile(join(root, path))
                    const last = bytes.length - 1
                    bytes[last] = ((bytes[last] ?? 0) + 1) % 256
                    await writeFile(join(root, path), bytes)
                    await setTime(root, path, time)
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

/** Plans the new and changed notes of the check in both worlds, and publishes them. */
async function publishBoth(one: World, two: World, status: Status): Promise<void> {
    const include = [...status.queue.new, ...status.queue.changed]
    if (include.length === 0) {
        return
    }
    const ids = { one: '', none: '', two: '' }
    const planOf = (device: Device, key: keyof typeof ids) => async () => {
        const planned = await plan(device, { include })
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

describe('the stored state of a check (issue 151, R121)', () => {
    test.each([1, 2, 3])(
        'seed %d: status, plan and publish are the same with the stored state and without',
        async (seed) => {
            await using storesOne = await makeTestStores()
            await using storesTwo = await makeTestStores()
            const one = await worldOf(storesOne)
            const two = await worldOf(storesTwo)
            const random = randomOf(seed)
            let taken = 0
            let read = 0
            // The first check writes the stored state; the first publication
            // publishes every candidate.
            const first = await check(one.stored)
            expect(first.text).toBe((await check(two.none)).text)
            await publishBoth(one, two, first.status)
            for (let step = 1; step <= 10; step += 1) {
                const time = BASE + step * 10_000
                const { why, change } = await changeOf(random, one.vault, step)
                await change(one.vault, time)
                await change(two.vault, time)
                const withState = await check(one.stored)
                const withNone = await check(one.none)
                const other = await check(two.none)
                expect({ why, text: withState.text }).toEqual({ why, text: withNone.text })
                expect({ why, text: withState.text }).toEqual({ why, text: other.text })
                taken += withState.notes?.stored ?? 0
                read += withState.notes?.read ?? 0
                if (random() < 0.3) {
                    await publishBoth(one, two, withState.status)
                }
            }
            // The cases used the stored state, and read the files that changed.
            expect(taken).toBeGreaterThan(0)
            expect(read).toBeGreaterThan(0)
        },
        240_000
    )

    test('a change of updated alone reads one note and lists it as today; a change of the list of the fingerprint reads every note (R108)', async () => {
        await using stores = await makeTestStores()
        const world = await worldOf(stores)
        const note = '10 Garden/Frost dates explained.md'
        const first = await check(world.stored)
        const planned = await plan(world.stored, { include: [note] })
        await publish(world.stored, planned.id, RUN)
        // The publication wrote the state property: the times go back again.
        await setTimes(world.vault, BASE)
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
        expect(edited.status.queue.olderThanPublished).toEqual([note])
        expect(edited.status.queue.changed).toEqual([note])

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
})
