import { describe, expect, test } from 'bun:test'
import { appendFile, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    ageVault,
    FIXTURE_NOTE_TYPES,
    sealHead,
    makeMemoryStores,
    pastTestRacyMargin,
    testDevice,
    TEST_RACY_MARGIN,
    testPull,
    withTestRacyMargin
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import { reviewProposal as reviewProposalOf, reviewStoreSetting } from '../publishing/tool.ts'
import { fileNoteTypes, fileNoteTypesWithMatchingRules } from '../publishing/node/device.ts'
import { contentHash, sha256Hex } from '../publishing/hash.ts'
import { PublicationCenter, STALE_LISTS } from './center.ts'
import type { CenterHost, CheckProgress } from './center.ts'
import { FactIndex } from './fact-index.ts'
import type { FileTree } from './fact-index.ts'
import { compareCodePoints } from '../publishing/order.ts'
import type { Device, Vault } from '../publishing/ports.ts'
import {
    NOTE,
    SECOND,
    NEW_BED,
    PLAN,
    RAIN,
    git,
    statOf,
    setUp,
    renameNote,
    treeOf
} from './center-test-setup.ts'
import type { Setup } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the stored state of a check, a check
// with no change, and the index of facts. It runs the operations of the logic on a device with the
// content store in memory (`makeMemoryStores()`, issue 247): a copy of the fixture vault, a copy
// of the content store and an attachment storage made for the test. The set-up is in `center-test-
// setup.ts`.

describe('the stored state of a check in the publication center (issue 151, R121)', () => {
    /** The device of a restarted center, with the short margin of a racy time of a test: the waits are short. */
    function restartedDevice(stores: TestStores, vault: string, copy: string): Device {
        return testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            racyMargin: TEST_RACY_MARGIN
        })
    }

    /** A second center on the same folders: the plugin after a restart of Obsidian. */
    function restarted(stores: TestStores, vault: string, copy: string): PublicationCenter {
        let minute = 0
        let tick = 0
        return new PublicationCenter({
            // Every count reaches the state: a clock of ticks a second apart.
            ticks: () => (tick += 1000),
            device: () => restartedDevice(stores, vault, copy),
            pull: () => testPull({ contentStore: copy }),
            now: () => new Date(Date.UTC(2031, 3, 2, 8, minute++)),
            deviceName: 'garden-shed'
        })
    }

    /** The counts of the notes read of the checks of the center. */
    function counts(center: PublicationCenter): CheckProgress[] {
        const seen: CheckProgress[] = []
        center.subscribe(() => {
            const { progress } = center.state
            if (progress?.step === 'reading the notes' && seen.at(-1) !== progress) {
                seen.push(progress)
            }
        })
        return seen
    }

    test('a second check reads only the files that changed, with its counts, and a full check reads them all again', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy } = await setUp(stores)
        const center = restarted(stores, vault, copy)
        await ageVault(vault)
        // Past the margin of a racy time: the files get records (R121).
        await pastTestRacyMargin(restartedDevice(stores, vault, copy))
        const seen = counts(center)

        await center.check()
        const first = seen.at(-1)
        expect(first?.stored).toBe(0)
        expect(first?.read).toBe(first?.total)

        await writeFile(join(vault, NEW_BED), '# A new bed\n', 'utf8')
        await center.check()
        const second = seen.at(-1)
        expect(second?.read).toBe(1)
        expect(second?.stored).toBe((second?.total ?? 0) - 1)
        expect(center.state.queue?.new).toContain(NEW_BED)

        await center.fullCheck()
        const full = seen.at(-1)
        expect(full?.stored).toBe(0)
        expect(full?.read).toBe(full?.total)
        expect(center.state.log.some((line) => line.text === 'Full check started')).toBe(true)
    }, 120_000)

    /**
     * A center with two published notes whose file records are stored: the
     * check after the publication ran on files older than the margin.
     */
    async function publishedAndRecorded(stores: TestStores): Promise<{
        center: PublicationCenter
        vault: string
        copy: string
    }> {
        const { vault, copy } = await setUp(stores)
        const center = restarted(stores, vault, copy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()
        while (center.state.activity !== 'idle') {
            await Bun.sleep(10)
        }
        await ageVault(vault)
        await pastTestRacyMargin(restartedDevice(stores, vault, copy))
        await center.check()
        expect(center.state.queue?.unchanged).toEqual([SECOND, NOTE].sort())
        return { center, vault, copy }
    }

    test('an ignore of an agent on a published note with a file record names it in removes, and waits for the author (issue 207)', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await publishedAndRecorded(stores)

        const outcome = await center.serve({ tool: 'ignore', path: NOTE })

        const event = (
            JSON.parse(outcome.output) as { edit: { state: string; removes?: string[] } }
        ).edit
        expect(event.state).toBe('proposed')
        expect(event.removes).toEqual([NOTE])
    }, 120_000)

    test('the scans of an edit with the stored state give what a full read gives (issue 207)', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy } = await publishedAndRecorded(stores)
        const device = restartedDevice(stores, vault, copy)
        // The same device with no stored state: every scan reads every file.
        const local: Device['local'] = { ...device.local }
        Reflect.deleteProperty(local, 'loadCheckState')
        const fullRead: Device = { ...device, local }
        const both = async <T>(review: (one: Device) => Promise<T>): Promise<[T, T]> => [
            await review(device),
            await review(fullRead)
        ]

        // A deny that takes a published note away.
        const [deny, denyFull] = await both((one) =>
            reviewStoreSetting(one, { action: 'deny', path: '10 Garden' })
        )
        expect(deny.removes).toContain(NOTE)
        expect(deny).toEqual(denyFull)
        // An allow, with what it opens.
        const [allow, allowFull] = await both((one) =>
            reviewStoreSetting(one, { action: 'allow', path: '90 Locked Shed' })
        )
        expect(allow).toEqual(allowFull)
        // An ignore of a note: its scan reads the note with the property.
        await center.serve({ tool: 'ignore', path: SECOND })
        const proposal = center.state.queue?.proposals.find((one) => one.path === SECOND)
        if (proposal === undefined) throw new Error('no proposal of the ignore')
        const [ignore, ignoreFull] = await both((one) => reviewProposalOf(one, proposal.id))
        expect(ignore.removes).toEqual([SECOND])
        expect(ignore).toEqual(ignoreFull)
        // A note edited after the check: its record is not used.
        await writeFile(
            join(vault, NOTE),
            `---
publish_ignore: true
---
${await readFile(join(vault, NOTE), 'utf8')}`
        )
        const [edited, editedFull] = await both((one) =>
            reviewStoreSetting(one, { action: 'deny', path: '10 Garden' })
        )
        expect(edited).toEqual(editedFull)
        expect(edited).not.toEqual(deny)
    }, 180_000)

    test('a deny and an allow of the author take the notes from the file records, show their progress, and need no check after (issues 207, 220)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy } = await setUp(stores)
        const center = restarted(stores, vault, copy)
        await ageVault(vault)
        await pastTestRacyMargin(restartedDevice(stores, vault, copy))
        await center.check()
        /** The counts of the notes of each scan, with the activity that showed them. */
        const scans: { activity: string; progress: CheckProgress }[] = []
        center.subscribe(() => {
            const { progress, activity } = center.state
            if (
                progress?.step === 'reading the notes' &&
                progress.done === progress.total &&
                scans.at(-1)?.progress !== progress
            ) {
                scans.push({ activity, progress })
            }
        })

        const review = await center.reviewSetting({ action: 'deny', path: '10 Garden' })
        if (review === undefined) throw new Error(center.state.error)
        // The review shows what it does, and reads no note again.
        expect(scans.map((one) => one.activity)).toEqual(['reviewing', 'reviewing'])
        expect(scans.every((one) => one.progress.read === 0)).toBe(true)
        expect(scans[0]?.progress.stored).toBe(scans[0]?.progress.total)
        expect(center.state.progress).toBeUndefined()

        scans.length = 0
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()
        // The two scans of the change, and no check after it (issue 220): no note is read again.
        expect(scans).toHaveLength(2)
        expect(scans.every((one) => one.progress.read === 0)).toBe(true)
        const changed = scans.at(-1)?.progress
        expect(changed?.stored).toBe(changed?.total)

        scans.length = 0
        const back = await center.reviewSetting({ action: 'allow', path: '90 Locked Shed' })
        if (back === undefined) throw new Error(center.state.error)
        await center.changeSetting(back)
        // The allow of a folder that no check read reads the notes of the folder only.
        expect(scans).toHaveLength(4)
        const reopened = scans.at(-1)?.progress
        expect(reopened?.read).toBeGreaterThan(0)
        expect((reopened?.read ?? 0) + (reopened?.stored ?? 0)).toBe(reopened?.total ?? -1)
        expect(reopened?.stored ?? 0).toBeGreaterThan(reopened?.read ?? 0)
    }, 120_000)

    test('after a restart, the view gets the last known lists at once, marked, and the ticks made on them are kept by the check', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()
        const lists = center.state.queue

        const after = restarted(stores, vault, copy)
        const marked: { asOf: Date | undefined; activity: string }[] = []
        const stale: string[] = []
        after.subscribe(() => {
            const { listsAsOf, queue, activity } = after.state
            if (queue !== undefined && marked.length === 0) {
                marked.push({ asOf: listsAsOf, activity })
                // The status bar gives no state from the last known lists.
                stale.push(after.stateOf(NOTE).kind)
                // A tick on the last known lists, while the check runs.
                after.choose((known, choices) => toggleRow(known, choices, NOTE))
            }
        })
        await after.check()

        expect(marked[0]?.activity).toBe('checking')
        expect(stale).toEqual(['unknown'])
        expect(after.stateOf(NOTE).kind).toBe('new')
        expect(marked[0]?.asOf).toBeInstanceOf(Date)
        expect(after.state.queue).toEqual(lists)
        expect(after.state.listsAsOf).toBeUndefined()
        expect(after.state.choices.include).toContain(NOTE)
    }, 120_000)

    test('the ticks made before and during a check stay on their notes; a tick on a gone or guarded note is forgotten, with one console line (issue 268)', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()
        // After the check, one note gets the ignore property and another one is deleted.
        const text = await readFile(join(vault, SECOND), 'utf8')
        await writeFile(join(vault, SECOND), text.replace('---\n', '---\npublish_ignore: true\n'))
        await rm(join(vault, RAIN))

        const after = restarted(stores, vault, copy)
        let ticked = false
        after.subscribe(() => {
            if (after.state.queue !== undefined && !ticked) {
                ticked = true
                // The ticks on the last known lists, before the check reads a note.
                for (const path of [NOTE, SECOND, RAIN]) {
                    after.choose((known, choices) => toggleRow(known, choices, path))
                }
            }
        })
        const lines: string[] = []
        const { warn } = console
        console.warn = (...args: unknown[]) => {
            lines.push(args.map(String).join(' '))
        }
        try {
            await after.check()
        } finally {
            console.warn = warn
        }

        expect(ticked).toBe(true)
        expect(after.state.listsAsOf).toBeUndefined()
        expect(after.state.choices.include).toEqual([NOTE])
        expect(after.plan()?.publish).toEqual([NOTE])
        const forgotten = lines.filter((line) => line.includes('forgot'))
        expect(forgotten).toHaveLength(1)
        expect(forgotten[0]).toContain(SECOND)
        expect(forgotten[0]).toContain(RAIN)
        // Nothing in the center: no error, and the log of the check only.
        expect(after.state.error).toBeUndefined()
        expect(after.state.log.map((line) => line.text).join('\n')).not.toMatch(/tick|forg/u)
    }, 120_000)

    test('a publication never runs from the last known lists', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()

        // Another run holds the lock: the check of the restarted plugin fails.
        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        const lock = await device.local.lock({
            command: 'publish',
            device: 'garden-shed',
            face: 'cli',
            time: '2031-04-02T08:00:00Z'
        })
        expect(lock.taken).toBe(true)
        const after = restarted(stores, vault, copy)
        await after.check()
        expect(after.state.listsAsOf).toBeInstanceOf(Date)
        expect(after.state.queue?.new).toContain(NOTE)
        after.choose((known, choices) => toggleRow(known, choices, NOTE))

        await after.publish()
        expect(after.state.error).toContain('the lists are the last known ones')
        expect(await readdir(join(copy, 'manifest')).catch(() => [])).toEqual([])
        await device.local.release(lock.text)
    }, 120_000)

    /**
     * Changes the stored state of the device as another build of the plugin
     * left it (R124): the build id of its version, and with `lists`, the
     * text of its lists (with its hash in the header, so the set holds).
     */
    async function asOtherBuild(
        stores: TestStores,
        vault: string,
        copy: string,
        change: { form?: string; lists?: (lists: Record<string, unknown>) => unknown } = {}
    ): Promise<void> {
        const { local } = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        const header = JSON.parse((await local.loadCheckState?.('state')) ?? '{}') as {
            version: string
            parts: Record<string, string | null>
        }
        const [form, ...rest] = header.version.split('.')
        expect(rest.at(-1)).toBe('source')
        header.version = [change.form ?? form, ...rest.slice(0, -1), '0123456789abcdef'].join('.')
        if (change.lists !== undefined) {
            const lists = JSON.parse((await local.loadCheckState?.('lists')) ?? '{}') as Record<
                string,
                unknown
            >
            const text = JSON.stringify(change.lists(lists))
            await local.saveCheckState?.('lists', text)
            header.parts['lists'] = sha256Hex(text)
        }
        await local.saveCheckState?.('state', JSON.stringify(header))
    }

    test('after a new build, the view gets the last known lists at once, marked, and the check reads every note again', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy, device } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            withTestRacyMargin
        )
        await ageVault(vault)
        // Past the margin of a racy time: the files get records (R121).
        await pastTestRacyMargin(device())
        await center.check()
        const lists = center.state.queue
        await asOtherBuild(stores, vault, copy)

        const after = restarted(stores, vault, copy)
        const seen = counts(after)
        const marked: { asOf: Date | undefined; activity: string; step: string | undefined }[] = []
        after.subscribe(() => {
            const { listsAsOf, queue, activity, progress } = after.state
            if (queue !== undefined && marked.length === 0) {
                marked.push({ asOf: listsAsOf, activity, step: progress?.step })
            }
        })
        await after.check()

        // Shown before the check read a note, with the mark of last known lists.
        expect(marked[0]?.activity).toBe('checking')
        expect(marked[0]?.asOf).toBeInstanceOf(Date)
        expect(marked[0]?.step).not.toBe('reading the notes')
        // The check of a new build trusts no file record: it reads every note.
        const read = seen.at(-1)
        expect(read?.stored).toBe(0)
        expect(read?.read).toBe(read?.total)
        expect(after.state.queue).toEqual(lists)
        expect(after.state.listsAsOf).toBeUndefined()
    }, 120_000)

    test('a publication refuses the last known lists of another build', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()
        await asOtherBuild(stores, vault, copy)

        // Another run holds the lock: the check of the new build fails.
        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        const lock = await device.local.lock({
            command: 'publish',
            device: 'garden-shed',
            face: 'cli',
            time: '2031-04-02T08:00:00Z'
        })
        expect(lock.taken).toBe(true)
        const after = restarted(stores, vault, copy)
        await after.check()
        expect(after.state.listsAsOf).toBeInstanceOf(Date)
        expect(after.state.queue?.new).toContain(NOTE)
        after.choose((known, choices) => toggleRow(known, choices, NOTE))

        await after.publish()
        expect(after.state.error).toBe(STALE_LISTS)
        expect(await readdir(join(copy, 'manifest')).catch(() => [])).toEqual([])
        await device.local.release(lock.text)
    }, 120_000)

    test('the lists of a stored state of another form, or with lists of another form, are no lists', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()
        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        const lock = await device.local.lock({
            command: 'publish',
            device: 'garden-shed',
            face: 'cli',
            time: '2031-04-02T08:00:00Z'
        })
        const original = {
            state: (await device.local.loadCheckState?.('state')) ?? '',
            lists: (await device.local.loadCheckState?.('lists')) ?? ''
        }
        const restore = async (): Promise<void> => {
            await device.local.saveCheckState?.('state', original.state)
            await device.local.saveCheckState?.('lists', original.lists)
        }
        const changes = [
            // Another form of the files of the stored state.
            { form: '999' },
            // A field more in the status, or in the queue: a status of another form.
            { lists: (lists: Record<string, unknown>) => ({ ...lists, later: [] }) },
            {
                lists: (lists: Record<string, unknown>) => ({
                    ...lists,
                    queue: { ...(lists['queue'] as object), later: [] }
                })
            },
            // A field more in the counts, in an item of a list, in a guarded entry.
            {
                lists: (lists: Record<string, unknown>) => {
                    const queue = lists['queue'] as Record<string, unknown>
                    return {
                        ...lists,
                        queue: { ...queue, counts: { ...(queue['counts'] as object), later: 1 } }
                    }
                }
            },
            {
                lists: (lists: Record<string, unknown>) => ({
                    ...lists,
                    queue: {
                        ...(lists['queue'] as object),
                        tooLarge: [{ file: 'a.png', path: 'a.md', size: 1, later: 1 }]
                    }
                })
            },
            {
                lists: (lists: Record<string, unknown>) => ({
                    ...lists,
                    guardedEntries: [
                        { path: 'a.md', hashes: [{ hash: 'h', openlyUsedBy: [], later: 1 }] }
                    ]
                })
            },
            // A field less.
            {
                lists: (lists: Record<string, unknown>) => {
                    const { publicationReaders: _gone, ...rest } = lists
                    return rest
                }
            }
        ]
        for (const change of changes) {
            await restore()
            await asOtherBuild(stores, vault, copy, change)
            const after = restarted(stores, vault, copy)
            await after.check()
            expect(after.state.error).toBeDefined()
            expect(after.state.queue).toBeUndefined()
            expect(after.state.listsAsOf).toBeUndefined()
        }
        // The same lists of another build, as a control: they show.
        await restore()
        await asOtherBuild(stores, vault, copy)
        const control = restarted(stores, vault, copy)
        await control.check()
        expect(control.state.listsAsOf).toBeInstanceOf(Date)
        await device.local.release(lock.text)
    }, 120_000)
})

describe('a check with no change asks no note type and runs no fetch (issue 232, item 4b)', () => {
    /** A center whose Starter Kit gives its matching rules, with the questions and the fetches that it makes. */
    interface Watched {
        readonly center: PublicationCenter
        readonly vault: string
        readonly copy: string
        /** The file of the answers of the Starter Kit: its matching rules. */
        readonly matchingRules: string
        /** The questions to the Starter Kit since the last call, each one a list of paths. */
        readonly questions: () => Promise<string[][]>
        /** The fetches of the content store since the last call. */
        readonly fetches: () => number
    }

    /**
     * Two published notes whose file records and note types are stored: the
     * check after the publication ran on files older than the margin.
     */
    async function watched(stores: TestStores): Promise<Watched> {
        const { vault, copy } = await setUp(stores)
        const matchingRules = join(stores.root, 'note-types.json')
        await writeFile(matchingRules, await readFile(FIXTURE_NOTE_TYPES, 'utf8'))
        const asked = join(stores.root, 'asked.jsonl')
        let fetched = 0
        let minute = 0
        const device = (): Device =>
            testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage,
                noteTypes: fileNoteTypesWithMatchingRules(matchingRules, asked),
                timing: (step) => {
                    if (step === 'fetch') {
                        fetched += 1
                    }
                },
                racyMargin: TEST_RACY_MARGIN
            })
        const center = new PublicationCenter({
            device,
            pull: () => testPull({ contentStore: copy }),
            now: () => new Date(Date.UTC(2031, 3, 2, 8, minute++)),
            deviceName: 'garden-shed'
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()
        while (center.state.activity !== 'idle') {
            await Bun.sleep(10)
        }
        await ageVault(vault)
        await pastTestRacyMargin(device())
        await center.check()
        expect(center.state.queue?.unchanged).toEqual([SECOND, NOTE].sort())
        const questions = async (): Promise<string[][]> => {
            const text = await readFile(asked, 'utf8').catch(() => '')
            await writeFile(asked, '')
            return text
                .split('\n')
                .filter((line) => line !== '')
                .map((line) => JSON.parse(line) as string[])
        }
        await questions()
        const fetches = (): number => {
            const count = fetched
            fetched = 0
            return count
        }
        fetches()
        return { center, vault, copy, matchingRules, questions, fetches }
    }

    test('a check with no change asks no note type and runs no fetch', async () => {
        await using stores = await makeMemoryStores()
        const { center, questions, fetches } = await watched(stores)

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(await questions()).toEqual([])
        expect(fetches()).toBe(0)
        // The stored note types are the ones that the Starter Kit gave: no technical update.
        expect(center.state.queue?.unchanged).toEqual([SECOND, NOTE].sort())
        expect(center.state.queue?.technicalUpdates).toEqual([])
    }, 120_000)

    test('a note whose text changed is asked again, and only it', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, questions } = await watched(stores)
        await appendFile(join(vault, NOTE), '\nOne more line.\n')

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(await questions()).toEqual([[NOTE]])
        expect(center.state.queue?.changed).toEqual([NOTE])
    }, 120_000)

    test('a change of the matching rules asks every published note again', async () => {
        await using stores = await makeMemoryStores()
        const { center, matchingRules, questions } = await watched(stores)
        const answers = JSON.parse(await readFile(matchingRules, 'utf8')) as {
            noteTypes: { name: string; displayName: string }[]
        }
        for (const type of answers.noteTypes) {
            if (type.name === 'permanent-notes') {
                type.displayName = 'Evergreen Notes'
            }
        }
        await writeFile(matchingRules, JSON.stringify(answers))

        await center.check()

        expect(center.state.error).toBeUndefined()
        const asked = await questions()
        expect(asked).toHaveLength(1)
        expect([...(asked[0] ?? [])].sort()).toEqual([SECOND, NOTE].sort())
        // The new display name of the type of the note is a technical update.
        expect(center.state.queue?.technicalUpdates).toEqual([NOTE])
    }, 120_000)

    test('a content store that moved since the last check is fetched', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy, fetches } = await watched(stores)
        const other = `${copy}-other`
        await git('clone', '--quiet', stores.contentStore, other)
        await git('-C', other, 'config', 'user.name', 'Another device')
        await git('-C', other, 'config', 'user.email', 'another@example.invalid')
        await writeFile(join(other, 'renames.json'), '{}\n')
        await git('-C', other, 'add', 'renames.json')
        await git('-C', other, 'commit', '--quiet', '--message', 'Publish')
        await sealHead(other)
        await git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')

        await center.check()

        expect(fetches()).toBe(1)
        expect(center.state.queue?.behind).toBe(1)
        // Once fetched, a check with no other change fetches nothing.
        await center.check()
        expect(fetches()).toBe(0)
        expect(center.state.queue?.behind).toBe(1)
    }, 120_000)
})

describe('the index of facts in the publication center (issue 232, item 4b)', () => {
    /** Ages the files of the vault past the margin of a racy time: they get file records (R121). */
    async function aged({ vault, device }: Pick<Setup, 'vault' | 'device'>): Promise<void> {
        await ageVault(vault)
        await pastTestRacyMargin(device())
    }

    test('a check fills the index of facts of the device, which a restart reads', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores, true, undefined, undefined, withTestRacyMargin)
        const { vault, copy, center } = setup
        await aged(setup)

        await center.check()

        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        const index = await FactIndex.load(device.local, device.vaultLocation ?? vault)
        expect(index.notes).toBeGreaterThan(10)
        expect(index.note(NOTE)?.facts?.textHash).toBe(
            contentHash(await Bun.file(join(vault, NOTE)).text())
        )
    }, 60_000)

    /** What the vault of a device gave before the first push of a click. */
    interface Seen {
        /** The notes read. */
        readonly reads: string[]
        /** The folders listed. */
        readonly lists: string[]
        /** The canvases read. */
        readonly canvases: string[]
        /** The fetches of the copy. */
        readonly fetches: string[]
        /** All of it, as it was at the first push. */
        readonly beforePush: {
            reads?: string[]
            lists?: string[]
            canvases?: string[]
            fetches?: string[]
        }
    }

    /** A vault that records each read of a note, each listing of a folder and each read of a canvas. */
    function countingVault(vault: Vault, seen: Seen): Vault {
        return {
            ...vault,
            read: async (path) => {
                seen.reads.push(path)
                return await vault.read(path)
            },
            list: async (folder) => {
                seen.lists.push(folder)
                return await vault.list(folder)
            },
            listNames: async (folder) => {
                seen.lists.push(folder)
                return await vault.listNames(folder)
            },
            readBytes: async (path) => {
                if (path.endsWith('.canvas')) {
                    seen.canvases.push(path)
                }
                return await vault.readBytes(path)
            },
            forRun: () => countingVault(vault.forRun(), seen)
        }
    }

    /**
     * A center whose device records what its vault gives and the fetches of
     * the copy until the first push: what a click reads before its write.
     * Its files are aged: they get file records (R121).
     */
    async function counted(
        stores: TestStores,
        more: Partial<CenterHost> = {}
    ): Promise<Setup & Seen & { readonly clear: () => void }> {
        const seen: Seen = { reads: [], lists: [], canvases: [], fetches: [], beforePush: {} }
        const setup = await setUp(
            stores,
            true,
            undefined,
            undefined,
            (device) => ({
                ...withTestRacyMargin(device),
                vault: countingVault(device.vault, seen),
                store: {
                    ...device.store,
                    verify: async (fetch) => {
                        seen.fetches.push(fetch)
                        return await device.store.verify(fetch)
                    },
                    commitAndPush: async (...args) => {
                        seen.beforePush.reads ??= [...seen.reads]
                        seen.beforePush.lists ??= [...seen.lists]
                        seen.beforePush.canvases ??= [...seen.canvases]
                        seen.beforePush.fetches ??= [...seen.fetches]
                        await device.store.commitAndPush(...args)
                    }
                }
            }),
            more
        )
        await aged(setup)
        return {
            ...setup,
            ...seen,
            clear: () => {
                for (const list of [seen.reads, seen.lists, seen.canvases, seen.fetches]) {
                    list.length = 0
                }
                const { beforePush } = seen
                delete beforePush.reads
                delete beforePush.lists
                delete beforePush.canvases
                delete beforePush.fetches
            }
        }
    }

    /** A center with SECOND published, and its file record in the index once the check after the run aged. */
    async function withSecondPublished(
        stores: TestStores,
        more: Partial<CenterHost> = {}
    ): Promise<Setup & Seen & { readonly clear: () => void }> {
        const setup = await counted(stores, more)
        await setup.center.check()
        setup.center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await setup.center.publish()
        await aged(setup)
        await setup.center.check()
        return setup
    }

    /** The text of a note with the ignore property. */
    async function withIgnore(vault: string, path: string): Promise<string> {
        const text = await Bun.file(join(vault, path)).text()
        return text.replace('---\n', '---\npublish_ignore: true\n')
    }

    test('the center gives the note types of the index of facts, with no read of a note (issue 248)', async () => {
        await using stores = await makeMemoryStores()
        const seen: Seen = { reads: [], lists: [], canvases: [], fetches: [], beforePush: {} }
        const setup = await setUp(stores, true, undefined, undefined, (device) => ({
            ...withTestRacyMargin(device),
            vault: countingVault(device.vault, seen),
            noteTypes: fileNoteTypesWithMatchingRules(
                FIXTURE_NOTE_TYPES,
                join(stores.root, 'asked.jsonl')
            )
        }))
        const { center } = setup
        await aged(setup)
        await center.check()
        // Before a publication no note has a type: only a published note is asked.
        expect(center.noteTypeOf(SECOND)).toBeUndefined()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()
        await aged(setup)
        await center.check()
        seen.reads.length = 0
        seen.canvases.length = 0

        expect(center.noteTypeOf(SECOND)?.name).toBe('maps-of-content')
        expect(center.noteTypeOf(NEW_BED)).toBeUndefined()
        expect(center.noteTypeList().map((type) => type.name)).toEqual(['maps-of-content'])
        expect(seen.reads).toEqual([])
        expect(seen.canvases).toEqual([])
    }, 60_000)

    test('the center asks the Starter Kit for the type of a note that the index has no type for, once, with no read (issue 248)', async () => {
        await using stores = await makeMemoryStores()
        const seen: Seen = { reads: [], lists: [], canvases: [], fetches: [], beforePush: {} }
        const questions: string[][] = []
        let present = true
        const setup = await setUp(stores, true, undefined, undefined, (device) => ({
            ...withTestRacyMargin(device),
            vault: countingVault(device.vault, seen),
            noteTypes: {
                ...device.noteTypes,
                recognize: (paths) => {
                    if (!present) {
                        return Promise.reject(new Error('the Starter Kit is not enabled'))
                    }
                    questions.push([...paths])
                    return device.noteTypes.recognize(paths)
                }
            }
        }))
        const { center } = setup
        await aged(setup)
        await center.check()
        let changes = 0
        center.subscribe(() => {
            changes += 1
        })
        questions.length = 0
        seen.reads.length = 0
        seen.canvases.length = 0

        await center.askNoteTypes([RAIN, SECOND])

        expect(center.noteTypeOf(RAIN)?.name).toBe('permanent-notes')
        expect(center.noteTypeOf(SECOND)?.name).toBe('maps-of-content')
        expect(center.noteTypeList().map((type) => type.name)).toEqual([
            'maps-of-content',
            'permanent-notes'
        ])
        expect(changes).toBeGreaterThan(0)
        expect(questions).toEqual([[RAIN, SECOND]])
        // A note that was asked is not asked again.
        await center.askNoteTypes([RAIN, SECOND])
        expect(questions).toHaveLength(1)
        expect(seen.reads).toEqual([])
        expect(seen.canvases).toEqual([])
        expect(center.state.error).toBeUndefined()

        // Without the Starter Kit: no type, no throw, no message (rule 23).
        present = false
        await center.askNoteTypes([PLAN])
        expect(center.noteTypeOf(PLAN)).toBeUndefined()
        expect(center.state.error).toBeUndefined()
        expect(center.state.failure).toBeUndefined()
        // The next check forgets the answers: the notes can have changed.
        present = true
        await center.check()
        expect(center.noteTypeOf(RAIN)).toBeUndefined()
    }, 60_000)

    /** A center whose Starter Kit answers when the test lets it, or fails when it is away (issue 248). */
    async function gated(stores: TestStores): Promise<{
        center: PublicationCenter
        vault: string
        device: () => Device
        gate: { on: boolean; present: boolean; held: (() => void)[] }
    }> {
        const gate = { on: false, present: true, held: [] as (() => void)[] }
        const setup = await setUp(stores, true, undefined, undefined, (device) => ({
            ...withTestRacyMargin(device),
            noteTypes: {
                ...device.noteTypes,
                recognize: async (paths) => {
                    if (!gate.present) {
                        throw new Error('the Starter Kit is not enabled')
                    }
                    if (gate.on) {
                        await new Promise<void>((resolve) => gate.held.push(resolve))
                    }
                    return await device.noteTypes.recognize(paths)
                }
            }
        }))
        const { vault, center, device } = setup
        await aged(setup)
        await center.check()
        return { center, vault, device, gate }
    }

    test('an answer of the Starter Kit that came after a new check is dropped (issue 248)', async () => {
        await using stores = await makeMemoryStores()
        const { center, vault, device, gate } = await gated(stores)
        gate.on = true
        const old = center.askNoteTypes([RAIN])
        await Bun.sleep(50)
        gate.on = false
        await aged({ vault, device })
        await center.check()
        // A render of the new lists asks the same note again.
        gate.on = true
        const fresh = center.askNoteTypes([RAIN])
        await Bun.sleep(50)
        // The old answer comes while the new question runs: it must not fill the map.
        gate.held[0]?.()
        await old
        expect(center.noteTypeOf(RAIN)).toBeUndefined()
        gate.held[1]?.()
        await fresh
        expect(center.noteTypeOf(RAIN)?.name).toBe('permanent-notes')
    }, 60_000)

    test('a question that failed is asked again by a later render (issue 248)', async () => {
        await using stores = await makeMemoryStores()
        const { center, gate } = await gated(stores)
        gate.present = false
        await center.askNoteTypes([RAIN])
        expect(center.noteTypeOf(RAIN)).toBeUndefined()
        gate.present = true
        await center.askNoteTypes([RAIN])
        expect(center.noteTypeOf(RAIN)?.name).toBe('permanent-notes')
    }, 60_000)

    test('a click with 3 ticks reads the 3 ticked notes and no other note, and fetches nothing, before its push (S2)', async () => {
        await using stores = await makeMemoryStores()
        const { center, beforePush, clear } = await counted(stores)
        await center.check()
        const ticked = [NOTE, SECOND, RAIN]
        for (const path of ticked) {
            center.choose((queue, choices) => toggleRow(queue, choices, path))
        }
        clear()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        ).toEqual([...ticked].sort(compareCodePoints))
        expect([...new Set(beforePush.reads)].sort()).toEqual([...ticked].sort())
        expect(beforePush.reads).toHaveLength(3)
        expect(beforePush.fetches?.filter((fetch) => fetch !== 'none')).toEqual([])
    }, 60_000)

    test('with the file tree of Obsidian, a click with 3 ticks lists no folder and reads no canvas from the disk', async () => {
        await using stores = await makeMemoryStores()
        const tree: { now?: FileTree } = {}
        const { vault, center, beforePush, clear } = await counted(stores, {
            files: {
                stat: (path) => tree.now?.stat(path),
                list: (folder) => tree.now?.list(folder)
            }
        })
        await center.check()
        tree.now = await treeOf(vault)
        for (const path of [NOTE, SECOND, RAIN]) {
            center.choose((queue, choices) => toggleRow(queue, choices, path))
        }
        clear()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(beforePush.lists).toEqual([])
        expect(beforePush.canvases).toEqual([])
        expect(beforePush.reads).toHaveLength(3)
    }, 60_000)

    test('a note edited after the check with its event is not read again at the click (S2)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center, beforePush, clear, device } = await counted(stores)
        await center.check()
        await appendFile(join(vault, PLAN), 'A line written after the check.\n')
        center.noteChanged(PLAN, await statOf(vault, PLAN))
        // Past the margin of a racy time: the edit is settled.
        await pastTestRacyMargin(device())
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        clear()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(beforePush.reads).toEqual([NOTE])
    }, 60_000)

    test('a rename with its events keeps the entry of the note: the click does not read it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center, beforePush, clear, device } = await counted(stores)
        await center.check()
        const moved = '10 Garden/Worm farm.md'
        await renameNote(vault, center, '10 Garden/Wormery.md', moved)
        await pastTestRacyMargin(device())
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        clear()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(beforePush.reads).toEqual([NOTE])
    }, 60_000)

    test('a published note that gets the ignore property with no event leaves the site at the click: the click reads again the published notes that changed on disk (rule 4, issue 246)', async () => {
        await using stores = await makeMemoryStores()
        // The notes whose size or time in Obsidian differs from the disk (issue 260).
        const missed: string[] = []
        // The files that the list of a click compares: the filter comes first.
        const compared: string[] = []
        const reread: string[] = []
        const { vault, copy, center, beforePush, clear } = await withSecondPublished(stores, {
            missedChanges: {
                list: (keep) => {
                    if (keep === undefined) {
                        return Promise.resolve([...missed])
                    }
                    const kept = missed.filter(keep)
                    compared.push(...kept)
                    return Promise.resolve(kept)
                },
                reread: (path) => {
                    reread.push(path)
                    return Promise.resolve()
                }
            }
        })
        // Obsidian drops the event of the edit: what it holds differs from the disk.
        await writeFile(join(vault, SECOND), await withIgnore(vault, SECOND))
        // A candidate whose size or time differs is not read again at the click.
        missed.push(NEW_BED, SECOND)
        const lines = center.state.log.length
        center.choose((queue, choices) => toggleRow(queue, choices, RAIN))
        clear()

        await center.publish()

        const { report } = center.state
        expect(center.state.error).toBeUndefined()
        expect(report?.kind === 'publication' ? report.report.forcedRemoved : []).toEqual([SECOND])
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(false)
        // Only the published notes are compared, and the one that differs is
        // read again, once, before the plan.
        expect(compared).toEqual([SECOND])
        expect(reread).toEqual([SECOND])
        expect([...new Set(beforePush.reads)].sort()).toEqual([RAIN, SECOND].sort())
        // Nothing in the center about it (rule 23).
        expect(center.state.log.slice(lines).map((line) => line.text)).not.toContainEqual(
            expect.stringMatching(/no event/u)
        )
    }, 120_000)

    test('a published note under a new guard leaves at the click also when Obsidian cannot read it again (rule 4, issue 246)', async () => {
        await using stores = await makeMemoryStores()
        const missed: string[] = []
        const { vault, copy, center } = await withSecondPublished(stores, {
            missedChanges: {
                list: () => Promise.resolve([...missed]),
                reread: () => Promise.reject(new Error('the call is missing'))
            }
        })
        // Obsidian drops the event of the edit, and its re-read fails.
        await writeFile(join(vault, SECOND), await withIgnore(vault, SECOND))
        missed.push(SECOND)
        center.choose((queue, choices) => toggleRow(queue, choices, RAIN))

        await center.publish()

        const { report } = center.state
        expect(center.state.error).toBeUndefined()
        expect(report?.kind === 'publication' ? report.report.forcedRemoved : []).toEqual([SECOND])
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(false)
    }, 120_000)

    test('a record that is not the note any more reads that note only, and the plan follows its bytes', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center, beforePush, clear, device } = await withSecondPublished(stores)
        // The index learns the ignore property from an event, then the edit
        // that takes it back gives no event: the record is wrong.
        const text = await Bun.file(join(vault, SECOND)).text()
        await writeFile(join(vault, SECOND), await withIgnore(vault, SECOND))
        center.noteChanged(SECOND, await statOf(vault, SECOND))
        await pastTestRacyMargin(device())
        await writeFile(join(vault, SECOND), text)
        center.choose((queue, choices) => toggleRow(queue, choices, RAIN))
        clear()

        await center.publish()

        const { report } = center.state
        expect(center.state.error).toBeUndefined()
        expect(report?.kind === 'publication' ? report.report.forcedRemoved : []).toEqual([])
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(true)
        expect([...new Set(beforePush.reads)].sort()).toEqual([RAIN, SECOND].sort())
    }, 120_000)
})
