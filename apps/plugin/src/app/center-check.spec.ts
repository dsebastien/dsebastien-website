import { describe, expect, spyOn, test } from 'bun:test'
import { mkdir, rename, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    FIXTURE_NOTE_TYPES,
    rejectionOf,
    makeMemoryStores,
    testDevice
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { NO_CHOICES, pairByHand, toggleRow } from '../publishing/center.ts'
import { fileNoteTypes } from '../publishing/node/device.ts'
import { onlyProgressChanged, NOT_READY_RETRY, rereadMissed } from './center.ts'
import type { CenterHost, CheckProgress, PublicationCenter } from './center.ts'
import {
    LONG_WAIT_MINUTES,
    notReadyMoveText,
    notReadyText,
    PUBLICATION_WAIT_SECONDS,
    PUBLICATION_WAITS
} from './messages.ts'
import { STARTER_KIT_ID, starterKitNoteTypes } from './starter-kit.ts'
import type { RetryClock } from './starter-kit.ts'
import type { Vault } from '../publishing/ports.ts'
import { CheckStop, CheckStopped } from './stoppable.ts'
import {
    PLAN,
    NOTE,
    RAIN,
    SECOND,
    planOfAgent,
    setUp,
    countsOf,
    storeText
} from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): a check: its steps, its pace, its
// lists, the lock, the settings of the device, and the wait while Obsidian indexes the notes. It
// runs the operations of the logic on a device with the content store in memory
// (`makeMemoryStores()`, issue 247): a copy of the fixture vault, a copy of the content store and
// an attachment storage made for the test. The set-up is in `center-test-setup.ts`.

describe('the publication center', () => {
    test('a check fills the four lists and says when it ran', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)

        await center.check()

        const { state } = center
        expect(state.activity).toBe('idle')
        expect(state.error).toBeUndefined()
        expect(state.queue?.new).toContain(NOTE)
        expect(state.queue?.counts.unchanged).toBe(0)
        expect(state.checkedAt?.toISOString()).toBe('2031-04-01T08:01:00.000Z')
        expect(state.log.map((line) => line.text)).toEqual([
            'Check started',
            `Check done: ${String(state.queue?.counts.new)} new, 0 changed, 0 to remove, 0 unchanged`
        ])
    }, 60_000)

    test('a check keeps the Obsidian paths of the notes: the changed ones and the twins (issue 114)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        const alone = '10 Garden/Rain\u00a0barrels.md'
        const twin = '10 Garden/Seed\u00a0trays.md'
        for (const path of [alone, twin, '10 Garden/Seed trays.md']) {
            await writeFile(join(vault, path), '# A note\n')
        }

        await center.check()

        const names = center.state.obsidianNames
        expect(names?.changed.get('10 Garden/Rain barrels.md')).toBe(alone)
        expect(names?.changed.has('10 Garden/Seed trays.md')).toBe(false)
        expect(names?.twins.get(twin)).toBe('10 Garden/Seed trays.md')
        expect(names?.twins.get('10 Garden/Seed trays.md')).toBe(twin)
        expect(names?.twinPaths.has('10 Garden/Seed trays.md')).toBe(true)
    }, 60_000)

    // The view opens again, the command runs, or the button is clicked while a
    // check runs: each one waits for that check and gets its result (issue 149).
    test('a check asked while a check runs joins it and gets its result', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores, false)

        const first = center.check()
        const second = center.check()
        expect(center.state.activity).toBe('checking')
        const results = await Promise.all([first, second])

        expect(results[1]).toEqual(results[0])
        expect(results[0].failure).toContain('in the settings')
        const texts = center.state.log.map((line) => line.text)
        expect(texts.filter((text) => text.startsWith('Check failed'))).toHaveLength(1)
        expect(texts.some((text) => text.includes('refused'))).toBe(false)
    }, 60_000)

    test('a check asked while a check runs adds no check of its own', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)

        await Promise.all([center.check(), center.check(), center.check()])

        const texts = center.state.log.map((line) => line.text)
        expect(texts.filter((text) => text === 'Check started')).toHaveLength(1)
        expect(center.state.queue?.new).toContain(NOTE)
    }, 60_000)

    // A check of 20,000 notes takes minutes: the view shows where it is,
    // also when it opens again during the check (issue 149).
    test('a check shows its steps, the count of the notes read and when it started', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        const seen: CheckProgress[] = []
        center.subscribe(() => {
            const { progress } = center.state
            if (progress !== undefined && seen.at(-1) !== progress) {
                seen.push(progress)
            }
        })

        await center.check()

        const steps = seen.map((one) => one.step).filter((step, at, all) => all[at - 1] !== step)
        expect(steps).toEqual([
            'testing the prerequisites',
            'fetching the content store',
            'reading the copy',
            'listing the vault',
            'reading the notes',
            'asking the note types',
            'comparing with the published notes',
            'reading the history of the copy'
        ])
        const reading = seen.filter((one) => one.step === 'reading the notes')
        expect(reading[0]?.done).toBe(0)
        expect(reading[0]?.total).toBeGreaterThan(0)
        // One start for the whole check, from the clock of the host.
        expect(new Set(seen.map((one) => one.startedAt.getTime())).size).toBe(1)
        expect(center.state.progress).toBeUndefined()
    }, 60_000)

    // A check of the copy costs about 20 s in Obsidian on 20,000 notes: a
    // check makes one, with its fetch, before it reads a file of the copy
    // (issue 151).
    test('a check checks the copy once, with its fetch, before it reads the copy', async () => {
        await using stores = await makeMemoryStores()
        const calls: string[] = []
        const { center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                verify: (fetch) => {
                    calls.push(`verify ${fetch}`)
                    return device.store.verify(fetch)
                },
                read: (path) => {
                    calls.push('read')
                    return device.store.read(path)
                }
            }
        }))

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(calls.filter((call) => call.startsWith('verify'))).toEqual(['verify try'])
        expect(calls[0]).toBe('verify try')
        expect(center.state.settings?.denyList).toEqual(['80 Templates', '90 Locked Shed'])
    }, 60_000)

    test('a check gives the view at most 4 counts per second', async () => {
        await using still = await makeMemoryStores()
        await using moving = await makeMemoryStores()

        // A clock that stands still: only the change of step reaches the view.
        expect(await countsOf(still, () => 0)).toEqual([0])
        // A clock that moves 250 ms between two counts: each one reaches it.
        let tick = 0
        const counts = await countsOf(moving, () => (tick += 250))
        expect(counts).toEqual([...Array(counts.length).keys()])
        expect(counts.length).toBeGreaterThan(2)
    }, 60_000)

    test('a change of the progress alone is told apart from any other change', () => {
        const startedAt = new Date(Date.UTC(2031, 3, 1, 8, 0))
        const before = {
            activity: 'checking' as const,
            log: [],
            history: [],
            choices: NO_CHOICES,
            progress: { step: 'reading the notes' as const, done: 1, total: 9, startedAt }
        }
        const counted = { ...before, progress: { ...before.progress, done: 2 } }

        expect(onlyProgressChanged(before, counted)).toBe(true)
        expect(onlyProgressChanged(undefined, counted)).toBe(false)
        expect(onlyProgressChanged(before, before)).toBe(false)
        expect(onlyProgressChanged(before, { ...counted, log: [] })).toBe(false)
        const { progress: _ended, ...idle } = { ...before, activity: 'idle' as const }
        expect(onlyProgressChanged(before, idle)).toBe(false)
    })

    test('a check without the Starter Kit stops before it reads the vault, with its message', async () => {
        await using stores = await makeMemoryStores()
        const touched: string[] = []
        const counting = (vault: Vault): Vault => ({
            ...vault,
            async list(folder) {
                touched.push(folder)
                return await vault.list(folder)
            },
            async read(path) {
                touched.push(path)
                return await vault.read(path)
            },
            forRun: () => counting(vault.forRun())
        })
        const { center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            vault: counting(device.vault),
            noteTypes: starterKitNoteTypes({ plugins: { plugins: {} } })
        }))

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        let result: Awaited<ReturnType<typeof center.check>>
        let warnings: string[]
        try {
            result = await center.check()
            warnings = warned.mock.calls.map((call) => String(call[0]))
        } finally {
            warned.mockRestore()
        }

        // A plain message in the view (issue 219), the technical text in the console only.
        const message =
            'The Obsidian Starter Kit plugin is not enabled in this vault: without it, there are no note types. Enable the plugin, then click Refresh.'
        expect(result).toEqual({ failure: message })
        expect(center.state.error).toBe(message)
        expect(touched).toEqual([])
        expect(center.state.log.map((line) => line.text)).toEqual([
            'Check started',
            `Check failed: ${message}`
        ])
        expect(warnings).toEqual([
            'Vault Publish: the Obsidian Starter Kit cannot give the note types: the Obsidian Starter Kit plugin is not enabled in this vault. Nothing can be planned or published without it'
        ])
    }, 60_000)

    // Obsidian can still index a note that a check asks about (issue 219).
    // The center solves it by itself, in the background (rule of issue 224).
    describe('while Obsidian indexes the notes', () => {
        const BUSY = {
            success: false,
            error: 'Obsidian has not indexed the note yet: "A.md" (no metadata after 10 s). Try again once Obsidian has indexed the vault'
        }
        // The line names the note of the busy answer (issue 260).
        const NOT_READY =
            'The note types are not ready yet: Obsidian has not indexed the note "A.md". The lists refresh by themselves when it is ready.'
        const LONG_WAIT = (LONG_WAIT_MINUTES + 1) * 60 * 1000

        /** The Starter Kit of Obsidian: busy while `busy` is set, else it answers from the fixture. */
        interface Kit {
            busy: boolean
            asked: number
            /** The notes that the index of Obsidian has not indexed (issue 264); no index is shown while it is undefined. */
            unindexed?: Set<string>
            /** The busy answers that named a note (issue 264). */
            named?: number
            /** With a set, only a question that names one of these notes is busy, and the answer names it (issue 264). */
            only?: Set<string>
        }

        /** A scheduler that the test runs: `fire` runs the retry that waits. */
        interface Later {
            readonly asked: number[]
            pending: (() => void) | undefined
            cancelled: number
            open: boolean
            fire(): void
            /** Resolves when the center waits: at once when it waits already. */
            waits(): Promise<void>
        }

        interface Busy {
            readonly center: PublicationCenter
            readonly kit: Kit
            readonly vault: string
            readonly copy: string
            readonly later: Later
            /** The waits of the retries of one question (`RetryClock`). */
            readonly waits: number[]
            /** The milliseconds of the clock of the center (`ticks`). */
            readonly time: { ms: number }
        }

        async function setUpBusy(
            stores: TestStores,
            busy: boolean,
            options: {
                readyAfterWait?: boolean
                pull?: CenterHost['pull']
                /** The notes whose change Obsidian missed on disk, and their re-read (issue 260). */
                missed?: (kit: Kit) => NonNullable<CenterHost['missedChanges']>
            } = {}
        ): Promise<Busy> {
            const kit: Kit = { busy, asked: 0 }
            const waits: number[] = []
            const clock: RetryClock = {
                now: () => waits.reduce((sum, ms) => sum + ms, 0),
                wait: (ms) => {
                    waits.push(ms)
                    if (options.readyAfterWait === true) {
                        kit.busy = false
                    }
                    return Promise.resolve()
                }
            }
            const answers = fileNoteTypes(FIXTURE_NOTE_TYPES)
            const api = {
                async recognizeNoteTypes(paths: string[]) {
                    kit.asked += 1
                    const hit =
                        kit.only === undefined ? undefined : paths.find((p) => kit.only?.has(p))
                    if (kit.busy && kit.only !== undefined && hit !== undefined) {
                        kit.named = (kit.named ?? 0) + 1
                        return {
                            success: false,
                            error: `Obsidian has not indexed the note yet: "${hit}" (no metadata after 10 s). Try again once Obsidian has indexed the vault`
                        }
                    }
                    return kit.busy && kit.only === undefined
                        ? BUSY
                        : { success: true, data: await answers.recognize(paths) }
                }
            }
            const port = starterKitNoteTypes(
                {
                    plugins: { plugins: { [STARTER_KIT_ID]: { api } } },
                    // The index of Obsidian: a file with no entry is not indexed yet.
                    vault: { getFileByPath: (path) => ({ path }) },
                    metadataCache: {
                        getFileCache: (file) =>
                            kit.unindexed?.has((file as { path: string }).path) === true ? null : {}
                    }
                },
                undefined,
                clock
            )
            const arrivals: (() => void)[] = []
            const later: Later = {
                asked: [],
                pending: undefined,
                cancelled: 0,
                open: true,
                fire() {
                    const run = later.pending
                    later.pending = undefined
                    run?.()
                },
                waits() {
                    return later.pending === undefined
                        ? new Promise<void>((resolve) => {
                              arrivals.push(resolve)
                          })
                        : Promise.resolve()
                }
            }
            const time = { ms: 0 }
            const { center, vault, copy } = await setUp(
                stores,
                true,
                undefined,
                undefined,
                (device) => ({ ...device, noteTypes: port }),
                {
                    later: (ms, run) => {
                        later.asked.push(ms)
                        later.pending = run
                        for (const arrive of arrivals.splice(0)) arrive()
                        return () => {
                            if (later.pending === run) {
                                later.pending = undefined
                            }
                            later.cancelled += 1
                        }
                    },
                    viewOpen: () => later.open,
                    ticks: () => time.ms,
                    ...(options.pull === undefined ? {} : { pull: options.pull }),
                    ...(options.missed === undefined ? {} : { missedChanges: options.missed(kit) })
                }
            )
            return { center, kit, later, vault, copy, waits, time }
        }

        /** Makes the Starter Kit busy once the run log gets a line that starts with `start`. */
        function busyFrom(center: PublicationCenter, kit: Kit, start: string): void {
            const off = center.subscribe(() => {
                if (center.state.log.at(-1)?.text.startsWith(start) === true) {
                    kit.busy = true
                    off()
                }
            })
        }

        /** Runs `work` with the console warnings caught: it gives them. */
        async function quietly(work: () => Promise<unknown>): Promise<string[]> {
            const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
            try {
                await work()
                return warned.mock.calls.map((call) => String(call[0]))
            } finally {
                warned.mockRestore()
            }
        }

        /** Waits until the center is idle: a refresh of the lists after a run can still run. */
        async function idle(center: PublicationCenter): Promise<void> {
            while (center.state.activity !== 'idle') {
                await new Promise((resolve) => setTimeout(resolve, 10))
            }
        }

        /** Runs the background retry that waits, and waits for the check that it starts. */
        async function retry({ center, later }: Busy): Promise<void> {
            await idle(center)
            await quietly(async () => {
                later.fire()
                await idle(center)
            })
        }

        test('a busy answer then a good one: the check ends with no message', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, true, { readyAfterWait: true })

            const warnings = await quietly(() => busy.center.check())

            expect(busy.center.state.error).toBeUndefined()
            expect(busy.center.state.notReady).toBeUndefined()
            expect(busy.center.state.queue).toBeDefined()
            expect(busy.waits).toEqual([1000])
            expect(busy.later.asked).toEqual([])
            expect(warnings).toEqual([])
        }, 60_000)

        test('busy answers until the bound: the plain line with no call to action, no failure in the log, and a retry', async () => {
            await using stores = await makeMemoryStores()
            const { center, later, waits } = await setUpBusy(stores, true)

            const warnings = await quietly(() => center.check())

            expect(waits).toEqual([1000, 2000, 4000, 8000, 16000])
            expect(center.state.notReady).toBe(NOT_READY)
            expect(center.state.error).toBeUndefined()
            // A busy answer is no failure (issue 219).
            expect(center.state.log.map((line) => line.text)).toEqual([
                'Check started',
                `Check postponed: ${NOT_READY}`
            ])
            expect(later.asked).toEqual([NOT_READY_RETRY])
            expect(warnings).toHaveLength(1)
            expect(warnings[0]).toContain('Obsidian has not indexed the note yet')
        }, 60_000)

        // A note that changed on disk with no event of Obsidian keeps an older
        // size and time in Obsidian, so the Starter Kit answers busy for it
        // until Obsidian reads it again (issue 260).
        test('a note whose change Obsidian missed is read again before the question: the check ends with no postponement and nothing in the center', async () => {
            await using stores = await makeMemoryStores()
            const reread: string[] = []
            const { center, kit, waits, later } = await setUpBusy(stores, true, {
                missed: (kit) => ({
                    list: () => Promise.resolve(kit.busy ? ['A.md'] : []),
                    reread: (path) => {
                        reread.push(path)
                        kit.busy = false
                        return Promise.resolve()
                    }
                })
            })
            const warnings = await quietly(() => center.check())

            expect(reread).toEqual(['A.md'])
            expect(kit.asked).toBeGreaterThan(0)
            expect(waits).toEqual([])
            expect(center.state.notReady).toBeUndefined()
            expect(center.state.error).toBeUndefined()
            expect(center.state.queue).toBeDefined()
            expect(later.asked).toEqual([])
            const log = center.state.log.map((line) => line.text)
            expect(log).toHaveLength(2)
            expect(log[0]).toBe('Check started')
            expect(log[1]).toStartWith('Check done:')
            // The console only: the count.
            expect(warnings).toEqual([
                'Vault Publish: Obsidian read again 1 note that changed on disk with no event of its own'
            ])
        }, 60_000)

        test('a re-read that fails leaves the check as before: postponed, with the note named', async () => {
            await using stores = await makeMemoryStores()
            const { center, later } = await setUpBusy(stores, true, {
                missed: () => ({
                    list: () => Promise.resolve(['A.md']),
                    reread: () => Promise.reject(new Error('the call is missing'))
                })
            })

            const warnings = await quietly(() => center.check())

            expect(center.state.notReady).toBe(NOT_READY)
            expect(center.state.error).toBeUndefined()
            expect(center.state.log.map((line) => line.text)).toEqual([
                'Check started',
                `Check postponed: ${NOT_READY}`
            ])
            expect(later.asked).toEqual([NOT_READY_RETRY])
            expect(warnings[0]).toBe(
                'Vault Publish: Obsidian could not read again 1 note that changed on disk with no event of its own: the call is missing'
            )
        }, 60_000)

        test('a stop of the quiet check asked before the re-reads skips the list', async () => {
            const stop = new AbortController()
            stop.abort()
            let listed = 0
            const reread: string[] = []

            const error = await rereadMissed(
                {
                    list: () => {
                        listed += 1
                        return Promise.resolve(['A.md'])
                    },
                    reread: (path) => {
                        reread.push(path)
                        return Promise.resolve()
                    }
                },
                new CheckStop(stop.signal)
            ).catch((caught: unknown) => caught)

            expect(error).toBeInstanceOf(CheckStopped)
            expect(listed).toBe(0)
            expect(reread).toEqual([])
        })

        test('a list of the missed notes that fails leaves the check as before', async () => {
            await using stores = await makeMemoryStores()
            const { center } = await setUpBusy(stores, false, {
                missed: () => ({
                    list: () => Promise.reject(new Error('the disk cannot be read')),
                    reread: () => Promise.resolve()
                })
            })

            const warnings = await quietly(() => center.check())

            expect(center.state.error).toBeUndefined()
            expect(center.state.log.at(-1)?.text).toStartWith('Check done:')
            expect(warnings).toEqual([
                'Vault Publish: the notes that changed on disk with no event of Obsidian could not be listed: the disk cannot be read'
            ])
        }, 60_000)

        test('the background retry removes the line as soon as the answer comes', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, true)
            const { center, kit, later } = busy
            await quietly(() => center.check())
            const lines = center.state.log.length

            // Still busy: the line stays, the log says nothing more, and it tries again.
            await retry(busy)
            expect(center.state.notReady).toBe(NOT_READY)
            expect(center.state.log).toHaveLength(lines)
            expect(later.asked).toEqual([NOT_READY_RETRY, NOT_READY_RETRY])

            kit.busy = false
            await retry(busy)

            expect(center.state.notReady).toBeUndefined()
            expect(center.state.error).toBeUndefined()
            expect(center.state.log.at(-1)?.text).toStartWith('Check done:')
            expect(later.pending).toBeUndefined()
            expect(later.asked).toHaveLength(2)
        }, 60_000)

        test('a check that succeeds cancels the retry that waits', async () => {
            await using stores = await makeMemoryStores()
            const { center, kit, later } = await setUpBusy(stores, true)
            await quietly(() => center.check())
            expect(later.pending).toBeDefined()

            kit.busy = false
            await center.check()

            expect(later.pending).toBeUndefined()
            expect(later.cancelled).toBe(1)
            expect(center.state.notReady).toBeUndefined()
        }, 60_000)

        test('the unload of the plugin cancels the retry that waits, and nothing is scheduled after it', async () => {
            await using stores = await makeMemoryStores()
            const { center, later } = await setUpBusy(stores, true)
            await quietly(() => center.check())

            center.stopRetries()
            expect(later.pending).toBeUndefined()

            // A check that runs during the unload schedules nothing either.
            await quietly(() => center.check())
            expect(later.asked).toEqual([NOT_READY_RETRY])
            expect(later.pending).toBeUndefined()
        }, 60_000)

        test('a check that runs while the plugin unloads schedules nothing', async () => {
            await using stores = await makeMemoryStores()
            const { center, later } = await setUpBusy(stores, true)

            await quietly(async () => {
                const running = center.check()
                center.stopRetries()
                await running
            })

            expect(later.asked).toEqual([])
        }, 60_000)

        test('a retry while another activity runs waits for its end', async () => {
            await using stores = await makeMemoryStores()
            const { center, kit, later } = await setUpBusy(stores, true)
            await quietly(() => center.check())
            kit.busy = false

            const running = center.check()
            later.fire()

            expect(center.state.activity).toBe('checking')
            expect(later.asked).toEqual([NOT_READY_RETRY, NOT_READY_RETRY])
            await running
            expect(later.pending).toBeUndefined()
        }, 60_000)

        test('no background retry while the publication center is closed', async () => {
            await using stores = await makeMemoryStores()
            const { center, kit, later } = await setUpBusy(stores, true)
            await quietly(() => center.check())
            const asked = kit.asked
            later.open = false

            later.fire()

            // The opening of the view checks again: the retry asks nothing.
            expect(center.state.activity).toBe('idle')
            expect(kit.asked).toBe(asked)
            expect(later.asked).toEqual([NOT_READY_RETRY])
        }, 60_000)

        test('a background retry keeps the error of an earlier run', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false, {
                pull: () => Promise.reject(new Error('the network is down'))
            })
            const { center, kit } = busy
            await center.check()
            kit.busy = true

            await quietly(() => center.pull())
            expect(center.state.error).toContain('the network is down')
            expect(center.state.notReady).toBe(NOT_READY)

            kit.busy = false
            await retry(busy)

            expect(center.state.notReady).toBeUndefined()
            expect(center.state.error).toContain('the network is down')
        }, 60_000)

        test('after a long wait, the line names the note, and the retries go on', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, true)
            const { center, later, time } = busy
            await quietly(() => center.check())

            time.ms += LONG_WAIT
            await retry(busy)

            expect(center.state.notReady).toContain('the note "A.md"')
            expect(center.state.notReady).toContain('Open the note in Obsidian')
            expect(later.pending).toBeDefined()
        }, 60_000)

        test('a publication that succeeded runs no check after it: no line of the note types (issue 232, S4)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit } = busy
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            busyFrom(center, kit, 'Publication done')

            await quietly(() => center.publish())

            expect(center.state.report?.kind).toBe('publication')
            expect(center.state.error).toBeUndefined()
            expect(center.state.failure).toBeUndefined()
            expect(center.state.notReady).toBeUndefined()
            expect(center.state.queue?.unchanged).toContain(NOTE)
        }, 60_000)

        test('the check after a change of the settings says that the change is done, until a new run', async () => {
            await using stores = await makeMemoryStores()
            const { center, kit } = await setUpBusy(stores, false)
            await center.check()
            const review = await center.reviewSetting({ action: 'noindex', path: '10 Garden' })
            if (review === undefined) throw new Error('no review')
            busyFrom(center, kit, 'Settings done')

            await quietly(() => center.changeSetting(review))

            expect(center.state.error).toBeUndefined()
            expect(center.state.notReady).toBe(`The change is done. ${NOT_READY}`)

            // A new run sets its own line: the sentence of the change goes.
            await quietly(() => center.check())
            expect(center.state.notReady).toBe(NOT_READY)
        }, 60_000)

        test('a publication waits by itself while Obsidian indexes the notes, then goes on', async () => {
            await using stores = await makeMemoryStores()
            const { center, kit, later } = await setUpBusy(stores, false)
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            // The click asks the Starter Kit while it prepares (issue 232): it writes no scan again.
            kit.busy = true

            const warnings = quietly(() => center.publish())
            while (later.pending === undefined) {
                await new Promise((resolve) => setTimeout(resolve, 10))
            }

            expect(center.state.activity).toBe('publishing')
            expect(center.state.notReady).toBe(PUBLICATION_WAITS)
            expect(center.state.error).toBeUndefined()

            kit.busy = false
            later.fire()
            await warnings

            expect(center.state.report?.kind).toBe('publication')
            expect(center.state.error).toBeUndefined()
            expect(center.state.notReady).toBeUndefined()
        }, 60_000)

        const LINKER = '50 Field guide/Links/Link to a note.md'
        const MINUTE = (PUBLICATION_WAIT_SECONDS + 1) * 1000

        /** A center with the notes ticked, and the Starter Kit busy for the notes of `never`. */
        async function ticked(
            stores: TestStores,
            never: string[],
            notes: string[] = [NOTE, SECOND]
        ): Promise<Busy> {
            const busy = await setUpBusy(stores, false)
            await busy.center.check()
            for (const path of notes) {
                busy.center.choose((queue, choices) => toggleRow(queue, choices, path))
            }
            busy.kit.only = new Set(never)
            // The click asks the Starter Kit while it prepares (issue 232).
            busy.kit.busy = true
            return busy
        }

        /** Starts the publication, lets it wait once, then lets the minute pass and wakes it. */
        async function afterAMinute({ center, later, time }: Busy): Promise<void> {
            const work = quietly(() => center.publish())
            await later.waits()
            expect(center.state.notReady).toBe(PUBLICATION_WAITS)
            time.ms += MINUTE
            later.fire()
            await work
        }

        test('a publication that waits a minute leaves out the ticked note that never gets its type, publishes the others and keeps the tick (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await ticked(stores, [SECOND])

            await afterAMinute(busy)

            const { center } = busy
            const { report } = center.state
            expect(report?.kind).toBe('publication')
            if (report?.kind !== 'publication') throw new Error('no report')
            expect(report.report.published).toEqual([NOTE])
            // One plain line for the note, with the action, and no technical text (rule 23).
            expect(report.leftOut).toEqual([notReadyText(SECOND)])
            expect(report.leftOut?.[0]).toContain('Try again')
            expect(center.state.error).toBeUndefined()
            expect(center.state.notReady).toBeUndefined()
            // The tick stays for the next publication, and the note is still a candidate.
            expect(center.state.choices.include).toContain(SECOND)
            expect(center.state.queue?.new).toContain(SECOND)
            expect(center.state.queue?.unchanged).toContain(NOTE)
        }, 60_000)

        test('the wait is one minute on the clock of the center: at 59 seconds it waits again for what is left, at 60 it leaves the note out (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await ticked(stores, [SECOND])
            const { center, later, time } = busy
            const work = quietly(() => center.publish())
            await later.waits()
            expect(later.asked).toEqual([PUBLICATION_WAIT_SECONDS * 500])

            time.ms = (PUBLICATION_WAIT_SECONDS - 1) * 1000
            later.fire()
            await later.waits()
            // One second of the minute is left: nothing is left out yet.
            expect(later.asked.at(-1)).toBe(1000)
            expect(center.state.report).toBeUndefined()
            expect(center.state.activity).toBe('publishing')

            time.ms = PUBLICATION_WAIT_SECONDS * 1000
            later.fire()
            await work
            expect(center.state.report?.kind).toBe('publication')
        }, 60_000)

        test('an agent that publishes a plan waits as a click does, then leaves the note out and publishes the others (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, later, time } = busy
            const made = await center.serve({
                tool: 'plan',
                include: [NOTE, SECOND],
                hold: [],
                remove: [],
                pair: []
            })
            const id = (JSON.parse(made.output) as { id: string }).id
            kit.only = new Set([SECOND])
            kit.busy = true

            let outcome: Awaited<ReturnType<PublicationCenter['serve']>> | undefined
            await quietly(async () => {
                const answer = center.serve({ tool: 'publish', plan: id })
                await later.waits()
                time.ms += MINUTE
                later.fire()
                outcome = await answer
            })

            expect(JSON.parse(outcome?.output ?? '{}')).toMatchObject({ published: [NOTE] })
            expect(outcome?.failure).toBe(
                `1 note of the plan was left out: "${SECOND}": ${notReadyText(SECOND)}`
            )
            const { report } = center.state
            if (report?.kind !== 'publication') throw new Error('no report')
            expect(report.leftOut).toEqual([notReadyText(SECOND)])
        }, 60_000)

        test('after the minute each question is asked once: three late notes cost three questions and no wait (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const late = [SECOND, RAIN, PLAN]
            const busy = await ticked(stores, late, [NOTE, ...late])
            const { center, kit, later, time, waits } = busy

            const work = quietly(() => center.publish())
            await later.waits()
            const waitsBefore = waits.length
            const namedBefore = kit.named ?? 0
            time.ms += MINUTE
            later.fire()
            await work

            // No retry of the Starter Kit and no wait of the center after the minute.
            expect(waits.length).toBe(waitsBefore)
            expect(later.asked).toEqual([PUBLICATION_WAIT_SECONDS * 500])
            // One busy answer for each late note: no question is asked again for the same note.
            expect((kit.named ?? 0) - namedBefore).toBe(late.length)
            const { report } = center.state
            if (report?.kind !== 'publication') throw new Error('no report')
            expect(report.report.published).toEqual([NOTE])
            expect(report.leftOut?.toSorted()).toEqual(late.map(notReadyText).toSorted())
        }, 60_000)

        /** The first `count` candidates of the lists that are notes, with a tick on each. */
        function tickedCandidates(busy: Busy, count: number): string[] {
            const found = (busy.center.state.queue?.new ?? [])
                .filter((path) => path.endsWith('.md') && path !== NOTE)
                .slice(0, count)
            for (const path of found) {
                busy.center.choose((queue, choices) => toggleRow(queue, choices, path))
            }
            return found
        }

        test('the wait does not grow with the number of late notes: the index of Obsidian names all of them at once (issue 264)', async () => {
            const named: number[] = []
            for (const count of [1, 30]) {
                await using stores = await makeMemoryStores()
                const busy = await setUpBusy(stores, false)
                const { center, kit, later, time, waits } = busy
                await center.check()
                center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
                const late = tickedCandidates(busy, count)
                kit.only = new Set(late)
                kit.unindexed = new Set(late)
                kit.busy = true

                const work = quietly(() => center.publish())
                await later.waits()
                const waitsBefore = waits.length
                const namedBefore = kit.named ?? 0
                time.ms += MINUTE
                later.fire()
                await work

                // No more wait, and no more question, than for one late note.
                expect(waits.length).toBe(waitsBefore)
                named.push((kit.named ?? 0) - namedBefore)
                const { report } = center.state
                if (report?.kind !== 'publication') throw new Error('no report')
                expect(report.report.published).toEqual([NOTE])
                expect(report.leftOut?.toSorted()).toEqual(late.map(notReadyText).toSorted())
            }
            // The same for 30 notes as for 1: the one busy answer that starts the listing.
            expect(named).toEqual([1, 1])
        }, 120_000)

        test('a note that the index calls indexed and the Starter Kit calls busy is left out one at a time, with a cap of three (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, later, time } = busy
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            const late = tickedCandidates(busy, 4)
            // The index names none of them.
            kit.unindexed = new Set()
            kit.only = new Set(late.slice(0, 1))
            kit.busy = true

            const first = quietly(() => center.publish())
            await later.waits()
            time.ms += MINUTE
            later.fire()
            await first
            expect(center.state.report?.kind).toBe('publication')
            expect(
                center.state.report?.kind === 'publication' && center.state.report.leftOut
            ).toEqual(late.slice(0, 1).map(notReadyText))

            // Four such notes: the third is the last one that a publication leaves out.
            kit.only = new Set(late)
            const second = quietly(() => center.publish())
            await later.waits()
            const namedBefore = kit.named ?? 0
            time.ms += MINUTE
            later.fire()
            await second
            // Three notes named, the fourth busy answer stops the publication (4 answers), and the
            // check after the failure asks again once and retries 5 times (6 answers).
            expect((kit.named ?? 0) - namedBefore).toBe(4 + 6)
            expect(center.state.error).toContain('not ready')
        }, 60_000)

        test('an agent publication whose note is not ready, with excluded note types, leaves it out and publishes the other (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, later, time } = busy
            await center.reviewOrChangeSetting({ action: 'type', path: 'vanished' })
            const made = await center.serve({
                tool: 'plan',
                include: [NOTE, SECOND],
                hold: [],
                remove: [],
                pair: []
            })
            const id = (JSON.parse(made.output) as { id: string }).id
            // With a list of excluded types, every note is asked, also at the plan of the left-out note.
            kit.only = new Set([SECOND])
            kit.busy = true

            let outcome: Awaited<ReturnType<PublicationCenter['serve']>> | undefined
            await quietly(async () => {
                const answer = center.serve({ tool: 'publish', plan: id })
                await later.waits()
                time.ms += MINUTE
                later.fire()
                outcome = await answer
            })

            expect(JSON.parse(outcome?.output ?? '{}')).toMatchObject({ published: [NOTE] })
            expect(outcome?.notPublished).toEqual([{ path: SECOND, text: notReadyText(SECOND) }])
        }, 60_000)

        test('a second note that turns busy while the plan of an agent is made again is left out too (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, later, time } = busy
            // A list of excluded types: the plan asks about every note.
            await center.reviewOrChangeSetting({ action: 'type', path: 'vanished' })
            const made = await center.serve({
                tool: 'plan',
                include: [NOTE, SECOND, RAIN],
                hold: [],
                remove: [],
                pair: []
            })
            const id = (JSON.parse(made.output) as { id: string }).id
            kit.only = new Set([SECOND, RAIN])
            kit.busy = true

            let outcome: Awaited<ReturnType<PublicationCenter['serve']>> | undefined
            await quietly(async () => {
                const answer = center.serve({ tool: 'publish', plan: id })
                await later.waits()
                time.ms += MINUTE
                later.fire()
                outcome = await answer
            })

            expect(outcome?.failure).toBeDefined()
            expect(JSON.parse(outcome?.output ?? '{}')).toMatchObject({ published: [NOTE] })
            expect(outcome?.notPublished?.map((one) => one.path)).toEqual([SECOND, RAIN])
        }, 60_000)

        // A canvas that links to a note that is not ready keeps the items of its stored entry.
        test('no entry of a canvas gains a link to a note that is not ready (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, vault, copy } = busy
            const board = 'Boards/Late.canvas'
            const card = (text: string): string =>
                JSON.stringify({
                    nodes: [{ id: 'a', type: 'text', text, x: 0, y: 0, width: 200, height: 80 }],
                    edges: []
                })
            await mkdir(join(vault, 'Boards'), { recursive: true })
            await writeFile(join(vault, board), card('Nothing yet'))
            // The type of the target: its notes are guarded, so no entry links to it.
            await center.reviewOrChangeSetting({ action: 'type', path: 'maps-of-content' })
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, board))
            await quietly(() => center.publish())
            expect(center.state.report?.kind).toBe('publication')
            // The canvas changes, and now names the note that will not get its type.
            await writeFile(join(vault, board), card('See [[Compost basics]]'))
            center.noteChanged(board)
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
            kit.only = new Set([SECOND])
            kit.busy = true

            await afterAMinute(busy)

            const { report } = center.state
            if (report?.kind !== 'publication') {
                throw new Error(`no report: ${center.state.error ?? ''}`)
            }
            expect(report.report.updated).toEqual([board])
            const stored = await storeText(copy)
            expect(stored).not.toContain('"link": "Compost basics"')
            expect(stored).not.toContain('notes/10 Garden/Compost basics.md')
        }, 60_000)

        test('an agent publication whose every note is not ready still answers with the lines (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, later, time } = busy
            const made = await center.serve({
                tool: 'plan',
                include: [SECOND],
                hold: [],
                remove: [],
                pair: []
            })
            const id = (JSON.parse(made.output) as { id: string }).id
            kit.only = new Set([SECOND])
            kit.busy = true

            let outcome: Awaited<ReturnType<PublicationCenter['serve']>> | undefined
            await quietly(async () => {
                const answer = center.serve({ tool: 'publish', plan: id })
                await later.waits()
                time.ms += MINUTE
                later.fire()
                outcome = await answer
            })

            expect(JSON.parse(outcome?.output ?? '{}')).toMatchObject({ published: [] })
            expect(outcome?.failure).toBe(
                `1 note of the plan was left out: "${SECOND}": ${notReadyText(SECOND)}`
            )
            expect(outcome?.notPublished).toEqual([{ path: SECOND, text: notReadyText(SECOND) }])
        }, 60_000)

        // With a list of excluded types, a published note must not gain the link to a note
        // that is not ready: that note could be of an excluded type (R176).
        test('no entry gains a link to a note that is not ready, with excluded note types or without (issue 264)', async () => {
            for (const excluding of [true, false]) {
                await using stores = await makeMemoryStores()
                const busy = await setUpBusy(stores, false)
                const { center, kit, vault, copy } = busy
                if (excluding) {
                    // The type of the target: its notes are guarded, so no entry links to it.
                    await center.reviewOrChangeSetting({
                        action: 'type',
                        path: 'maps-of-content'
                    })
                }
                await center.check()
                center.choose((queue, choices) => toggleRow(queue, choices, LINKER))
                await quietly(() => center.publish())
                // The first entry: no item for a guarded target, the item for another one.
                expect(await storeText(copy)).toContain(
                    excluding ? '"links": []' : '"link": "Compost basics"'
                )
                // The linking note changes, so its entry is written again.
                const text = await Bun.file(join(vault, LINKER)).text()
                await writeFile(join(vault, LINKER), `${text}\nOne more line.\n`)
                center.noteChanged(LINKER)
                await center.check()
                center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
                kit.only = new Set([SECOND])
                kit.busy = true

                await afterAMinute(busy)

                const { report } = center.state
                if (report?.kind !== 'publication') {
                    throw new Error(`no report: ${center.state.error ?? ''}`)
                }
                expect(report.report.updated).toEqual([LINKER])
                expect(report.report.published).toEqual([])
                // The entry keeps what it had: no item gained, none lost, and no page for the note.
                const stored = await storeText(copy)
                expect(stored.includes('"link": "Compost basics"')).toBe(!excluding)
                expect(stored).not.toContain('notes/10 Garden/Compost basics.md')
            }
        }, 120_000)

        test('a link of a published note to a left-out note is plain text, and the linking note becomes a technical update when the target is published later (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await ticked(stores, [SECOND], [LINKER, SECOND])
            const { center, kit, copy } = busy

            await afterAMinute(busy)

            expect(center.state.report?.kind).toBe('publication')
            // The target is no published note: its page, and the link of the page that
            // the site draws, do not exist (rule 5).
            const text = await storeText(copy)
            expect(text).toContain('notes/50 Field guide/Links/Link to a note.md')
            expect(text).not.toContain('notes/10 Garden/Compost basics.md')

            // The entry of the linking note has no item for the note that is not ready (R177):
            // the link is plain text, whatever type that note turns out to have.
            expect(text).toContain('"links": []')

            kit.busy = false
            await center.check()
            expect(center.state.choices.include).toContain(SECOND)
            await quietly(() => center.publish())
            expect(await storeText(copy)).toContain('notes/10 Garden/Compost basics.md')
            // The target is published: the linking note is a technical update of the same
            // publication, and gets its item.
            const { report } = center.state
            if (report?.kind !== 'publication') throw new Error('no report')
            expect(report.report.updated).toEqual([LINKER])
            expect(await storeText(copy)).toContain('"link": "Compost basics"')
        }, 60_000)

        test('a move of a published note waits whole: the old address stays live, the new path is not published and the row stays ticked (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, vault } = busy
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
            await quietly(() => center.publish())
            const renamed = '10 Garden/Frost dates, renamed.md'
            await rename(join(vault, NOTE), join(vault, renamed))
            await center.check()
            center.choose((_queue, choices) => pairByHand(choices, NOTE, renamed))
            center.choose((queue, choices) => toggleRow(queue, choices, RAIN))
            kit.only = new Set([renamed])
            kit.busy = true

            await afterAMinute(busy)

            const { report } = center.state
            if (report?.kind !== 'publication') {
                throw new Error(`no report: ${center.state.error ?? ''}`)
            }
            expect(report.leftOut).toEqual([notReadyMoveText(NOTE, renamed)])
            expect(report.report.moved).toEqual([])
            expect(report.report.published).toEqual([RAIN])
            expect(center.state.choices.pair).toEqual([{ from: NOTE, to: renamed }])
            // The old address is still published, and the new path is a candidate.
            kit.busy = false
            await center.check()
            expect(center.state.queue?.toRemove).toContain(NOTE)
            expect(center.state.queue?.new).toContain(renamed)
        }, 60_000)

        test('a forced removal of another note goes on in the same run, also when every ticked note is left out (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, vault } = busy
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            await quietly(() => center.publish())
            // A guard now keeps the published note off the site.
            await writeFile(
                join(vault, NOTE),
                '---\npublish_ignore: true\n---\nKept private now.\n'
            )
            await center.check()
            expect(center.state.queue?.toRemove).toContain(NOTE)
            center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
            kit.only = new Set([SECOND])
            kit.busy = true

            await afterAMinute(busy)

            const { report } = center.state
            if (report?.kind !== 'publication') {
                throw new Error(`no report: ${center.state.error ?? ''}`)
            }
            expect(report.report.forcedRemoved).toEqual([NOTE])
            expect(report.report.published).toEqual([])
            expect(report.leftOut).toEqual([notReadyText(SECOND)])
        }, 60_000)

        // With a list of excluded note types, every note is asked: a note that
        // Obsidian has not indexed is no note of an excluded type and no forced
        // removal. The note that cannot be asked at all (a twin) fails closed
        // before any question: its case is in the shared scenarios of the queue.
        test('with excluded note types, a published note that is not ready stays live and is never removed, and no note under a guard is published (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit, vault } = busy
            await center.reviewOrChangeSetting({ action: 'type', path: 'vanished' })
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            await quietly(() => center.publish())
            await writeFile(join(vault, NOTE), '---\ntitle: A new look\n---\nAnother text.\n')
            center.noteChanged(NOTE)
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
            center.choose((queue, choices) => toggleRow(queue, choices, RAIN))
            kit.only = new Set([NOTE, SECOND])
            kit.busy = true

            await afterAMinute(busy)

            const { report } = center.state
            if (report?.kind !== 'publication') {
                throw new Error(`no report: ${center.state.error ?? ''}`)
            }
            expect(report.report.published).toEqual([RAIN])
            expect(report.report.forcedRemoved).toEqual([])
            expect(report.report.removed).toEqual([])
            expect(report.leftOut?.toSorted()).toEqual(
                [notReadyText(NOTE), notReadyText(SECOND)].toSorted()
            )
            kit.busy = false
            await center.check()
            expect(center.state.queue?.toRemove).toEqual([])
            expect(center.state.queue?.changed).toContain(NOTE)
        }, 60_000)

        test('a busy answer of the whole vault, with no note named, still stops the publication after a minute and publishes nothing (issue 264)', async () => {
            await using stores = await makeMemoryStores()
            const { center, kit, later, time } = await setUpBusy(stores, false)
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            kit.busy = true

            const work = quietly(() => center.publish())
            while (later.pending === undefined) {
                await new Promise((resolve) => setTimeout(resolve, 10))
            }
            time.ms += (PUBLICATION_WAIT_SECONDS + 1) * 1000
            later.fire()
            await work

            expect(center.state.report?.kind).not.toBe('publication')
            expect(center.state.error).toContain(
                'This step stopped before it published or changed anything.'
            )
        }, 60_000)

        test('an agent gets the plain text and the technical details', async () => {
            await using stores = await makeMemoryStores()
            const { center } = await setUpBusy(stores, true)

            let message = ''
            await quietly(async () => {
                message = await rejectionOf(center.serve({ tool: 'status' }))
            })

            expect(message).toStartWith(NOT_READY)
            expect(message).toContain('Details: ')
            expect(message).toContain('Obsidian has not indexed the note yet')
        }, 60_000)
    })

    test('a check whose attachment storage is missing stops before it reads the vault, and names the setting', async () => {
        await using stores = await makeMemoryStores()
        const missing = join(stores.root, 'no-storage')
        const touched: string[] = []
        const counting = (vault: Vault): Vault => ({
            ...vault,
            async list(folder) {
                touched.push(folder)
                return await vault.list(folder)
            },
            async read(path) {
                touched.push(path)
                return await vault.read(path)
            },
            forRun: () => counting(vault.forRun())
        })
        const { center } = await setUp(stores, true, undefined, undefined, (device, vault) => ({
            ...device,
            vault: counting(device.vault),
            attachments: testDevice({
                vault,
                contentStore: stores.contentStore,
                attachmentStorage: missing
            }).attachments
        }))

        const result = await center.check()

        const message = `the folder of the attachment storage does not exist: "${missing}". Set the folder of the attachment storage in the settings of Vault Publish`
        expect(result).toEqual({ failure: message })
        expect(touched).toEqual([])
        expect(center.state.log.map((line) => line.text)).toEqual([
            'Check started',
            `Check failed: ${message}`
        ])
    }, 60_000)

    // The settings tab asks for a check with the settings of now: a check
    // that runs took the device before the change (review of issue 149).
    test('a fresh check asked while a check runs waits for it, then checks again', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)

        const first = center.check()
        const fresh = center.check(true)
        const results = await Promise.all([first, fresh])

        expect(results).toEqual([{}, {}])
        const texts = center.state.log.map((line) => line.text)
        expect(texts.filter((text) => text === 'Check started')).toHaveLength(2)
        expect(texts.some((text) => text.includes('refused'))).toBe(false)
    }, 60_000)

    test('the end of a check tells the listeners that its progress is gone', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        // The outcome of the check comes after the end of its progress.
        const told: { activity: string; progress: boolean; outcome: boolean }[] = []
        center.subscribe(() => {
            told.push({
                activity: center.state.activity,
                progress: center.state.progress !== undefined,
                outcome: center.state.outcome !== undefined
            })
        })

        await center.check()

        const lastWithProgress = told.findLastIndex((one) => one.progress)
        expect(told[lastWithProgress + 1]).toEqual({
            activity: 'checking',
            progress: false,
            outcome: false
        })
    }, 60_000)

    test('a check asked when the last one is idle again is a new check', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        let next: Promise<unknown> | undefined
        center.subscribe(() => {
            if (center.state.activity === 'idle' && next === undefined) {
                next = center.check()
            }
        })

        await center.check()
        await next

        const texts = center.state.log.map((line) => line.text)
        expect(texts.filter((text) => text === 'Check started')).toHaveLength(2)
    }, 60_000)

    test('a check while a run holds the lock fetches nothing and says why', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await setUp(stores)
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'lock'), '{"command":"plan"}\n')
        const fetched = join(copy, '.git', 'FETCH_HEAD')

        await center.check()

        expect(center.state.error).toContain('a publication runs on this device')
        expect(await Bun.file(fetched).exists()).toBe(false)
    }, 60_000)

    test('a check that another activity refuses says so in its result, and leaves the error as it was', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        const pulling = center.pull()
        const refused = await center.check()
        await pulling

        expect(refused).toEqual({ refused: 'Check refused: a pull runs already' })
        expect(center.state.error).toBeUndefined()
    }, 60_000)

    test('a check that fails keeps the marks of the edits', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        center.noteChanged(NOTE)
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'lock'), '{"command":"plan"}\n')

        await center.check()

        expect(center.state.error).toContain('a publication runs on this device')
        expect(center.stateOf(NOTE).label).toBe('Not published (edited since the check)')
    }, 60_000)

    test('removes the lock that a stopped run left, then checks again', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await setUp(stores)
        const lock = join(copy, '.git', 'vault-publish', 'lock')
        await mkdir(join(lock, '..'), { recursive: true })
        await writeFile(lock, '{"command":"publish"}\n')
        await center.check()
        expect(center.state.error).toContain('a publication runs on this device')

        await center.unlock()

        expect(await Bun.file(lock).exists()).toBe(false)
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.new).toContain(NOTE)
    }, 60_000)

    test('says what is missing when the device has no settings', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores, false)

        await center.check()

        expect(center.state.activity).toBe('idle')
        expect(center.state.error).toContain('in the settings')
    }, 60_000)

    test('marks a note that changed after the check', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        center.noteChanged(NOTE)

        expect(center.stateOf(NOTE).label).toBe('Not published (edited since the check)')
        await center.check()
        expect(center.stateOf(NOTE).label).toBe('Not published')
    }, 60_000)
})

describe('the size limit of an attachment in the publication center (issue 72)', () => {
    test('a plan logs one line for each note that it holds, with the file and its size', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault } = await setUp(stores)
        const VIDEO = 'Attachments/field-walk.mp4'
        const SIZE = 101 * 1024 * 1024
        await writeFile(join(vault, VIDEO), '')
        await truncate(join(vault, VIDEO), SIZE)
        const text = await Bun.file(join(vault, NOTE)).text()
        await writeFile(join(vault, NOTE), `${text}\n![[field-walk.mp4]]\n`)
        await center.check()

        const planned = await planOfAgent(center, [NOTE])

        expect(planned.tooLarge).toEqual([{ file: VIDEO, path: NOTE, size: SIZE }])
        expect(center.state.log.map((line) => line.text)).toContain(
            `Held, above the size limit of an attachment: "${NOTE}" links "${VIDEO}" (${String(SIZE)} bytes)`
        )
    }, 60_000)
})
