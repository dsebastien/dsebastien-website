import { describe, expect, test } from 'bun:test'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeMemoryStores } from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { setTicks, toggleRow, REMOVAL_FAILED, toggleRemoval } from '../publishing/center.ts'
import { deployCommandOf, reportOfNothing } from '../publishing/deploy.ts'
import type { PublicationCenter } from './center.ts'
import { CANCEL_TOO_LATE } from './center.ts'
import { STOP_ASKED } from '../publishing/progress-view.ts'
import {
    NOTE,
    SECOND,
    NEW_BED,
    git,
    statOf,
    setUp,
    renameNote,
    fakeDeploy,
    deployEnd,
    live,
    deployAsked,
    memoryRecord
} from './center-test-setup.ts'
import type { Setup } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): one Publish for add, update and
// remove, Cancel, the ticks made during a run, and the rows. It runs the operations of the logic
// on a device with the content store in memory (`makeMemoryStores()`, issue 247): a copy of the
// fixture vault, a copy of the content store and an attachment storage made for the test. The set-
// up is in `center-test-setup.ts`.

describe('one Publish for add, update and remove (issue 224)', () => {
    test('a removal ticked from the row menu goes with the ticked notes at the click, and one deploy with the removal follows', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { copy, center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        fake.runs.length = 0
        center.choose((queue, choices) =>
            toggleRemoval(queue, toggleRow(queue, choices, SECOND), NOTE)
        )
        expect(center.label()).toBe('Publish: 1 new · Remove 1')

        await center.publish()
        await deployEnd(center)

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report : undefined
        expect(report?.report.published).toEqual([SECOND])
        expect(report?.removals?.takenDown).toEqual([NOTE])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(true)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: true }])
        expect(state.choices.takeDown ?? []).toEqual([])
        expect(state.queue?.new).toContain(NOTE)
        expect(center.label()).toBe('Nothing to publish')
    }, 60_000)

    test('a click with removals only removes the notes, and deploys once with the removal', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { copy, center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await center.publish()
        await deployEnd(center)
        fake.runs.length = 0
        center.choose((queue, choices) => toggleRemoval(queue, choices, SECOND))
        expect(center.label()).toBe('Remove 1')

        await center.publish()
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(false)
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(true)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: true }])
        expect(center.state.queue?.new).toEqual(expect.arrayContaining([SECOND]) as string[])
    }, 60_000)

    test('a changed note ticked for a removal is not updated: it leaves the site', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        center.choose((queue, choices) => toggleRemoval(queue, choices, NOTE))
        expect(center.label()).toBe('Remove 1')

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)
})

describe('a note whose properties the site cannot read (issue 224)', () => {
    const BROKEN = '---\ntags: garden\ntitle: Frost\ntags: soil\n---\nThe text.\n'
    const LINE = 'The properties cannot be read: line 4 has a second `tags`.'
    const MOVED_BROKEN = '10 Garden/Frost dates moved.md'

    test('a check shows the note with its line, its box cannot be ticked, and a fix gives the box back', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await writeFile(join(vault, NOTE), BROKEN)
        await center.check()

        expect(center.state.choices.blocked?.get(NOTE)).toBe(LINE)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        expect(center.label()).toBe('Nothing to publish')

        await writeFile(join(vault, NOTE), '---\ntags: garden\n---\nThe text.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        for (let wait = 0; wait < 200 && center.state.choices.blocked !== undefined; wait += 1) {
            await Bun.sleep(5)
        }

        expect(center.state.choices.blocked).toBeUndefined()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        expect(center.label()).toBe('Publish: 1 new')
    }, 60_000)

    test('a ticked note broken and renamed after the check is left out at its new path', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await writeFile(join(vault, NOTE), BROKEN)
        await renameNote(vault, center, NOTE, MOVED_BROKEN)

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', MOVED_BROKEN)).exists()).toBe(false)
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(true)
    }, 60_000)

    test('a ticked note broken after the check is left out at the click with one plain line, and the others go', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        // An edit whose event Obsidian never sent.
        await writeFile(join(vault, NOTE), BROKEN)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report : undefined
        expect(report?.report.published).toEqual([SECOND])
        expect(report?.leftOut).toEqual([`"${NOTE}" was not published. ${LINE}`])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)
})

describe('Cancel until the push (issue 224)', () => {
    test('a Cancel before the push leaves the copy and the site as they were, with no message, and the ticks stay', async () => {
        await using stores = await makeMemoryStores()
        const holder: { center?: PublicationCenter; cancels: number } = { cancels: 1 }
        const { copy, center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            local: {
                ...device.local,
                // The author clicks Cancel while the publication is prepared.
                save: async (id: string, record: string) => {
                    await device.local.save(id, record)
                    if (holder.cancels > 0) {
                        holder.cancels -= 1
                        holder.center?.cancel()
                    }
                }
            }
        }))
        holder.center = center
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.failure).toBeUndefined()
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(center.label()).toBe('Publish: 1 new')
        expect(state.log.map((line) => line.text)).toContain(
            'Publication cancelled: nothing left the vault'
        )

        // The next click publishes the ticks.
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(true)
    }, 60_000)

    test('a Cancel after the removals of the click pushed still keeps the publication part in the vault', async () => {
        await using stores = await makeMemoryStores()
        const holder: { center?: PublicationCenter; armed: boolean; answer?: boolean | undefined } =
            {
                armed: false
            }
        const { copy, center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            local: {
                ...device.local,
                // The author clicks Cancel while the publication part is prepared.
                save: async (id: string, record: string) => {
                    await device.local.save(id, record)
                    if (holder.armed) {
                        holder.armed = false
                        holder.answer = holder.center?.cancel()
                    }
                }
            }
        }))
        holder.center = center
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) =>
            toggleRemoval(queue, toggleRow(queue, choices, SECOND), NOTE)
        )
        holder.armed = true

        await center.publish()

        expect(holder.answer).toBe(true)
        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(false)
    }, 60_000)

    test('a Cancel while the push is on its way stops the deploy that follows it, with one plain line', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const holder: { center?: PublicationCenter; answer?: boolean | undefined } = {}
        const { center } = await setUp(stores, true, fake.deploy, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                commitAndPush: async (...args) => {
                    holder.answer = holder.center?.cancel()
                    await device.store.commitAndPush(...args)
                }
            }
        }))
        holder.center = center
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployAsked(fake)

        expect(holder.answer).toBe(true)
        expect(center.state.stopNote).toBe(STOP_ASKED)
        expect(center.state.log.map((line) => line.text)).toContain(CANCEL_TOO_LATE)
        fake.release()
        await deployEnd(center)
    }, 60_000)

    test('a Cancel after the push stops the deploy', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const record = memoryRecord()
        const { center } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            record: () => record
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployAsked(fake)

        expect(center.cancel()).toBe(true)

        expect(center.state.stopNote).toBe(STOP_ASKED)
        fake.release()
        await deployEnd(center)
    }, 60_000)
})

describe('the lists never lock (issue 224)', () => {
    test('a tick made while a publication runs goes out in a publication that follows by itself', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const publishing = center.publish()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await publishing
        for (let wait = 0; wait < 400 && started.length < 2; wait += 1) {
            await Bun.sleep(10)
        }
        while (center.state.activity !== 'idle') {
            await Bun.sleep(10)
        }

        expect(started).toEqual(['Publish: 1 new', 'Publish: 1 new'])
        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(true)
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(true)
        expect(center.label()).toBe('Nothing to publish')
    }, 60_000)

    test('a publication with no tick made during it is followed by nothing', async () => {
        await using stores = await makeMemoryStores()
        const { center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await Bun.sleep(50)

        expect(started).toEqual(['Publish: 1 new'])
    }, 60_000)
})

describe('the publication that follows a run takes only the ticks made during it (issue 224)', () => {
    const RAIN = '10 Garden/Rain barrel.md'
    const BEANS = '10 Garden/Bean trellis.md'
    const EDITED = [SECOND, RAIN, BEANS]

    /** A center whose push first runs what the test gives, once: what the author does during the run. */
    async function duringRun(stores: TestStores): Promise<
        Setup & {
            during: { act?: (() => Promise<void>) | undefined; fails?: boolean }
        }
    > {
        const during: { act?: (() => Promise<void>) | undefined; fails?: boolean } = {}
        const setup = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                commitAndPush: async (...args) => {
                    const act = during.act
                    during.act = undefined
                    await act?.()
                    if (during.fails === true) {
                        throw new Error('fatal: unable to access the remote: connection refused')
                    }
                    await device.store.commitAndPush(...args)
                }
            }
        }))
        await writeFile(join(setup.vault, NEW_BED), '# A new bed\n', 'utf8')
        await setup.center.check()
        setup.center.choose((queue, choices) => setTicks(queue, choices, EDITED, true))
        await setup.center.publish()
        setup.started.length = 0
        return { ...setup, during }
    }

    async function edit(vault: string, center: PublicationCenter): Promise<void> {
        for (const path of EDITED) {
            await appendFile(join(vault, path), 'A paragraph written during the run.\n')
            center.noteChanged(path, await statOf(vault, path))
        }
    }

    async function settled(center: PublicationCenter): Promise<void> {
        await Bun.sleep(50)
        while (center.state.activity !== 'idle') {
            await Bun.sleep(10)
        }
    }

    test('a tick during the run publishes only that note; the changed notes stay ticked for later', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center, started, during } = await duringRun(stores)
        during.act = async () => {
            await edit(vault, center)
            center.choose((queue, choices) => toggleRow(queue, choices, NEW_BED))
        }
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        for (let wait = 0; wait < 400 && started.length < 2; wait += 1) {
            await Bun.sleep(10)
        }
        await settled(center)

        expect(center.state.error).toBeUndefined()
        expect(started).toEqual(['Publish: 1 new', 'Publish: 1 new'])
        expect(await Bun.file(join(copy, 'notes', NEW_BED)).exists()).toBe(true)
        for (const path of EDITED) {
            expect(await readFile(join(copy, 'notes', path), 'utf8')).not.toContain(
                'during the run'
            )
        }
        // No check after a run (issue 232, S4): the edits show at the next check.
        await center.check()
        expect(center.plan()?.update).toEqual(expect.arrayContaining(EDITED) as string[])
    }, 60_000)

    test('an untick during the run starts no publication', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center, started, during } = await duringRun(stores)
        during.act = async () => {
            await edit(vault, center)
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        }
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await settled(center)

        expect(started).toEqual(['Publish: 1 new'])
        await center.check()
        expect(center.plan()?.update).toEqual(expect.arrayContaining(EDITED) as string[])
    }, 60_000)

    test('a failed run starts no publication for the ticks made during it', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center, started, during } = await duringRun(stores)
        during.fails = true
        during.act = () => {
            center.choose((queue, choices) => toggleRow(queue, choices, NEW_BED))
            return Promise.resolve()
        }
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await settled(center)

        expect(started).toEqual(['Publish: 1 new'])
        expect(await Bun.file(join(copy, 'notes', NEW_BED)).exists()).toBe(false)
    }, 60_000)

    test('a cancelled run starts no publication for the ticks made during it', async () => {
        await using stores = await makeMemoryStores()
        const holder: { center?: PublicationCenter; armed: boolean } = { armed: false }
        const { vault, copy, center, started } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            (device) => ({
                ...device,
                local: {
                    ...device.local,
                    save: async (id: string, record: string) => {
                        await device.local.save(id, record)
                        if (holder.armed) {
                            holder.armed = false
                            holder.center?.choose((queue, choices) =>
                                toggleRow(queue, choices, NEW_BED)
                            )
                            holder.center?.cancel()
                        }
                    }
                }
            })
        )
        holder.center = center
        await writeFile(join(vault, NEW_BED), '# A new bed\n', 'utf8')
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        holder.armed = true

        await center.publish()
        await settled(center)

        expect(started).toEqual(['Publish: 1 new'])
        expect(await Bun.file(join(copy, 'notes', NEW_BED)).exists()).toBe(false)
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)
})

describe('the rows show each action at once (issue 224)', () => {
    test('a ticked removal shows among the new notes while it runs, and the check confirms it', async () => {
        await using stores = await makeMemoryStores()
        const holder: { center?: PublicationCenter; seen: string[][] } = { seen: [] }
        const { center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                commitAndPush: async (...args) => {
                    holder.seen.push([...(holder.center?.rowsInProgress().removing ?? [])])
                    await device.store.commitAndPush(...args)
                }
            }
        }))
        holder.center = center
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) => toggleRemoval(queue, choices, NOTE))
        holder.seen.length = 0

        await center.publish()

        expect(holder.seen).toEqual([[NOTE]])
        expect([...center.rowsInProgress().removing]).toEqual([])
        expect(center.state.queue?.new).toContain(NOTE)
    }, 60_000)

    test('with no deployment set, the in-progress mark of the published rows goes when the run ends', async () => {
        await using stores = await makeMemoryStores()
        const command = deployCommandOf(
            {
                siteCode: '',
                target: '',
                envFile: '',
                bun: '',
                contentStore: '/stores/copy',
                attachments: '/stores/attachments'
            },
            false,
            false
        )
        const notSet = 'error' in command ? command.error : 'set'
        const fake = fakeDeploy((kind) => reportOfNothing(notSet, kind))
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)

        expect(fake.runs.length).toBe(1)
        expect([...center.rowsInProgress().publishing]).toEqual([])
    }, 60_000)

    test('with no deploy at all, the in-progress mark of the published rows goes when the run ends', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect([...center.rowsInProgress().publishing]).toEqual([])
    }, 60_000)

    test('a removal that fails goes back to its row with one plain line, and its tick stays', async () => {
        await using stores = await makeMemoryStores()
        const fails = { armed: false }
        const { center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                commitAndPush: async (...args) => {
                    if (fails.armed) {
                        throw new Error('fatal: unable to access the remote: connection refused')
                    }
                    await device.store.commitAndPush(...args)
                }
            }
        }))
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) => toggleRemoval(queue, choices, NOTE))
        fails.armed = true

        await center.publish()

        expect(center.state.error).toBe(REMOVAL_FAILED)
        expect([...center.rowsInProgress().failed]).toEqual([NOTE])
        expect(center.label()).toBe('Remove 1')
    }, 60_000)
})
