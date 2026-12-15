import { describe, expect, test } from 'bun:test'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeMemoryStores } from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { toggleRemoval, toggleRow } from '../publishing/center.ts'
import type { Device } from '../publishing/ports.ts'
import type { CenterHost, PublicationCenter } from './center.ts'
import {
    NOTE,
    SECOND,
    NEW_BED,
    setUp,
    fakeDeploy,
    deployEnd,
    live,
    git
} from './center-test-setup.ts'
import type { StatsSource } from './stats.ts'

// No check of the vault after a run (issue 232, item 4b, S4): the lists take
// the result of the run at once, and a quiet check runs when the deploy has
// ended (decision of the author of 2026-12-12). A click on Publish stops it
// and goes first. The status bar follows the step of the run.

/** What the device did: the checks that took the lock, and the files of the stored state saved, with the phase of the test. */
interface Seen {
    checks: number
    /** The reads of the manifest of the copy (issue 58: one per run of the stats). */
    manifestReads: number
    saves: { name: string; phase: string }[]
    phase: string
    /** Holds the fetch of the next check until the test lets it go. */
    hold: Promise<void> | undefined
    /** Tells the test that a check waits on the hold. */
    holding: (() => void) | undefined
}

function watching(seen: Seen): (device: Device) => Device {
    return (device) => ({
        ...device,
        local: {
            ...device.local,
            lock: async (holder) => {
                if (holder.command === 'check') {
                    seen.checks += 1
                }
                return await device.local.lock(holder)
            },
            ...(device.local.saveCheckState === undefined
                ? {}
                : {
                      saveCheckState: async (name, text) => {
                          seen.saves.push({ name, phase: seen.phase })
                          await device.local.saveCheckState?.(name, text)
                      }
                  })
        },
        store: {
            ...device.store,
            list: async (folder) => {
                if (folder === 'manifest') {
                    seen.manifestReads += 1
                }
                return await device.store.list(folder)
            },
            verify: async (fetch) => {
                const hold = seen.hold
                if (hold !== undefined) {
                    seen.hold = undefined
                    seen.holding?.()
                    await hold
                }
                return await device.store.verify(fetch)
            }
        }
    })
}

function freshSeen(): Seen {
    return {
        checks: 0,
        manifestReads: 0,
        saves: [],
        phase: 'before',
        hold: undefined,
        holding: undefined
    }
}

/** The steps that the state of the center showed, in order, with no repeat. */
function stepsOf(center: PublicationCenter): (string | undefined)[] {
    const steps: (string | undefined)[] = []
    center.subscribe(() => {
        const { step } = center.state
        if (steps.at(-1) !== step) {
            steps.push(step)
        }
    })
    return steps
}

/** Waits until the quiet check after the deploy ended, at most 15 s. */
async function quietCheckEnd(center: PublicationCenter, seen: Seen, checks: number): Promise<void> {
    const end = Date.now() + 15_000
    while ((seen.checks < checks || center.state.step !== undefined) && Date.now() < end) {
        await Bun.sleep(5)
    }
}

/** The lists of a check of now, for a comparison with the lists of the center. */
async function listsOfACheck(center: PublicationCenter): Promise<unknown> {
    await center.check()
    return center.state.queue
}

async function published(stores: TestStores, more: Partial<CenterHost> = {}) {
    const seen = freshSeen()
    const fake = fakeDeploy(live)
    fake.held = true
    const setup = await setUp(stores, true, fake.deploy, undefined, watching(seen), more)
    await setup.center.check()
    seen.checks = 0
    return { ...setup, seen, fake }
}

describe('the lists after a run come from its result, with no check (issue 232, S4)', () => {
    test('after a publication of a new note and an update, the lists are the lists of a check, and no check ran', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center, seen, fake } = await published(stores)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        // A changed note is ticked by default: only the new note gets a tick.
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.label()).toBe('Publish: 1 new, 1 update')
        seen.checks = 0
        const lines = center.state.log.length

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(seen.checks).toBe(0)
        expect(center.state.log.slice(lines).map((line) => line.text)).not.toContainEqual(
            expect.stringMatching(/^Check/u)
        )
        const after = center.state.queue
        expect(after?.unchanged).toEqual(expect.arrayContaining([NOTE, SECOND]) as string[])
        expect(after?.new).not.toContain(SECOND)
        expect(after?.changed).not.toContain(NOTE)
        expect(center.label()).toBe('Nothing to publish')
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        expect(await listsOfACheck(center)).toEqual(after)
    }, 60_000)

    test('after a removal at the click, the note is a candidate again, as a check says', async () => {
        await using stores = await makeMemoryStores()
        const { center, seen, fake } = await published(stores)
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await center.publish()
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        center.choose((queue, choices) => toggleRemoval(queue, choices, SECOND))
        seen.checks = 0

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(seen.checks).toBe(0)
        const after = center.state.queue
        expect(after?.new).toContain(SECOND)
        expect(after?.unchanged).not.toContain(SECOND)
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        expect(await listsOfACheck(center)).toEqual(after)
    }, 60_000)

    test('after a takedown, the lists are the lists of a check, and no check ran after it', async () => {
        await using stores = await makeMemoryStores()
        const { center, seen, fake } = await published(stores)
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await center.publish()
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        await center.check()
        seen.checks = 0

        await center.takedown([NOTE])

        expect(center.state.error).toBeUndefined()
        expect(seen.checks).toBe(0)
        const after = center.state.queue
        expect(after?.new).toContain(NOTE)
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        expect(await listsOfACheck(center)).toEqual(after)
    }, 60_000)
})

describe('the quiet check after the deploy (decision of the author of 2026-12-12)', () => {
    test('it runs when the deploy has ended, with no activity, no line and no message in the center, and finds an edit whose event was dropped', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center, seen, fake } = await published(stores)
        const activities = new Set<string>()
        center.subscribe(() => activities.add(center.state.activity))
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        // An edit whose event the sync dropped: the center never hears of it.
        await appendFile(join(vault, NOTE), 'An edit with no event.\n')
        expect(center.state.queue?.changed).not.toContain(NOTE)
        expect(seen.checks).toBe(0)
        const lines = center.state.log.length
        const outcome = center.state.outcome

        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)

        expect(seen.checks).toBe(1)
        expect(center.state.queue?.changed).toContain(NOTE)
        expect(center.state.error).toBeUndefined()
        expect(center.state.progress).toBeUndefined()
        expect(center.state.outcome).toBe(outcome)
        // The line of the deploy only: nothing of the check.
        expect(
            center.state.log
                .slice(lines)
                .map((line) => line.text)
                .filter((text) => /check/iu.test(text))
        ).toEqual([])
        expect([...activities]).not.toContain('checking')
    }, 60_000)

    test('a click on Publish during it stops it at once and goes first; the stopped check saves nothing', async () => {
        await using stores = await makeMemoryStores()
        const { center, seen, fake } = await published(stores)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        // The quiet check waits in its fetch.
        let letGo = (): void => undefined
        seen.hold = new Promise<void>((resolve) => {
            letGo = resolve
        })
        const holding = new Promise<void>((resolve) => {
            seen.holding = resolve
        })
        fake.release()
        await deployEnd(center)
        await holding
        expect(center.state.step).toBe('checking')
        seen.phase = 'quiet'
        center.subscribe(() => {
            if (center.state.step === 'preparing') {
                seen.phase = 'publication'
            }
        })
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))

        const lines = center.state.log.length
        const publishing = center.publish()
        letGo()
        await publishing

        expect(center.state.error).toBeUndefined()
        const report = center.state.report?.kind === 'publication' ? center.state.report : undefined
        expect(report?.report.published).toEqual([SECOND])
        // Nothing of the stored state or of the index from the stopped check.
        expect(seen.saves.filter((save) => save.phase === 'quiet')).toEqual([])
        expect(center.state.log.slice(lines).map((line) => line.text)).not.toContainEqual(
            expect.stringMatching(/^Check/u)
        )
        // The deploy of the click ends with a quiet check of its own.
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 2)
        expect(center.state.queue?.unchanged).toEqual(
            expect.arrayContaining([NOTE, SECOND]) as string[]
        )
    }, 60_000)

    // A note that changed on disk with no event of Obsidian is read again
    // first (issue 260), and the stop of the quiet check stops that too.
    test('it first reads again the notes whose change Obsidian missed, and a click on Publish stops it between two of them', async () => {
        await using stores = await makeMemoryStores()
        const reread: string[] = []
        let missed: string[] = []
        let hold: Promise<void> | undefined
        let holding = (): void => undefined
        const { center, seen, fake } = await published(stores, {
            missedChanges: {
                list: () => Promise.resolve(missed),
                reread: async (path) => {
                    reread.push(path)
                    const held = hold
                    hold = undefined
                    if (held !== undefined) {
                        holding()
                        await held
                    }
                }
            }
        })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        missed = ['Missed one.md', 'Missed two.md']
        let letGo = (): void => undefined
        hold = new Promise<void>((resolve) => {
            letGo = resolve
        })
        const waits = new Promise<void>((resolve) => {
            holding = resolve
        })
        const lines = center.state.log.length

        fake.release()
        await deployEnd(center)
        await waits
        expect(reread).toEqual(['Missed one.md'])
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        const publishing = center.publish()
        letGo()
        await publishing

        // The stop came between the two notes, before the check took the lock.
        expect(reread).toEqual(['Missed one.md'])
        expect(seen.checks).toBe(0)
        const report = center.state.report?.kind === 'publication' ? center.state.report : undefined
        expect(report?.report.published).toEqual([SECOND])
        // The quiet check after the deploy of the click reads them again, with nothing in the center.
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        expect(reread).toEqual(['Missed one.md', 'Missed one.md', 'Missed two.md'])
        expect(center.state.error).toBeUndefined()
        expect(center.state.notReady).toBeUndefined()
        expect(
            center.state.log
                .slice(lines)
                .map((line) => line.text)
                .filter((text) => /check|read again/iu.test(text))
        ).toEqual([])
    }, 60_000)

    test('a check that the author asks during it stops it and runs in its place', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center, seen, fake } = await published(stores)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        let letGo = (): void => undefined
        seen.hold = new Promise<void>((resolve) => {
            letGo = resolve
        })
        const holding = new Promise<void>((resolve) => {
            seen.holding = resolve
        })
        fake.release()
        await deployEnd(center)
        await holding
        await appendFile(join(vault, NEW_BED), 'Written after the quiet check began.\n')

        const checking = center.check()
        letGo()
        const result = await checking

        expect(result).toEqual({})
        expect(center.state.queue?.new).toContain(NEW_BED)
        expect(center.state.log.some((line) => line.text.startsWith('Check done'))).toBe(true)
    }, 60_000)
})

describe('the status bar follows the step of a run (issue 232, finding 2 of 2026-12-10)', () => {
    test('a publication shows preparing, saving, sending and the correction, then the quiet check, then nothing', async () => {
        await using stores = await makeMemoryStores()
        const { center, seen, fake } = await published(stores)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const steps = stepsOf(center)

        await center.publish()
        expect(center.state.step).toBeUndefined()
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)

        expect(steps).toEqual([
            'preparing',
            'writing',
            'pushing',
            'correcting',
            undefined,
            'checking',
            undefined
        ])
    }, 60_000)
})

/**
 * The vault statistics of the host (issue 58): a source with the published
 * note of the tests and one invented note, and the texts written. `hold`
 * holds the read of the notes until the test lets it go.
 */
function statsHost() {
    const written: string[] = []
    const run = {
        hold: undefined as Promise<void> | undefined,
        holding: undefined as (() => void) | undefined,
        /** The answer of the Starter Kit for its note types. */
        types: { success: true, data: [{ id: 'beds', name: 'Beds' }] } as unknown,
        /** The sources asked: one per run that read the manifest and the configuration. */
        sources: 0,
        /** The file `stats.json` of the plugin: the last text written, or another one of the test. */
        file: undefined as string | undefined,
        /** Holds the next write half way: the file holds the first bytes until the test lets it go. */
        writeHold: undefined as Promise<void> | undefined,
        /** Tells the test that a write waits on the hold. */
        writeHolding: undefined as (() => void) | undefined
    }
    const source = (): StatsSource => {
        run.sources += 1
        return sourceOf()
    }
    const sourceOf = (): StatsSource => ({
        now: () => new Date(2031, 3, 1, 12),
        entries: () =>
            [NOTE, 'Beds/Seed.md'].map((path) => ({
                path,
                folder: false,
                size: 5,
                ctime: new Date(2031, 2, 1).getTime(),
                mtime: new Date(2031, 2, 1).getTime()
            })),
        read: async () => {
            const hold = run.hold
            if (hold !== undefined) {
                run.hold = undefined
                run.holding?.()
                await hold
            }
            return 'A seed.'
        },
        metadata: () => ({ links: [], embeds: 0, tasks: 0 }),
        noteTypes: () => Promise.resolve(run.types),
        noteTypeStatus: () => Promise.resolve({ success: false }),
        recognize: () => Promise.resolve({ success: true, data: { id: 'beds' } }),
        git: (args) => Promise.resolve(args[0] === 'rev-list' ? '3\n' : '2031-04\n'),
        hiddenFolders: () => Promise.resolve([]),
        hiddenExists: () => Promise.resolve(false),
        templatesFolder: () => undefined
    })
    const host: NonNullable<CenterHost['stats']> = {
        source,
        write: async (text) => {
            const hold = run.writeHold
            if (hold !== undefined) {
                run.writeHold = undefined
                // A write that is not done: the file holds its first bytes.
                run.file = text.slice(0, 40)
                run.writeHolding?.()
                await hold
            }
            written.push(text)
            run.file = text
        },
        read: () => Promise.resolve(run.file)
    }
    return { host, written, run }
}

/** Waits until the stats were written `count` times, at most 15 s. */
async function statsWritten(written: readonly string[], count: number): Promise<void> {
    const end = Date.now() + 15_000
    while (written.length < count && Date.now() < end) {
        await Bun.sleep(5)
    }
}

/** The published notes in a text of the stats. */
function publishedNotesOf(text: string | undefined): unknown {
    const stats = JSON.parse(text ?? '{}') as { publication?: { published_notes_md?: unknown } }
    return stats.publication?.published_notes_md
}

/** The published notes and files of the manifest in a text of the stats. */
function totalPublishedOf(text: string | undefined): unknown {
    const stats = JSON.parse(text ?? '{}') as { publication?: { total_published?: unknown } }
    return stats.publication?.total_published
}

/** Holds the next read of a note of the stats: `holding` once it waits, `letGo()` to end the hold. */
function holdStats(stats: ReturnType<typeof statsHost>) {
    let letGo = (): void => undefined
    stats.run.hold = new Promise<void>((resolve) => {
        letGo = resolve
    })
    const holding = new Promise<void>((resolve) => {
        stats.run.holding = resolve
    })
    return {
        holding,
        letGo: () => {
            letGo()
        }
    }
}

describe('the vault statistics after a deploy and on the command (issue 58, slice A)', () => {
    test('they are written when the deploy has ended, from the manifest, with no line and no message in the center', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center, seen, fake } = await published(stores, { stats: stats.host })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const lines = center.state.log.length
        expect(stats.written).toEqual([])

        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 1)
        await statsWritten(stats.written, 1)

        expect(stats.written).toHaveLength(1)
        expect(publishedNotesOf(stats.written[0])).toBe(1)
        // The manifest after the publication: the one published note.
        expect(totalPublishedOf(stats.written[0])).toBe(1)
        expect(center.state.error).toBeUndefined()
        expect(
            center.state.log
                .slice(lines)
                .map((line) => line.text)
                .filter((text) => /stat/iu.test(text))
        ).toEqual([])
    }, 60_000)

    test('a click on Publish stops them at once and goes first; the stopped run writes nothing, and they run again after the next deploy', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center, seen, fake } = await published(stores, { stats: stats.host })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        let letGo = (): void => undefined
        stats.run.hold = new Promise<void>((resolve) => {
            letGo = resolve
        })
        const holding = new Promise<void>((resolve) => {
            stats.run.holding = resolve
        })
        fake.release()
        await deployEnd(center)
        await holding
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))

        // The click does not wait for the read that holds the stats.
        await center.publish()
        letGo()
        await quietCheckEnd(center, seen, 1)

        expect(center.state.error).toBeUndefined()
        expect(stats.written).toEqual([])
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 2)
        await statsWritten(stats.written, 1)
        expect(stats.written).toHaveLength(1)
        expect(publishedNotesOf(stats.written[0])).toBe(1)
        // The manifest after the second publication: both notes (the source knows the first one only).
        expect(totalPublishedOf(stats.written[0])).toBe(2)
    }, 60_000)

    test('the command writes them now; without the note types of the Starter Kit it writes nothing, the console gets the technical text and the center says nothing', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            stats: stats.host
        })

        expect(await center.updateStats()).toBe('written')
        expect(stats.written).toHaveLength(1)
        expect(publishedNotesOf(stats.written[0])).toBe(0)

        stats.run.types = { success: false }
        const warnings: string[] = []
        const warn = console.warn
        console.warn = (...args: unknown[]) => {
            warnings.push(args.map(String).join(' '))
        }
        try {
            expect(await center.updateStats()).toBe('failed')
        } finally {
            console.warn = warn
        }
        expect(stats.written).toHaveLength(1)
        expect(warnings).toEqual([expect.stringMatching(/no note types/u) as unknown as string])
        expect(center.state.error).toBeUndefined()
    }, 60_000)

    test('a deploy again, which runs no activity, stops them with no write, and they run after its end', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center, seen, fake } = await published(stores, { stats: stats.host })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const hold = holdStats(stats)
        fake.release()
        await deployEnd(center)
        await hold.holding

        const deploying = center.deploy()
        hold.letGo()
        await Bun.sleep(50)

        expect(stats.written).toEqual([])
        fake.release()
        await deploying
        await quietCheckEnd(center, seen, 2)
        await statsWritten(stats.written, 1)
        expect(stats.written).toHaveLength(1)
    }, 60_000)

    test('the command during a background run stops it and writes once, with no loop', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center, seen, fake } = await published(stores, { stats: stats.host })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const hold = holdStats(stats)
        fake.release()
        await deployEnd(center)
        await hold.holding
        seen.manifestReads = 0

        const command = center.updateStats()
        hold.letGo()

        expect(await command).toBe('written')
        expect(stats.written).toHaveLength(1)
        expect(seen.manifestReads).toBe(1)
        // The run of the command stands for the owed one: no second run follows.
        await Bun.sleep(100)
        expect(stats.written).toHaveLength(1)
        expect(seen.manifestReads).toBe(1)
    }, 60_000)

    test('a click on Publish while the command waits for a stopped run ends the command, with no read and no write', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center, seen, fake } = await published(stores, { stats: stats.host })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const hold = holdStats(stats)
        fake.release()
        await deployEnd(center)
        await hold.holding
        const sources = stats.run.sources

        const command = center.updateStats()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        const publishing = center.publish()
        hold.letGo()
        await publishing

        expect(await command).toBe('stopped')
        expect(stats.run.sources).toBe(sources)
        expect(stats.written).toEqual([])
        expect(center.state.error).toBeUndefined()
        fake.release()
        await deployEnd(center)
        await quietCheckEnd(center, seen, 2)
        await statsWritten(stats.written, 1)
        expect(stats.written).toHaveLength(1)
    }, 60_000)

    test('a click on Publish and the unload stop the run of the command, with no write', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center, fake } = await published(stores, { stats: stats.host })
        const first = holdStats(stats)
        const command = center.updateStats()
        await first.holding

        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        first.letGo()

        expect(await command).toBe('stopped')
        expect(stats.written).toEqual([])

        // The unload during a run of the command: the deploy ends, the owed
        // background run holds, the command stops it and runs, and holds.
        const background = holdStats(stats)
        fake.release()
        await deployEnd(center)
        await background.holding
        const again = center.updateStats()
        const second = holdStats(stats)
        background.letGo()
        await second.holding
        center.stopRetries()
        second.letGo()

        expect(await again).toBe('stopped')
        await Bun.sleep(100)
        expect(stats.written).toEqual([])
    }, 60_000)
})

// The next publication seals `stats.json` into the content store (issue 58,
// slice B, R166): the file of the plugin, checked against the schema of the
// stats. A file that is missing or breaks the schema is not sealed; the
// center says nothing, and the console gets one line.
describe('the vault statistics in the next publication (issue 58, slice B)', () => {
    /** Runs a publication of NOTE with the stats file of the test, and gives the console lines. */
    async function publishWith(stores: TestStores, file: string | undefined) {
        const stats = statsHost()
        const setup = await setUp(stores, true, undefined, undefined, undefined, {
            stats: stats.host
        })
        expect(await setup.center.updateStats()).toBe('written')
        const sealed = stats.run.file
        stats.run.file = file === undefined ? undefined : file.replace('FILE', sealed ?? '')
        await setup.center.check()
        setup.center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const lines = setup.center.state.log.length
        const warnings: string[] = []
        const { warn } = console
        // The lines of the stats only: the timing table of the write is a line too.
        console.warn = (...args: unknown[]) => {
            const text = args.map(String).join(' ')
            if (/stats/u.test(text)) {
                warnings.push(text)
            }
        }
        try {
            await setup.center.publish()
        } finally {
            console.warn = warn
        }
        expect(setup.center.state.error).toBeUndefined()
        expect(
            setup.center.state.log
                .slice(lines)
                .map((line) => line.text)
                .filter((text) => /stat/iu.test(text))
        ).toEqual([])
        return { sealed, warnings, setup }
    }

    test('a click on Publish seals the stats file of the plugin into its commit', async () => {
        await using stores = await makeMemoryStores()

        const { sealed, warnings, setup } = await publishWith(stores, 'FILE')

        expect(await git('--git-dir', stores.contentStore, 'show', 'main:stats.json')).toBe(
            (sealed ?? '').trim()
        )
        expect(warnings).toEqual([])
        expect(await git('-C', setup.copy, 'status', '--porcelain')).toBe('')
    }, 60_000)

    test('a stats file that breaks the schema is not sealed: one console line, and the publication goes on', async () => {
        await using stores = await makeMemoryStores()

        const { warnings } = await publishWith(stores, '{\n  "generated_at": 1\n}\n')

        expect(await git('--git-dir', stores.contentStore, 'show', 'main:notes/' + NOTE)).not.toBe(
            ''
        )
        expect(
            await git('--git-dir', stores.contentStore, 'show', 'main:stats.json').catch(
                () => 'none'
            )
        ).toBe('none')
        expect(warnings).toEqual([expect.stringMatching(/stats/u) as unknown as string])
    }, 60_000)

    test('with no stats file the publication goes on with no stats and one console line', async () => {
        await using stores = await makeMemoryStores()

        const { warnings } = await publishWith(stores, undefined)

        expect(await git('--git-dir', stores.contentStore, 'show', 'main:notes/' + NOTE)).not.toBe(
            ''
        )
        expect(
            await git('--git-dir', stores.contentStore, 'show', 'main:stats.json').catch(
                () => 'none'
            )
        ).toBe('none')
        expect(warnings).toEqual([expect.stringMatching(/stats/u) as unknown as string])
    }, 60_000)
})

describe('the stats file that a publication reads (review of issue 58, slice B)', () => {
    /** The console lines of the stats during `work`. */
    async function statsLines(work: () => Promise<unknown>): Promise<string[]> {
        const lines: string[] = []
        const { warn } = console
        console.warn = (...args: unknown[]) => {
            const text = args.map(String).join(' ')
            if (/stats/u.test(text)) {
                lines.push(text)
            }
        }
        try {
            await work()
        } finally {
            console.warn = warn
        }
        return lines
    }

    async function sealedStats(stores: TestStores): Promise<string> {
        return await git('--git-dir', stores.contentStore, 'show', 'main:stats.json').catch(
            () => 'none'
        )
    }

    test('a file over 1 MB is not read as JSON, not sealed, and the console says its size', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            stats: stats.host
        })
        stats.run.file = `{"generated_at": "${'9'.repeat(1024 * 1024)}"}`
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const parse = JSON.parse
        let parsed = 0
        JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
            if (typeof args[0] === 'string' && args[0].length > 1024 * 1024) {
                parsed += 1
            }
            return parse(...args) as unknown
        }) as typeof JSON.parse

        let lines: string[]
        try {
            lines = await statsLines(() => center.publish())
        } finally {
            JSON.parse = parse
        }

        expect(parsed).toBe(0)
        expect(await sealedStats(stores)).toBe('none')
        expect(lines).toEqual([expect.stringMatching(/over 1 MB/u) as unknown as string])
        expect(center.state.error).toBeUndefined()
    }, 60_000)

    test('the console line of a broken file names the first 5 problems and their count', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            stats: stats.host
        })
        const keys = Array.from({ length: 12 }, (_, index) => `"extra${String(index)}": 1`)
        stats.run.file = `{${keys.join(', ')}}`
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const lines = await statsLines(() => center.publish())

        expect(await sealedStats(stores)).toBe('none')
        expect(lines).toHaveLength(1)
        const line = lines[0] ?? ''
        // The schema finds the 3 missing fields and the 12 unknown ones.
        expect(line).toContain('15 problems')
        expect(line).toContain('generated_at is missing')
        expect(line).not.toContain('extra2 ')
        expect(line.match(/; /gu)?.length).toBe(4)
    }, 60_000)

    test('a click during a write of the stats reads the file after the write, never half of it', async () => {
        await using stores = await makeMemoryStores()
        const stats = statsHost()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            stats: stats.host
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        let letGo = (): void => undefined
        stats.run.writeHold = new Promise<void>((resolve) => {
            letGo = resolve
        })
        const holding = new Promise<void>((resolve) => {
            stats.run.writeHolding = resolve
        })
        const command = center.updateStats()
        await holding

        const publishing = center.publish()
        await Bun.sleep(100)
        letGo()
        await publishing
        await command

        expect(stats.written).toHaveLength(1)
        expect(await sealedStats(stores)).toBe((stats.written[0] ?? '').trim())
        expect(center.state.error).toBeUndefined()
    }, 60_000)
})
