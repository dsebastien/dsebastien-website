import { describe, expect, test } from 'bun:test'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    gitEnvironment,
    makeContentStoreCopy,
    makeMemoryStores,
    memoryGit,
    sealHead,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import { OLDER_NOT_REFRESHED, refreshAfterRun, SeenNotes, seeingVault } from './after.ts'
import type { RunChanges } from './after.ts'
import { queryNamesProperty } from './frozen.ts'
import { sortByCodePoint } from './order.ts'
import { noteFactsOf } from './stored-state.ts'
import type { NoteFacts } from './stored-state.ts'
import type { NoteLinks } from './changed-lists.ts'
import type { Device, ListRefresh, RefreshResult, Vault } from './ports.ts'
import { plan, publish, status, takedown, unpublish } from './tool.ts'

// The refresh of the frozen lists after a publication, an unpublish and a
// takedown, in Obsidian (decision R84, issue 134): only the notes whose query
// names a property that the publication writes are asked. A stand-in takes
// the place of the Dataview Serializer.

const PUBLIC_LIST = '50 Field guide/Queries/Public notes.md'
const FROZEN = '50 Field guide/Queries/Frozen table.md'
const PLAIN = '10 Garden/Frost dates explained.md'
const RUN = { time: '2031-04-01T08:00:00Z', device: 'garden-shed', face: 'plugin' } as const

/** A note whose frozen list reads the state property. */
const PUBLIC_QUERY = [
    '# Public notes',
    '',
    '<!-- QueryToSerialize: LIST FROM "10 Garden" WHERE public_note SORT file.name ASC -->',
    '<!-- SerializedQuery: LIST FROM "10 Garden" WHERE public_note SORT file.name ASC -->',
    '',
    '<!-- SerializedQuery END -->',
    ''
].join('\n')

/** A folder of the deny list whose path Obsidian reads as `My Private` (issue 110). */
const DENIED_FOLDER = 'My\u00a0Private'

/** Another device adds a folder to the deny list of the content store, and pushes it. */
async function denyAlso(copy: string, folder: string): Promise<void> {
    await writeFile(
        join(copy, 'configuration.json'),
        `${JSON.stringify({ denyList: ['80 Templates', '90 Locked Shed', folder] }, null, 4)}\n`
    )
    for (const args of [
        ['add', '--', 'configuration.json'],
        ['commit', '--quiet', '--message', 'Deny one more folder'],
        ['push', '--quiet', 'origin', 'HEAD:main']
    ]) {
        // A copy in memory answers as git (issue 247).
        if ((await memoryGit(['-C', copy, ...args])) === undefined) {
            const child = Bun.spawn(['git', ...args], { cwd: copy, env: gitEnvironment() })
            if ((await child.exited) !== 0) {
                throw new Error(`git ${args.join(' ')} failed`)
            }
        }
        if (args[0] === 'commit') {
            // Sealed, as a commit of the tool of that device (R104).
            await sealHead(copy)
        }
    }
}

interface Setup {
    vault: string
    copy: string
    device: Device
    /** The paths of each call of the stand-in, in order. */
    calls: string[][]
}

/** Writes a note into the copy of the vault. */
async function note(vault: string, path: string, text: string): Promise<void> {
    await mkdir(dirname(join(vault, path)), { recursive: true })
    await writeFile(join(vault, path), text)
}

/** A device with the note of `PUBLIC_LIST`, whose stand-in serializer writes it, or fails. */
async function setUp(stores: TestStores, fails = false): Promise<Setup> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await note(vault, PUBLIC_LIST, PUBLIC_QUERY)
    const calls: string[][] = []
    const lists: ListRefresh = {
        async refresh(paths): Promise<RefreshResult> {
            calls.push([...paths])
            if (fails) {
                return {
                    refreshed: new Set(),
                    written: new Map(),
                    wrote: false,
                    problems: paths.map((path) => ({ path, message: 'a query failed' }))
                }
            }
            const written = new Map<string, number>()
            for (const path of paths) {
                const file = join(vault, path)
                const text = await readFile(file, 'utf8')
                await writeFile(
                    file,
                    text.replace(
                        '\n<!-- SerializedQuery END',
                        '- refreshed\n<!-- SerializedQuery END'
                    )
                )
                written.set(path, 1)
            }
            return { refreshed: new Set(paths), written, wrote: written.size > 0, problems: [] }
        }
    }
    const device = {
        ...testDevice({ vault, contentStore: copy, attachmentStorage: stores.attachmentStorage }),
        lists
    }
    return { vault, copy, device, calls }
}

/** The same device with a vault that counts its reads of notes and can fail on one path. */
function counting(device: Device, fails?: string): { device: Device; reads: string[] } {
    const reads: string[] = []
    const wrap = (vault: Vault): Vault => ({
        ...vault,
        list: (folder) => vault.list(folder),
        listNames: (folder) => vault.listNames(folder),
        readBytes: (path) => vault.readBytes(path),
        size: (path) => vault.size(path),
        hasFolder: (path) => vault.hasFolder(path),
        write: (path, text, before) => vault.write(path, text, before),
        read: async (path) => {
            reads.push(path)
            if (path === fails) {
                throw new Error('not valid UTF-8')
            }
            return await vault.read(path)
        },
        forRun: () => wrap(vault.forRun())
    })
    return { device: { ...device, vault: wrap(device.vault) }, reads }
}

describe('a query that names a property of the publication (R84)', () => {
    test('a marker line that names public_note counts', () => {
        expect(queryNamesProperty(PUBLIC_QUERY, ['public_note'])).toBe(true)
    })

    test('a query that names another property does not count', () => {
        const source = '<!-- QueryToSerialize: LIST WHERE public_notes OR my_public_note -->\n'
        expect(queryNamesProperty(source, ['public_note'])).toBe(false)
    })

    test('the name only in the serialized output or in a fence does not count', () => {
        const source = [
            '<!-- QueryToSerialize: LIST FROM #topic/water -->',
            '<!-- SerializedQuery: LIST WHERE public_note -->',
            '```',
            '<!-- QueryToSerialize: LIST WHERE public_note -->',
            '```',
            ''
        ].join('\n')
        expect(queryNamesProperty(source, ['public_note'])).toBe(false)
    })

    test('a JS query that builds the name is not seen (a known limit)', () => {
        const source =
            '<!-- DataviewJSToSerialize: dv.list(dv.pages().where(p => p["public_" + "note"])) -->\n'
        expect(queryNamesProperty(source, ['public_note'])).toBe(false)
    })
})

describe('the refresh of the frozen lists after a run (R84)', () => {
    test('after a publication, only the notes whose query names public_note are asked', async () => {
        await using stores = await makeMemoryStores()
        const { device, calls } = await setUp(stores)
        const planned = await plan(device, { include: [PLAIN] })
        await publish(device, planned.id, RUN)
        calls.length = 0

        const asked: { notes: number; calls: number }[] = []
        const after = await refreshAfterRun(device, undefined, (notes) => {
            asked.push({ notes, calls: calls.length })
        })

        expect(calls).toEqual([[PUBLIC_LIST]])
        // The count comes just before the call (issue 154).
        expect(asked).toEqual([{ notes: 1, calls: 0 }])
        expect(after.listsRefreshed).toEqual([PUBLIC_LIST])
        expect(after.refreshProblems).toEqual([])
    }, 60_000)

    // A refresh would rewrite the older text: its fingerprint would change,
    // and the next plan would take the note by default (R108).
    test('a note that is older than the published version is not asked', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        const first = await plan(device, { include: [PUBLIC_LIST, PLAIN] })
        await publish(device, first.id, RUN)
        const older = await readFile(join(vault, PUBLIC_LIST), 'utf8')
        await writeFile(join(vault, PUBLIC_LIST), `${older}A newer paragraph.\n`)
        const second = await plan(device, { include: [] })
        await publish(device, second.id, { ...RUN, time: '2031-04-02T08:00:00Z' })
        // A device that lags behind still has the first text.
        await writeFile(join(vault, PUBLIC_LIST), older)
        expect((await status(device)).olderThanPublished).toEqual([PUBLIC_LIST])
        calls.length = 0

        const held = [{ path: PUBLIC_LIST, message: OLDER_NOT_REFRESHED }]
        // Without the check after the run, the manifest tells it.
        const alone = await refreshAfterRun(device)
        expect(alone.listsRefreshed).toEqual([])
        expect(alone.refreshProblems).toEqual(held)
        // With the queue of the check.
        const seen = new SeenNotes()
        const checked = await status({ ...device, vault: seeingVault(device.vault, seen) })
        expect(seen.candidates.has(PUBLIC_LIST)).toBe(true)
        const withCheck = await refreshAfterRun(device, {
            seen,
            older: checked.olderThanPublished
        })
        expect(withCheck.listsRefreshed).toEqual([])
        expect(withCheck.refreshProblems).toEqual(held)
        // A check that is older than the text: the text read before the call tells it too.
        const stale = await refreshAfterRun(device, { seen, older: [] })
        expect(stale.listsRefreshed).toEqual([])
        expect(stale.refreshProblems).toEqual(held)

        expect(calls).toEqual([])
        expect(await readFile(join(vault, PUBLIC_LIST), 'utf8')).toBe(older)
        expect((await status(device)).olderThanPublished).toEqual([PUBLIC_LIST])
    }, 60_000)

    // A plugin that rewrites the date of a note changes no text that the
    // fingerprint keeps: the note is no older text, and its list is asked
    // (issue 230).
    test('a note whose only change is its date is asked', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        await note(vault, PUBLIC_LIST, `---\nupdated: 2031-04-01\n---\n${PUBLIC_QUERY}`)
        const first = await plan(device, { include: [PUBLIC_LIST, PLAIN] })
        await publish(device, first.id, RUN)
        const published = await readFile(join(vault, PUBLIC_LIST), 'utf8')
        await writeFile(
            join(vault, PUBLIC_LIST),
            published.replace('updated: 2031-04-01', 'updated: 2031-04-09')
        )
        expect((await status(device)).olderThanPublished).toEqual([])
        calls.length = 0

        const after = await refreshAfterRun(device)

        expect(calls).toEqual([[PUBLIC_LIST]])
        expect(after.listsRefreshed).toEqual([PUBLIC_LIST])
        expect(after.refreshProblems).toEqual([])
    }, 60_000)

    // A missing configuration is never an empty deny list (R67).
    test('a configuration that is missing asks no note, and says so', async () => {
        await using stores = await makeMemoryStores()
        const { device, calls } = await setUp(stores)
        const missing: Device = {
            ...device,
            store: {
                ...device.store,
                read: async (path) =>
                    path === 'configuration.json' ? undefined : await device.store.read(path)
            }
        }

        const after = await refreshAfterRun(missing)

        expect(calls).toEqual([])
        expect(after.listsRefreshed).toEqual([])
        // One plain line for the author; the detail is in the console.
        expect(after.refreshProblems).toEqual([
            {
                path: '',
                message:
                    'the notes with a list to update could not be found: the lists stay as they are'
            }
        ])
    })

    test('after an unpublish, the same notes are asked', async () => {
        await using stores = await makeMemoryStores()
        const { device, calls } = await setUp(stores)
        const planned = await plan(device, { include: [PLAIN] })
        await publish(device, planned.id, RUN)
        await unpublish(device, [PLAIN], { ...RUN, time: '2031-04-02T08:00:00Z' })
        calls.length = 0

        const after = await refreshAfterRun(device)

        expect(calls).toEqual([[PUBLIC_LIST]])
        expect(after.listsRefreshed).toEqual([PUBLIC_LIST])
    }, 60_000)

    test('after a takedown, the same notes are asked', async () => {
        await using stores = await makeMemoryStores()
        const { device, calls } = await setUp(stores)
        const planned = await plan(device, { include: [PLAIN] })
        await publish(device, planned.id, RUN)
        await takedown(device, [PLAIN], { ...RUN, time: '2031-04-02T08:00:00Z' })
        calls.length = 0

        const after = await refreshAfterRun(device)

        expect(calls).toEqual([[PUBLIC_LIST]])
        expect(after.listsRefreshed).toEqual([PUBLIC_LIST])
    }, 60_000)

    test('a published note that the refresh wrote is a changed note for the next plan', async () => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores)
        const planned = await plan(device, { include: [PUBLIC_LIST] })
        await publish(device, planned.id, RUN)

        await refreshAfterRun(device)
        const queue = await status(device)

        expect(queue.changed).toContain(PUBLIC_LIST)
    }, 60_000)

    test('a note under a guard is never asked', async () => {
        await using stores = await makeMemoryStores()
        const { device, vault, calls } = await setUp(stores)
        await note(vault, '90 Locked Shed/Public notes.md', PUBLIC_QUERY)
        await note(
            vault,
            '50 Field guide/Queries/Ignored public notes.md',
            `---\npublish_ignore: true\n---\n${PUBLIC_QUERY}`
        )

        await refreshAfterRun(device)

        expect(calls).toEqual([[PUBLIC_LIST]])
    }, 60_000)

    test('a note that names no property of the publication is never asked', async () => {
        await using stores = await makeMemoryStores()
        const { device, calls } = await setUp(stores)

        await refreshAfterRun(device)

        expect(calls.flat()).not.toContain(FROZEN)
    }, 60_000)

    test('a refresh that fails is reported and throws nothing', async () => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores, true)

        const after = await refreshAfterRun(device)

        expect(after.listsRefreshed).toEqual([])
        expect(after.refreshProblems).toEqual([{ path: PUBLIC_LIST, message: 'a query failed' }])
    }, 60_000)

    test('a refresh that throws is reported for each note', async () => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores)
        const broken = {
            ...device,
            lists: {
                refresh: (): Promise<RefreshResult> => Promise.reject(new Error('stopped'))
            }
        }

        const after = await refreshAfterRun(broken)

        expect(after.refreshProblems).toEqual([
            {
                path: PUBLIC_LIST,
                message: 'the update of the lists stopped on an error: they stay as they are'
            }
        ])
        // The asked note is still owed (issue 231).
        expect(after.remaining).toEqual([PUBLIC_LIST])
    }, 60_000)

    test('without a serializer, nothing is asked and nothing is reported', async () => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores)
        const { lists: _lists, ...withoutLists } = device

        expect(await refreshAfterRun(withoutLists)).toEqual({
            listsRefreshed: [],
            refreshProblems: []
        })
    }, 60_000)
})

describe('the refresh after a run asks only the notes whose list can change (R131)', () => {
    const SEED_LIST = '50 Field guide/Queries/Seed notes.md'
    const SEEDS = '10 Garden/Seed library.md'
    const SAFE_QUERY = [
        '# Seed notes',
        '',
        '<!-- QueryToSerialize: LIST FROM #garden AND [[Seed library]] WHERE public_note -->',
        '<!-- SerializedQuery: LIST FROM #garden AND [[Seed library]] WHERE public_note -->',
        '',
        '<!-- SerializedQuery END -->',
        ''
    ].join('\n')

    /** Links in which `PLAIN` links to these files, and every target resolves to the seed library. */
    const linksTo = (...targets: string[]): NoteLinks => ({
        resolve: () => SEEDS,
        linksOf: (path) => new Set(path === PLAIN ? targets : []),
        tagsOf: () => new Set(['#garden'])
    })

    test('a note whose list cannot change is left out, and counted', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)

        const after = await refreshAfterRun(device, undefined, () => {}, {
            written: [PLAIN],
            links: linksTo(),
            owed: false
        })

        // The list whose query names a folder is always asked.
        expect(calls).toEqual([[PUBLIC_LIST]])
        expect(after).toEqual({
            listsRefreshed: [PUBLIC_LIST],
            refreshProblems: [],
            asked: 1,
            leftOut: 1,
            ranToEnd: true
        })
    }, 60_000)

    test('while a refresh is owed, every note is asked, and the result says so', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)

        const after = await refreshAfterRun(device, undefined, () => {}, {
            written: [PLAIN],
            links: linksTo(),
            owed: true
        })

        expect(calls).toEqual([[PUBLIC_LIST, SEED_LIST]])
        expect(after.asked).toBe(2)
        expect(after.leftOut).toBe(0)
        expect(after.owed).toBe(true)
    }, 60_000)

    // Issue 231: the notes not refreshed to their end stay owed, only them.
    test('the notes that the refresh did not reach are given back, and the others are not', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)
        const options = { signal: new AbortController().signal, onProgress: () => {} }
        const given: unknown[] = []
        const stopsBefore: Device = {
            ...device,
            lists: {
                refresh: (_paths, _moment, asked) => {
                    given.push(asked)
                    return Promise.resolve({
                        refreshed: new Set([PUBLIC_LIST]),
                        written: new Map(),
                        wrote: false,
                        problems: [{ path: SEED_LIST, message: 'stopped' }],
                        answered: new Set([PUBLIC_LIST])
                    })
                }
            }
        }

        const after = await refreshAfterRun(
            stopsBefore,
            undefined,
            () => {},
            { written: [PLAIN], links: linksTo(), owed: true },
            options
        )

        expect(after.remaining).toEqual([SEED_LIST])
        expect(after.ranToEnd).toBeUndefined()
        // The signal and the progress listener reach the serializer.
        expect(given).toEqual([options])
    }, 60_000)

    test('the notes that an earlier refresh left are asked with the notes of the rule, once', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)
        const told: (readonly string[])[] = []

        const after = await refreshAfterRun(
            device,
            undefined,
            (_notes, paths) => told.push(paths),
            // Gone is no note any more: it leaves the mark.
            { written: [PLAIN], links: linksTo(), owed: false, owedPaths: [SEED_LIST, 'Gone.md'] }
        )

        expect(calls).toEqual([[PUBLIC_LIST, SEED_LIST]])
        expect(told).toEqual([[PUBLIC_LIST, SEED_LIST]])
        expect(after.asked).toBe(2)
        expect(after.leftOut).toBe(0)
        expect(after.continued).toBe(1)
        expect(after.owed).toBeUndefined()
        expect(after.ranToEnd).toBe(true)
    }, 60_000)

    test('a note whose named note a written note links to is asked', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)

        const after = await refreshAfterRun(device, undefined, () => {}, {
            written: [PLAIN],
            links: linksTo(SEEDS),
            owed: false
        })

        expect(calls).toEqual([[PUBLIC_LIST, SEED_LIST]])
        expect(after.asked).toBe(2)
        expect(after.leftOut).toBe(0)
    }, 60_000)

    test('a note that the rule leaves out is not reported as older than the published version', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)
        const check = { seen: new SeenNotes(), older: [SEED_LIST, PUBLIC_LIST] }
        check.seen.reader(SEED_LIST)
        check.seen.reader(PUBLIC_LIST)

        const after = await refreshAfterRun(device, check, () => {}, {
            written: [PLAIN],
            links: linksTo(),
            owed: false
        })

        expect(calls).toEqual([])
        expect(after).toEqual({
            listsRefreshed: [],
            refreshProblems: [{ path: PUBLIC_LIST, message: OLDER_NOT_REFRESHED }],
            asked: 0,
            leftOut: 1,
            ranToEnd: true
        })
    }, 60_000)
})

describe('the refresh after a run reads little and fails closed (R84 review)', () => {
    test('with the notes that the check read, only the notes to refresh are read again', async () => {
        await using stores = await makeMemoryStores()
        const { device, calls } = await setUp(stores)
        const seen = new SeenNotes()
        await status({ ...device, vault: seeingVault(device.vault, seen) })
        const { device: counted, reads } = counting(device)

        const after = await refreshAfterRun(counted, { seen, older: [] })

        expect(reads).toEqual([PUBLIC_LIST])
        expect(calls).toEqual([[PUBLIC_LIST]])
        expect(after.listsRefreshed).toEqual([PUBLIC_LIST])
    }, 60_000)

    test('a guard added after the check is seen before the call', async () => {
        await using stores = await makeMemoryStores()
        const { device, vault, calls } = await setUp(stores)
        const seen = new SeenNotes()
        await status({ ...device, vault: seeingVault(device.vault, seen) })
        await note(vault, PUBLIC_LIST, `---\npublish_ignore: true\n---\n${PUBLIC_QUERY}`)

        await refreshAfterRun(device, { seen, older: [] })

        expect(calls).toEqual([])
    }, 60_000)

    test('a note whose Obsidian path is the one of a file of the deny list is never asked', async () => {
        await using stores = await makeMemoryStores()
        const { device, vault, copy, calls } = await setUp(stores)
        await denyAlso(copy, DENIED_FOLDER)
        await note(vault, `${DENIED_FOLDER}/Public notes.md`, PUBLIC_QUERY)
        await note(vault, 'My Private/Public notes.md', PUBLIC_QUERY)

        await refreshAfterRun(device)

        expect(calls).toEqual([[PUBLIC_LIST]])
    }, 60_000)

    test('the twins come from a listing of the vault, not from what the check read', async () => {
        await using stores = await makeMemoryStores()
        const { device, vault, calls } = await setUp(stores)
        await note(vault, PUBLIC_LIST.replace('Public notes', 'Public notes'), PUBLIC_QUERY)
        const seen = new SeenNotes()
        seen.note(PUBLIC_LIST, PUBLIC_QUERY)

        await refreshAfterRun(device, { seen, older: [] })

        expect(calls).toEqual([])
    }, 60_000)

    test('a note that cannot be read is reported', async () => {
        await using stores = await makeMemoryStores()
        const { device: plain, calls } = await setUp(stores)
        const seen = new SeenNotes()
        await status({ ...plain, vault: seeingVault(plain.vault, seen) })
        const { device } = counting(plain, PUBLIC_LIST)

        const after = await refreshAfterRun(device, { seen, older: [] })

        expect(calls).toEqual([])
        expect(after.refreshProblems).toEqual([
            {
                path: PUBLIC_LIST,
                message: 'the note cannot be read, so its lists are not updated'
            }
        ])
    }, 60_000)

    test('without the check after the run, a note that cannot be read is reported', async () => {
        await using stores = await makeMemoryStores()
        const { device: plain } = await setUp(stores)
        const { device } = counting(plain, PLAIN)

        const after = await refreshAfterRun(device)

        expect(after.refreshProblems).toEqual([
            {
                path: PLAIN,
                message: 'the note cannot be read, so its lists are not updated'
            }
        ])
    }, 60_000)

    // Review of issue 231: a note of the mark dropped out of it on a read
    // error, which can pass.
    test('a note that cannot be read stays owed, also when an earlier refresh left it', async () => {
        await using stores = await makeMemoryStores()
        const { device: plain, calls } = await setUp(stores)
        const { device } = counting(plain, PUBLIC_LIST)
        const links: NoteLinks = {
            resolve: () => PLAIN,
            linksOf: () => new Set(),
            tagsOf: () => new Set()
        }

        const after = await refreshAfterRun(device, undefined, () => {}, {
            written: [PLAIN],
            links,
            owed: false,
            owedPaths: [PUBLIC_LIST]
        })

        expect(calls).toEqual([])
        expect(after.remaining).toEqual([PUBLIC_LIST])
        expect(after.ranToEnd).toBeUndefined()
    }, 60_000)

    // Review of issue 231: the Stop of the author was seen only once the
    // serializer was called, not during the search of the notes.
    test('a stop during the search of the notes ends the refresh at once, and asks nothing', async () => {
        await using stores = await makeMemoryStores()
        const { device: plain, calls } = await setUp(stores)
        let release = (): void => undefined
        const held = new Promise<void>((resolve) => {
            release = resolve
        })
        const slow = (vault: Vault): Vault => ({
            ...vault,
            list: (folder) => vault.list(folder),
            listNames: (folder) => vault.listNames(folder),
            readBytes: (path) => vault.readBytes(path),
            size: (path) => vault.size(path),
            hasFolder: (path) => vault.hasFolder(path),
            write: (path, text, before) => vault.write(path, text, before),
            read: async (path) => {
                await held
                return await vault.read(path)
            },
            forRun: () => slow(vault.forRun())
        })
        const stop = new AbortController()
        setTimeout(() => {
            stop.abort()
        }, 50)
        // The reads end after 2 s, so a search that ignores the stop ends too.
        setTimeout(() => {
            release()
        }, 2000)

        const started = performance.now()
        const after = await refreshAfterRun(
            { ...plain, vault: slow(plain.vault) },
            undefined,
            () => {},
            undefined,
            { signal: stop.signal }
        )
        const took = performance.now() - started

        expect(took).toBeLessThan(1000)
        expect(calls).toEqual([])
        expect(after.ranToEnd).toBeUndefined()
        expect(after.refreshProblems).toEqual([
            {
                path: '',
                message: 'the update of the lists was stopped: it goes on at the next publication'
            }
        ])
    }, 60_000)

    test('the serializer is told that the refresh comes after a run', async () => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores)
        const moments: (string | undefined)[] = []
        const told = {
            ...device,
            lists: {
                refresh: (paths: readonly string[], moment?: string): Promise<RefreshResult> => {
                    moments.push(moment)
                    return Promise.resolve({
                        refreshed: new Set(paths),
                        written: new Map(),
                        wrote: false,
                        problems: []
                    })
                }
            }
        }

        await refreshAfterRun(told)

        expect(moments).toEqual(['after-run'])
    }, 60_000)
})

// Issue 186: the index of facts keeps, for each note, whether a list reads
// the state property and the shapes of its lists. The refresh after a run
// takes its notes from it, and reads only the notes that it asks.
describe('the refresh after a run takes the notes with a list from the index of facts (issue 186)', () => {
    const SEED_LIST = '50 Field guide/Queries/Seed notes.md'
    const SEEDS = '10 Garden/Seed library.md'
    const SAFE_QUERY = [
        '# Seed notes',
        '',
        '<!-- QueryToSerialize: LIST FROM #garden AND [[Seed library]] WHERE public_note -->',
        '<!-- SerializedQuery END -->',
        ''
    ].join('\n')

    /** The facts of every note of the vault, as the index of facts holds them after a check. */
    async function factsOfVault(vault: string): Promise<Map<string, NoteFacts>> {
        const facts = new Map<string, NoteFacts>()
        const entries = await readdir(vault, { recursive: true, withFileTypes: true })
        for (const entry of entries) {
            if (entry.isFile() && entry.name.endsWith('.md')) {
                const file = join(entry.parentPath, entry.name)
                const path = file.slice(vault.length + 1).replaceAll('\\', '/')
                facts.set(path, noteFactsOf(await readFile(file, 'utf8'), []))
            }
        }
        return facts
    }

    /** What the run changed: `PLAIN` was written and links to `targets`. */
    function changesOf(
        facts: ReadonlyMap<string, NoteFacts> | undefined,
        targets: readonly string[] = [],
        written: readonly string[] = [PLAIN]
    ): RunChanges {
        return {
            written,
            links: {
                resolve: (link) => (link === 'Seed library' ? SEEDS : undefined),
                linksOf: (path) => new Set(written.includes(path) ? targets : []),
                tagsOf: () => new Set(['#garden'])
            },
            owed: false,
            ...(facts === undefined ? {} : { known: (path: string) => facts.get(path) })
        }
    }

    test('only the notes that the refresh asks are read', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device: plain, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)
        const facts = await factsOfVault(vault)
        const { device, reads } = counting(plain)

        const after = await refreshAfterRun(device, undefined, () => {}, changesOf(facts))

        expect(reads).toEqual([PUBLIC_LIST])
        expect(calls).toEqual([[PUBLIC_LIST]])
        expect(after).toEqual({
            listsRefreshed: [PUBLIC_LIST],
            refreshProblems: [],
            asked: 1,
            leftOut: 1,
            ranToEnd: true
        })
    }, 60_000)

    test('a note whose named note a written note links to is asked, and read', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device: plain, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)
        const facts = await factsOfVault(vault)
        const { device, reads } = counting(plain)

        const after = await refreshAfterRun(device, undefined, () => {}, changesOf(facts, [SEEDS]))

        expect(sortByCodePoint(reads)).toEqual([PUBLIC_LIST, SEED_LIST])
        expect(calls).toEqual([[PUBLIC_LIST, SEED_LIST]])
        expect(after.leftOut).toBe(0)
    }, 60_000)

    test('a note that the index does not know is read, and decided on its text', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device: plain, calls } = await setUp(stores)
        const facts = await factsOfVault(vault)
        // Made after the check, and its event not seen yet.
        await note(vault, SEED_LIST, SAFE_QUERY)
        const { device, reads } = counting(plain)

        const after = await refreshAfterRun(device, undefined, () => {}, changesOf(facts))

        // Read to find its list, then again for its guards, as with no index.
        expect(sortByCodePoint(reads)).toEqual([PUBLIC_LIST, SEED_LIST, SEED_LIST])
        expect(calls).toEqual([[PUBLIC_LIST]])
        expect(after.leftOut).toBe(1)
    }, 60_000)

    test('with no check after the run, a note that no index holds is read (issue 232, S4)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device: plain, calls } = await setUp(stores)
        const facts = await factsOfVault(vault)
        // The notes of the index of the center, with no check after the run.
        const seen = new SeenNotes()
        for (const [one, fact] of facts) {
            seen.indexed(one, fact.readsPublication)
        }
        await note(vault, SEED_LIST, SAFE_QUERY.replace('[[Seed library]]', '[[]]'))
        const { device, reads } = counting(plain)

        await refreshAfterRun(device, { seen, older: [] }, () => {}, changesOf(facts, [SEED_LIST]))

        expect(sortByCodePoint(reads)).toEqual([PUBLIC_LIST, SEED_LIST, SEED_LIST])
        expect(calls).toEqual([[PUBLIC_LIST, SEED_LIST]])
    }, 60_000)

    test('a note asked from the index is read again: a guard or a list gone since is seen', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device, calls } = await setUp(stores)
        const facts = await factsOfVault(vault)
        await note(vault, PUBLIC_LIST, `---\npublish_ignore: true\n---\n${PUBLIC_QUERY}`)

        const after = await refreshAfterRun(device, undefined, () => {}, changesOf(facts))

        expect(calls).toEqual([])
        expect(after.asked).toBe(0)
    }, 60_000)

    test('the notes left to do by an earlier refresh are read and asked', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device: plain, calls } = await setUp(stores)
        await note(vault, SEED_LIST, SAFE_QUERY)
        const facts = await factsOfVault(vault)
        const { device, reads } = counting(plain)

        const after = await refreshAfterRun(device, undefined, () => {}, {
            ...changesOf(facts),
            owedPaths: [SEED_LIST]
        })

        expect(sortByCodePoint(reads)).toEqual([PUBLIC_LIST, SEED_LIST])
        expect(calls).toEqual([[PUBLIC_LIST, SEED_LIST]])
        expect(after.continued).toBe(1)
    }, 60_000)

    // The measure of issue 186: a large invented vault in the real shapes of
    // the author (most lists `FROM #tag AND [[]]`, a few with a folder), and a
    // publication of two notes. It counts the notes read and the notes asked.
    test('on a large invented vault, the refresh reads only the notes that it asks', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device: plain } = await setUp(stores)
        const SELF = 1200
        const FOLDER = 40
        const PLAIN_NOTES = 1760
        const path = (kind: string, index: number): string =>
            `60 Bulk/${kind} ${String(index).padStart(4, '0')}.md`
        const list = (from: string): string =>
            `# A list\n\n<!-- QueryToSerialize: LIST FROM ${from} WHERE public_note = true SORT file.name ASC -->\n<!-- SerializedQuery END -->\n`
        await mkdir(join(vault, '60 Bulk'), { recursive: true })
        const writes: Promise<void>[] = []
        for (let index = 0; index < SELF; index += 1) {
            writes.push(writeFile(join(vault, path('Topic', index)), list('#garden AND [[]]')))
        }
        for (let index = 0; index < FOLDER; index += 1) {
            writes.push(writeFile(join(vault, path('Folder list', index)), list('"60 Bulk"')))
        }
        for (let index = 0; index < PLAIN_NOTES; index += 1) {
            writes.push(writeFile(join(vault, path('Note', index)), `# A note\n\n#garden\n`))
        }
        await Promise.all(writes)
        const facts = await factsOfVault(vault)
        // Two published notes, each linking to three topics.
        const written = [path('Note', 0), path('Note', 1)]
        const targets = [0, 1, 2, 500, 501, 502].map((index) => path('Topic', index))
        const run = async (
            known: ReadonlyMap<string, NoteFacts> | undefined,
            check?: { seen: SeenNotes; older: string[] }
        ): Promise<{ reads: number; asked: number | undefined; leftOut: number | undefined }> => {
            const { device, reads } = counting(plain)
            const after = await refreshAfterRun(
                device,
                check,
                () => {},
                changesOf(known, targets, written)
            )
            return { reads: reads.length, asked: after.asked, leftOut: after.leftOut }
        }
        const seen = new SeenNotes()
        for (const [one, fact] of facts) {
            if (fact.readsPublication) {
                seen.reader(one)
            }
        }
        // The notes with a list: the topics, the folder lists and the list of the setup.
        const holders = SELF + FOLDER + 1

        // Before: with no check after the run, every note is read, then each
        // note with a list again; with that check, each note with a list.
        const scan = await run(undefined)
        const afterCheck = await run(undefined, { seen, older: [] })
        // After: only the notes that the refresh asks.
        const indexed = await run(facts)

        // The rule asks the same notes: the folder lists, the list of the setup and the six topics.
        const asked = FOLDER + 1 + targets.length
        for (const one of [scan, afterCheck, indexed]) {
            expect(one.asked).toBe(asked)
            expect(one.leftOut).toBe(holders - asked)
        }
        // The folders of the deny list are not read.
        const outsideDenyList = [...facts.keys()].filter(
            (one) => !['80 Templates/', '90 Locked Shed/'].some((folder) => one.startsWith(folder))
        )
        expect(scan.reads).toBe(outsideDenyList.length + holders)
        expect(afterCheck.reads).toBe(holders)
        expect(indexed.reads).toBe(asked)
    }, 180_000)
})
