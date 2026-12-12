import { expect, spyOn } from 'bun:test'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    gitEnvironment,
    makeContentStoreCopy,
    memoryGit,
    testDevice,
    testPull
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import { fileNoteTypes } from '../publishing/node/device.ts'
import { reportOfRun } from '../publishing/deploy.ts'
import type {
    DeployKind,
    Deployment,
    DeployRecord,
    DeployReport,
    TakedownEntry,
    TakedownMarker
} from '../publishing/deploy.ts'
import { PublicationCenter } from './center.ts'
import type { CenterHost, FileStat } from './center.ts'
import type { FileTree, IndexStat } from './fact-index.ts'
import type { Device, Vault, VaultEntry } from '../publishing/ports.ts'

// The set-up of the tests of the controller of the publication center (issue
// 39, R67), shared by its spec files (issue 247): `center-<topic>.spec.ts`.
// A test makes its stores with `makeMemoryStores()` (the content store in
// memory of packages/testing) or with `makeTestStores()` (real git, only in
// `center-git.spec.ts`); `setUp`, `testDevice` and `git` work on both.

export const NOTE = '10 Garden/Frost dates explained.md'
export const SECOND = '10 Garden/Compost basics.md'
export const NEW_BED = '10 Garden/A new bed.md'
export const PLAN = '10 Garden/Garden plan.md'
export const RAIN = '10 Garden/Rain barrel.md'

/** The properties of a note of the vault on the disk, as the metadata cache of Obsidian gives them. */
export function propertiesOnDisk(vault: string, path: string): Record<string, unknown> | undefined {
    try {
        const text = readFileSync(join(vault, path), 'utf8')
        const [, block] = text.split(/^---\r?\n/mu)
        const value: unknown = parse(block ?? '')
        return typeof value === 'object' && value !== null
            ? (value as Record<string, unknown>)
            : undefined
    } catch {
        return undefined
    }
}

export async function git(...args: string[]): Promise<string> {
    // A copy or a content store in memory answers as git (issue 247).
    const memory = await memoryGit(args)
    if (memory !== undefined) {
        return memory.trim()
    }
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'pipe' })
    const out = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed`)
    }
    return out.trim()
}

/** The size and the time of a note of the vault, as the plugin reads them for an event. */
export async function statOf(vault: string, path: string): Promise<FileStat | undefined> {
    try {
        const facts = await stat(join(vault, path))
        return { size: facts.size, mtime: facts.mtimeMs }
    } catch {
        return undefined
    }
}

/** The plan of an agent (the `plan` tool of the MCP server), as data: the one plan of the center (issue 232). */
export interface AgentPlan {
    readonly plan: {
        readonly publish: string[]
        readonly update: string[]
        readonly move: { from: string; to: string }[]
    }
    readonly listsNotRefreshed: string[]
    readonly liveQueries: string[]
    readonly tooLarge: { file: string; path: string; size: number }[]
}

/** Asks the center for the plan of these notes, as an agent does, and gives its answer. */
export async function planOfAgent(
    center: PublicationCenter,
    include: string[]
): Promise<AgentPlan> {
    const answer = await center.serve({ tool: 'plan', include, hold: [], remove: [], pair: [] })
    if (answer.failure !== undefined) {
        throw new Error(answer.failure)
    }
    return JSON.parse(answer.output) as AgentPlan
}

export interface Setup {
    readonly vault: string
    readonly copy: string
    readonly center: PublicationCenter
    /** The labels of the "started" messages of the publications. */
    readonly started: string[]
    /** The device of the center, as its host makes it. */
    readonly device: () => Device
}

export async function setUp(
    stores: TestStores,
    configured = true,
    deploy?: CenterHost['deploy'],
    takedowns?: CenterHost['takedowns'],
    /** Changes the device, for example to report an event of Obsidian during a write. */
    wrap: (device: Device, vault: string) => Device = (device) => device,
    /** More of the host, for example where a publication goes. */
    more: Partial<CenterHost> = {}
): Promise<Setup> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    let minute = 0
    const started: string[] = []
    const device = (): Device => {
        if (!configured) {
            throw new Error('Set the folder of the copy of the content store in the settings')
        }
        return wrap(
            testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage,
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
            }),
            vault
        )
    }
    const center = new PublicationCenter({
        device,
        pull: () => testPull({ contentStore: copy }),
        // The properties of a note as the metadata cache of Obsidian holds them (issue 225).
        noteProperties: (path) => propertiesOnDisk(vault, path),
        // A clock that the test drives: one minute per question.
        now: () => new Date(Date.UTC(2031, 3, 1, 8, minute++)),
        deviceName: 'garden-shed',
        stat: (path) => statOf(vault, path),
        started: (label) => {
            started.push(label)
        },
        ...(deploy === undefined ? {} : { deploy }),
        ...(takedowns === undefined ? {} : { takedowns }),
        ...more
    })
    return { vault, copy, center, started, device }
}

export const JOURNAL = join(
    '.obsidian',
    'plugins',
    'dsebastien-vault-publish',
    'renames',
    '00000000000000aa.jsonl'
)

/**
 * Another note takes the path of a note after the check, as Obsidian reports
 * it: the note is deleted, another one is made at its path (issue 223).
 */
export async function replaceNote(
    vault: string,
    center: PublicationCenter,
    path: string,
    text: string
): Promise<void> {
    await rm(join(vault, path))
    await writeFile(join(vault, path), text)
    center.noteChanged(path, await statOf(vault, path))
}

/**
 * Renames a note of the vault after the check, as Obsidian does: the rename
 * journal records it, and the center hears of it (issue 223).
 */
export async function renameNote(
    vault: string,
    center: PublicationCenter,
    from: string,
    to: string
): Promise<void> {
    await mkdir(join(vault, to, '..'), { recursive: true })
    await rename(join(vault, from), join(vault, to))
    await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
    await appendFile(
        join(vault, JOURNAL),
        `{"from":"${from}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${to}"}
`
    )
    center.noteRenamed(from, to)
    center.noteChanged(to)
}

/** The line of a ticked note that is no longer in the vault (issue 223). */
export function goneText(path: string): string {
    return `"${path}" was not published: it is no longer in the vault. If you renamed it, tick it under its new name.`
}

/** The result line of a deploy that went live, as the deploy of the site writes it (issue 32). */
export const LIVE_LINE =
    'DEPLOY-RESULT {"build":"ok","deploy":"ok","live":true,"url":"https://preview.example.org/","contentRevision":"0123456789abcdef0123456789abcdef01234567","uploaded":1,"deleted":0,"warnings":[],"error":null}'

/** The result line of a deploy that went live, as the progress file holds it (issue 231). */
export const RESULT = JSON.parse(LIVE_LINE.slice('DEPLOY-RESULT '.length)) as Record<
    string,
    unknown
>

/**
 * A deploy of the host that the test drives: it records each run, and holds
 * it until the test lets it go when `held` is true. It starts no process.
 */
export function fakeDeploy(answer: (kind: DeployKind) => DeployReport) {
    const runs: DeployKind[] = []
    const waiting: (() => void)[] = []
    const fake = {
        runs,
        held: false,
        /** Lets the oldest held run go on. */
        release: (): void => {
            waiting.shift()?.()
        },
        deploy: async (kind: DeployKind): Promise<Deployment> => {
            runs.push(kind)
            if (fake.held) {
                await new Promise<void>((resolve) => waiting.push(resolve))
            }
            return { report: answer(kind), output: `Building the site\n${LIVE_LINE}\n` }
        }
    }
    return fake
}

/** A marker of the takedowns in memory: the entries that it holds, and every entry that it got. */
export function memoryMarker(): TakedownMarker & {
    held: Map<string, TakedownEntry>
    added: TakedownEntry[]
} {
    const held = new Map<string, TakedownEntry>()
    const added: TakedownEntry[] = []
    let next = 0
    return {
        held,
        added,
        entries: () => Promise.resolve([...held].map(([id, entry]) => ({ id, entry }))),
        add: (entry) => {
            next += 1
            held.set(String(next), entry)
            added.push(entry)
            return Promise.resolve(String(next))
        },
        replace: (id, entry) => {
            held.set(id, entry)
            return Promise.resolve()
        },
        remove: (id) => {
            held.delete(id)
            return Promise.resolve()
        },
        isAncestor: () => Promise.resolve(undefined)
    }
}

/** Waits until no deploy runs. */
export async function deployEnd(center: PublicationCenter): Promise<void> {
    while (center.state.deployment?.running !== false) {
        await Bun.sleep(5)
    }
}

export const live = (kind: DeployKind): DeployReport => reportOfRun(0, `${LIVE_LINE}\n`, kind)

/**
 * A device whose check after a push waits (issue 231): once armed, its fetch
 * of the content store holds after the next push, until the test lets it go.
 */
export function holdingAfterPush(): {
    wrap: (device: Device) => Device
    arm: () => void
    letGo: () => void
} {
    let armed = false
    let pushed = false
    let held = Promise.resolve()
    let letGo = (): void => undefined
    return {
        arm: () => {
            armed = true
            pushed = false
            held = new Promise<void>((resolve) => {
                letGo = resolve
            })
        },
        letGo: () => {
            armed = false
            letGo()
        },
        wrap: (device) => ({
            ...device,
            store: {
                ...device.store,
                commitAndPush: async (...args) => {
                    await device.store.commitAndPush(...args)
                    pushed = true
                },
                verify: async (fetch) => {
                    if (armed && pushed) {
                        await held
                    }
                    return await device.store.verify(fetch)
                }
            }
        })
    }
}

/** Waits at most `ms` milliseconds until the deploy of the fake was asked. */
export async function deployAsked(
    fake: { runs: readonly DeployKind[] },
    ms = 15_000
): Promise<void> {
    const end = Date.now() + ms
    while (fake.runs.length === 0 && Date.now() < end) {
        await Bun.sleep(5)
    }
}

/** A record of the deploys of a device in memory, with the files of the progress (issue 231). */
export function memoryRecord(): DeployRecord & {
    text: string
    history: string | undefined
    stops: number
    kills: number
    alive: boolean
} {
    const record = {
        text: '',
        history: undefined as string | undefined,
        stops: 0,
        kills: 0,
        alive: false,
        started: () => Promise.resolve(),
        ended: () => Promise.resolve(),
        running: () => Promise.resolve(record.alive),
        saveLast: () => Promise.resolve(),
        last: () => Promise.resolve(undefined),
        progressText: () => Promise.resolve(record.text === '' ? undefined : record.text),
        historyText: () => Promise.resolve(record.history),
        requestStop: () => {
            record.stops += 1
            return Promise.resolve()
        },
        killRunning: () => {
            record.kills += 1
            return Promise.resolve()
        }
    }
    return record
}

export const eventAt = (seconds: number): string =>
    new Date(Date.UTC(2031, 3, 1, 8, 0, seconds)).toISOString()
export const jsonl = (...events: object[]): string =>
    events.map((event) => JSON.stringify(event)).join('\n') + '\n'

/** The timers of the host that the test fires by hand. */
export function timers(): {
    later: NonNullable<CenterHost['later']>
    fire: () => Promise<void>
} {
    const waiting: (() => void)[] = []
    return {
        later: (_ms, run) => {
            waiting.push(run)
            return () => {
                const index = waiting.indexOf(run)
                if (index >= 0) {
                    waiting.splice(index, 1)
                }
            }
        },
        fire: async () => {
            for (const run of waiting.splice(0)) {
                run()
            }
            await Bun.sleep(20)
        }
    }
}

// A push that arrived, but whose answer was lost (issue 224): the center
// finishes the publication, or waits for the content store in the background
// with one plain line, and never publishes a note twice.

/** Every file of the copy but git, as one text. */
export async function storeText(copy: string): Promise<string> {
    const parts: string[] = []
    for (const entry of await readdir(copy, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name)
        const name = path.slice(copy.length + 1).replaceAll('\\', '/')
        if (entry.isFile() && !name.startsWith('.git/')) {
            parts.push(`${name}\n${await readFile(path, 'utf8')}`)
        }
    }
    return parts.join('\n')
}

/** Two files with the same bytes, one for each note, and the published notes that link to them. */
export async function sameBytes(
    vault: string,
    center: PublicationCenter,
    both: boolean
): Promise<void> {
    await mkdir(join(vault, '30 Shared'), { recursive: true })
    await writeFile(join(vault, '30 Shared/one.txt'), 'Same bytes\n')
    await writeFile(join(vault, '30 Shared/two.txt'), 'Same bytes\n')
    await appendFile(join(vault, NOTE), '\n[[one.txt]]\n')
    await appendFile(join(vault, SECOND), '\n[[two.txt]]\n')
    await center.check()
    center.choose((queue, choices) => {
        const one = toggleRow(queue, choices, NOTE)
        return both ? toggleRow(queue, one, SECOND) : one
    })
    await center.publish()
    // The file of the first note moves into a folder of the deny list.
    await rm(join(vault, '30 Shared/one.txt'))
    await writeFile(join(vault, '90 Locked Shed/one.txt'), 'Same bytes\n')
}

export async function countsOf(stores: TestStores, ticks: () => number): Promise<number[]> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    const center = new PublicationCenter({
        device: () =>
            testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage,
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
            }),
        pull: () => testPull({ contentStore: copy }),
        now: () => new Date(Date.UTC(2031, 3, 1, 8, 0)),
        ticks,
        deviceName: 'garden-shed'
    })
    const counts: number[] = []
    center.subscribe(() => {
        const { progress } = center.state
        if (progress?.step === 'reading the notes' && counts.at(-1) !== progress.done) {
            counts.push(progress.done ?? -1)
        }
    })
    await center.check()
    return counts
}

/** A published note moved by a rename journal, whose text at the new path changed: ticked. */
export async function tickedMovedNote(vault: string, center: PublicationCenter): Promise<string> {
    await center.check()
    center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
    await center.publish()
    const moved = '10 Garden/Moved/Frost dates explained.md'
    await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
    await rm(join(vault, NOTE))
    await writeFile(join(vault, moved), 'Another text at the new path.\n')
    await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
    await writeFile(
        join(vault, JOURNAL),
        `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
    )
    await center.check()
    expect(center.state.queue?.movedEdited).toEqual([moved])
    center.choose((queue, choices) => toggleRow(queue, choices, moved))
    return moved
}

/**
 * A center whose vault changes right after each preparation of a
 * publication, the given number of times: the write then finds that the
 * vault changed (issue 223).
 */
export async function setUpWithEditsAfterPreparation(
    stores: TestStores,
    edits: { left: number }
): Promise<Setup> {
    return await setUp(stores, true, undefined, undefined, (device, vault) => ({
        ...device,
        local: {
            ...device.local,
            save: async (id: string, record: string) => {
                await device.local.save(id, record)
                if (edits.left > 0) {
                    edits.left -= 1
                    await appendFile(join(vault, NOTE), 'Written after the preparation.\n')
                }
            }
        }
    }))
}

/** A scheduler that the test runs: `fire` runs the wait that is pending. */
export function scheduler() {
    const later = {
        pending: undefined as (() => void) | undefined,
        fire() {
            const run = later.pending
            later.pending = undefined
            run?.()
        },
        host: {
            later: (_ms: number, run: () => void) => {
                later.pending = run
                return () => {
                    if (later.pending === run) {
                        later.pending = undefined
                    }
                }
            },
            viewOpen: () => true,
            ticks: () => 0
        } satisfies Partial<CenterHost>
    }
    return later
}

/** Runs `work` with the console warnings caught: the technical text goes there. */
export async function quietly(work: () => Promise<unknown>): Promise<void> {
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
        await work()
    } finally {
        warned.mockRestore()
    }
}

export async function pending(later: { pending: (() => void) | undefined }): Promise<void> {
    while (later.pending === undefined) {
        await Bun.sleep(10)
    }
}

export const mainOf = (stores: TestStores) =>
    git('--git-dir', stores.contentStore, 'rev-parse', 'main')

/** The file tree of Obsidian for a test: the files and the folders of the vault as they are now, but the hidden ones. */
export async function treeOf(vault: string): Promise<FileTree> {
    const files = new Map<string, IndexStat>()
    const folders = new Map<string, VaultEntry[]>()
    const walk = async (folder: string): Promise<void> => {
        const entries: VaultEntry[] = []
        for (const entry of await readdir(join(vault, folder), { withFileTypes: true })) {
            if (entry.name.startsWith('.')) {
                continue
            }
            const path = folder === '' ? entry.name : `${folder}/${entry.name}`
            if (entry.isDirectory()) {
                entries.push({ name: entry.name, kind: 'folder' })
                await walk(path)
            } else {
                const facts = await stat(join(vault, path))
                entries.push({ name: entry.name, kind: 'file' })
                files.set(path, { size: facts.size, mtime: facts.mtimeMs })
            }
        }
        folders.set(folder, entries)
    }
    await walk('')
    return { stat: (path) => files.get(path), list: (folder) => folders.get(folder) }
}

/** What the vault of a device asked of the disk (issue 220): the files read, the files whose stat it took, and the folders listed. */
export interface DiskUse {
    readonly reads: string[]
    readonly stats: string[]
    readonly lists: string[]
}

/** A vault that records in `use` each read of a file, each stat of a file and each listing of a folder. */
export function usingDisk(vault: Vault, use: DiskUse): Vault {
    const stat = vault.stat?.bind(vault)
    return {
        ...vault,
        read: async (path) => {
            use.reads.push(path)
            return await vault.read(path)
        },
        readBytes: async (path) => {
            use.reads.push(path)
            return await vault.readBytes(path)
        },
        list: async (folder) => {
            use.lists.push(folder)
            return await vault.list(folder)
        },
        listNames: async (folder) => {
            use.lists.push(folder)
            return await vault.listNames(folder)
        },
        ...(stat === undefined
            ? {}
            : {
                  stat: async (path: string) => {
                      use.stats.push(path)
                      return await stat(path)
                  }
              }),
        forRun: () => usingDisk(vault.forRun(), use)
    }
}

/**
 * Waits for the end of the quiet check after a deploy (issue 232, S4), at
 * most 15 s: a test on real git removes its folders only after it.
 */
export async function quietCheckDone(center: PublicationCenter): Promise<void> {
    const end = Date.now() + 15_000
    await Bun.sleep(20)
    while (
        (center.state.step !== undefined || center.state.deployment?.running === true) &&
        Date.now() < end
    ) {
        await Bun.sleep(5)
    }
}
