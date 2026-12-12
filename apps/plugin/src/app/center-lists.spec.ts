import { describe, expect, spyOn, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    rejectionOf,
    makeMemoryStores,
    pastTestRacyMargin,
    TEST_RACY_MARGIN,
    testDevice,
    testPull
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import { sortByCodePoint } from '../publishing/order.ts'
import { fileNoteTypes } from '../publishing/node/device.ts'
import { reportOfRun } from '../publishing/deploy.ts'
import type { DeployKind } from '../publishing/deploy.ts'
import {
    listsAfterRunText,
    OWED_REFRESH_TEXT,
    refreshingText,
    PublicationCenter
} from './center.ts'
import type { NoteLinks } from '../publishing/changed-lists.ts'
import type {
    Device,
    ListRefresh,
    RefreshMoment,
    RefreshOptions,
    RefreshProgress,
    Vault
} from '../publishing/ports.ts'
import { NOTE, SECOND, NEW_BED, PLAN, statOf, planOfAgent, LIVE_LINE } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the refresh of the frozen lists before
// a plan and after a run. It runs the operations of the logic on a device with the content store
// in memory (`makeMemoryStores()`, issue 247): a copy of the fixture vault, a copy of the content
// store and an attachment storage made for the test. The set-up is in `center-test-setup.ts`.

describe('the refresh of the frozen lists in the publication center (PUB-35, R71)', () => {
    const FROZEN = '50 Field guide/Queries/Frozen table.md'
    const LIVE = '50 Field guide/Queries/Live Dataview.md'
    const ROW = '| [[Water butt]] | 2031-03-04T07:00 |\n'

    /** A center whose stand-in serializer writes a row into the frozen list, and reports each write as Obsidian does. */
    async function setUpWithLists(
        stores: TestStores,
        options: {
            refreshes?: boolean
            /** A path that another program edits during the refresh. */
            editedDuring?: string
            /** Obsidian reports the write of the serializer only after the refresh returned. */
            lateEvent?: boolean
            /** The refresh throws after its write. */
            throws?: boolean
            /** The serializer writes the frozen note this many times (passes). */
            writes?: number
            /** Another program edits the frozen note after the write of the serializer, and Obsidian reports no event of it. */
            silentEdit?: boolean
            /** The refresh waits for the promise of the gate after it was asked, as a slow serializer does. */
            gate?: { held: Promise<void> | undefined }
        } = {}
    ): Promise<{
        center: PublicationCenter
        copy: string
        vault: string
        asked: string[][]
        /** The events that Obsidian reports after the refresh returned. */
        late: string[]
    }> {
        const {
            refreshes = true,
            editedDuring,
            lateEvent = false,
            throws = false,
            writes = 1,
            silentEdit = false,
            gate
        } = options
        const late: string[] = []
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const asked: string[][] = []
        let minute = 0
        const center: PublicationCenter = new PublicationCenter({
            device: () => ({
                ...testDevice({
                    vault,
                    contentStore: copy,
                    attachmentStorage: stores.attachmentStorage,
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
                }),
                lists: {
                    async refresh(paths) {
                        asked.push([...paths])
                        await gate?.held
                        let wrote = false
                        if (refreshes && paths.includes(FROZEN)) {
                            const file = join(vault, FROZEN)
                            const text = await Bun.file(file).text()
                            const refreshed = text.replace(
                                '\n\n<!-- SerializedQuery END',
                                `${ROW}\n<!-- SerializedQuery END`
                            )
                            await writeFile(file, refreshed)
                            // Obsidian reports the write of the serializer as an edit.
                            for (let count = 0; count < writes; count += 1) {
                                if (lateEvent) {
                                    late.push(FROZEN)
                                } else {
                                    center.noteChanged(FROZEN, await statOf(vault, FROZEN))
                                }
                            }
                            wrote = true
                            if (silentEdit) {
                                await writeFile(file, `${refreshed}Another line\n`)
                            }
                        }
                        if (editedDuring !== undefined) {
                            await writeFile(join(vault, editedDuring), 'Another version\n')
                            // Its size and time after the edit are the ones
                            // that the refresh leaves: still an edit.
                            center.noteChanged(editedDuring, await statOf(vault, editedDuring))
                        }
                        if (throws) {
                            throw new Error('the serializer stopped')
                        }
                        return {
                            refreshed: new Set(refreshes ? paths : []),
                            written: new Map(wrote ? [[FROZEN, writes]] : []),
                            wrote,
                            problems: refreshes
                                ? []
                                : paths.map((path) => ({ path, message: 'not refreshed here' }))
                        }
                    }
                }
            }),
            pull: () => testPull({ contentStore: copy }),
            now: () => new Date(Date.UTC(2031, 3, 1, 8, minute++)),
            deviceName: 'garden-shed',
            stat: (path) => statOf(vault, path)
        })
        return { center, copy, vault, asked, late }
    }

    test('a plan refreshes the lists and names the notes whose lists were not refreshed', async () => {
        await using stores = await makeMemoryStores()
        const { center, asked } = await setUpWithLists(stores, { refreshes: false })
        await center.check()

        const planned = await planOfAgent(center, [FROZEN, LIVE])

        // Only the notes with a list to refresh are asked.
        expect(asked).toEqual([[FROZEN]])
        expect(planned.listsNotRefreshed).toEqual([FROZEN])
        expect(planned.liveQueries).toEqual([LIVE])
        const log = center.state.log.map((line) => line.text)
        expect(log).toContain(
            `Lists not refreshed, published as they are in the note now: "${FROZEN}": not refreshed here`
        )
        expect(log).toContain(`Live query blocks, not on the page: "${LIVE}"`)
    }, 60_000)

    test('the write of the refresh is no edit: a new note with a list is published, with the refreshed text', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUpWithLists(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain(ROW)
    }, 60_000)

    test('an edit during the refresh of a ticked note that the refresh did not write is published with it (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUpWithLists(stores, { editedDuring: NOTE })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, FROZEN), NOTE))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain('Another version')
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain(ROW)
    }, 60_000)

    test('the log names the notes that the refresh wrote', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUpWithLists(stores)
        await center.check()

        await planOfAgent(center, [FROZEN])

        expect(center.state.log.map((line) => line.text)).toContain(
            `Lists refreshed by the Dataview Serializer: "${FROZEN}"`
        )
    }, 60_000)

    test('a write whose event comes after the refresh returned is no edit either', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy, vault, late } = await setUpWithLists(stores, { lateEvent: true })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))
        await planOfAgent(center, [FROZEN])
        for (const path of late.splice(0)) {
            center.noteChanged(path, await statOf(vault, path))
        }

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain(ROW)
    }, 60_000)

    test('a second edit of a note that the refresh wrote is published with it (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUpWithLists(stores, { editedDuring: FROZEN })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain('Another version')
    }, 60_000)

    test('every event of a refresh that throws is an edit', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUpWithLists(stores, { throws: true })
        await center.check()

        const message = await rejectionOf(
            center.serve({ tool: 'plan', include: [FROZEN], hold: [], remove: [], pair: [] })
        )

        expect(message).toContain('the serializer stopped')
        expect(center.stateOf(FROZEN).label).toContain('edited since the check')
    }, 60_000)

    test('a note that the serializer wrote in three passes is no edit', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUpWithLists(stores, { writes: 3 })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain(ROW)
    }, 60_000)

    test('an edit after the write of the serializer whose event never comes is published with it (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUpWithLists(stores, { silentEdit: true })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const text = await Bun.file(join(copy, 'notes', FROZEN)).text()
        expect(text).toContain(ROW)
        expect(text).toContain('Another line')
    }, 60_000)

    test('an edit before the refresh is published with the refreshed text (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy } = await setUpWithLists(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))
        // Another program edits the note after the check: the serializer
        // then refreshes that text.
        const file = join(vault, FROZEN)
        await writeFile(file, `${await Bun.file(file).text()}Another line\n`)
        center.noteChanged(FROZEN, await statOf(vault, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const text = await Bun.file(join(copy, 'notes', FROZEN)).text()
        expect(text).toContain(ROW)
        expect(text).toContain('Another line')
    }, 60_000)

    test('a takedown during the refresh leaves the ticks of the publication as the author made them (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const gate: { held: Promise<void> | undefined } = { held: undefined }
        const { center, vault, asked, copy } = await setUpWithLists(stores, { gate })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        while (center.state.activity !== 'idle') {
            await Bun.sleep(20)
        }
        await center.check()
        center.choose((queue, choices) =>
            toggleRow(queue, toggleRow(queue, choices, FROZEN), SECOND)
        )
        // Another program edits a ticked new note after the check: the
        // check inside the takedown reads that text.
        await writeFile(join(vault, SECOND), 'Another version\n')
        center.noteChanged(SECOND, await statOf(vault, SECOND))
        let release = (): void => undefined
        gate.held = new Promise<void>((resolve) => {
            release = resolve
        })
        asked.length = 0
        const publishing = center.publish()
        while (asked.length === 0) {
            await Bun.sleep(20)
        }

        await center.takedown([NOTE])
        release()
        await publishing

        // The ticked note goes with its text at the click.
        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', SECOND)).text()).toContain('Another version')
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 90_000)

    test('the late events of a note written in two passes are no edit either', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, late } = await setUpWithLists(stores, {
            writes: 2,
            lateEvent: true
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))
        await planOfAgent(center, [FROZEN])
        for (const path of late.splice(0)) {
            center.noteChanged(path, await statOf(vault, path))
        }

        await center.publish()

        expect(center.state.error).toBeUndefined()
    }, 60_000)
})

describe('the refresh of the frozen lists after a run in the publication center (R84)', () => {
    const PUBLIC_LIST = '50 Field guide/Queries/Public notes.md'
    const QUERY = '<!-- QueryToSerialize: LIST FROM "10 Garden" WHERE public_note -->'
    const TIME_LIMIT =
        'the Dataview Serializer made no progress for 2 min, so the update was stopped before this note: it goes on at the next publication'

    interface AfterSetup {
        center: PublicationCenter
        /** The paths of each call of the refresh after a run. */
        asked: string[][]
        /** What happened, in order: `indexed`, `refresh`, and the report and the log at the refresh. */
        events: string[]
    }

    /**
     * A center whose stand-in serializer writes a line into each note that
     * it is asked after a run, and whose stand-in metadata cache has not
     * read the notes of `late`.
     */
    async function setUpAfter(
        stores: TestStores,
        late: readonly string[] = [],
        options: {
            /** The refresh after a run waits for this before it answers. */
            hold?: Promise<void>
            /** The metadata cache throws at once. */
            indexThrows?: boolean
            /** The links of Obsidian, for the rule of the changed lists (R131). */
            links?: NoteLinks
            /** The mark of an owed refresh in the local storage (R131): nothing, every note, or these paths. */
            owed?: { value: boolean | readonly string[] }
            /** The progress that the serializer reports when it starts (issue 231). */
            steps?: readonly RefreshProgress[]
            /** The serializer runs until its signal aborts, then stops before every note (issue 231). */
            untilStopped?: boolean
            /** While set, the serializer stops before these paths: it leaves them unanswered (issue 231). */
            stops?: { value: readonly string[] | undefined }
            /** While true, the serializer reaches its time limit after a run. */
            timesOut?: { value: boolean }
            /** The device has no serializer. */
            noSerializer?: boolean
            /** The query of this note always fails, and the serializer says so (R131). */
            broken?: string
            /** The metadata cache answers once this ends (review of issue 231). */
            indexHold?: Promise<void>
            /** While true, the device of the host throws (review of issue 231). */
            deviceThrows?: () => boolean
            /** Gets the notes that the device read since the start of the refresh after a run, at the call of the serializer (issue 186). */
            readsAtCall?: string[][]
            /** The margin of a racy time of the device (R121): by default the real one. */
            racyMargin?: number
        } = {}
    ): Promise<AfterSetup & { deploys: DeployKind[]; vault: string; device: () => Device }> {
        const deploys: DeployKind[] = []
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await writeFile(
            join(vault, PUBLIC_LIST),
            `# Public notes\n\n${QUERY}\n<!-- SerializedQuery: x -->\n\n<!-- SerializedQuery END -->\n`
        )
        const asked: string[][] = []
        const events: string[] = []
        let minute = 0
        // The reads of notes since the refresh after a run started (issue 186).
        const reads: string[] = []
        const counted = (given: Vault): Vault => ({
            ...given,
            list: (folder) => given.list(folder),
            listNames: (folder) => given.listNames(folder),
            readBytes: (path) => given.readBytes(path),
            size: (path) => given.size(path),
            hasFolder: (path) => given.hasFolder(path),
            write: (path, text, before) => given.write(path, text, before),
            read: (path) => {
                if (center.state.activity === 'refreshing the lists') {
                    reads.push(path)
                }
                return given.read(path)
            },
            forRun: () => counted(given.forRun())
        })
        const serializer: ListRefresh = {
            async refresh(
                paths: readonly string[],
                moment: RefreshMoment,
                refreshOptions?: RefreshOptions
            ) {
                if (moment !== 'after-run') {
                    return {
                        refreshed: new Set(paths),
                        written: new Map(),
                        wrote: false,
                        problems: []
                    }
                }
                asked.push([...paths])
                options.readsAtCall?.push([...reads])
                for (const step of options.steps ?? []) {
                    refreshOptions?.onProgress?.(step)
                }
                if (options.untilStopped === true) {
                    await new Promise<void>((resolve) => {
                        refreshOptions?.signal?.addEventListener(
                            'abort',
                            () => {
                                resolve()
                            },
                            { once: true }
                        )
                    })
                    return {
                        refreshed: new Set<string>(),
                        written: new Map<string, number>(),
                        wrote: false,
                        problems: paths.map((path) => ({ path, message: 'stopped' })),
                        answered: new Set<string>()
                    }
                }
                await options.hold
                const { broken } = options
                if (broken !== undefined && paths.includes(broken)) {
                    // The serializer answers for every note: one query failed.
                    return {
                        refreshed: new Set(paths.filter((one) => one !== broken)),
                        written: new Map(),
                        wrote: false,
                        problems: [
                            { path: broken, message: 'a query failed: LIST FROM: syntax error' }
                        ],
                        answered: new Set(paths)
                    }
                }
                const stopped = options.stops?.value
                if (stopped !== undefined) {
                    return {
                        refreshed: new Set(paths.filter((one) => !stopped.includes(one))),
                        written: new Map(),
                        wrote: false,
                        problems: paths
                            .filter((one) => stopped.includes(one))
                            .map((path) => ({ path, message: 'stopped' })),
                        answered: new Set(paths.filter((one) => !stopped.includes(one)))
                    }
                }
                if (options.timesOut?.value === true) {
                    return {
                        refreshed: new Set(),
                        written: new Map(),
                        wrote: false,
                        problems: paths.map((path) => ({ path, message: TIME_LIMIT }))
                    }
                }
                events.push(
                    `refresh: report ${center.state.report?.kind ?? 'none'}, ${center.state.log.at(-1)?.text ?? ''}`
                )
                for (const path of paths) {
                    const file = join(vault, path)
                    await writeFile(file, `${await Bun.file(file).text()}- refreshed\n`)
                    center.noteChanged(path, await statOf(vault, path))
                }
                return {
                    refreshed: new Set(paths),
                    written: new Map(paths.map((path) => [path, 1])),
                    wrote: paths.length > 0,
                    problems: []
                }
            }
        }
        const deviceOf = (): Device => {
            if (options.deviceThrows?.() === true) {
                throw new Error('EACCES: permission denied, open .obsidian/data.json')
            }
            const device = testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage,
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
                ...(options.racyMargin === undefined ? {} : { racyMargin: options.racyMargin })
            })
            return {
                ...device,
                ...(options.readsAtCall === undefined ? {} : { vault: counted(device.vault) }),
                ...(options.noSerializer === true ? {} : { lists: serializer })
            }
        }
        const center: PublicationCenter = new PublicationCenter({
            device: deviceOf,
            pull: () => testPull({ contentStore: copy }),
            now: () => new Date(Date.UTC(2031, 3, 1, 8, minute++)),
            ...(options.owed === undefined
                ? {}
                : {
                      owedRefresh: {
                          load: () => options.owed?.value ?? false,
                          save: (owed: boolean | readonly string[]) => {
                              if (options.owed !== undefined) {
                                  options.owed.value = owed
                              }
                          }
                      }
                  }),
            deviceName: 'garden-shed',
            stat: (path) => statOf(vault, path),
            deploy: (kind) => {
                deploys.push(kind)
                return Promise.resolve({
                    report: reportOfRun(0, `${LIVE_LINE}\n`, kind),
                    output: `${LIVE_LINE}\n`
                })
            },
            indexed: async (written) => {
                if (options.indexThrows === true) {
                    throw new Error('the metadata cache stopped')
                }
                events.push(
                    `indexed: ${written.map((one) => `${one.path} ${String(one.published)}`).join(', ')}`
                )
                await options.indexHold
                return written.map((one) => one.path).filter((path) => late.includes(path))
            },
            ...(options.links === undefined ? {} : { links: () => options.links as NoteLinks })
        })
        return { center, asked, events, deploys, vault, device: deviceOf }
    }

    /** Waits for the end of the refresh after a run, its own activity. */
    async function idle(center: PublicationCenter): Promise<void> {
        while (center.state.activity !== 'idle') {
            await Bun.sleep(10)
        }
    }

    /** What the report of the last run says about the refresh after it. */
    function refreshedOf(center: PublicationCenter): readonly string[] | undefined {
        return center.state.report?.lists?.listsRefreshed
    }

    test('after a publication, the notes whose query reads public_note are refreshed', async () => {
        await using stores = await makeMemoryStores()
        const { center, asked } = await setUpAfter(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await idle(center)

        expect(center.state.error).toBeUndefined()
        expect(asked).toEqual([[PUBLIC_LIST]])
        expect(refreshedOf(center)).toEqual([PUBLIC_LIST])
        expect(center.state.log.map((line) => line.text)).toContain(
            `Lists refreshed by the Dataview Serializer: "${PUBLIC_LIST}"`
        )
    }, 60_000)

    test('a published note that the refresh after a run wrote shows in the changed list, ticked, and the next click publishes it (R140, issue 224)', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault } = await setUpAfter(stores)
        await center.check()
        center.choose((queue, choices) =>
            toggleRow(queue, toggleRow(queue, choices, NOTE), PUBLIC_LIST)
        )
        await center.publish()
        await idle(center)
        expect(await Bun.file(join(vault, PUBLIC_LIST)).text()).toContain('- refreshed')

        expect(center.state.queue?.changed).toContain(PUBLIC_LIST)
        expect(center.label()).toBe('Publish: 1 update')
        await center.publish()
        await idle(center)

        const report = center.state.report?.kind === 'publication' ? center.state.report : undefined
        expect(center.state.error).toBeUndefined()
        expect(report?.report.updated).toEqual([PUBLIC_LIST])
        expect(report?.skipped).toEqual([])
    }, 60_000)

    test('after an unpublish, the notes whose query reads public_note are refreshed', async () => {
        await using stores = await makeMemoryStores()
        const { center, asked } = await setUpAfter(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await idle(center)
        asked.length = 0

        await center.serve({ tool: 'unpublish', paths: [NOTE] })
        await idle(center)

        expect(center.state.error).toBeUndefined()
        expect(asked).toEqual([[PUBLIC_LIST]])
        expect(refreshedOf(center)).toEqual([PUBLIC_LIST])
    }, 60_000)

    test('after a takedown, the notes whose query reads public_note are refreshed', async () => {
        await using stores = await makeMemoryStores()
        const { center, asked } = await setUpAfter(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await idle(center)
        asked.length = 0

        await center.takedown([NOTE])
        await idle(center)

        expect(center.state.error).toBeUndefined()
        expect(asked).toEqual([[PUBLIC_LIST]])
        expect(refreshedOf(center)).toEqual([PUBLIC_LIST])
    }, 60_000)

    test('the report and the log of the run come before the refresh, which waits for Obsidian first', async () => {
        await using stores = await makeMemoryStores()
        const { center, events } = await setUpAfter(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await idle(center)

        expect(events).toEqual([
            expect.stringContaining(`indexed: ${NOTE} true`) as string,
            expect.stringMatching(/^refresh: report publication, /u) as string
        ])
        const log = center.state.log.map((line) => line.text)
        expect(log.findIndex((text) => text.startsWith('Publication done'))).toBeLessThan(
            log.findIndex((text) => text.startsWith('Lists refreshed'))
        )
    }, 60_000)

    test('the refresh shows its notes and its time limit while it runs, and always ends with its result (issue 154)', async () => {
        await using stores = await makeMemoryStores()
        let release = (): void => {}
        const hold = new Promise<void>((resolve) => {
            release = resolve
        })
        const { center, asked } = await setUpAfter(stores, [], { hold })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        while (asked.length === 0) {
            await Bun.sleep(10)
        }

        const { refreshing } = center.state
        expect(center.state.activity).toBe('refreshing the lists')
        expect(refreshing?.notes).toBe(1)
        expect(center.state.report?.lists).toBeUndefined()
        if (refreshing !== undefined) {
            expect(
                refreshingText(refreshing, new Date(refreshing.startedAt.getTime() + 65_000))
            ).toBe('Updating the lists in your notes: 0 of 1 · 1 min 5 s…')
        }
        release()
        await idle(center)
        expect(center.state.refreshing).toBeUndefined()
        const lists = center.state.report?.lists
        expect(lists === undefined ? undefined : listsAfterRunText(lists)).toBe(
            'Asked the Dataview Serializer about 1 note; left out 0 notes whose lists cannot change. Lists refreshed: 1 note written by the Dataview Serializer.'
        )
    }, 60_000)

    // Issue 231: the center shows the count of the serializer in plain words.
    test('the refresh shows the notes done against the notes found, and never a count that goes backwards', async () => {
        await using stores = await makeMemoryStores()
        let release = (): void => {}
        const hold = new Promise<void>((resolve) => {
            release = resolve
        })
        const { center, asked } = await setUpAfter(stores, [], {
            hold,
            steps: [{ done: 2300, total: 7364, pass: 1, notes: 7364 }]
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        while (asked.length === 0) {
            await Bun.sleep(10)
        }

        const { refreshing } = center.state
        expect(refreshing).toBeDefined()
        if (refreshing !== undefined) {
            const at = (extra: object): string =>
                refreshingText(
                    { ...refreshing, ...extra },
                    new Date(refreshing.startedAt.getTime() + 5_000)
                )
            expect(at({})).toBe('Updating the lists in your notes: 2,300 of 7,364 · 5 s…')
            // A later pass checks again: a plain line, no count.
            expect(at({ pass: 2, done: 12 })).toBe(
                'Updating the lists in your notes: checking them again · 5 s…'
            )
        }
        release()
        await idle(center)
    }, 60_000)

    test('Stop stops the refresh: the notes not reached stay in the mark, and the log says it', async () => {
        await using stores = await makeMemoryStores()
        const owed: { value: boolean | readonly string[] } = { value: false }
        const { center, asked } = await setUpAfter(stores, [], { untilStopped: true, owed })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        while (asked.length === 0) {
            await Bun.sleep(10)
        }
        expect(center.stopRefresh()).toBe(true)
        expect(center.stopRefresh()).toBe(false)
        await idle(center)

        expect(owed.value).toEqual([PUBLIC_LIST])
        expect(center.state.refreshing).toBeUndefined()
        expect(center.state.log.map((line) => line.text)).toContain(
            'Update of the lists stopped by the author'
        )
        expect(center.stopRefresh()).toBe(false)
    }, 60_000)

    test('the Stop of the deploy stops the refresh of the lists too', async () => {
        await using stores = await makeMemoryStores()
        const owed: { value: boolean | readonly string[] } = { value: false }
        const { center, asked } = await setUpAfter(stores, [], { untilStopped: true, owed })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        while (asked.length === 0) {
            await Bun.sleep(10)
        }

        center.stopDeploy()
        await idle(center)

        expect(owed.value).toEqual([PUBLIC_LIST])
    }, 60_000)

    // Review of issue 231: no test read the mark while the serializer works.
    test('while the serializer works, the mark holds the notes that the refresh asked', async () => {
        await using stores = await makeMemoryStores()
        const owed: { value: boolean | readonly string[] } = { value: false }
        let release = (): void => {}
        const hold = new Promise<void>((resolve) => {
            release = resolve
        })
        const { center, asked } = await setUpAfter(stores, [], { hold, owed })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        while (asked.length === 0) {
            await Bun.sleep(10)
        }

        // A crash now leaves these notes, not every note.
        expect(owed.value).toEqual([PUBLIC_LIST])
        release()
        await idle(center)
    }, 60_000)

    // Review of issue 231: the wait for Obsidian ignored the Stop.
    test('Stop during the wait for Obsidian ends the refresh at once: nothing is asked, the mark stays', async () => {
        await using stores = await makeMemoryStores()
        const owed: { value: boolean | readonly string[] } = { value: false }
        let release = (): void => {}
        const indexHold = new Promise<void>((resolve) => {
            release = resolve
        })
        const { center, asked, events } = await setUpAfter(stores, [], { indexHold, owed })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        while (!events.some((event) => event.startsWith('indexed'))) {
            await Bun.sleep(10)
        }
        // Obsidian answers 2 s later, so a refresh that ignores the Stop goes on.
        setTimeout(() => {
            release()
        }, 2000)

        expect(center.stopRefresh()).toBe(true)
        const started = performance.now()
        await idle(center)

        expect(performance.now() - started).toBeLessThan(1000)
        expect(asked).toEqual([])
        expect(owed.value).toBe(true)
        expect(center.state.report?.lists?.refreshProblems).toEqual([
            {
                path: '',
                message: 'the update of the lists was stopped: it goes on at the next publication'
            }
        ])
    }, 60_000)

    // Review of issue 231: a takedown during the refresh wrote the state
    // property, and the end of the refresh then cleared the mark.
    test('a takedown during the refresh leaves the mark set: the refresh does not cover it', async () => {
        await using stores = await makeMemoryStores()
        // Every value that the center saves in the mark, in order.
        const saved: (boolean | readonly string[])[] = []
        let mark: boolean | readonly string[] = false
        const owed = {
            get value(): boolean | readonly string[] {
                return mark
            },
            set value(value: boolean | readonly string[]) {
                saved.push(value)
                mark = value
            }
        }
        let release = (): void => {}
        const hold = new Promise<void>((resolve) => {
            release = resolve
        })
        const links: NoteLinks = {
            resolve: () => '10 Garden/Other.md',
            linksOf: () => new Set(),
            tagsOf: () => new Set(['#garden'])
        }
        const { center, asked } = await setUpAfter(stores, [], { hold, owed, links })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        while (asked.length === 0) {
            await Bun.sleep(10)
        }

        await center.takedown([NOTE])
        expect(owed.value).toBe(true)
        release()
        await idle(center)

        expect(center.state.error).toBeUndefined()
        // Set at the publication, the notes asked, set by the takedown, and
        // kept set at the end of the refresh that the takedown came into.
        expect(saved.slice(0, 4)).toEqual([true, [PUBLIC_LIST], true, true])
        // The next refresh after a run covers the takedown: it asks every note.
        expect(asked).toHaveLength(2)
        const counts = center.state.log
            .map((line) => line.text)
            .filter((text) => text.startsWith('Lists after the run'))
        expect(counts.at(-1)).toContain(OWED_REFRESH_TEXT)
        expect(owed.value).toBe(false)
    }, 60_000)

    // Rule 23: a device that cannot be made shows a plain line; the detail goes to the console.
    test('a device that cannot be made for the refresh gives a plain line, and the detail to the console', async () => {
        await using stores = await makeMemoryStores()
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const setup: { center?: PublicationCenter } = {}
            const { center } = await setUpAfter(stores, [], {
                deviceThrows: () => setup.center?.state.activity === 'refreshing the lists'
            })
            setup.center = center
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

            await center.publish()
            await idle(center)

            const shown = [
                ...center.state.log.map((line) => line.text),
                ...(center.state.report?.lists?.refreshProblems ?? []).map((one) => one.message)
            ]
            expect(shown.some((text) => text.includes('EACCES'))).toBe(false)
            expect(center.state.report?.lists?.refreshProblems).toEqual([
                {
                    path: '',
                    message: 'the update of the lists could not start: they stay as they are'
                }
            ])
            expect(warn.mock.calls.some((call) => String(call[0]).includes('EACCES'))).toBe(true)
        } finally {
            warn.mockRestore()
        }
    }, 60_000)

    // Rule 23: the center shows no internal term about the refresh.
    test('no message about the refresh that the center can show has an internal term', async () => {
        const START = new Date(Date.UTC(2031, 3, 1, 8, 0, 0))
        const INTERNAL =
            /refreshNotes|outcome|unsettled|stalePaths|resolvedPath|not-run|issue \d|\bR\d|quer(y|ies)|\bapi\b|signal|abort|undefined|\bnull\b|public_note|dataview-|Error:|\bpass\b/iu
        const texts: string[] = [
            OWED_REFRESH_TEXT,
            refreshingText({ startedAt: START }, START),
            refreshingText({ startedAt: START, notes: 7364, done: 2300, pass: 1 }, START),
            refreshingText({ startedAt: START, notes: 7364, done: 20, pass: 2 }, START),
            listsAfterRunText({ listsRefreshed: [], refreshProblems: [] }),
            listsAfterRunText({
                listsRefreshed: [NOTE],
                refreshProblems: [{ path: '', message: TIME_LIMIT }],
                asked: 3,
                leftOut: 1,
                continued: 2
            }),
            TIME_LIMIT
        ]
        const plain = (text: string): string => text.replaceAll(/"[^"]*"/gu, '')
        // The messages of a refresh that runs through the center.
        await using stores = await makeMemoryStores()
        const { center } = await setUpAfter(stores, [NOTE], { untilStopped: true })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await Bun.sleep(300)
        center.stopRefresh()
        await idle(center)
        texts.push(
            ...center.state.log
                .map((line) => line.text)
                .filter((text) => /^(Lists|Update|Asked)/u.test(text))
        )
        for (const problem of center.state.report?.lists?.refreshProblems ?? []) {
            texts.push(problem.message)
        }
        const lists = center.state.report?.lists
        if (lists !== undefined) {
            texts.push(listsAfterRunText(lists))
        }

        for (const text of texts) {
            expect(plain(text)).not.toMatch(INTERNAL)
        }
    }, 60_000)

    test('the result of the refresh after a run is one line: the notes written, the others by reason', () => {
        const START = new Date(Date.UTC(2031, 3, 1, 8, 0, 0))
        expect(refreshingText({ startedAt: START }, START)).toBe(
            'Updating the lists in your notes: finding the notes · 0 s…'
        )
        expect(listsAfterRunText({ listsRefreshed: [], refreshProblems: [] })).toBe(
            'Lists refreshed: no list needed a change.'
        )
        const late =
            'the Dataview Serializer made no progress for 2 min, so the update was stopped before this note: it goes on at the next publication'
        expect(
            listsAfterRunText({
                listsRefreshed: [NOTE],
                refreshProblems: [
                    { path: SECOND, message: late },
                    { path: PLAN, message: late },
                    { path: NEW_BED, message: 'a list of this note could not be updated' }
                ]
            })
        ).toBe(
            `Lists refreshed: 1 note written by the Dataview Serializer. Lists not refreshed: ${late} (2 notes); a list of this note could not be updated (1 note).`
        )
        expect(
            listsAfterRunText({
                listsRefreshed: [],
                refreshProblems: [
                    {
                        path: '',
                        message:
                            'the update of the lists stopped on an error: they stay as they are'
                    }
                ]
            })
        ).toBe(
            'Lists not refreshed: the update of the lists stopped on an error: they stay as they are.'
        )
    })

    test('a note that Obsidian has not read in time is reported, and the refresh still runs', async () => {
        await using stores = await makeMemoryStores()
        const { center, asked } = await setUpAfter(stores, [NOTE])
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await idle(center)

        expect(asked).toEqual([[PUBLIC_LIST]])
        expect(center.state.report?.lists?.refreshProblems).toEqual([
            {
                path: NOTE,
                message: expect.stringContaining(
                    'Obsidian had not yet seen the new publication state of this note'
                ) as string
            }
        ])
    }, 60_000)

    test('a published note that the refresh wrote is a changed note at the next check', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUpAfter(stores)
        await center.check()
        center.choose((queue, choices) =>
            toggleRow(queue, toggleRow(queue, choices, NOTE), PUBLIC_LIST)
        )
        await center.publish()
        await idle(center)
        expect(refreshedOf(center)).toEqual([PUBLIC_LIST])
        expect(center.state.log.map((line) => line.text)).toContain(
            `Lists refreshed by the Dataview Serializer: "${PUBLIC_LIST}"`
        )

        await center.check()

        expect(center.state.queue?.changed).toContain(PUBLIC_LIST)
    }, 60_000)

    test('the deploy and the answer of an agent do not wait for the refresh after the run', async () => {
        await using stores = await makeMemoryStores()
        let release = (): void => undefined
        const hold = new Promise<void>((resolve) => {
            release = resolve
        })
        const { center, asked, deploys } = await setUpAfter(stores, [], { hold })
        await center.check()
        const planned = JSON.parse(
            (await center.serve({ tool: 'plan', include: [NOTE], hold: [], remove: [], pair: [] }))
                .output
        ) as { id: string }

        const outcome = await center.serve({ tool: 'publish', plan: planned.id })

        expect(outcome.deploy).toBeDefined()
        expect(deploys).toEqual([{ push: 'ok', takedown: false }])
        expect(center.state.report?.lists).toBeUndefined()
        expect(center.state.activity).toBe('refreshing the lists')
        release()
        while (center.state.activity !== 'idle') {
            await Bun.sleep(10)
        }
        expect(asked).toEqual([[PUBLIC_LIST]])
        expect(center.state.report?.lists?.listsRefreshed).toEqual([PUBLIC_LIST])
    }, 60_000)

    test('only the notes whose list can change are asked, and the report and the log count them (R131)', async () => {
        await using stores = await makeMemoryStores()
        const SEED_LIST = '50 Field guide/Queries/Seed notes.md'
        const FROST_LIST = '50 Field guide/Queries/Frost notes.md'
        const SEEDS = '10 Garden/Seed library.md'
        const OTHER = '10 Garden/Other.md'
        const query = (target: string): string =>
            `# A list

<!-- QueryToSerialize: LIST FROM #garden AND [[${target}]] WHERE public_note = true SORT file.name ASC -->
<!-- SerializedQuery END -->
`
        // The note that the run publishes links to the seed library only.
        const links: NoteLinks = {
            resolve: (link) => (link === 'Seed library' ? SEEDS : OTHER),
            linksOf: (path) => new Set(path === NOTE ? [SEEDS] : []),
            // Every written note carries the tag of the queries.
            tagsOf: () => new Set(['#garden'])
        }
        const { center, asked, vault } = await setUpAfter(stores, [], { links })
        await writeFile(join(vault, SEED_LIST), query('Seed library'))
        await writeFile(join(vault, FROST_LIST), query('Other'))
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await idle(center)

        // The list whose query names a folder is always asked.
        expect(asked).toEqual([[PUBLIC_LIST, SEED_LIST]])
        const lists = center.state.report?.lists
        expect(lists?.asked).toBe(2)
        expect(lists?.leftOut).toBe(1)
        expect(lists === undefined ? undefined : listsAfterRunText(lists)).toBe(
            'Asked the Dataview Serializer about 2 notes; left out 1 note whose lists cannot change. Lists refreshed: 2 notes written by the Dataview Serializer.'
        )
        expect(center.state.log.map((line) => line.text)).toContain(
            'Lists after the run: 2 notes asked, 1 note left out (no note whose publication state the run changed links to the note that their list names)'
        )
    }, 60_000)

    // Issue 186: the notes with a list and the shapes of their lists come from
    // the index of facts, so the refresh reads only the notes that it asks.
    test('the refresh after a run reads only the notes that it asks, from the index of facts (issue 186)', async () => {
        await using stores = await makeMemoryStores()
        const SEED_LIST = '50 Field guide/Queries/Seed notes.md'
        const FROST_LIST = '50 Field guide/Queries/Frost notes.md'
        const SEEDS = '10 Garden/Seed library.md'
        const query = (target: string): string =>
            `# A list

<!-- QueryToSerialize: LIST FROM #garden AND [[${target}]] WHERE public_note = true SORT file.name ASC -->
<!-- SerializedQuery END -->
`
        const links: NoteLinks = {
            resolve: (link) => (link === 'Seed library' ? SEEDS : '10 Garden/Other.md'),
            linksOf: (path) => new Set(path === NOTE ? [SEEDS] : []),
            tagsOf: () => new Set(['#garden'])
        }
        const readsAtCall: string[][] = []
        const { center, asked, vault, device } = await setUpAfter(stores, [], {
            links,
            readsAtCall,
            racyMargin: TEST_RACY_MARGIN
        })
        await writeFile(join(vault, SEED_LIST), query('Seed library'))
        await writeFile(join(vault, FROST_LIST), query('Other'))
        // Older than the racy margin of a check (R121): the check keeps their facts in the index.
        await pastTestRacyMargin(device())
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await idle(center)

        expect(asked).toEqual([[PUBLIC_LIST, SEED_LIST]])
        // The list left out is not read, nor any note with no list; the
        // published note is read by the index of facts, for its new property.
        const read = [...new Set(readsAtCall[0])].filter((path) => path !== NOTE)
        expect(sortByCodePoint(read)).toEqual([PUBLIC_LIST, SEED_LIST])
        expect(center.state.report?.lists?.leftOut).toBe(1)
    }, 60_000)

    describe('the mark of an owed refresh (R131)', () => {
        const SEED_LIST = '50 Field guide/Queries/Seed notes.md'
        // No written note links to the note that the query of SEED_LIST names.
        const links: NoteLinks = {
            resolve: () => '10 Garden/Other.md',
            linksOf: () => new Set(),
            tagsOf: () => new Set(['#garden'])
        }
        const OTHER_LIST = '50 Field guide/Queries/Other notes.md'
        const SAFE_LINE =
            '<!-- QueryToSerialize: LIST FROM #garden AND [[Other]] WHERE public_note -->\n'
        const OWED_TEXT =
            'An earlier refresh after a run did not run to its end, so every note was asked.'

        async function setUpOwed(
            stores: TestStores,
            owed: { value: boolean | readonly string[] },
            extra: {
                timesOut?: { value: boolean }
                stops?: { value: readonly string[] | undefined }
                noSerializer?: boolean
                broken?: string
            } = {}
        ): Promise<Awaited<ReturnType<typeof setUpAfter>>> {
            const setup = await setUpAfter(stores, [], { links, owed, ...extra })
            await writeFile(
                join(setup.vault, SEED_LIST),
                '<!-- QueryToSerialize: LIST FROM #garden AND [[Other]] WHERE public_note -->\n'
            )
            await setup.center.check()
            setup.center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            return setup
        }

        test('a whole refresh clears the mark and asks only the notes whose list can change', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const { center, asked } = await setUpOwed(stores, owed)

            await center.publish()
            await idle(center)

            expect(asked).toEqual([[PUBLIC_LIST]])
            expect(owed.value).toBe(false)
            expect(center.state.report?.lists?.owed).toBeUndefined()
        }, 60_000)

        test('a refresh that the time limit ended leaves the notes that it asked in the mark, not every note', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const timesOut = { value: true }
            const { center, asked } = await setUpOwed(stores, owed, { timesOut })

            await center.publish()
            await idle(center)
            expect(owed.value).toEqual([PUBLIC_LIST])
            asked.length = 0
            timesOut.value = false

            await center.serve({ tool: 'unpublish', paths: [NOTE] })
            await idle(center)

            expect(asked).toEqual([[PUBLIC_LIST]])
            expect(owed.value).toBe(false)
            expect(center.state.report?.lists?.owed).toBeUndefined()
        }, 60_000)

        test('a mark set at the start (a restart in between) makes the refresh ask every note', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: true }
            const { center, asked } = await setUpOwed(stores, owed)

            await center.publish()
            await idle(center)

            expect(asked).toEqual([[PUBLIC_LIST, SEED_LIST]])
            const lists = center.state.report?.lists
            expect(lists?.owed).toBe(true)
            expect(lists === undefined ? '' : listsAfterRunText(lists)).toStartWith(OWED_TEXT)
            expect(owed.value).toBe(false)
        }, 60_000)

        // Issue 231: a refresh that stopped at its limit left the mark, and the mark made
        // every note asked again, so the next run ran 11 minutes again.
        test('a refresh that stops at its limit keeps the notes still to do, and the next run asks only those', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: true }
            const stops = { value: [SEED_LIST] as readonly string[] | undefined }
            const { center, asked, vault } = await setUpOwed(stores, owed, { stops })
            await writeFile(join(vault, OTHER_LIST), SAFE_LINE)
            await center.check()

            await center.publish()
            await idle(center)
            expect(asked).toEqual([[OTHER_LIST, PUBLIC_LIST, SEED_LIST]])
            expect(owed.value).toEqual([SEED_LIST])
            asked.length = 0
            stops.value = undefined

            await center.serve({ tool: 'unpublish', paths: [NOTE] })
            await idle(center)

            // The note of the rule, plus the rest of the earlier refresh: not the other note.
            expect(asked).toEqual([[PUBLIC_LIST, SEED_LIST]])
            expect(center.state.report?.lists?.owed).toBeUndefined()
            expect(owed.value).toBe(false)
        }, 60_000)

        test('the rest of an earlier refresh is asked with the notes of the rule, and the mark is cleared only when all are refreshed', async () => {
            await using stores = await makeMemoryStores()
            const owed = { value: [SEED_LIST] as boolean | readonly string[] }
            const stops = { value: [SEED_LIST] as readonly string[] | undefined }
            const { center, asked } = await setUpOwed(stores, owed, { stops })

            await center.publish()
            await idle(center)

            // The mark is a list: the notes of the rule are asked, and the rest with them.
            expect(asked).toEqual([[PUBLIC_LIST, SEED_LIST]])
            expect(owed.value).toEqual([SEED_LIST])
        }, 60_000)

        // Review of issue 186: the mark says that a refresh did not run to its
        // end, not that a note had a problem.
        test('a note whose query always fails clears the mark, and the next refresh asks only the notes of the rule', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: true }
            const { center, asked } = await setUpOwed(stores, owed, { broken: SEED_LIST })

            await center.publish()
            await idle(center)
            expect(asked).toEqual([[PUBLIC_LIST, SEED_LIST]])
            expect(center.state.report?.lists?.refreshProblems).toContainEqual({
                path: SEED_LIST,
                message: 'a query failed: LIST FROM: syntax error'
            })
            expect(owed.value).toBe(false)
            asked.length = 0

            await center.serve({ tool: 'unpublish', paths: [NOTE] })
            await idle(center)

            expect(asked).toEqual([[PUBLIC_LIST]])
            expect(center.state.report?.lists?.owed).toBeUndefined()
            expect(owed.value).toBe(false)
        }, 60_000)

        test('a refresh that throws leaves the mark', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const setup = await setUpAfter(stores, [], { links, owed, indexThrows: true })
            await setup.center.check()
            setup.center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

            await setup.center.publish()
            await idle(setup.center)

            expect(owed.value).toBe(true)
        }, 60_000)

        test('a written note that Obsidian has not read in time leaves the mark', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const setup = await setUpAfter(stores, [NOTE], { links, owed })
            await setup.center.check()
            setup.center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

            await setup.center.publish()
            await idle(setup.center)

            expect(owed.value).toBe(true)
        }, 60_000)

        test('a run with no serializer leaves the mark', async () => {
            await using stores = await makeMemoryStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const { center } = await setUpOwed(stores, owed, { noSerializer: true })

            await center.publish()
            await idle(center)

            expect(center.state.error).toBeUndefined()
            expect(owed.value).toBe(true)
        }, 60_000)
    })

    test('when Obsidian does not know the links of a written note, every note is asked, and the log says why (R131)', async () => {
        await using stores = await makeMemoryStores()
        const SEED_LIST = '50 Field guide/Queries/Seed notes.md'
        const links: NoteLinks = {
            resolve: () => '10 Garden/Other.md',
            linksOf: (path) => (path === NOTE ? undefined : new Set()),
            tagsOf: () => new Set(['#garden'])
        }
        const { center, asked, vault } = await setUpAfter(stores, [], { links })
        await writeFile(
            join(vault, SEED_LIST),
            '<!-- QueryToSerialize: LIST FROM #garden AND [[Other]] WHERE public_note -->\n'
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await idle(center)

        expect(asked).toEqual([[PUBLIC_LIST, SEED_LIST]])
        const log = center.state.log.map((line) => line.text)
        expect(log).toContain(
            `Lists after the run: 2 notes asked, 0 notes left out: Obsidian does not know for sure the links of "${NOTE}", whose publication state the run changed, so every note was asked`
        )
        expect(log.some((text) => text.includes('no note whose'))).toBe(false)
    }, 60_000)

    test('a refresh that throws is reported, and the deploy starts', async () => {
        await using stores = await makeMemoryStores()
        const { center, deploys } = await setUpAfter(stores, [], { indexThrows: true })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await idle(center)

        expect(deploys).toEqual([{ push: 'ok', takedown: false }])
        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.lists?.refreshProblems).toContainEqual({
            path: '',
            message: 'the update of the lists stopped on an error: they stay as they are'
        })
    }, 60_000)
})
