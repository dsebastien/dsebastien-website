import { describe, expect, spyOn, test } from 'bun:test'
import * as files from 'node:fs/promises'
import { chmod, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    expectLinear,
    makeContentStoreCopy,
    makeMemoryStores,
    rejectionOf,
    sealHead,
    testDevice
} from '@dsebastien-website/testing'
import { fileNoteTypes } from './node/device.ts'
import type { Device, Vault } from './ports.ts'
import type { Progress } from './queue.ts'
import { plan, publish, status, statusWithEdits, unlock } from './tool.ts'
import type { Run } from './tool.ts'
import {
    git,
    pushToStore,
    textOf,
    stopsHalfway,
    runScenario,
    NOTE,
    SECOND,
    TIME,
    LATER,
    RUN,
    NOTE_ID,
    SECOND_ID,
    EDIT,
    SECOND_HASH,
    EDITED_HASH,
    setUp,
    publishNotes,
    append,
    picture,
    hashOf,
    entryOf,
    scenarios
} from './queue-test-setup.ts'

// The publication queue (issue 33): the four lists, the selection, the plan,
// the publication of updates and removals, and the correction of the state
// property, on a content store in memory (`makeMemoryStores()`, issue 247).
// The scenarios are in `fixtures/canonical/queue.json`. The Rust tests run the
// same file (`cli/tests/queue.rs`), so both implementations must give what
// each step states. The cases of git itself, and the scenarios of a run that
// stops halfway, are in `queue-git.spec.ts`.

describe.each(
    scenarios
        .filter((scenario) => !stopsHalfway(scenario))
        .map((scenario) => [scenario.name, scenario] as const)
)('scenario of the publication queue: %s', (_name, scenario) => {
    test('every step gives what the shared file states', async () => {
        await using stores = await makeMemoryStores()
        await runScenario(stores, scenario)
    }, 120_000)
})

describe('shared scenarios of the publication queue', () => {
    test('the file has scenarios with steps of each kind', () => {
        const kinds = new Set(
            scenarios.flatMap((scenario) => scenario.steps.map((step) => step.do))
        )
        expect([...kinds].sort()).toEqual([
            'asked',
            'crash',
            'delete',
            'edit',
            'expect',
            'guards',
            'lose',
            'mainSite',
            'noteTypes',
            'offline',
            'online',
            'plan',
            'publish',
            'status',
            'storage',
            'store',
            'takedown',
            'unlock',
            'unpublish',
            'write'
        ])
        expect(scenarios.length).toBeGreaterThanOrEqual(3)
    })
})

describe('status of the fixture vault', () => {
    test('lists every candidate, and no note under a guard', async () => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores)

        const queue = await status(device)

        expect(queue.new).toContain(NOTE)
        expect(queue.new).toContain('Welcome.md')
        expect(queue.counts).toEqual({
            changed: 0,
            new: queue.new.length,
            toRemove: 0,
            unchanged: 0
        })
        // The guards: two folders of the deny list, and the ignore property.
        expect(queue.new.filter((path) => path.startsWith('80 Templates/'))).toEqual([])
        expect(queue.new.filter((path) => path.startsWith('90 Locked Shed/'))).toEqual([])
        expect(queue.new).not.toContain('10 Garden/Neighbour dispute.md')
        // Only notes: no attachment, no canvas.
        expect(queue.new.filter((path) => !path.endsWith('.md'))).toEqual([])
    })

    test('writes nothing into the vault and into the copy of the content store, but the stored state of the device', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE] })
        const before = {
            vault: await picture(setup.vault),
            copy: await picture(setup.copy, { git: true })
        }

        await status(setup.device)

        expect(await picture(setup.vault)).toEqual(before.vault)
        // The stored state of a check is a file of the device, outside the
        // tracked files of the copy (issue 151, R121).
        const stored = /^\.git[\\/]vault-publish[\\/]check-(?:files|lists|state)\.json$/u
        const after = await picture(setup.copy, { git: true })
        expect(Object.keys(after).filter((path) => stored.test(path))).toHaveLength(3)
        expect(
            Object.fromEntries(Object.entries(after).filter(([path]) => !stored.test(path)))
        ).toEqual(before.copy)
    })

    test('stops when a note cannot be read, and names it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await writeFile(join(setup.vault, '10 Garden/Broken.md'), Uint8Array.from([0xff, 0xfe]))

        expect(await rejectionOf(status(setup.device))).toContain('10 Garden/Broken.md')
    })

    test('goes on when a folder of the deny list left the vault (issue 266)', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const before = await status(setup.device)
        await rm(join(setup.vault, '90 Locked Shed'), { recursive: true })

        expect(await status(setup.device)).toEqual(before)
    })

    // A vault of 20,000 notes takes minutes to read: a missing Starter Kit
    // must stop the run before the first note is read (issue 149).
    test('tests the Starter Kit before it reads the vault, and stops with its message', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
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
        const asked: string[][] = []
        const device: Device = {
            ...setup.device,
            vault: counting(setup.device.vault),
            noteTypes: {
                ready: () => Promise.reject(new Error('the plugin is not enabled')),
                recognize: (paths) => {
                    asked.push([...paths])
                    return Promise.resolve({ noteTypes: [], notes: [] })
                }
            }
        }

        expect(await rejectionOf(status(device))).toBe(
            'the Obsidian Starter Kit cannot give the note types: the plugin is not enabled. Nothing can be planned or published without it'
        )
        expect(touched).toEqual([])
        expect(asked).toEqual([])
    })

    test('reports its steps, with the count of the notes read and of the published notes compared (issue 149)', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE, SECOND] })
        const seen: Progress[] = []

        const { queue } = await statusWithEdits(setup.device, {
            progress: (progress) => {
                seen.push(progress)
            }
        })

        const steps = seen.map((one) => one.step).filter((step, at, all) => all[at - 1] !== step)
        expect(steps).toEqual([
            'reading the copy',
            'listing the vault',
            'reading the notes',
            'asking the note types',
            'comparing with the published notes',
            'reading the history of the copy'
        ])
        // The canvases are read apart from the notes, after them (issue 164: the queue of the
        // center lists them too).
        const notes = [...queue.new, ...queue.changed, ...queue.unchanged].filter(
            (path) => !path.endsWith('.canvas')
        ).length
        const reading = seen.filter((one) => one.step === 'reading the notes')
        expect(reading[0]).toEqual({
            step: 'reading the notes',
            done: 0,
            total: reading[0]?.total ?? -1,
            // The notes read and the notes taken from the stored state (issue 151, R121).
            read: 0,
            stored: 0
        })
        expect(reading.map((one) => one.done)).toEqual([...Array(reading.length).keys()])
        expect(reading.at(-1)?.done).toBe(reading.at(-1)?.total)
        expect(reading.at(-1)?.total).toBeGreaterThanOrEqual(notes)
        const last = reading.at(-1)
        expect((last?.read ?? 0) + (last?.stored ?? 0)).toBe(last?.done ?? -1)
        expect(
            seen.filter((one) => one.step === 'comparing with the published notes').at(-1)
        ).toMatchObject({ step: 'comparing with the published notes', done: 2, total: 2 })
    })

    // The check of the copy holds while the copy is read (issue 151): a
    // check writes nothing, and holds the lock of the device from its check
    // of the copy to its last read, so no run changes the copy meanwhile.
    test('a check with a fetch holds the lock of the device until its last read of the copy', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE] })
        const { device } = setup
        const order: string[] = []
        let other: { taken: boolean; text: string } | undefined
        const watched: Device = {
            ...device,
            local: {
                ...device.local,
                lock: async (holder) => {
                    const lock = await device.local.lock(holder)
                    order.push(`lock ${holder.command}`)
                    return lock
                },
                release: async (text) => {
                    order.push('release')
                    await device.local.release(text)
                }
            },
            store: {
                ...device.store,
                verify: (fetch) => {
                    order.push(`verify ${fetch}`)
                    return device.store.verify(fetch)
                },
                read: async (path) => {
                    order.push('read')
                    // Another run asks for the lock while the check reads.
                    other ??= await device.local.lock({ command: 'pull' })
                    return device.store.read(path)
                },
                list: (path) => {
                    order.push('read')
                    return device.store.list(path)
                }
            }
        }

        await statusWithEdits(watched, { fetch: 'try' })

        expect(order.slice(0, 2)).toEqual(['lock check', 'verify try'])
        expect(order.at(-1)).toBe('release')
        expect(order.filter((step) => step === 'release')).toHaveLength(1)
        expect(order.filter((step) => step.startsWith('verify'))).toEqual(['verify try'])
        expect(order.slice(2, -1).every((step) => step === 'read')).toBe(true)
        expect(other?.taken).toBe(false)
    })

    test('a check with a fetch stops with the message of the run that holds the lock', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const held = await setup.device.local.lock({ command: 'pull' })
        expect(held.taken).toBe(true)

        expect(await rejectionOf(statusWithEdits(setup.device, { fetch: 'try' }))).toContain(
            'a publication runs on this device'
        )
    })

    // Each run lists each folder of the vault one time (issue 69). A listing
    // must not live longer than its run: the same device runs again after the
    // author renames a folder of the deny list to another letter case.
    test('reads the vault again at each run of the same device', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await status(setup.device)
        await rename(join(setup.vault, '90 Locked Shed'), join(setup.vault, '90 locked shed'))

        expect(await rejectionOf(status(setup.device))).toContain('90 Locked Shed')
    })

    // On Linux the file system refuses a path in another letter case by
    // itself, so the test above also passes with listings that live too long.
    // A note added between two runs fails on every file system.
    test('sees a note that was added between two runs of the same device', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await status(setup.device)
        await writeFile(join(setup.vault, 'Fresh.md'), 'Text\n')

        expect((await status(setup.device)).new).toContain('Fresh.md')
    })

    // The program of the Starter Kit reads one path per line, so a note whose
    // path holds a line feed is never asked about and has no type (R61, first
    // review of issue 49). Windows cannot hold such a path, so a plan never
    // publishes it either (R82): the refusal comes first, and the note stays a
    // candidate that nothing asks about. Windows refuses such a name.
    test.skipIf(process.platform === 'win32')(
        'never asks the Starter Kit about a note whose path holds a line feed',
        async () => {
            await using stores = await makeMemoryStores()
            const vault = join(stores.root, 'vault')
            await mkdir(vault)
            await writeFile(join(vault, 'A.md'), 'Alpha\n')
            await writeFile(join(vault, 'a\nb.md'), 'Odd\n')
            const copy = await makeContentStoreCopy(stores)
            await pushToStore(copy, { 'configuration.json': JSON.stringify({ denyList: [] }) })
            const answers = join(stores.root, 'note-types.json')
            const asked = join(stores.root, 'note-types.asked')
            await writeFile(
                answers,
                JSON.stringify({
                    noteTypes: [
                        { name: 'letters', displayName: 'Letters', prefix: '', suffix: '' }
                    ],
                    notes: { 'A.md': 'letters', 'a\nb.md': 'letters' }
                })
            )
            const device = testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage,
                noteTypes: fileNoteTypes(answers, asked)
            })

            const refusal = await rejectionOf(plan(device, { include: ['A.md', 'a\nb.md'] }))
            expect(refusal).toContain('Windows cannot hold its path')
            // In plain words: the publication center shows it as it is (issue 223).
            expect(refusal).toContain('so the site could not store a file of this name')
            const planned = await plan(device, { include: ['A.md'] })
            await publish(device, planned.id, {
                time: '2031-06-01T08:00:00Z',
                device: 'garden-shed',
                face: 'plugin'
            })

            const queue = await status(device)
            expect(queue.unchanged).toEqual(['A.md'])
            expect(queue.new).toEqual(['a\nb.md'])
            const questions = ((await textOf(asked)) ?? '')
                .split('\n')
                .filter((line) => line !== '')
                .flatMap((line) => JSON.parse(line) as string[])
            expect(questions).toContain('A.md')
            expect(questions).not.toContain('a\nb.md')
            const entries = await readdir(join(copy, 'manifest'))
            const types = await Promise.all(
                entries.map(async (name) => {
                    const entry = JSON.parse(
                        (await textOf(join(copy, 'manifest', name))) ?? '{}'
                    ) as {
                        path: string
                        noteType?: { name: string }
                    }
                    return [entry.path, entry.noteType?.name ?? null]
                })
            )
            expect(Object.fromEntries(types)).toEqual({ 'A.md': 'letters' })
        }
    )

    // On Linux a file `n.md\` is not a note, but Obsidian lists it as `n.md`:
    // the twins are computed over the other files too (issue 115). Windows
    // refuses such a name.
    test.skipIf(process.platform === 'win32')(
        'never publishes a note whose twin is a file that is not a note',
        async () => {
            await using stores = await makeMemoryStores()
            const vault = join(stores.root, 'vault')
            await mkdir(vault)
            await writeFile(join(vault, 'n.md'), 'N\n')
            await writeFile(join(vault, 'n.md\\'), 'Other\n')
            const copy = await makeContentStoreCopy(stores)
            await pushToStore(copy, { 'configuration.json': JSON.stringify({ denyList: [] }) })
            const device = testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage
            })

            expect((await status(device)).new).toEqual(['n.md'])
            expect(await rejectionOf(plan(device, { include: ['n.md'] }))).toContain(
                'the file "n.md\\" has the same path in Obsidian'
            )
        }
    )

    // When the scan listed the folder of each note again, the status of 6,000
    // notes took about 20 s. A limit of 3 s was too near on a slow machine
    // (issue 308): the test counts the listings, and compares the growth of
    // the time.
    test('takes a time that grows with the number of notes in a folder, not with its square', async () => {
        await using stores = await makeMemoryStores()
        const copy = await makeContentStoreCopy(stores)
        await pushToStore(copy, { 'configuration.json': JSON.stringify({ denyList: [] }) })
        const deviceWith = async (notes: number): Promise<Device> => {
            const vault = join(stores.root, `vault-${String(notes)}`)
            await mkdir(join(vault, 'Big'), { recursive: true })
            for (let index = 0; index < notes; index += 100) {
                await Promise.all(
                    Array.from({ length: 100 }, (_, more) => {
                        const name = `${String(index + more).padStart(4, '0')}.md`
                        return writeFile(join(vault, 'Big', name), 'Text\n')
                    })
                )
            }
            return testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage
            })
        }
        const devices = { 1: await deviceWith(500), 4: await deviceWith(2000) }

        const listings = spyOn(files, 'readdir')
        try {
            expect((await status(devices[4])).counts.new).toBe(2000)
            const ofBig = listings.mock.calls.filter(([folder]) => /Big$/u.test(String(folder)))
            expect(ofBig.length).toBeGreaterThan(0)
            expect(ofBig.length).toBeLessThanOrEqual(2)
        } finally {
            listings.mockRestore()
        }

        await expectLinear((scale) => status(devices[scale]))
    }, 120_000)
})

describe('manifest that cannot be trusted', () => {
    const ENTRY = {
        aliases: [],
        attachments: [],
        cleanedHash: 'sha256:00',
        cleaningVersion: 2,
        firstPublished: TIME,
        formerPaths: [],
        id: '00000000000000aa',
        lastPublished: TIME,
        links: [],
        path: 'Welcome.md',
        sourceHash: 'sha256:00',
        state: 'published'
    }

    const cases: [string, Record<string, string>][] = [
        [
            'a path that leaves the notes',
            {
                'manifest/00000000000000aa.json': JSON.stringify({
                    ...ENTRY,
                    path: '../Welcome.md'
                })
            }
        ],
        [
            'a path that is not a note',
            { 'manifest/00000000000000aa.json': JSON.stringify({ ...ENTRY, path: 'Welcome' }) }
        ],
        [
            'an id that is not 16 hexadecimal digits',
            { 'manifest/x.json': JSON.stringify({ ...ENTRY, id: '../../x' }) }
        ],
        [
            'a file that does not have the name of its entry',
            { 'manifest/00000000000000bb.json': JSON.stringify(ENTRY) }
        ],
        [
            'two entries with the same path',
            {
                'manifest/00000000000000aa.json': JSON.stringify(ENTRY),
                'manifest/00000000000000bb.json': JSON.stringify({
                    ...ENTRY,
                    id: '00000000000000bb'
                })
            }
        ],
        [
            'a state that the tool does not know',
            { 'manifest/00000000000000aa.json': JSON.stringify({ ...ENTRY, state: 'live' }) }
        ],
        ['a file that is not JSON', { 'manifest/00000000000000aa.json': 'not JSON' }],
        [
            'an entry without its links',
            {
                'manifest/00000000000000aa.json': JSON.stringify({ ...ENTRY, links: undefined })
            }
        ],
        [
            'links that are not a list',
            { 'manifest/00000000000000aa.json': JSON.stringify({ ...ENTRY, links: {} }) }
        ],
        [
            'a link whose target is not the vault path of a note',
            {
                'manifest/00000000000000aa.json': JSON.stringify({
                    ...ENTRY,
                    links: [{ link: 'Up', path: '../Up.md' }]
                })
            }
        ],
        [
            'a link without its link path',
            {
                'manifest/00000000000000aa.json': JSON.stringify({
                    ...ENTRY,
                    links: [{ path: 'Welcome.md' }]
                })
            }
        ],
        [
            'a link with a member that the tool does not know',
            {
                'manifest/00000000000000aa.json': JSON.stringify({
                    ...ENTRY,
                    links: [{ link: 'Welcome', path: 'Welcome.md', title: 'Welcome' }]
                })
            }
        ]
    ]

    test.each(cases)('%s stops the status and the plan', async (_name, files) => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await pushToStore(setup.copy, files)

        expect(await rejectionOf(status(setup.device))).toContain('manifest')
        expect(await rejectionOf(plan(setup.device, { include: [] }))).toContain('manifest')
    })
})

describe('manifest in a form that only one reader of JSON would take', () => {
    const entry = (version: string, formerPaths = '[]'): string =>
        `{"aliases":[],"attachments":[],"cleanedHash":"sha256:00","cleaningVersion":${version},"firstPublished":"${TIME}","formerPaths":${formerPaths},"id":"00000000000000aa","lastPublished":"${TIME}","links":[],"path":"Welcome.md","sourceHash":"sha256:00","state":"published"}`

    // A whole number in another form is the same number for both implementations.
    test.each(['1.0', '1e0', '-0'])('a version that is written as %s is read', async (version) => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await pushToStore(setup.copy, { 'manifest/00000000000000aa.json': entry(version) })

        expect((await status(setup.device)).changed).toEqual(['Welcome.md'])
    })

    test.each([
        ['a version with a fraction', entry('1.5')],
        ['a negative version', entry('-1')],
        ['half of a surrogate pair in a text', entry('1', String.raw`["\ud800"]`)]
    ])('%s stops the status', async (_name, text) => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await pushToStore(setup.copy, { 'manifest/00000000000000aa.json': text })

        expect(await rejectionOf(status(setup.device))).toContain('manifest')
    })

    test('a configuration with a number that is too large stops the status', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await pushToStore(setup.copy, { 'configuration.json': '{"denyList":[],"x":1e999}' })

        expect(await rejectionOf(status(setup.device))).toContain('configuration.json')
    })

    // A change of the deny list is work of the author. The message must not
    // propose a command that throws it away.
    test('a deny list that is changed and not committed stops the status, and the message says to commit it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await writeFile(join(setup.copy, 'configuration.json'), '{"denyList":["80 Templates"]}\n')

        const message = await rejectionOf(status(setup.device))

        expect(message).toContain('commit configuration.json')
        expect(message).not.toContain('checkout HEAD -- manifest')
    })

    // The advice reads what a push would change in the content store, not the
    // names of the files in the commits: a commit that removes the
    // configuration would empty the deny list.
    test('the message never proposes to push a commit that removes the configuration', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await git(setup.copy, 'rm', '--quiet', 'configuration.json')
        await git(setup.copy, 'commit', '--quiet', '--message', 'No deny list')
        await sealHead(setup.copy)

        const message = await rejectionOf(status(setup.device))

        expect(message).not.toContain('push it (git push')
        expect(message).toContain('configuration.json')
    })

    test('the message never proposes to commit the removal of the configuration', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await rm(join(setup.copy, 'configuration.json'))

        const message = await rejectionOf(status(setup.device))

        expect(message).toContain('git checkout HEAD -- configuration.json')
        expect(message).not.toContain('commit configuration.json')
    })

    // An empty manifest would let a published note under a guard stay live.
    test('a manifest that cannot be listed stops the status', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await writeFile(join(setup.copy, 'manifest'), 'A file in the place of the folder\n')

        expect(await rejectionOf(status(setup.device))).toContain('manifest')
    })
})

describe('plan and what it shows', () => {
    // TEST-22: the review holds. The record of the plan holds the hash of each
    // cleaned note, and the publication writes exactly that text.
    test('the cleaned notes after a publication equal the text that the plan showed', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE] })
        await append(join(setup.vault, NOTE), EDIT)

        const planned = await plan(setup.device, { include: [SECOND] })
        const record = (await Bun.file(
            join(setup.copy, '.git', 'vault-publish', 'plans', `${planned.id}.json`)
        ).json()) as { state: { notes: { path: string; cleanedHash: string }[] } }
        await publish(setup.device, planned.id, { ...RUN, time: LATER })

        expect(record.state.notes.map((note) => note.path)).toEqual([SECOND, NOTE])
        for (const note of record.state.notes) {
            const cleaned = await Bun.file(join(setup.copy, 'notes', note.path)).text()
            expect(hashOf(cleaned), note.path).toBe(note.cleanedHash)
        }
        expect(record.state.notes[0]?.cleanedHash).toBe(SECOND_HASH)
        expect(record.state.notes[1]?.cleanedHash).toBe(EDITED_HASH)
    })

    test('a published note that is edited after a plan without paths makes the plan stale', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE, SECOND] })
        await append(join(setup.vault, NOTE), EDIT)
        const planned = await plan(setup.device, { include: [] })
        // The plan did not show this change, so it cannot publish it (PUB-53).
        await append(join(setup.vault, SECOND), EDIT)

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('stale')
        expect(await Bun.file(join(setup.copy, 'notes', NOTE)).text()).not.toContain(
            'A second paragraph.'
        )
    })

    test('a new candidate after the plan does not make the plan stale', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        await writeFile(join(setup.vault, '10 Garden/A new idea.md'), 'An idea\n')

        const report = await publish(setup.device, planned.id, RUN)

        expect(report.published).toEqual([NOTE])
    })
})

describe('commit of a publication of the queue', () => {
    // PUB-29: the counts, the device, the face and the number of skipped entries.
    test('has a message with the counts, the device and the face', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE, SECOND, 'Welcome.md'] })
        await append(join(setup.vault, NOTE), EDIT)
        await append(join(setup.vault, SECOND), EDIT)

        await publishNotes(
            setup,
            { include: ['10 Garden/Bean trellis.md'], hold: [SECOND], remove: ['Welcome.md'] },
            { time: LATER, device: 'garden-shed', face: 'mcp-server' }
        )

        expect(await git(setup.copy, 'log', '-1', '--format=%B')).toMatch(
            /^Publish: 1 new, 1 updated, 1 removed, 0 forced, 1 skipped, 0 moved\n\nDevice: garden-shed\nFace: mcp-server\nPlan: [0-9a-f]{16}\nSeal: [0-9a-f]{64}$/u
        )
        // One commit, and the content store has it.
        expect(await git(setup.copy, 'rev-list', '--count', 'HEAD')).toBe('3')
        expect(await git(stores.contentStore, 'rev-parse', 'main')).toBe(
            await git(setup.copy, 'rev-parse', 'HEAD')
        )
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
    })

    test('refuses a device name that is not one line, and a face that the tool does not have', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        const attempt = async (run: Run): Promise<string> =>
            await rejectionOf(publish(setup.device, planned.id, run))

        expect(await attempt({ ...RUN, device: 'shed\nFace: plugin' })).toContain('device')
        expect(await attempt({ ...RUN, device: ' ' })).toContain('device')
        // A face comes from outside the types when a face of the tool passes a text.
        expect(await attempt({ ...RUN, face: 'robot' as Run['face'] })).toContain('face')
        expect(await git(setup.copy, 'rev-list', '--count', 'HEAD')).toBe('1')
    })

    // One line with something to read: the old rules of the two
    // implementations differed on these names, and both take them now.
    test.each([String.fromCharCode(0xfeff), String.fromCharCode(0xa0)])(
        'takes a device name of one character that is not a space: %p',
        async (name) => {
            await using stores = await makeMemoryStores()
            const setup = await setUp(stores)

            await publishNotes(setup, { include: [NOTE] }, { ...RUN, device: name })

            expect(await git(setup.copy, 'log', '-1', '--format=%B')).toContain(
                `\nDevice: ${name}\n`
            )
        }
    )
})

describe('publication with a note that fails', () => {
    // PUB-26: a failure of one note before the commit leaves that note out and
    // reports it. Here a file of the copy is in the place of the folder of the
    // note, so the cleaned note cannot be written.
    test('leaves the note out, reports it, and publishes the other notes', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const blocked = '30 People/Ada Quillfeather.md'
        await mkdir(join(setup.copy, 'notes'), { recursive: true })
        await writeFile(join(setup.copy, 'notes/30 People'), 'A file in the place of a folder\n')

        const report = await publishNotes(setup, { include: [NOTE, blocked] })

        expect(report.published).toEqual([NOTE])
        expect(report.failed.map((entry) => entry.path)).toEqual([blocked])
        expect(report.failed[0]?.reason).not.toBe('')
        // The note that failed is not published: no entry, no property.
        expect(await readdir(join(setup.copy, 'manifest'))).toEqual([`${NOTE_ID}.json`])
        expect(await Bun.file(join(setup.vault, blocked)).text()).not.toContain('public_note')
        expect(report.propertySet).toEqual([NOTE])
        expect(await status(setup.device).then((queue) => queue.new)).toContain(blocked)
    })

    // The two files of a note are one unit: the cleaned note is not left
    // behind when its manifest entry cannot be written.
    test('puts the cleaned note back when the manifest entry cannot be written', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        // A folder in the place of the manifest entry of the note.
        await mkdir(join(setup.copy, 'manifest', `${SECOND_ID}.json`), { recursive: true })

        const report = await publishNotes(setup, { include: [NOTE, SECOND] })

        expect(report.published).toEqual([NOTE])
        expect(report.failed.map((entry) => entry.path)).toEqual([SECOND])
        expect(await Bun.file(join(setup.copy, 'notes', SECOND)).exists()).toBe(false)
        expect(await Bun.file(join(setup.copy, 'notes', NOTE)).exists()).toBe(true)
    })

    // A file of a note that cannot be put back would be read as published at
    // the next run: the whole publication stops, and the other files go back.
    test('stops the whole publication when the files of a note cannot be put back', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const store = setup.device.store
        const device: Device = {
            ...setup.device,
            store: {
                ...store,
                async write(path, text) {
                    if (path === `manifest/${SECOND_ID}.json`) {
                        throw new Error('the disk is full')
                    }
                    await store.write(path, text)
                },
                async remove(path) {
                    if (path === `notes/${SECOND}`) {
                        throw new Error('the file is locked')
                    }
                    return await store.remove(path)
                }
            }
        }
        const planned = await plan(device, { include: [NOTE, SECOND] })

        const message = await rejectionOf(publish(device, planned.id, RUN))

        expect(message).toContain('could not be put back')
        expect(message).toContain(`notes/${SECOND}`)
        expect(await git(setup.copy, 'rev-list', '--count', 'HEAD')).toBe('1')
        expect(await Bun.file(join(setup.copy, 'notes', NOTE)).exists()).toBe(false)
        expect(await Bun.file(join(setup.copy, 'manifest', `${NOTE_ID}.json`)).exists()).toBe(false)
    })

    test('publishes nothing and corrects nothing when every note fails', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const blocked = '30 People/Ada Quillfeather.md'
        await mkdir(join(setup.copy, 'notes'), { recursive: true })
        await writeFile(join(setup.copy, 'notes/30 People'), 'A file in the place of a folder\n')
        const before = await picture(setup.vault)

        const report = await publishNotes(setup, { include: [blocked] })

        expect(report.published).toEqual([])
        expect(report.failed.map((entry) => entry.path)).toEqual([blocked])
        expect(await git(setup.copy, 'rev-list', '--count', 'HEAD')).toBe('1')
        expect(await picture(setup.vault)).toEqual(before)
    })
})

describe('correction of the state property', () => {
    // PUB-13: a file that changed during the run is skipped and reported. The
    // device of this test edits a note at the moment of the push.
    test('skips a note that changed during the publication, and reports it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const wrong = '10 Garden/Bean trellis.md'
        const store = setup.device.store
        const device: Device = {
            ...setup.device,
            store: {
                ...store,
                async commitAndPush(message, paths, seal) {
                    await store.commitAndPush(message, paths, seal)
                    await append(join(setup.vault, wrong), 'A line that the author adds now.\n')
                }
            }
        }
        const planned = await plan(device, { include: [NOTE] })

        const report = await publish(device, planned.id, RUN)

        expect(report.propertySet).toEqual([NOTE])
        expect(report.propertyRemoved).toEqual([])
        expect(report.warnings.map((warning) => warning.path)).toEqual([wrong])
        const text = await Bun.file(join(setup.vault, wrong)).text()
        expect(text).toContain('public_note: true')
        expect(text).toContain('A line that the author adds now.')

        // The next publication corrects it.
        const next = await publishNotes(setup, { include: [SECOND] }, { ...RUN, time: LATER })
        expect(next.propertyRemoved).toEqual([wrong])
        expect(next.warnings).toEqual([])
    })

    // Issue 106: the vault writes a note only while it holds the text that
    // the tool read; the author can type between the read and the write.
    test('skips a note that changes between its read and its write, and reports it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const typed = 'A line that the author types now.\n'
        const inner = setup.device.vault
        const typing = (vault: Vault): Vault => ({
            ...vault,
            async write(path, text, before) {
                if (path === NOTE) {
                    await append(join(setup.vault, NOTE), typed)
                }
                return await vault.write(path, text, before)
            },
            forRun: () => typing(vault.forRun())
        })
        const device: Device = { ...setup.device, vault: typing(inner) }
        const planned = await plan(device, { include: [NOTE] })

        const report = await publish(device, planned.id, RUN)

        expect(report.published).toEqual([NOTE])
        expect(report.propertySet).toEqual([])
        expect(report.warnings).toEqual([
            {
                path: NOTE,
                message:
                    'the note changed during the publication: its public_note property is corrected at the next publication'
            }
        ])
        const text = await Bun.file(join(setup.vault, NOTE)).text()
        expect(text).not.toContain('public_note')
        expect(text).toContain(typed)
    })

    test.skipIf(process.platform === 'win32')(
        'reports a note that cannot be written, and the publication stays done',
        async () => {
            await using stores = await makeMemoryStores()
            const setup = await setUp(stores)
            const wrong = '10 Garden/Bean trellis.md'
            await chmod(join(setup.vault, wrong), 0o444)

            const report = await publishNotes(setup, { include: [NOTE] })

            expect(report.published).toEqual([NOTE])
            expect(report.warnings.map((warning) => warning.path)).toEqual([wrong])
            expect(await git(stores.contentStore, 'rev-list', '--count', 'main')).toBe('2')
        }
    )
})

describe('links of the notes of the fixture vault', () => {
    const BARREL = '10 Garden/Rain barrel.md'

    // TEST-18, on the side of the tool: a wikilink, a link with a link text, a
    // link to a heading, an embed, a link with the full path, a Markdown link
    // and a link in a property lead to the same note. A name that no note has
    // gives no item.
    test('a note with a link of each form names the target of each link path', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const note = '10 Garden/Drip irrigation.md'

        await publishNotes(setup, { include: [note] })

        expect((await entryOf(setup.copy, note))['links']).toEqual([
            { link: '10 Garden/Rain barrel', path: BARREL },
            { link: 'Rain barrel', path: BARREL },
            { link: 'Rain barrel.md', path: BARREL }
        ])
        // The text is published as the author wrote it.
        const cleaned = await Bun.file(join(setup.copy, 'notes', note)).text()
        expect(cleaned).toContain('[[Rain barrel|the barrel]] or the [[Water butt]]')
        expect(cleaned).toContain('[the barrel](Rain%20barrel.md)')
        expect(cleaned).toContain('source: "[[Rain barrel]]"')
    })

    test('a link to a note in a folder of the deny list gives no item', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const note = '10 Garden/Watering schedule.md'

        await publishNotes(setup, { include: [note] })

        expect((await entryOf(setup.copy, note))['links']).toEqual([])
        const store = await git(
            setup.copy,
            'grep',
            '-l',
            '90 Locked Shed',
            'HEAD',
            '--',
            'manifest'
        ).catch(() => '')
        expect(store).toBe('')
    })

    test('a name that two notes have leads to the note below the folder of the link', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const note = '10 Garden/Herb bed/Thyme.md'

        await publishNotes(setup, { include: [note] })

        expect((await entryOf(setup.copy, note))['links']).toEqual([
            {
                link: '20 Library/20.02 Recipes/Mint',
                path: '20 Library/20.02 Recipes/Mint.md'
            },
            { link: 'Mint', path: '10 Garden/Herb bed/Mint.md' }
        ])
    })

    // BUILD-05: the entry of the note that links does not depend on the state of the target.
    test('the publication of a target changes nothing in the note that links to it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const note = '10 Garden/Drip irrigation.md'
        await publishNotes(setup, { include: [note] })
        const before = await entryOf(setup.copy, note)

        await publishNotes(setup, { include: [BARREL] }, { ...RUN, time: LATER })

        expect(await entryOf(setup.copy, note)).toEqual(before)
        expect((await status(setup.device)).unchanged).toEqual([note, BARREL])
    })
})

describe('plan that a guard or a link makes stale', () => {
    test('a published note that comes under a guard after the plan makes the plan stale', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE, SECOND] })
        const planned = await plan(setup.device, { include: ['Welcome.md'] })
        await writeFile(join(setup.vault, SECOND), '---\npublish_ignore: true\n---\nText\n')

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('stale')
        expect(await Bun.file(join(setup.copy, 'notes/Welcome.md')).exists()).toBe(false)
    })

    test('a link of a note of the plan that leads to another note makes the plan stale', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        // The note links to "Water butt", which no note has.
        const planned = await plan(setup.device, { include: ['10 Garden/Drip irrigation.md'] })
        await writeFile(join(setup.vault, '10 Garden/Water butt.md'), 'Another name\n')

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('stale')
    })
})

describe('forced removal', () => {
    const IGNORED = '---\npublish_ignore: true\n---\nA text that must never go out\n'

    // TEST-13, PUB-29: whatever is selected, and the commit says it.
    test('goes with a publication of another note, and the commit counts it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE, SECOND] })
        await writeFile(join(setup.vault, SECOND), IGNORED)

        const report = await publishNotes(
            setup,
            { include: ['Welcome.md'] },
            { ...RUN, time: LATER }
        )

        expect(report.forcedRemoved).toEqual([SECOND])
        expect(report.removed).toEqual([])
        expect(report.published).toEqual(['Welcome.md'])
        expect(await git(setup.copy, 'log', '-1', '--format=%s')).toBe(
            'Publish: 1 new, 0 updated, 0 removed, 1 forced, 0 skipped, 0 moved'
        )
        expect(await Bun.file(join(setup.copy, 'notes', SECOND)).exists()).toBe(false)
        expect(await Bun.file(join(setup.copy, 'manifest', `${SECOND_ID}.json`)).exists()).toBe(
            false
        )
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
        // The text under the guard is nowhere in the last commit.
        expect(
            await git(setup.copy, 'grep', '-l', 'must never go out', 'HEAD').catch(() => '')
        ).toBe('')
        // The write into the note under the guard changed nothing: it had no state property.
        expect(await Bun.file(join(setup.vault, SECOND)).text()).toBe(IGNORED)
    })

    // Story 80: a move into a private folder is enough. The tool does not scan
    // a folder of the deny list, so it knows the move by the name of the note.
    test('takes a published note that was moved into a folder of the deny list', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE, SECOND] })
        const moved = join(setup.vault, '90 Locked Shed/Attachments/Compost basics.md')
        await rename(join(setup.vault, SECOND), moved)
        // A file that cannot be read as text: the tool lists the folder and reads no file of it.
        await writeFile(
            join(setup.vault, '90 Locked Shed/Not a text.md'),
            new Uint8Array([0xff, 0xfe, 0xfd])
        )
        const before = await picture(join(setup.vault, '90 Locked Shed'))

        const planned = await plan(setup.device, { include: [] })
        const report = await publish(setup.device, planned.id, { ...RUN, time: LATER })

        expect(planned.plan).toEqual({
            edits: [],
            forcedRemove: [SECOND],
            guardedAttachments: [],
            move: [],
            publish: [],
            remove: [],
            update: []
        })
        expect(report.forcedRemoved).toEqual([SECOND])
        expect(await Bun.file(join(setup.copy, 'notes', SECOND)).exists()).toBe(false)
        expect(await readdir(join(setup.copy, 'manifest'))).toEqual([`${NOTE_ID}.json`])
        // No file of the folder of the deny list is written: the note keeps its state property there.
        expect(await picture(join(setup.vault, '90 Locked Shed'))).toEqual(before)
        expect(await Bun.file(moved).text()).toContain('public_note: true')
    })

    // PUB-95: a file that is missing on this device is never removed without a selection.
    test('does not take a published note whose file is only missing', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE, SECOND] })
        await rm(join(setup.vault, SECOND))

        const planned = await plan(setup.device, { include: [] })

        expect((await status(setup.device)).toRemove).toEqual([SECOND])
        expect(planned.plan).toEqual({
            edits: [],
            forcedRemove: [],
            guardedAttachments: [],
            move: [],
            publish: [],
            remove: [],
            update: []
        })
        expect(
            (await plan(setup.device, { include: [], hold: [SECOND] })).plan.forcedRemove
        ).toEqual([])
    })

    // A removal needs no text (issue 36): a cleaned note under a guard that
    // is not valid UTF-8 in the content store (another device pushed it)
    // still leaves the store.
    test('removes a cleaned note that is not valid UTF-8', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE] })
        await writeFile(join(setup.vault, NOTE), IGNORED)
        await writeFile(join(setup.copy, 'notes', NOTE), Uint8Array.from([0xff, 0xfe, 0x0a]))
        await git(setup.copy, 'commit', '--quiet', '--all', '--message', 'Another device')
        await sealHead(setup.copy)
        await git(setup.copy, 'push', '--quiet', 'origin', 'HEAD:main')

        const report = await publishNotes(setup, { include: [] }, { ...RUN, time: LATER })

        expect(report.forcedRemoved).toEqual([NOTE])
        expect(
            await git(stores.contentStore, 'ls-tree', '-r', '--name-only', 'main')
        ).not.toContain(`notes/${NOTE}`)
    })
})

// The lock of the device (issue 36, TOOL-09): one publication at a time on a
// device, for every face. A lock with no journal is a publication that runs
// and has not written yet: status, plan and publish all wait.
describe('lock of the device', () => {
    test('a lock stops status, plan and publish, and unlock removes it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        const lock = join(setup.copy, '.git', 'vault-publish', 'lock')
        await writeFile(lock, '{\n  "command": "publish",\n  "process": 1\n}\n')

        expect(await rejectionOf(status(setup.device))).toContain('unlock')
        expect(await rejectionOf(plan(setup.device, { include: [NOTE] }))).toContain('unlock')
        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('unlock')
        // A refused run leaves the lock of the other run.
        expect(await Bun.file(lock).exists()).toBe(true)

        expect(await unlock(setup.device)).toBe(true)
        expect(await unlock(setup.device)).toBe(false)
        expect((await publish(setup.device, planned.id, RUN)).published).toEqual([NOTE])
        // A publication removes its own lock at its end.
        expect(await Bun.file(lock).exists()).toBe(false)
    })
})
