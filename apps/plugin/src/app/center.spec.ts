import { describe, expect, spyOn, test } from 'bun:test'
import {
    appendFile,
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    truncate,
    utimes,
    writeFile
} from 'node:fs/promises'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    ageVault,
    anotherDevicePushesFirst,
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    rejectionOf,
    sealHead,
    setNetwork
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import {
    bulkScope,
    bulkText,
    filterRows,
    NO_CHOICES,
    rowsOf,
    setTicks,
    SKIP_REASONS,
    summaryOf,
    toggleRow,
    REMOVAL_FAILED,
    toggleRemoval,
    toggleTechnical,
    markUnpublish,
    withheldCardsText
} from '../publishing/center.ts'
import type { Row } from '../publishing/center.ts'
import {
    edit as editOf,
    plan as planOf,
    publish as publishOf,
    reviewProposal as reviewProposalOf,
    reviewStoreSetting
} from '../publishing/tool.ts'
import {
    fileNoteTypes,
    fileNoteTypesWithMatchingRules,
    nodeDevice,
    pullContentStore
} from '../publishing/node/device.ts'
import {
    deployCommandOf,
    deploymentText,
    lastText,
    reportOfNothing,
    reportOfStartError,
    reportOfRun,
    reportOfStop,
    startedText
} from '../publishing/deploy.ts'
import type {
    DeployKind,
    Deployment,
    DeployRecord,
    DeployReport,
    TakedownEntry,
    TakedownMarker
} from '../publishing/deploy.ts'
import { contentHash, sha256Hex } from '../publishing/hash.ts'
import { RACY_MARGIN } from '../publishing/stored-state.ts'
import {
    configurationChangeText,
    denyEntryOf,
    deployNotSetText,
    folderMenuTitle,
    foldersOf,
    rowFolderTitle,
    sortedForView,
    listsAfterRunText,
    OWED_REFRESH_TEXT,
    onlyDeployProgressChanged,
    onlyProgressChanged,
    refreshingText,
    deployLogLine,
    deployText,
    DEPLOY_FAILED,
    DEPLOY_TOO_LONG,
    shownWarnings,
    NOT_READY_RETRY,
    PublicationCenter,
    STALE_LISTS,
    NOT_SEALED,
    STORE_MOVED,
    CANCEL_TOO_LATE,
    FALLBACK,
    isTechnical,
    PULL_FAILED
} from './center.ts'
import type { CenterHost, CheckProgress, FileStat } from './center.ts'
import type { NoteLinks } from '../publishing/changed-lists.ts'
import type {
    ListRefresh,
    RefreshMoment,
    RefreshOptions,
    RefreshProgress
} from '../publishing/ports.ts'
import type { Destination } from './destination.ts'
import {
    CONFIRMATION_NOT_KNOWN,
    LONG_WAIT_MINUTES,
    PUBLICATION_WAITS,
    PUSH_NOT_KNOWN,
    PUSH_WAITS,
    TAKEDOWN_NOT_KNOWN,
    UNPUBLISH_NOT_KNOWN
} from './messages.ts'
import { FactIndex } from './fact-index.ts'
import type { FileTree, IndexStat } from './fact-index.ts'
import { compareCodePoints } from '../publishing/order.ts'
import { STARTER_KIT_ID, starterKitNoteTypes } from './starter-kit.ts'
import { STOP_ASKED, STOPPED } from '../publishing/progress-view.ts'
import type { RetryClock } from './starter-kit.ts'
import { StoreMoved } from '../publishing/ports.ts'
import type { Device, Vault, VaultEntry } from '../publishing/ports.ts'

// The controller of the publication center (issue 39, R67): what the view
// starts, one activity at a time, with the run log and the report. It runs
// the operations of the logic on a real device: a copy of the fixture vault,
// a copy of the content store and an attachment storage made for the test.
// The view itself is checked by hand in Obsidian (section 18.1 of the spec).

const NOTE = '10 Garden/Frost dates explained.md'
const SECOND = '10 Garden/Compost basics.md'
const NEW_BED = '10 Garden/A new bed.md'
const PLAN = '10 Garden/Garden plan.md'
const RAIN = '10 Garden/Rain barrel.md'

async function git(...args: string[]): Promise<string> {
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'pipe' })
    const out = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed`)
    }
    return out.trim()
}

/** The size and the time of a note of the vault, as the plugin reads them for an event. */
async function statOf(vault: string, path: string): Promise<FileStat | undefined> {
    try {
        const facts = await stat(join(vault, path))
        return { size: facts.size, mtime: facts.mtimeMs }
    } catch {
        return undefined
    }
}

/** The plan of an agent (the `plan` tool of the MCP server), as data: the one plan of the center (issue 232). */
interface AgentPlan {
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
async function planOfAgent(center: PublicationCenter, include: string[]): Promise<AgentPlan> {
    const answer = await center.serve({ tool: 'plan', include, hold: [], remove: [], pair: [] })
    if (answer.failure !== undefined) {
        throw new Error(answer.failure)
    }
    return JSON.parse(answer.output) as AgentPlan
}

interface Setup {
    readonly vault: string
    readonly copy: string
    readonly center: PublicationCenter
    /** The labels of the "started" messages of the publications. */
    readonly started: string[]
}

async function setUp(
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
    const center = new PublicationCenter({
        device: () => {
            if (!configured) {
                throw new Error('Set the folder of the copy of the content store in the settings')
            }
            return wrap(
                nodeDevice({
                    vault,
                    contentStore: copy,
                    attachmentStorage: stores.attachmentStorage,
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
                }),
                vault
            )
        },
        pull: () => pullContentStore({ contentStore: copy }),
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
    return { vault, copy, center, started }
}

const JOURNAL = join(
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
async function replaceNote(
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
async function renameNote(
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
function goneText(path: string): string {
    return `"${path}" was not published: it is no longer in the vault. If you renamed it, tick it under its new name.`
}

describe('the publication center', () => {
    test('a check fills the four lists and says when it ran', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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

    test('publishes the ticked notes, reports them with their addresses, and checks again', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        expect(center.label()).toBe('Publish: 2 new')

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind).toBe('publication')
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND,
            NOTE
        ])
        expect(state.report?.addresses).toEqual([
            {
                path: SECOND,
                url: 'https://notes.dsebastien.net/10+Garden/Compost+basics'
            },
            {
                path: NOTE,
                url: 'https://notes.dsebastien.net/10+Garden/Frost+dates+explained'
            }
        ])
        expect(state.queue?.unchanged).toEqual([SECOND, NOTE])
        expect(state.choices).toEqual(NO_CHOICES)
        expect(center.label()).toBe('Nothing to publish')
    }, 60_000)

    test('publishes the ticked notes when the vault changed after the check, and leaves the rest for the next publication (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.label()).toBe('Publish: 1 new')
        // The published note is edited after the check: the author never
        // saw it in the lists, so it waits.
        await writeFile(join(vault, NOTE), 'An edit after the check.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.report.updated : []).toEqual([])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(state.report?.kind === 'publication' ? state.report.skipped : []).toEqual([
            { reason: SKIP_REASONS.changedAfterCheck, paths: [NOTE] }
        ])
        expect(SKIP_REASONS.changedAfterCheck).not.toMatch(/\b(plan|check|source|selection)\b/u)
        expect(started.at(-1)).toBe('Publish: 1 new')
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).not.toContain('An edit after')
        expect(state.queue?.changed).toEqual([NOTE])
    }, 60_000)

    test('a ticked note that is gone from the vault is not published, and the message names it in plain words (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        // The note goes away after the check.
        await rm(join(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.report).toBeUndefined()
        expect(state.error).toBe(
            `"${NOTE}" was not published: it is no longer in the vault. If you renamed it, tick it under its new name.`
        )
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(state.queue?.new).not.toContain(NOTE)
    }, 60_000)

    test('a ticked note that is gone is left out, and the other ticked notes are published (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await rm(join(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            `"${NOTE}" was not published: it is no longer in the vault. If you renamed it, tick it under its new name.`
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    /** Two files with the same bytes, one for each note, and the published notes that link to them. */
    async function sameBytes(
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

    test('the plan of the view reads the open users of guardedAttachments after the plan: an update that drops the open file', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await sameBytes(vault, center, true)
        // The update of the other note no longer lists the same bytes.
        const text = await readFile(join(vault, SECOND), 'utf8')
        await writeFile(join(vault, SECOND), text.replace('\n[[two.txt]]\n', ''))
        await center.check()

        expect(center.plan()?.guardedAttachments).toEqual([NOTE])
        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
    }, 60_000)

    test('the plan of the view reads the open users of guardedAttachments after the plan: a new note that publishes the same bytes', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await sameBytes(vault, center, false)
        await center.check()
        expect(center.plan()?.guardedAttachments).toEqual([NOTE])
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))

        expect(center.plan()?.guardedAttachments).toEqual([])
        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        ).toEqual([SECOND])
    }, 60_000)

    test('unpublishes a marked note with the next publication', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) => markUnpublish(queue, choices, NOTE))
        expect(center.label()).toBe('Publish: 1 removal')

        await center.publish()

        const { state } = center
        expect(state.report?.kind === 'publication' ? state.report.report.removed : []).toEqual([
            NOTE
        ])
        expect(state.queue?.new).toContain(NOTE)
    }, 60_000)

    test('takes a note down at once, and checks again', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        await center.takedown([NOTE])

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'takedown' ? state.report.report.takenDown : []).toEqual([
            NOTE
        ])
        expect(state.queue?.new).toContain(NOTE)
    }, 60_000)

    test('a refused takedown changes nothing and says why', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        await center.takedown([NOTE])

        expect(center.state.report).toBeUndefined()
        expect(center.state.error).toContain('is the path of no manifest entry')
    }, 60_000)

    // The view opens again, the command runs, or the button is clicked while a
    // check runs: each one waits for that check and gets its result (issue 149).
    test('a check asked while a check runs joins it and gets its result', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)

        await Promise.all([center.check(), center.check(), center.check()])

        const texts = center.state.log.map((line) => line.text)
        expect(texts.filter((text) => text === 'Check started')).toHaveLength(1)
        expect(center.state.queue?.new).toContain(NOTE)
    }, 60_000)

    // A check of 20,000 notes takes minutes: the view shows where it is,
    // also when it opens again during the check (issue 149).
    test('a check shows its steps, the count of the notes read and when it started', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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

    async function countsOf(stores: TestStores, ticks: () => number): Promise<number[]> {
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const center = new PublicationCenter({
            device: () =>
                nodeDevice({
                    vault,
                    contentStore: copy,
                    attachmentStorage: stores.attachmentStorage,
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
                }),
            pull: () => pullContentStore({ contentStore: copy }),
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

    test('a check gives the view at most 4 counts per second', async () => {
        await using still = await makeTestStores()
        await using moving = await makeTestStores()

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
        await using stores = await makeTestStores()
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
        const NOT_READY =
            'The note types are not ready yet: Obsidian has not indexed all the notes. The lists refresh by themselves when it is ready.'
        const LONG_WAIT = (LONG_WAIT_MINUTES + 1) * 60 * 1000

        /** The Starter Kit of Obsidian: busy while `busy` is set, else it answers from the fixture. */
        interface Kit {
            busy: boolean
            asked: number
        }

        /** A scheduler that the test runs: `fire` runs the retry that waits. */
        interface Later {
            readonly asked: number[]
            pending: (() => void) | undefined
            cancelled: number
            open: boolean
            fire(): void
        }

        interface Busy {
            readonly center: PublicationCenter
            readonly kit: Kit
            readonly later: Later
            /** The waits of the retries of one question (`RetryClock`). */
            readonly waits: number[]
            /** The milliseconds of the clock of the center (`ticks`). */
            readonly time: { ms: number }
        }

        async function setUpBusy(
            stores: TestStores,
            busy: boolean,
            options: { readyAfterWait?: boolean; pull?: CenterHost['pull'] } = {}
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
                    return kit.busy ? BUSY : { success: true, data: await answers.recognize(paths) }
                }
            }
            const port = starterKitNoteTypes(
                { plugins: { plugins: { [STARTER_KIT_ID]: { api } } } },
                undefined,
                clock
            )
            const later: Later = {
                asked: [],
                pending: undefined,
                cancelled: 0,
                open: true,
                fire() {
                    const run = later.pending
                    later.pending = undefined
                    run?.()
                }
            }
            const time = { ms: 0 }
            const { center } = await setUp(
                stores,
                true,
                undefined,
                undefined,
                (device) => ({ ...device, noteTypes: port }),
                {
                    later: (ms, run) => {
                        later.asked.push(ms)
                        later.pending = run
                        return () => {
                            if (later.pending === run) {
                                later.pending = undefined
                            }
                            later.cancelled += 1
                        }
                    },
                    viewOpen: () => later.open,
                    ticks: () => time.ms,
                    ...(options.pull === undefined ? {} : { pull: options.pull })
                }
            )
            return { center, kit, later, waits, time }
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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

        test('the background retry removes the line as soon as the answer comes', async () => {
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
            const { center, later } = await setUpBusy(stores, true)

            await quietly(async () => {
                const running = center.check()
                center.stopRetries()
                await running
            })

            expect(later.asked).toEqual([])
        }, 60_000)

        test('a retry while another activity runs waits for its end', async () => {
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
            const busy = await setUpBusy(stores, true)
            const { center, later, time } = busy
            await quietly(() => center.check())

            time.ms += LONG_WAIT
            await retry(busy)

            expect(center.state.notReady).toContain('the note "A.md"')
            expect(center.state.notReady).toContain('Open the note in Obsidian')
            expect(later.pending).toBeDefined()
        }, 60_000)

        test('the check after a publication that succeeded says that the publication is done', async () => {
            await using stores = await makeTestStores()
            const busy = await setUpBusy(stores, false)
            const { center, kit } = busy
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            busyFrom(center, kit, 'Publication done')

            await quietly(() => center.publish())

            expect(center.state.report?.kind).toBe('publication')
            expect(center.state.error).toBeUndefined()
            expect(center.state.failure).toBeUndefined()
            expect(center.state.notReady).toBe(`The publication is done. ${NOT_READY}`)

            kit.busy = false
            await retry(busy)
            expect(center.state.notReady).toBeUndefined()
        }, 60_000)

        test('the check after a change of the settings says that the change is done, until a new run', async () => {
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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

        test('a publication that waits too long stops, names the note, and says that nothing was published', async () => {
            await using stores = await makeTestStores()
            const { center, kit, later, time } = await setUpBusy(stores, false)
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            // The click asks the Starter Kit while it prepares (issue 232): it writes no scan again.
            kit.busy = true

            const warnings = quietly(() => center.publish())
            while (later.pending === undefined) {
                await new Promise((resolve) => setTimeout(resolve, 10))
            }
            time.ms += LONG_WAIT
            later.fire()
            await warnings

            expect(center.state.report).toBeUndefined()
            expect(center.state.error).toContain('the note "A.md"')
            expect(center.state.error).toContain(
                'This step stopped before it published or changed anything.'
            )
        }, 60_000)

        test('an agent gets the plain text and the technical details', async () => {
            await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
            attachments: nodeDevice({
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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

    test('pulls a copy that is behind, then checks again', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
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
        expect(center.state.queue?.behind).toBe(1)

        await center.pull()

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.behind).toBe(0)
    }, 60_000)

    test('a check while a run holds the lock fetches nothing and says why', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'lock'), '{"command":"plan"}\n')
        const fetched = join(copy, '.git', 'FETCH_HEAD')

        await center.check()

        expect(center.state.error).toContain('a publication runs on this device')
        expect(await Bun.file(fetched).exists()).toBe(false)
    }, 60_000)

    test('takes a moved note down by its new path, before the move is published', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
        await rename(join(vault, NOTE), join(vault, moved))
        await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
        )
        await center.check()
        expect(center.state.queue?.renamed).toEqual([{ from: NOTE, to: moved }])
        expect(center.storePathOf(moved)).toBe(NOTE)

        await center.takedown([moved])

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'takedown' ? state.report.report.takenDown : []).toEqual([
            NOTE
        ])
        expect(state.queue?.new).toContain(moved)
    }, 60_000)

    test('a takedown asked during a publication that moves the note finds it at its new path', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
        await rename(join(vault, NOTE), join(vault, moved))
        await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
        )
        await center.check()

        // The publication applies the move; the takedown waits for its end.
        const publishing = center.publish()
        const takingDown = center.takedown([moved])
        await Promise.all([publishing, takingDown])

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'takedown' ? state.report.report.takenDown : []).toEqual([
            moved
        ])
        expect(state.queue?.new).toContain(moved)
    }, 60_000)

    /** A published note moved by a rename journal, whose text at the new path changed: ticked. */
    async function tickedMovedNote(vault: string, center: PublicationCenter): Promise<string> {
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

    test('publishes a ticked moved note edited after the check with its new text (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        const moved = await tickedMovedNote(vault, center)
        await writeFile(join(vault, moved), 'Yet another text at the new path.\n')
        center.noteChanged(moved, await statOf(vault, moved))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.updated : []
        ).toEqual([moved])
        expect(await Bun.file(join(copy, 'notes', moved)).text()).toContain('Yet another text')
    }, 60_000)

    test('publishes a ticked changed note edited after the check with its new text, and names no skip (R140, issue 224)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        expect(center.label()).toBe('Publish: 1 update')
        await appendFile(join(vault, NOTE), 'A paragraph written after the check.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report : undefined
        expect(report?.report.updated).toEqual([NOTE])
        expect(report?.skipped).toEqual([])
        expect(report?.leftOut).toEqual([])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'A paragraph written after the check.'
        )
    }, 60_000)

    test('lists a note that is older than the published version apart, unticked, and publishes a ticked one edited after the check with its new text (R108, issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const first = await readFile(join(vault, NOTE), 'utf8')
        await writeFile(join(vault, NOTE), `${first}A second paragraph.\n`)
        await center.check()
        await center.publish()
        // A device that lags behind still has the first text.
        await writeFile(join(vault, NOTE), first)
        await center.check()
        expect(center.state.queue?.olderThanPublished).toEqual([NOTE])
        expect(center.label()).toBe('Nothing to publish')
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        expect(center.label()).toBe('Publish: 1 update')
        await writeFile(join(vault, NOTE), `${first}A third paragraph.\n`)
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.updated : []
        ).toEqual([NOTE])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain('A third paragraph.')
    }, 60_000)

    test('a takedown after a rename with no check finds the note where the content store has it', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
        await rename(join(vault, NOTE), join(vault, moved))
        await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
        )
        // Obsidian reports the rename; no check ran since.
        center.noteChanged(moved)

        await center.takedown([moved])

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'takedown' ? center.state.report.report.takenDown : []
        ).toEqual([NOTE])
    }, 60_000)

    test('a check that fails never stops a takedown (PUB-99)', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        // A deny list entry that names no folder stops every check (GATE-38).
        await writeFile(join(copy, 'configuration.json'), '{"denyList": ["No such folder"]}\n')
        await git('-C', copy, 'commit', '--quiet', '--all', '--message', 'A wrong deny list')
        await sealHead(copy)
        await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
        center.noteChanged(SECOND)

        await center.takedown([NOTE], [NOTE])

        expect(
            center.state.report?.kind === 'takedown' ? center.state.report.report.takenDown : []
        ).toEqual([NOTE])
        expect(
            center.state.log.some((line) =>
                line.text.startsWith(
                    'Takedown: the check before it failed, so it uses the last check'
                )
            )
        ).toBe(true)
    }, 60_000)

    test('a takedown whose note moved since its dialog stops, and says so', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        await center.takedown([NOTE], ['10 Garden/Elsewhere.md'])

        expect(center.state.report?.kind).toBe('publication')
        expect(center.state.error).toContain('open its dialog again')
    }, 60_000)

    test('a takedown asked during a check runs after it', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        const checking = center.check()
        const takingDown = center.takedown([NOTE])
        await Promise.all([checking, takingDown])

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'takedown' ? center.state.report.report.takenDown : []
        ).toEqual([NOTE])
    }, 60_000)

    test('an activity that another one refuses says why', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        const checking = center.check()
        const pulling = center.pull()
        await Promise.all([checking, pulling])

        expect(center.state.error).toBe(
            'Pull refused: a check runs already. Try again when it ends.'
        )
    }, 60_000)

    test('keeps the choices that the author made while a publication ran, and publishes them next by itself (issue 224)', async () => {
        await using stores = await makeTestStores()
        const { copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const publishing = center.publish()
        center.choose((queue, choices) => markUnpublish(queue, choices, SECOND))
        await publishing

        // The click published what it held; the mark of the run went out next.
        expect(started).toEqual(['Publish: 1 new', 'Publish: 1 new', 'Publish: 1 removal'])
        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(true)
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(false)
        expect(center.label()).toBe('Nothing to publish')
    }, 60_000)

    test('a ticked new note that another note replaced is published as it is at the click (decision of the author, issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // Another note at the same path, made after the check.
        await replaceNote(vault, center, NOTE, 'Another note at the same path\n')

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(started).toEqual(['Publish: 1 new'])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'Another note at the same path'
        )
    }, 60_000)

    test('a ticked new note renamed after the check is published at its new path (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const renamed = '10 Garden/Frost calendar.md'
        await renameNote(vault, center, NOTE, renamed)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            renamed
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(await Bun.file(join(copy, 'notes', renamed)).exists()).toBe(true)
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    test('the tick of a renamed note follows it through a check (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const renamed = '10 Garden/Frost calendar.md'
        await renameNote(vault, center, NOTE, renamed)

        await center.check()

        expect(center.state.choices.include).toEqual([renamed])
        expect(center.label()).toBe('Publish: 1 new')
    }, 60_000)

    test('a ticked note moved into a folder that is never published is left out with one plain line (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        const locked = '90 Locked Shed/Frost dates explained.md'
        await renameNote(vault, center, NOTE, locked)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            `"${locked}" was not published: it is now in a folder that is never published.`
        ])
        expect(JSON.stringify(await readdir(copy, { recursive: true }))).not.toContain('Frost')
        expect(state.log.map((line) => line.text)).toContain(
            `Publication: left out: "${locked}" was not published: it is now in a folder that is never published.`
        )
    }, 60_000)

    test('attack: a rename moves no tick to a note made after it at the old path (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        const draft = '10 Garden/Drafts/Private draft.md'
        await renameNote(vault, center, NOTE, draft)
        await writeFile(join(vault, NOTE), '# A new public note\n\nPublic text.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(await Bun.file(join(copy, 'notes', draft)).exists()).toBe(false)
    }, 60_000)

    test('attack: a tick given after a rename stays on its path, and the tick of before follows the note (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const renamed = '10 Garden/Frost calendar.md'
        await renameNote(vault, center, NOTE, renamed)
        // Another note is made at the old path, with no check since.
        await writeFile(join(vault, NOTE), '# Another note\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            renamed
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    test('attack: a rename and a rename back move no tick to an unticked note (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        const aside = '10 Garden/Aside.md'
        await renameNote(vault, center, NOTE, aside)
        await renameNote(vault, center, aside, NOTE)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    test('many ticked notes moved into a folder that is never published are all left out, and the others are published (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        const texts = (center.state.queue?.new ?? [])
            .filter((path) => path.startsWith('50 Field guide/Text/') && path.endsWith('.md'))
            .slice(0, 9)
        expect(texts).toHaveLength(9)
        center.choose((queue, choices) =>
            texts.reduce(
                (ticks, path) => toggleRow(queue, ticks, path),
                toggleRow(queue, choices, SECOND)
            )
        )
        for (const path of texts) {
            await renameNote(
                vault,
                center,
                path,
                path.replace('50 Field guide/', '90 Locked Shed/')
            )
        }

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut?.length : 0).toBe(9)
    }, 120_000)

    test('a published note renamed after the check moves, and its ticked update follows it (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        expect(center.label()).toBe('Publish: 1 update')
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await renameNote(vault, center, NOTE, moved)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report.report : undefined
        expect(report?.moved).toEqual([{ from: NOTE, to: moved }])
        expect(report?.updated).toEqual([moved])
        expect(await Bun.file(join(copy, 'notes', moved)).text()).toContain(
            'A paragraph for the update.'
        )
    }, 60_000)

    test('a ticked published note deleted after the check is left out with one plain line, and stays on the site (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.label()).toBe('Publish: 1 new, 1 update')
        await rm(join(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report.report : undefined
        expect(report?.published).toEqual([SECOND])
        expect(report?.removed).toEqual([])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            goneText(NOTE)
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(true)
    }, 60_000)

    test('publishes a ticked new note edited after the check with its new text, with no message (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // The author, or a plugin that writes a property, edits the note.
        await appendFile(join(vault, NOTE), 'A line written after the check.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(started).toEqual(['Publish: 1 new'])
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'A line written after the check.'
        )
    }, 60_000)

    /**
     * A center whose vault changes right after each preparation of a
     * publication, the given number of times: the write then finds that the
     * vault changed (issue 223).
     */
    async function setUpWithEditsAfterPreparation(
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

    test('a note edited between the preparation and the write is published with its text at the click, and the next check lists it changed (issue 232)', async () => {
        await using stores = await makeTestStores()
        const edits = { left: 0 }
        const { copy, center, started } = await setUpWithEditsAfterPreparation(stores, edits)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        edits.left = 1

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(started).toEqual(['Publish: 1 new'])
        // No scan again before the write (issue 232, item 4b): the text of the click goes.
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).not.toContain(
            'Written after the preparation.'
        )
        expect(state.queue?.changed).toContain(NOTE)
    }, 60_000)

    test('a ticked new note whose address is the address of another note is left out with what to do, and the others are published (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        // A folder that differs from a note only in letter case: one URL.
        const rows = '10 Garden/garden plan/Rows.md'
        await mkdir(join(vault, '10 Garden', 'garden plan'), { recursive: true })
        await writeFile(join(vault, rows), '# Rows\n')
        await center.check()
        center.choose((queue, choices) =>
            toggleRow(queue, toggleRow(queue, toggleRow(queue, choices, PLAN), rows), SECOND)
        )

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND,
            PLAN
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            '"10 Garden/Garden plan" and "10 Garden/garden plan" cannot both be published: they differ only in letter case or in Unicode form, and the site gives them one URL.'
        ])
    }, 60_000)

    test('publishes a ticked new note edited after the check whose event never comes, with its new text (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await appendFile(join(vault, NOTE), 'A line written after the check.\n')

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain(
            'A line written after the check.'
        )
    }, 60_000)

    test('a ticked new note that a guard refuses after its edit is left out with one plain line, and the others are published (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        const file = join(vault, NOTE)
        await writeFile(
            file,
            (await readFile(file, 'utf8')).replace('ai_generated: true', 'publish_ignore: true')
        )
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            `"${NOTE}" was not published: it now has the property publish_ignore.`
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(JSON.stringify(await readdir(copy, { recursive: true }))).not.toContain('Frost')
    }, 60_000)

    test('a ticked new note that a guard refuses after its edit is not published, alone (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        const file = join(vault, NOTE)
        await writeFile(
            file,
            (await readFile(file, 'utf8')).replace('ai_generated: true', 'publish_ignore: true')
        )

        await center.publish()

        expect(center.state.error).toBe(
            `"${NOTE}" was not published: it now has the property publish_ignore.`
        )
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
    }, 60_000)

    test('an event of a new note whose text did not change is no reason to refuse it', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // A late event of an own write of the tool, with no size and time.
        center.noteChanged(NOTE)

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
    }, 60_000)

    test('the failure of a publication stays after a check, until the author closes it or the next publication starts', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // The only ticked note is deleted before the click.
        const text = await readFile(join(vault, NOTE), 'utf8')
        await rm(join(vault, NOTE))
        await center.publish()
        const failure = center.state.error
        expect(failure).toBe(goneText(NOTE))

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(center.state.failure).toBe(failure)
        center.closeFailure()
        expect(center.state.failure).toBeUndefined()

        await writeFile(join(vault, NOTE), text)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await rm(join(vault, NOTE))
        await center.publish()
        expect(center.state.failure).toBe(failure)
        // The next publication starts with no failure.
        await writeFile(join(vault, NOTE), text)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const publishing = center.publish()
        expect(center.state.failure).toBeUndefined()
        await publishing
        expect(center.state.failure).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
    }, 60_000)

    test('a check that another activity refuses says so in its result, and leaves the error as it was', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        const pulling = center.pull()
        const refused = await center.check()
        await pulling

        expect(refused).toEqual({ refused: 'Check refused: a pull runs already' })
        expect(center.state.error).toBeUndefined()
    }, 60_000)

    test('says that a publication started only when its plan is the plan of the label', async () => {
        await using stores = await makeTestStores()
        const { center, started } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect(started).toEqual(['Publish: 1 new'])
    }, 60_000)

    test('the corrections of the property after a publication are no edits, however many events they give', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        // Obsidian reports the write of the property after the check, two times.
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        expect(center.stateOf(NOTE).label).toBe('Live')
        // An edit of the author, of the same size: its time is another one.
        const file = join(vault, NOTE)
        const text = await Bun.file(file).text()
        await writeFile(file, text.replace('frost', 'Frost'))
        const later = new Date(Date.now() + 5_000)
        await utimes(file, later, later)
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        expect(center.stateOf(NOTE).label).toBe('Live (edited since the check)')
    }, 60_000)

    // Obsidian reports the write of `app.vault.process` before the write
    // returns: the event comes before the run records the write (review of
    // issue 106). A run of an agent keeps the marks of the new notes.
    test('an event that Obsidian reports during the write of a run is no edit', async () => {
        await using stores = await makeTestStores()
        const MISTAKE = '10 Garden/Carried by mistake.md'
        const ref: { center?: PublicationCenter } = {}
        const reporting = (vault: Vault, folder: string): Vault => ({
            ...vault,
            async write(path, text, before) {
                const wrote = await vault.write(path, text, before)
                ref.center?.noteChanged(path, await statOf(folder, path))
                return wrote
            },
            forRun: () => reporting(vault.forRun(), folder)
        })
        const { center, vault } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            (device, folder) => ({
                ...device,
                vault: reporting(device.vault, folder)
            })
        )
        ref.center = center
        // A new note that carries the state property by mistake: every
        // publication removes it.
        await writeFile(join(vault, MISTAKE), '---\npublic_note: true\n---\nA note\n')
        await center.check()
        const planned = JSON.parse(
            (await center.serve({ tool: 'plan', include: [NOTE], hold: [], remove: [], pair: [] }))
                .output
        ) as { id: string }

        await center.serve({ tool: 'publish', plan: planned.id })

        expect(center.state.report?.kind).toBe('publication')
        expect(center.stateOf(MISTAKE).label).toBe('Not published')
    }, 60_000)

    test('an event of a note written by a run whose size and time cannot be read is an edit', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        center.noteChanged(NOTE)

        expect(center.stateOf(NOTE).label).toBe('Live (edited since the check)')
    }, 60_000)

    test('a check that fails keeps the marks of the edits', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
        const { center } = await setUp(stores, false)

        await center.check()

        expect(center.state.activity).toBe('idle')
        expect(center.state.error).toContain('in the settings')
    }, 60_000)

    test('marks a note that changed after the check', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        center.noteChanged(NOTE)

        expect(center.stateOf(NOTE).label).toBe('Not published (edited since the check)')
        await center.check()
        expect(center.stateOf(NOTE).label).toBe('Not published')
    }, 60_000)
})

describe('the edits of the guards in the publication center (issue 42)', () => {
    const PEOPLE = '30 People'
    const LOCKED = '90 Locked Shed'
    const GARDEN = '10 Garden'

    test('an edit of an agent shows in the plan of the label, and the publication marks it as shown', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        const outcome = await center.serve({ tool: 'deny', path: PEOPLE })

        const event = (JSON.parse(outcome.output) as { edit: { state: string; id: string } }).edit
        expect(event.state).toBe('applied')
        expect(center.state.edits?.map((one) => one.id)).toEqual([event.id])
        expect(center.plan()?.edits.map((one) => one.id)).toEqual([event.id])
        expect(center.label()).toBe('Publish: 1 edit of the guards')
        expect(center.state.log.map((line) => line.text)).toContain(
            `Agent edit done: deny "${PEOPLE}" (applied)`
        )

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.edits).toEqual([])
        expect(center.label()).toBe('Nothing to publish')
    }, 120_000)

    test('the author rejects a proposal, and it leaves the open proposals', async () => {
        await using stores = await makeTestStores()
        const { center, copy } = await setUp(stores)
        await center.serve({ tool: 'allow', path: LOCKED })
        const [proposal] = center.state.queue?.proposals ?? []
        expect(proposal?.state).toBe('proposed')
        if (proposal === undefined) return

        await center.rejectProposal(proposal)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.proposals).toEqual([])
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: allow (rejected)\n\nDevice: garden-shed\nFace: plugin\n'
        )
    }, 120_000)

    test('the author confirms a proposal that takes notes off the site, with the notes that the view showed', async () => {
        await using stores = await makeTestStores()
        const { center, copy } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await center.serve({ tool: 'deny', path: GARDEN })
        const [proposal] = center.state.queue?.proposals ?? []
        expect(proposal?.removes).toEqual([NOTE])
        if (proposal === undefined) return

        // The dialog opens with the entries that the edit takes away now.
        const review = await center.reviewProposal(proposal)
        expect(review).toEqual({
            proposal,
            removes: [NOTE],
            affects: [],
            opens: [],
            candidates: 0,
            inside: [],
            linkingCandidates: []
        })
        if (review === undefined) return

        await center.confirmProposal(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.proposals).toEqual([])
        expect(center.state.queue?.toRemove).toEqual([NOTE])
        expect(
            (
                JSON.parse(await Bun.file(join(copy, 'configuration.json')).text()) as {
                    denyList: string[]
                }
            ).denyList
        ).toEqual(['80 Templates', LOCKED, GARDEN])
    }, 120_000)

    test('a confirmation from a dialog that showed other entries stops, and a new dialog shows the entries of now', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await center.serve({ tool: 'deny', path: GARDEN })
        const [proposal] = center.state.queue?.proposals ?? []
        if (proposal === undefined) throw new Error('no proposal')
        const shown = await center.reviewProposal(proposal)
        expect(shown?.removes).toEqual([NOTE])
        // Another note of the folder goes live after the dialog opened.
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()

        if (shown === undefined) throw new Error('no review')
        await center.confirmProposal(shown)

        expect(center.state.error).toContain('changed since the dialog showed them')
        expect(center.state.queue?.proposals).toEqual([proposal])
        const again = await center.reviewProposal(proposal)
        expect(again?.removes).toEqual([SECOND, NOTE])
        if (again === undefined) throw new Error('no review')
        await center.confirmProposal(again)
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.toRemove).toEqual([SECOND, NOTE])
    }, 120_000)

    test('the review of a looser proposal gives no entry, and its confirmation makes the folder notes candidates', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.serve({ tool: 'allow', path: LOCKED })
        const [proposal] = center.state.queue?.proposals ?? []
        if (proposal === undefined) throw new Error('no proposal')

        const review = await center.reviewProposal(proposal)
        expect(review).toMatchObject({ proposal, removes: [], affects: [], opens: [] })
        expect(review?.candidates).toBeGreaterThan(0)
        if (review === undefined) return
        await center.confirmProposal(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.new.some((path) => path.startsWith(`${LOCKED}/`))).toBe(true)
    }, 120_000)
})

describe('the settings of the content store in the publication center (R114)', () => {
    const LOCKED = '90 Locked Shed'
    const GARDEN = '10 Garden'

    test('a check shows the deny list, the noindex folders and the ignored paths', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)

        await center.check()

        expect(center.state.settings).toEqual({
            denyList: ['80 Templates', LOCKED],
            noindexFolders: [],
            ignoredPaths: []
        })
    }, 120_000)

    test('the author adds a noindex folder and removes it, each in one commit, and the view shows the lists of now', async () => {
        await using stores = await makeTestStores()
        const { center, copy } = await setUp(stores)
        await center.check()

        const review = await center.reviewSetting({ action: 'noindex', path: GARDEN })
        expect(review).toEqual({
            action: 'noindex',
            path: GARDEN,
            removes: [],
            affects: [],
            opens: [],
            candidates: 0,
            inside: [],
            linkingCandidates: []
        })
        if (review === undefined) return
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.noindexFolders).toEqual([GARDEN])
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: noindex (applied)\n\nDevice: garden-shed\nFace: plugin\n'
        )
        expect(center.state.log.map((line) => line.text)).toContain(
            `Settings done: noindex "${GARDEN}" (applied)`
        )
        // A noindex publishes nothing: the label shows only its event.
        expect(center.label()).toBe('Publish: 1 edit of the guards')

        const back = await center.reviewSetting({ action: 'index', path: GARDEN })
        if (back === undefined) throw new Error('no review')
        await center.changeSetting(back)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.noindexFolders).toEqual([])
    }, 120_000)

    test('a deny of the author names the published notes that leave before the confirmation', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        const review = await center.reviewSetting({ action: 'deny', path: GARDEN })
        expect(review).toMatchObject({ removes: [NOTE], affects: [] })
        if (review === undefined) return
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.denyList).toEqual(['80 Templates', LOCKED, GARDEN])
        expect(center.state.queue?.proposals).toEqual([])
        // The next publication removes the note (rule 4).
        expect(center.state.queue?.toRemove).toEqual([NOTE])
    }, 120_000)

    test('a review that the edit refuses gives no dialog, and the error says why', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(await center.reviewSetting({ action: 'deny', path: LOCKED })).toBeUndefined()
        expect(center.state.error).toContain('already in the deny list')
    }, 120_000)

    test('an agent marks a folder noindex at once, and its index waits for the author', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)

        const added = await center.serve({ tool: 'noindex', path: GARDEN })
        const removed = await center.serve({ tool: 'index', path: GARDEN })

        const stateOf = (output: string) =>
            (JSON.parse(output) as { edit: { state: string } }).edit.state
        expect(stateOf(added.output)).toBe('applied')
        expect(stateOf(removed.output)).toBe('proposed')
        expect(center.state.settings?.noindexFolders).toEqual([GARDEN])
        expect(center.state.queue?.proposals.map((one) => one.action)).toEqual(['index'])
    }, 120_000)

    // A check that stops before it reads the configuration (issue 151) still
    // shows the settings, read as the guards read them.
    test('a check that stops before it reads the configuration still shows the settings', async () => {
        await using stores = await makeTestStores()
        const { center, copy } = await setUp(stores)
        // A run journal that cannot be read: a check settles a run that
        // stopped halfway first (issue 224), and this journal stops it.
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'journal.json'), '{"step":"write"}\n')

        await center.check()

        expect(center.state.error).toContain('the run journal of this device cannot be read')
        expect(center.state.settings).toEqual({
            denyList: ['80 Templates', LOCKED],
            noindexFolders: [],
            ignoredPaths: []
        })
    }, 120_000)

    test('a check that a deny list entry with no folder stops still shows the settings, and the author corrects it', async () => {
        await using stores = await makeTestStores()
        const { center, copy } = await setUp(stores)
        const configuration = join(copy, 'configuration.json')
        const { denyList } = JSON.parse(await readFile(configuration, 'utf8')) as {
            denyList: string[]
        }
        await writeFile(configuration, JSON.stringify({ denyList: [...denyList, 'Gone'] }))
        await git(
            '-C',
            copy,
            'commit',
            '--quiet',
            '--all',
            '--message',
            'A change of another device'
        )
        await sealHead(copy)
        await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')

        await center.check()

        expect(center.state.error).toContain('Gone')
        expect(center.state.settings?.denyList).toEqual([...denyList, 'Gone'])
        const review = await center.reviewSetting({ action: 'allow', path: 'Gone' })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.denyList).toEqual(denyList)
    }, 120_000)
})

describe('never publish a folder with a right click (issue 207)', () => {
    const LOCKED = '90 Locked Shed'
    const GARDEN = '10 Garden'
    const HERB_BED = '10 Garden/Herb bed'
    const MINT = '10 Garden/Herb bed/Mint.md'

    test('the folders of a path, from its own folder to the top, and the deny list entry that covers a folder', () => {
        expect(foldersOf(MINT)).toEqual([HERB_BED, GARDEN])
        expect(foldersOf('At the top.md')).toEqual([])
        expect(denyEntryOf(HERB_BED, [LOCKED, GARDEN])).toBe(GARDEN)
        expect(denyEntryOf(GARDEN, [LOCKED, GARDEN])).toBe(GARDEN)
        // A folder whose name starts with the name of an entry is not inside it.
        expect(denyEntryOf('10 Garden shed', [GARDEN])).toBeUndefined()
    })

    test('a row offers the folder of its note and each parent, but none that the deny list covers', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(center.denyChoices(MINT)).toEqual([
            { action: 'deny', folder: HERB_BED, enabled: true },
            { action: 'deny', folder: GARDEN, enabled: true }
        ])
        expect(center.denyChoices('90 Locked Shed/Attachments/Key.md')).toEqual([])
        expect(center.denyChoices('At the top.md')).toEqual([])
    }, 120_000)

    test('from a row of New, the deny of a parent folder opens its review, and after the confirmation its notes leave New', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        expect(center.state.queue?.new).toContain(MINT)
        const choice = center.denyChoices(MINT).find((one) => one.folder === GARDEN)
        if (choice === undefined) throw new Error('no choice of the folder')

        const review = await center.reviewFolder(choice)
        expect(review).toMatchObject({ action: 'deny', path: GARDEN, removes: [], affects: [] })
        if (review === undefined) return
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.denyList).toEqual(['80 Templates', LOCKED, GARDEN])
        expect(center.state.queue?.new.some((path) => path.startsWith(`${GARDEN}/`))).toBe(false)
        expect(center.denyChoices(MINT)).toEqual([])
    }, 120_000)

    test('the file explorer offers a deny for a folder, an allow for an entry, and nothing inside an entry', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(center.folderChoice(GARDEN)).toEqual({
            action: 'deny',
            folder: GARDEN,
            enabled: true
        })
        expect(center.folderChoice(LOCKED)).toEqual({
            action: 'allow',
            folder: LOCKED,
            enabled: true
        })
        expect(center.folderChoice(`${LOCKED}/Attachments`)).toBeUndefined()
        expect(center.folderChoice('')).toBeUndefined()
        expect(center.folderChoice('/')).toBeUndefined()

        expect(folderMenuTitle({ action: 'deny', folder: GARDEN, enabled: true })).toBe(
            'Never publish this folder…'
        )
        expect(folderMenuTitle({ action: 'allow', folder: LOCKED, enabled: true })).toBe(
            'Publish this folder again…'
        )
        const review = await center.reviewFolder({ action: 'allow', folder: LOCKED, enabled: true })
        expect(review).toMatchObject({ action: 'allow', path: LOCKED })
    }, 120_000)

    test('no action while another activity runs, as the buttons of the settings', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        const running = center.check()
        expect(center.state.activity).toBe('checking')
        expect(center.denyChoices(MINT).map((one) => one.enabled)).toEqual([false, false])
        expect(center.folderChoice(LOCKED)?.enabled).toBe(false)
        expect(await center.reviewFolder({ action: 'deny', folder: GARDEN, enabled: true })).toBe(
            undefined
        )
        expect(center.state.error).toContain('refused')
        await running
    }, 120_000)

    test('before a check, a choice reads the settings first and refuses a folder that the deny list covers', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)

        expect(center.state.settings).toBeUndefined()
        expect(
            await center.reviewFolder({
                action: 'deny',
                folder: `${LOCKED}/Attachments`,
                enabled: true
            })
        ).toBeUndefined()
        expect(center.state.error).toContain(`"${LOCKED}"`)
        expect(center.state.settings?.denyList).toEqual(['80 Templates', LOCKED])

        const review = await center.reviewFolder({ action: 'deny', folder: GARDEN, enabled: true })
        expect(review).toMatchObject({ action: 'deny', path: GARDEN })
    }, 120_000)

    test('the items of a row and the button of the folder filter (issue 207)', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(center.denyChoices(MINT).map(rowFolderTitle)).toEqual([
            `Never publish the folder ⁨${HERB_BED}⁩…`,
            `Never publish the folder ⁨${GARDEN}⁩…`
        ])
        const folders = new Set([GARDEN, HERB_BED, LOCKED, `${LOCKED}/Attachments`])
        const isFolder = (path: string): boolean => folders.has(path)
        expect(center.filterChoice(` ${GARDEN}/ `, isFolder)).toEqual({
            action: 'deny',
            folder: GARDEN,
            enabled: true
        })
        // No button for a folder that the deny list covers, a folder that the vault does not have, or no folder.
        expect(center.filterChoice(LOCKED, isFolder)).toBeUndefined()
        expect(center.filterChoice(`${LOCKED}/Attachments`, isFolder)).toBeUndefined()
        expect(center.filterChoice('10 Gard', isFolder)).toBeUndefined()
        expect(center.filterChoice('', isFolder)).toBeUndefined()
    }, 120_000)

    test('the lists of the settings show sorted by path, in the order of the language, and stable', () => {
        expect(
            sortedForView([
                'b/Zeta',
                '20 Library/20.10 Maps',
                'a',
                'Éclair',
                '20 Library/20.02 Recipes',
                'B'
            ])
        ).toEqual([
            '20 Library/20.02 Recipes',
            '20 Library/20.10 Maps',
            'a',
            'B',
            'b/Zeta',
            'Éclair'
        ])
        // The list of the configuration keeps its order (rule 8 of the edits).
        const list = ['b', 'a']
        sortedForView(list)
        expect(list).toEqual(['b', 'a'])
    })
})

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
                ...nodeDevice({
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
            pull: () => pullContentStore({ contentStore: copy }),
            now: () => new Date(Date.UTC(2031, 3, 1, 8, minute++)),
            deviceName: 'garden-shed',
            stat: (path) => statOf(vault, path)
        })
        return { center, copy, vault, asked, late }
    }

    test('a plan refreshes the lists and names the notes whose lists were not refreshed', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
        const { center, copy } = await setUpWithLists(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain(ROW)
    }, 60_000)

    test('an edit during the refresh of a ticked note that the refresh did not write is published with it (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { center, copy } = await setUpWithLists(stores, { editedDuring: NOTE })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, FROZEN), NOTE))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', NOTE)).text()).toContain('Another version')
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain(ROW)
    }, 60_000)

    test('the log names the notes that the refresh wrote', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUpWithLists(stores)
        await center.check()

        await planOfAgent(center, [FROZEN])

        expect(center.state.log.map((line) => line.text)).toContain(
            `Lists refreshed by the Dataview Serializer: "${FROZEN}"`
        )
    }, 60_000)

    test('a write whose event comes after the refresh returned is no edit either', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
        const { center, copy } = await setUpWithLists(stores, { editedDuring: FROZEN })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain('Another version')
    }, 60_000)

    test('every event of a refresh that throws is an edit', async () => {
        await using stores = await makeTestStores()
        const { center } = await setUpWithLists(stores, { throws: true })
        await center.check()

        const message = await rejectionOf(
            center.serve({ tool: 'plan', include: [FROZEN], hold: [], remove: [], pair: [] })
        )

        expect(message).toContain('the serializer stopped')
        expect(center.stateOf(FROZEN).label).toContain('edited since the check')
    }, 60_000)

    test('a note that the serializer wrote in three passes is no edit', async () => {
        await using stores = await makeTestStores()
        const { center, copy } = await setUpWithLists(stores, { writes: 3 })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, FROZEN))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(await Bun.file(join(copy, 'notes', FROZEN)).text()).toContain(ROW)
    }, 60_000)

    test('an edit after the write of the serializer whose event never comes is published with it (issue 223)', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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

/** The result line of a deploy that went live, as the deploy of the site writes it (issue 32). */
const LIVE_LINE =
    'DEPLOY-RESULT {"build":"ok","deploy":"ok","live":true,"url":"https://preview.example.org/","contentRevision":"0123456789abcdef0123456789abcdef01234567","uploaded":1,"deleted":0,"warnings":[],"error":null}'

/** The result line of a deploy that went live, as the progress file holds it (issue 231). */
const RESULT = JSON.parse(LIVE_LINE.slice('DEPLOY-RESULT '.length)) as Record<string, unknown>

/**
 * A deploy of the host that the test drives: it records each run, and holds
 * it until the test lets it go when `held` is true. It starts no process.
 */
function fakeDeploy(answer: (kind: DeployKind) => DeployReport) {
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
function memoryMarker(): TakedownMarker & {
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
async function deployEnd(center: PublicationCenter): Promise<void> {
    while (center.state.deployment?.running !== false) {
        await Bun.sleep(5)
    }
}

const live = (kind: DeployKind): DeployReport => reportOfRun(0, `${LIVE_LINE}\n`, kind)

/**
 * A device whose check after a push waits (issue 231): once armed, its fetch
 * of the content store holds after the next push, until the test lets it go.
 */
function holdingAfterPush(): {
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
async function deployAsked(fake: { runs: readonly DeployKind[] }, ms = 15_000): Promise<void> {
    const end = Date.now() + ms
    while (fake.runs.length === 0 && Date.now() < end) {
        await Bun.sleep(5)
    }
}

describe('the deploy starts at the push (issue 231)', () => {
    test('a publication deploys at its push, while the check after the run still runs', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        hold.arm()

        const publishing = center.publish()
        await deployAsked(fake)

        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.state.activity).toBe('publishing')
        hold.letGo()
        await publishing
        fake.release()
        await deployEnd(center)
        // One deploy: the end of the run asks for no second one.
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('a takedown deploys at its push, with --takedown', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        fake.runs.length = 0
        fake.held = true
        hold.arm()

        const taking = center.takedown([NOTE])
        await deployAsked(fake)

        expect(fake.runs).toEqual([{ push: 'ok', takedown: true }])
        hold.letGo()
        await taking
        fake.release()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: true }])
    }, 60_000)

    test('an agent publication deploys at its push, and gets the report of a deploy that started', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        const planned = await center.serve({
            tool: 'plan',
            include: [NOTE],
            hold: [],
            remove: [],
            pair: []
        })
        const { id } = JSON.parse(planned.output) as { id: string }
        hold.arm()

        const serving = center.serve({ tool: 'publish', plan: id })
        await deployAsked(fake)

        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        hold.letGo()
        const outcome = await serving
        expect(outcome.deploy).toBe(startedText({ push: 'ok', takedown: false }))
        fake.release()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)
})

/** A record of the deploys of a device in memory, with the files of the progress (issue 231). */
function memoryRecord(): DeployRecord & {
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

const eventAt = (seconds: number): string =>
    new Date(Date.UTC(2031, 3, 1, 8, 0, seconds)).toISOString()
const jsonl = (...events: object[]): string =>
    events.map((event) => JSON.stringify(event)).join('\n') + '\n'

/** The timers of the host that the test fires by hand. */
function timers(): {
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

describe('the progress of a deploy in the center (issue 231)', () => {
    const building = (done: number): string =>
        jsonl(
            { kind: 'begin', at: eventAt(0), takedown: false },
            { kind: 'start', step: 'check', at: eventAt(0) },
            { kind: 'end', step: 'check', at: eventAt(10) },
            { kind: 'start', step: 'build', at: eventAt(10) },
            { kind: 'count', step: 'build', at: eventAt(110), done, total: 400 }
        )

    async function running(options: { history?: string; minutes?: number } = {}): Promise<{
        center: PublicationCenter
        fake: ReturnType<typeof fakeDeploy>
        record: ReturnType<typeof memoryRecord>
        timer: ReturnType<typeof timers>
    }> {
        const stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const record = memoryRecord()
        record.history = options.history
        const timer = timers()
        const { center } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            record: () => record,
            later: timer.later,
            // By default, 100 seconds after the start of the build of the file above.
            now: () => new Date(Date.UTC(2031, 3, 1, 8, options.minutes ?? 1, 50))
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        return { center, fake, record, timer }
    }

    test('the step, its count and the time left come from the progress file, with the medians of the history', async () => {
        const history = JSON.stringify({
            deploys: [{ check: 10_000, build: 400_000, switch: 60_000, live: 20_000 }]
        })
        const { center, record, timer } = await running({ history })
        record.text = building(100)

        await timer.fire()

        const view = center.state.deployProgress
        expect(view?.state.current).toMatchObject({ step: 'build', done: 100, total: 400 })
        // 300 pages left at one page a second, then 60 s and 20 s.
        expect(view?.leftMs).toBe(300_000 + 60_000 + 20_000)
        expect(view?.slow).toBeUndefined()
    }, 60_000)

    test('a step that runs much longer than its median is marked slow', async () => {
        const history = JSON.stringify({ deploys: [{ build: 30_000 }] })
        // More than twice the median, and more than 2 minutes more.
        const { center, record, timer } = await running({ history, minutes: 5 })
        record.text = building(100)

        await timer.fire()

        expect(center.state.deployProgress?.slow).toBe('build')
    }, 60_000)

    test('Stop asks the deploy with a file, and a step that stops at once is stopped by the deploy', async () => {
        const { center, record, timer } = await running()
        record.text = building(100)
        await timer.fire()

        expect(center.stopDeploy()).toBe(true)
        await Bun.sleep(10)

        expect(record.stops).toBe(1)
        expect(record.kills).toBe(0)
        expect(center.state.stopNote).toBe(
            'Stopping. Your notes stay saved, and the site stays as it was.'
        )
    }, 60_000)

    test('Stop during the switch to the new version waits for its end, and never kills it', async () => {
        const { center, record, timer } = await running()
        record.text = jsonl(
            { kind: 'begin', at: eventAt(0), takedown: false },
            { kind: 'start', step: 'switch', at: eventAt(10) }
        )
        await timer.fire()

        center.stopDeploy()
        await timer.fire()
        await timer.fire()

        expect(record.stops).toBe(1)
        expect(record.kills).toBe(0)
        expect(center.state.stopNote).toContain('as soon as this step can end safely')
    }, 60_000)

    test('the deploy of a removal stops as any deploy (decision of the author, issue 224)', async () => {
        const stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const record = memoryRecord()
        const timer = timers()
        const { center } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            record: () => record,
            later: timer.later
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        fake.release()
        await deployEnd(center)
        fake.held = true
        await center.takedown([NOTE])
        record.text = building(100)
        await timer.fire()

        expect(center.stopDeploy()).toBe(true)

        expect(record.stops).toBe(1)
        expect(center.state.stopNote).toBe(STOP_ASKED)
        fake.release()
    }, 60_000)

    test('a deploy without progress is stopped at once, as before', async () => {
        const { center, record } = await running()

        expect(center.stopDeploy()).toBe(true)
        await Bun.sleep(10)

        expect(record.stops).toBe(1)
        expect(center.state.deployment?.running).toBe(true)
    }, 60_000)

    test('after a reload the center follows the deploy that still runs from the progress file, and Stop works', async () => {
        await using stores = await makeTestStores()
        const record = memoryRecord()
        record.alive = true
        record.text = building(100)
        const timer = timers()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            record: () => record,
            later: timer.later,
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 1, 50))
        })

        await center.resume()

        expect(center.state.deployment).toEqual({ running: true })
        expect(center.state.deployProgress?.state.current?.step).toBe('build')
        expect(center.stopDeploy()).toBe(true)
        await Bun.sleep(10)
        expect(record.stops).toBe(1)

        // The deploy ends: the center stops following it, and says its end as for its own deploy.
        record.alive = false
        record.text += jsonl({ kind: 'finish', at: eventAt(130), ok: true, result: RESULT })
        await timer.fire()
        expect(center.state.deployment).toMatchObject({
            running: false,
            report: { live: true, url: 'https://preview.example.org/' }
        })
        expect(center.state.deployProgress).toBeUndefined()
        expect(center.state.log.at(-1)?.text).toBe(
            'Deploy done: live at https://preview.example.org/'
        )
    }, 60_000)

    test('a deploy that is not asked again after a reload leaves the center as it was when none runs', async () => {
        await using stores = await makeTestStores()
        const record = memoryRecord()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            record: () => record,
            later: timers().later
        })
        await center.resume()
        expect(center.state.deployment).toBeUndefined()
    }, 60_000)
})

describe('the render of the progress of a deploy (issue 231)', () => {
    test('a change of the progress alone asks for the panel only, never for the lists', () => {
        const before = { activity: 'idle', log: [], choices: NO_CHOICES } as const
        const view = {
            state: { takedown: false, steps: [], stopping: false },
            stopRequested: false
        }
        expect(onlyDeployProgressChanged(before, { ...before, deployProgress: view })).toBe(true)
        expect(onlyDeployProgressChanged(before, { ...before, activity: 'publishing' })).toBe(false)
        expect(
            onlyDeployProgressChanged(
                { ...before, deployProgress: view },
                { ...before, deployProgress: view }
            )
        ).toBe(false)
    })
})

describe('"This publication" and the write timings (issue 231)', () => {
    test('one row per ticked note: waiting, then saved at the push, then online together at the end of the deploy', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        hold.arm()

        const publishing = center.publish()
        await deployAsked(fake)
        expect(center.state.publication?.rows).toEqual([
            { path: NOTE, kind: 'new', state: 'saved' }
        ])
        hold.letGo()
        await publishing
        fake.release()
        await deployEnd(center)

        expect(center.state.publication?.rows).toEqual([
            { path: NOTE, kind: 'new', state: 'online' }
        ])
        center.closePublication()
        expect(center.state.publication).toBeUndefined()
    }, 60_000)

    test('a failed deploy leaves the rows saved, and the status asks for attention until the center is opened', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy((kind) => reportOfRun(1, 'broken\n', kind))
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)

        expect(center.state.publication?.rows.map((row) => row.state)).toEqual(['saved'])
        expect(center.state.attention).toBe(true)
        center.acknowledge()
        expect(center.state.attention).toBeUndefined()
    }, 60_000)

    test('the timing table of a write goes to the console with the git steps and the steps of the center', async () => {
        await using stores = await makeTestStores()
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const { center } = await setUp(stores, true, undefined, undefined, undefined, {
                timings: {
                    take: () => [
                        { step: 'fetch', ms: 8400 },
                        { step: 'commit', ms: 1200 },
                        { step: 'push', ms: 61_000 }
                    ]
                }
            })
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            await center.publish()

            const table = warn.mock.calls
                .map((call) => String(call[0]))
                .find((text) => text.includes('write timings'))
            expect(table).toContain('fetch: 8.4 s')
            expect(table).toContain('commit: 1.2 s')
            expect(table).toContain('push: 1 min 1 s')
            expect(table).toContain('before the push')
            expect(table).toContain('after the push')
        } finally {
            warn.mockRestore()
        }
    }, 60_000)
})

describe('a push during a deploy (issue 231)', () => {
    test('an edit of the guards that pushes during the deploy of a takedown gets one more deploy, and the first one shows no failure', async () => {
        await using stores = await makeTestStores()
        let calls = -1
        // The first deploy after the publication fails when it ends: the copy moved under it.
        const fake = fakeDeploy((kind) => {
            calls += 1
            return calls === 1
                ? reportOfRun(1, 'the copy of the content store moved during the build', kind)
                : live(kind)
        })
        const marker = memoryMarker()
        const { center } = await setUp(stores, true, fake.deploy, () => marker)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        calls = 0
        fake.runs.length = 0
        fake.held = true
        await center.takedown([NOTE])
        await deployAsked(fake)

        const outcome = await center.serve({ tool: 'deny', path: '10 Garden' })
        expect(outcome.failure).toBeUndefined()
        fake.held = false
        fake.release()
        while (fake.runs.length < 2 || center.state.deployment?.running !== false) {
            await Bun.sleep(5)
        }

        expect(fake.runs).toEqual([
            { push: 'ok', takedown: true },
            { push: 'ok', takedown: true }
        ])
        const lines = center.state.log.map((line) => line.text)
        expect(lines.filter((line) => line.startsWith('Deploy failed'))).toEqual([])
        expect(center.state.error).toBeUndefined()
        expect(center.state.deployment).toMatchObject({ running: false })
        expect(JSON.stringify(center.state.log)).not.toContain('--takedown')
    }, 90_000)
})

describe('the queue of the deploys, the Stop and the rows (review of issue 231)', () => {
    const building = jsonl(
        { kind: 'begin', at: eventAt(0), takedown: false },
        { kind: 'start', step: 'build', at: eventAt(10) },
        { kind: 'count', step: 'build', at: eventAt(20), done: 10, total: 400 }
    )

    /** A center after a reload, while the deploy of the earlier load runs. */
    async function following(stores: TestStores): Promise<{
        center: PublicationCenter
        fake: ReturnType<typeof fakeDeploy>
        record: ReturnType<typeof memoryRecord>
        timer: ReturnType<typeof timers>
    }> {
        const fake = fakeDeploy(live)
        const record = memoryRecord()
        record.alive = true
        record.text = building
        const timer = timers()
        const { center } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            record: () => record,
            later: timer.later,
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 0, 30))
        })
        await center.resume()
        return { center, fake, record, timer }
    }

    /** The followed deploy ends, with the result line when `result` is given. */
    async function followedEnds(
        record: ReturnType<typeof memoryRecord>,
        timer: ReturnType<typeof timers>,
        ok: boolean,
        result?: Record<string, unknown>
    ): Promise<void> {
        record.alive = false
        record.text += jsonl({
            kind: 'finish',
            at: eventAt(60),
            ok,
            ...(result === undefined ? {} : { result })
        })
        await timer.fire()
    }

    test('a publication while a deploy of an earlier load runs waits for its end, then one deploy follows', async () => {
        await using stores = await makeTestStores()
        const { center, fake, record, timer } = await following(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        // The protection of a takedown at load asks for a deploy too.
        void center.deploy()
        await Bun.sleep(20)

        expect(fake.runs).toEqual([])
        await followedEnds(record, timer, true, RESULT)
        await deployAsked(fake)
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        const lines = center.state.log.map((line) => line.text)
        expect(lines.filter((line) => line.startsWith('Deploy failed'))).toEqual([])
    }, 60_000)

    test('an edit of the guards while a deploy of an earlier load runs gets one deploy after it', async () => {
        await using stores = await makeTestStores()
        const { center, fake, record, timer } = await following(stores)
        await center.check()

        const outcome = await center.serve({ tool: 'deny', path: '10 Garden' })
        await Bun.sleep(20)

        expect(outcome.failure).toBeUndefined()
        expect(fake.runs).toEqual([])
        await followedEnds(record, timer, true, RESULT)
        await deployAsked(fake)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('a deploy of an earlier load that fails asks for attention, with its line', async () => {
        await using stores = await makeTestStores()
        const { center, record, timer } = await following(stores)

        const console = spyOn(globalThis.console, 'warn').mockImplementation(() => undefined)
        try {
            await followedEnds(record, timer, false, {
                ...RESULT,
                deploy: 'failed',
                live: false,
                error: 'the upload failed'
            })
            // The raw text goes to the console only (rule 23, issue 224).
            expect(
                console.mock.calls.some((call) =>
                    call.some((one) => String(one).includes('the upload failed'))
                )
            ).toBe(true)
        } finally {
            console.mockRestore()
        }

        expect(center.state.deployment).toMatchObject({ running: false })
        expect(center.state.attention).toBe(true)
        expect(center.state.log.at(-1)?.text).toBe(`Deploy failed: ${DEPLOY_FAILED}`)
        // The report keeps it for an agent and the output of the deploy.
        expect(
            center.state.deployment?.running === false
                ? center.state.deployment.report.error
                : undefined
        ).toBe('the upload failed')
    }, 60_000)

    test('a deploy of an earlier load that the author stopped keeps the Stop line', async () => {
        await using stores = await makeTestStores()
        const { center, record, timer } = await following(stores)

        expect(center.stopDeploy()).toBe(true)
        // Stopped by force: no end in the file.
        record.alive = false
        await timer.fire()

        expect(center.state.stopNote).toBe(STOPPED)
        expect(center.state.attention).toBeUndefined()
    }, 60_000)

    test('the late force of a Stop never reaches the deploy that follows the stopped one', async () => {
        await using stores = await makeTestStores()
        const signals: AbortSignal[] = []
        const ends: ((deployment: Deployment) => void)[] = []
        const deploy = (_kind: DeployKind, signal: AbortSignal): Promise<Deployment> => {
            signals.push(signal)
            return new Promise((resolve) => ends.push(resolve))
        }
        const record = memoryRecord()
        const timer = timers()
        const { center } = await setUp(stores, true, deploy, undefined, undefined, {
            record: () => record,
            later: timer.later,
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 0, 30))
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        record.text = building
        await timer.fire()
        expect(center.stopDeploy()).toBe(true)
        // A deploy asked after the Stop follows the stopped one.
        void center.deploy(true)
        ends[0]?.({
            report: reportOfStop('author', 30, { push: 'ok', takedown: false }),
            output: ''
        })
        while (signals.length < 2) {
            await Bun.sleep(5)
        }
        // The grace of the Stop ends while the deploy of the takedown runs.
        await timer.fire()

        expect(signals[1]?.aborted).toBe(false)
        ends[1]?.({ report: live({ push: 'ok', takedown: true }), output: '' })
        await deployEnd(center)
    }, 60_000)

    test('Stop also drops the deploy that waits, when it holds no takedown, and its line stays', async () => {
        await using stores = await makeTestStores()
        const runs: DeployKind[] = []
        const deploy = (kind: DeployKind, signal: AbortSignal): Promise<Deployment> => {
            runs.push(kind)
            return new Promise((resolve) => {
                signal.addEventListener('abort', () => {
                    resolve({ report: reportOfStop('author', 30, kind), output: '' })
                })
            })
        }
        const { center } = await setUp(stores, true, deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const waiting = center.deploy()

        expect(center.stopDeploy()).toBe(true)
        await waiting
        await deployEnd(center)
        await Bun.sleep(20)

        expect(runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.state.stopNote).toBe(STOPPED)
    }, 60_000)

    test('the rows of a publication turn online only with the deploy that holds their push', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployAsked(fake)
        // A second publication pushes while the deploy of the first one runs.
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()

        fake.release()
        while (fake.runs.length < 2) {
            await Bun.sleep(5)
        }
        expect(center.state.publication?.rows.map((row) => row.state)).toEqual(['saved'])
        fake.release()
        await deployEnd(center)

        expect(center.state.publication?.rows).toEqual([
            { path: SECOND, kind: 'new', state: 'online' }
        ])
    }, 60_000)
})

describe('the deploy after a push (issue 32, PUB-42)', () => {
    test('a publication deploys after its push, and the center stays usable while it runs', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect(center.state.deployment).toEqual({ running: true })
        expect(center.state.activity).toBe('idle')
        await center.check()
        expect(center.state.error).toBeUndefined()
        fake.release()
        await deployEnd(center)
        const { state } = center
        expect(fake.runs).toEqual([{ takedown: false, push: 'ok' }])
        expect(state.report?.kind).toBe('publication')
        expect(state.deployment).toEqual({
            running: false,
            report: live({ push: 'ok', takedown: false }),
            output: `Building the site\n${LIVE_LINE}\n`
        })
        expect(state.log.map((line) => line.text)).toContain(
            'Deploy done: live at https://preview.example.org/'
        )
    }, 60_000)

    test('a failed deploy never turns the publication into a failure', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy((push) => reportOfRun(1, 'error: the build broke\n', push))
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.deployment?.running === false ? state.deployment.report.deploy : '').toBe(
            'failed'
        )
        // The deploy starts at the push, so its line can come before the end of the check.
        expect(state.log.map((line) => line.text)).toContain(`Deploy failed: ${DEPLOY_FAILED}`)
    }, 60_000)

    test('a missing setting deploys nothing and says which one, after the push', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy((kind) =>
            reportOfNothing('nothing was deployed: the folder of the site code is not set', kind)
        )
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.unchanged).toEqual([NOTE])
        expect(center.state.log.map((line) => line.text)).toContain(
            `Deploy failed: ${DEPLOY_FAILED}`
        )
    }, 60_000)

    test('a takedown never waits for a deploy, and its deploy follows with --takedown', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        await center.takedown([NOTE])
        // A deploy again asked meanwhile is the same deploy after the current one.
        const again = center.deploy()

        expect(center.state.report?.kind).toBe('takedown')
        expect(fake.runs).toEqual([{ takedown: false, push: 'ok' }])
        fake.held = false
        fake.release()
        expect((await again)?.push).toBe('ok')
        await deployEnd(center)
        expect(fake.runs).toEqual([
            { takedown: false, push: 'ok' },
            { takedown: true, push: 'ok' }
        ])
    }, 60_000)

    test('a takedown writes its entry before its push, holds its commit after it, and shows that it waits', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const marker = memoryMarker()
        const { center, copy } = await setUp(stores, true, fake.deploy, () => marker)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        expect(marker.added).toEqual([])

        await center.takedown([NOTE])

        const after = await git('-C', copy, 'rev-parse', 'HEAD')
        expect(marker.added).toEqual([{ above: head }])
        expect([...marker.held.values()]).toEqual([{ commit: after }])
        expect(center.state.takedownWaits).toBe(true)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        fake.held = false
        fake.release()
        await deployEnd(center)
        expect(fake.runs.at(-1)).toEqual({ push: 'ok', takedown: true })
    }, 60_000)

    test('a takedown that pushed nothing removes its entry', async () => {
        await using stores = await makeTestStores()
        const marker = memoryMarker()
        const { center, copy } = await setUp(stores, true, fakeDeploy(live).deploy, () => marker)
        await center.check()
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        await center.takedown([NOTE])

        expect(center.state.error).toContain('is the path of no manifest entry')
        expect(marker.added).toEqual([{ above: head }])
        expect(marker.held.size).toBe(0)
        expect(center.state.takedownWaits).toBe(false)
    }, 60_000)

    test('the author stops a deploy, and the deploy of a removal that waits goes too (issue 224)', async () => {
        await using stores = await makeTestStores()
        const runs: DeployKind[] = []
        // A deploy that runs until it is stopped, then one that ends at once.
        const deploy = (kind: DeployKind, signal: AbortSignal): Promise<Deployment> => {
            runs.push(kind)
            if (runs.length > 1) {
                return Promise.resolve({ report: live(kind), output: '' })
            }
            return new Promise((resolve) => {
                signal.addEventListener('abort', () => {
                    resolve({ report: reportOfStop('author', 30, kind), output: '' })
                })
            })
        }
        const { center } = await setUp(stores, true, deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await center.takedown([NOTE])

        const stopped = center.stopDeploy()
        await deployEnd(center)

        expect(stopped).toBe(true)
        expect(center.state.log.map((line) => line.text)).toContain(`Deploy stopped: ${STOPPED}`)
        await Bun.sleep(50)
        // The next deploy removes the note again (rule 16).
        expect(runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.stopDeploy()).toBe(false)
    }, 60_000)

    test('the deploy tool asks for --takedown when the agent does', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)

        await center.serve({ tool: 'deploy', takedown: true })

        expect(fake.runs).toEqual([{ push: 'skipped', takedown: true }])
    }, 60_000)

    test('a run that fails after its push still deploys, and says that the push happened', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const fake = fakeDeploy(live)
        // The end of the run fails: the journal of a run that pushed stays.
        const broken = (): Device => {
            const device = nodeDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage,
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
            })
            return {
                ...device,
                local: {
                    ...device.local,
                    removeJournal: () => Promise.reject(new Error('the disk is full'))
                }
            }
        }
        let minute = 0
        const center = new PublicationCenter({
            device: broken,
            pull: () => Promise.resolve(),
            now: () => new Date(Date.UTC(2031, 3, 1, 8, minute++)),
            deviceName: 'garden-shed',
            deploy: fake.deploy
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)

        expect(center.state.error).toBe(
            'The push happened, so the deploy starts, but a later step of the run failed: the disk is full'
        )
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('a publication that stops before its push deploys nothing', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)

        await center.publish()

        expect(center.state.error).toBe('check the vault first')
        expect(center.state.deployment).toBeUndefined()
        expect(fake.runs).toEqual([])
    }, 60_000)

    test('an agent gets the report of a deploy that started with its publication, and never waits for the build', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        const planned = await center.serve({
            tool: 'plan',
            include: [NOTE],
            hold: [],
            remove: [],
            pair: []
        })
        const { id } = JSON.parse(planned.output) as { id: string }

        const outcome = await center.serve({ tool: 'publish', plan: id })

        expect(outcome.failure).toBeUndefined()
        expect(outcome.deploy).toBe(startedText({ push: 'ok', takedown: false }))
        expect(JSON.parse(outcome.output)).toMatchObject({ published: [NOTE] })
        expect(center.state.deployment).toEqual({ running: true })
        fake.release()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('the deploy tool starts a deploy again, and reads the last report with no deploy', async () => {
        const fake = fakeDeploy(live)
        fake.held = true
        const saved: string[] = []
        const record = {
            started: () => Promise.resolve(),
            ended: () => Promise.resolve(),
            running: () => Promise.resolve(false),
            saveLast: (text: string) => {
                saved.push(text)
                return Promise.resolve()
            },
            last: () => Promise.resolve(saved.at(-1))
        }
        const center = new PublicationCenter({
            device: () => {
                throw new Error('no device')
            },
            pull: () => Promise.resolve(),
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 0)),
            deviceName: 'garden-shed',
            deploy: async (kind) => {
                const deployment = await fake.deploy(kind)
                await record.saveLast(deploymentText(deployment.report))
                return deployment
            },
            record: () => record
        })

        const started = await center.serve({ tool: 'deploy' })
        const during = await center.serve({ tool: 'deploy', last: true })
        fake.release()
        await deployEnd(center)
        const after = await center.serve({ tool: 'deploy', last: true })

        expect(started).toEqual({ output: startedText({ push: 'skipped', takedown: false }) })
        expect(during).toEqual({ output: lastText(undefined, true, false) })
        expect(after).toEqual({
            output: lastText(
                deploymentText(live({ push: 'skipped', takedown: false })),
                false,
                false
            )
        })
        expect(fake.runs).toEqual([{ push: 'skipped', takedown: false }])
    }, 60_000)
})

// A push that arrived, but whose answer was lost (issue 224): the center
// finishes the publication, or waits for the content store in the background
// with one plain line, and never publishes a note twice.
describe('a push whose answer was lost, in the publication center (issue 224)', () => {
    /** A scheduler that the test runs: `fire` runs the wait that is pending. */
    function scheduler() {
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
    async function quietly(work: () => Promise<unknown>): Promise<void> {
        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await work()
        } finally {
            warned.mockRestore()
        }
    }

    async function pending(later: { pending: (() => void) | undefined }): Promise<void> {
        while (later.pending === undefined) {
            await Bun.sleep(10)
        }
    }

    const mainOf = (stores: TestStores) =>
        git('--git-dir', stores.contentStore, 'rev-parse', 'main')

    test('a push that arrived is done: the vault is corrected, the deploy starts, nothing goes twice', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const { center, copy, vault } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const before = await mainOf(stores)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'answers' })

        await center.publish()

        expect(center.state.error).toBeUndefined()
        await deployEnd(center)
        expect(center.state.report?.kind).toBe('publication')
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await Bun.file(join(vault, NOTE)).text()).toContain('public_note: true')
        const after = await mainOf(stores)
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(after)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main^')).toBe(before)
        expect(center.state.queue?.new ?? []).not.toContain(NOTE)
    }, 60_000)

    test('a content store that stops answering after the push: the center waits, then finishes the publication', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const later = scheduler()
        const { center, copy, vault } = await setUp(
            stores,
            true,
            fake.deploy,
            undefined,
            (device) => device,
            later.host
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        const publishing = quietly(() => center.publish())
        await pending(later)

        expect(center.state.activity).toBe('publishing')
        expect(center.state.notReady).toBe(PUSH_WAITS)
        expect(center.state.error).toBeUndefined()
        expect(fake.runs).toEqual([])

        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })
        later.fire()
        await publishing
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(center.state.notReady).toBeUndefined()
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(await mainOf(stores))
        // Done as after a normal push: the vault is corrected, and the report shows.
        expect(await Bun.file(join(vault, NOTE)).text()).toContain('public_note: true')
        const { report } = center.state
        expect(report?.kind === 'publication' ? report.report.published : []).toEqual([NOTE])
        expect(report?.kind === 'publication' ? report.report.propertySet : []).toEqual([NOTE])
    }, 60_000)

    test('a click after a push whose result was not known settles it first: the deploy starts, and the vault is corrected', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const { center, copy, vault } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const before = await mainOf(stores)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })
        await quietly(() => center.publish())
        expect(center.state.error).toBe(PUSH_NOT_KNOWN)
        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })

        await quietly(() => center.publish())

        expect(center.state.error).toBeUndefined()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await Bun.file(join(vault, NOTE)).text()).toContain('public_note: true')
        const { report } = center.state
        expect(report?.kind === 'publication' ? report.report.published : []).toEqual([NOTE])
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main^')).toBe(before)
    }, 60_000)

    test('a takedown whose result is not known keeps its marker, and the next check settles it and deploys it as a takedown', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const marker = memoryMarker()
        const { center, copy, vault } = await setUp(stores, true, fake.deploy, () => marker)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        await quietly(() => center.takedown([NOTE]))

        expect(center.state.error).toBe(TAKEDOWN_NOT_KNOWN)
        expect(center.state.takedownWaits).toBe(true)
        expect(marker.held.size).toBe(1)

        // The network is back: the next check settles the takedown.
        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })
        await quietly(() => center.check())
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(fake.runs.at(-1)).toEqual({ push: 'ok', takedown: true })
        expect([...marker.held.values()]).toEqual([{ commit: await mainOf(stores) }])
        expect(await Bun.file(join(vault, NOTE)).text()).not.toContain('public_note')
        expect(center.state.queue?.unchanged ?? []).not.toContain(NOTE)
    }, 60_000)

    test('a confirmation of the state whose result is not known shows one plain line', async () => {
        await using stores = await makeTestStores()
        // Under another key, no commit of the store has a valid seal: the
        // author must confirm the state (R104).
        const { center, copy } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            seal: { environment: () => '6f'.repeat(32), envFile: () => Promise.resolve(undefined) }
        }))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        await quietly(() => center.confirmState(head))

        expect(center.state.error).toBe(CONFIRMATION_NOT_KNOWN)
    }, 60_000)

    test('an agent unpublish whose result is not known gets the plain line of an unpublish', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const { center, copy } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        let message = ''
        await quietly(async () => {
            message = await rejectionOf(center.serve({ tool: 'unpublish', paths: [NOTE] }))
        })

        expect(message).toStartWith(UNPUBLISH_NOT_KNOWN)
        expect(message).toContain('Details: ')
        expect(center.state.error).toBe(UNPUBLISH_NOT_KNOWN)
    }, 60_000)

    test('a push that did not arrive, while the content store stopped answering, is published once when it answers', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const later = scheduler()
        const { center, copy } = await setUp(
            stores,
            true,
            fake.deploy,
            undefined,
            (device) => device,
            later.host
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const before = await mainOf(stores)
        await setNetwork(stores, copy, { push: 'drops', fetch: 'fails after the push' })

        const publishing = quietly(() => center.publish())
        await pending(later)
        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })
        later.fire()
        await publishing
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main^')).toBe(before)
    }, 60_000)

    test('with no way to wait, a push whose result is not known shows one plain line', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const { center, copy } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        await quietly(() => center.publish())

        expect(center.state.error).toBe(PUSH_NOT_KNOWN)
        expect(center.state.failure).toBe(PUSH_NOT_KNOWN)
        expect(fake.runs).toEqual([])
    }, 60_000)
})

describe('the size limit of an attachment in the publication center (issue 72)', () => {
    test('a plan logs one line for each note that it holds, with the file and its size', async () => {
        await using stores = await makeTestStores()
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
        } = {}
    ): Promise<AfterSetup & { deploys: DeployKind[]; vault: string }> {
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
        const center: PublicationCenter = new PublicationCenter({
            device: () => {
                if (options.deviceThrows?.() === true) {
                    throw new Error('EACCES: permission denied, open .obsidian/data.json')
                }
                return {
                    ...nodeDevice({
                        vault,
                        contentStore: copy,
                        attachmentStorage: stores.attachmentStorage,
                        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
                    }),
                    ...(options.noSerializer === true ? {} : { lists: serializer })
                }
            },
            pull: () => pullContentStore({ contentStore: copy }),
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
        return { center, asked, events, deploys, vault }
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const { center, asked } = await setUpOwed(stores, owed)

            await center.publish()
            await idle(center)

            expect(asked).toEqual([[PUBLIC_LIST]])
            expect(owed.value).toBe(false)
            expect(center.state.report?.lists?.owed).toBeUndefined()
        }, 60_000)

        test('a refresh that the time limit ended leaves the notes that it asked in the mark, not every note', async () => {
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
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
            await using stores = await makeTestStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const setup = await setUpAfter(stores, [], { links, owed, indexThrows: true })
            await setup.center.check()
            setup.center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

            await setup.center.publish()
            await idle(setup.center)

            expect(owed.value).toBe(true)
        }, 60_000)

        test('a written note that Obsidian has not read in time leaves the mark', async () => {
            await using stores = await makeTestStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const setup = await setUpAfter(stores, [NOTE], { links, owed })
            await setup.center.check()
            setup.center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

            await setup.center.publish()
            await idle(setup.center)

            expect(owed.value).toBe(true)
        }, 60_000)

        test('a run with no serializer leaves the mark', async () => {
            await using stores = await makeTestStores()
            const owed: { value: boolean | readonly string[] } = { value: false }
            const { center } = await setUpOwed(stores, owed, { noSerializer: true })

            await center.publish()
            await idle(center)

            expect(center.state.error).toBeUndefined()
            expect(owed.value).toBe(true)
        }, 60_000)
    })

    test('when Obsidian does not know the links of a written note, every note is asked, and the log says why (R131)', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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

describe('rule 23: no internal term in the deploy lines of the center (issue 224)', () => {
    const INTERNAL =
        /takedown|--|marker|commit|manifest|public_note|revision|bun |code 1|origin\/|[A-Z]:\\|\/tmp\//iu

    test('only the plain lines of a deploy for the author are shown, every other warning goes to the console', () => {
        const report = reportOfStartError('the deploy could not start', {
            push: 'ok',
            takedown: true
        })
        const broken =
            'The page of "Garden/Idea.md" is offline: its properties cannot be read. Fix the note, then publish it again.'
        const warnings = shownWarnings([
            ...report.warnings,
            '1 takedown(s) came after the content of this release and wait for their deploy: the next deploy runs with --takedown',
            'a file can still be public: the attachment storage kept files of a takedown, of a forced removal or under a guard',
            'the live robots.txt cannot be read (fetch failed)',
            broken
        ])
        expect(warnings).toEqual([broken])
    })

    test('a deploy that did not put the notes online gives one plain line, never its raw text', () => {
        const kind: DeployKind = { push: 'ok', takedown: true }
        const failures: DeployReport[] = [
            reportOfStartError('bun run build:site ended with the code 1', kind),
            reportOfRun(1, '', kind),
            reportOfNothing(
                'the copy of the content store is at 0123abc, not at origin/main (4567def)',
                kind
            ),
            reportOfNothing('nothing was deployed: C:\\wks\\site is not a folder', kind)
        ]
        for (const report of failures) {
            expect(deployText(report)).toBe(DEPLOY_FAILED)
            expect(deployLogLine(report)).toBe(`Deploy failed: ${DEPLOY_FAILED}`)
        }
        expect(deployText(reportOfStop('time', 30, kind))).toBe(DEPLOY_TOO_LONG)
        expect(deployText(reportOfStop('author', 30, kind))).toBe(STOPPED)
        expect(deployText(live(kind))).toBeUndefined()
        for (const text of [DEPLOY_FAILED, DEPLOY_TOO_LONG, STOPPED]) {
            expect(text).not.toMatch(INTERNAL)
        }
    })

    test('the log of the center gets the plain line of a failed deploy, and the console its detail', async () => {
        await using stores = await makeTestStores()
        const raw = 'bun run build:site ended with the code 1'
        const fake = fakeDeploy((kind) => reportOfStartError(raw, kind))
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const console = spyOn(globalThis.console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
            await deployEnd(center)
            expect(
                console.mock.calls.some((call) => call.some((one) => String(one).includes(raw)))
            ).toBe(true)
        } finally {
            console.mockRestore()
        }

        const lines = center.state.log.map((line) => line.text)
        expect(lines).toContain(`Deploy failed: ${DEPLOY_FAILED}`)
        expect(lines.join('\n')).not.toContain(raw)
    }, 60_000)

    test('a technical message of a failed step gives the plain line of its kind; a plain message stays', () => {
        for (const raw of [
            'git pull --ff-only origin main failed: fatal: not possible to fast-forward',
            'fatal: unable to access the remote: connection refused',
            'the commit 0123456789abcdef0123456789abcdef01234567 is not known',
            'the program ended with the exit code 128'
        ]) {
            expect(isTechnical(raw), raw).toBe(true)
        }
        // A message of the tool that says what to fix stays, also with the
        // folder of a setting.
        for (const plain of [
            'the folder of the attachment storage does not exist: "C:\\stores\\none". Set the folder of the attachment storage in the settings of Vault Publish',
            'the run journal of this device cannot be read (.git/vault-publish/journal.json of the copy): correct the copy by hand, then remove the journal',
            REMOVAL_FAILED,
            DEPLOY_FAILED,
            CANCEL_TOO_LATE,
            PULL_FAILED,
            ...Object.values(FALLBACK)
        ]) {
            expect(isTechnical(plain), plain).toBe(false)
        }
    })

    test('a pull that fails with a technical message shows one plain line, and the console the detail', async () => {
        await using stores = await makeTestStores()
        const raw = 'git pull --ff-only origin main failed: fatal: refusing to merge'
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            pull: () => Promise.reject(new Error(raw))
        })
        const console = spyOn(globalThis.console, 'warn').mockImplementation(() => undefined)
        try {
            await center.pull()
        } finally {
            console.mockRestore()
        }

        expect(center.state.error).toBe(PULL_FAILED)
        const visible = [center.state.error, ...center.state.log.map((line) => line.text)]
        for (const line of visible) {
            expect(isTechnical(line ?? ''), line).toBe(false)
        }
    }, 60_000)

    test('the messages of a push with no known result name no internal term', () => {
        const internal = /takedown|--|marker|commit|manifest|public_note|revision/iu
        for (const message of [PUSH_NOT_KNOWN, UNPUBLISH_NOT_KNOWN, TAKEDOWN_NOT_KNOWN]) {
            expect(message).not.toMatch(internal)
        }
    })
})

describe('the line of a change of the configuration (R117)', () => {
    test('names the folders that left or joined each list, or says to read the deny list', () => {
        expect(
            configurationChangeText({
                denyListAdded: ['Private'],
                denyListRemoved: [],
                noindexAdded: ['Mixed', 'Notes'],
                noindexRemoved: ['Old']
            })
        ).toBe(
            'configuration.json changed since the last publication, and not only through the edits of the tool. The net change of the folders since the last publication, the edits of the tool included: "Private" joined the deny list; "Mixed", "Notes" joined the noindex folders; "Old" left the noindex folders'
        )
        expect(configurationChangeText(undefined)).toContain('read the deny list')
    })
})

describe('the stored state of a check in the publication center (issue 151, R121)', () => {
    /** A second center on the same folders: the plugin after a restart of Obsidian. */
    function restarted(stores: TestStores, vault: string, copy: string): PublicationCenter {
        let minute = 0
        let tick = 0
        return new PublicationCenter({
            // Every count reaches the state: a clock of ticks a second apart.
            ticks: () => (tick += 1000),
            device: () =>
                nodeDevice({
                    vault,
                    contentStore: copy,
                    attachmentStorage: stores.attachmentStorage,
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
                }),
            pull: () => pullContentStore({ contentStore: copy }),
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
        await using stores = await makeTestStores()
        const { vault, copy } = await setUp(stores)
        const center = restarted(stores, vault, copy)
        await ageVault(vault)
        // Past the margin of a racy time: the files get records (R121).
        await Bun.sleep(RACY_MARGIN + 200)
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
        await Bun.sleep(RACY_MARGIN + 200)
        await center.check()
        expect(center.state.queue?.unchanged).toEqual([SECOND, NOTE].sort())
        return { center, vault, copy }
    }

    test('an ignore of an agent on a published note with a file record names it in removes, and waits for the author (issue 207)', async () => {
        await using stores = await makeTestStores()
        const { center } = await publishedAndRecorded(stores)

        const outcome = await center.serve({ tool: 'ignore', path: NOTE })

        const event = (
            JSON.parse(outcome.output) as { edit: { state: string; removes?: string[] } }
        ).edit
        expect(event.state).toBe('proposed')
        expect(event.removes).toEqual([NOTE])
    }, 120_000)

    test('the scans of an edit with the stored state give what a full read gives (issue 207)', async () => {
        await using stores = await makeTestStores()
        const { center, vault, copy } = await publishedAndRecorded(stores)
        const device = nodeDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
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

    test('a deny and an allow of the author take the notes from the stored state, show their progress, and the check after reads only what changed (issue 207)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy } = await setUp(stores)
        const center = restarted(stores, vault, copy)
        await ageVault(vault)
        await Bun.sleep(RACY_MARGIN + 200)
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
        // The two scans of the change and the check after it: no note is read again.
        expect(scans).toHaveLength(3)
        expect(scans.every((one) => one.progress.read === 0)).toBe(true)
        const checked = scans.at(-1)?.progress
        expect(checked?.stored).toBe(checked?.total)

        scans.length = 0
        const back = await center.reviewSetting({ action: 'allow', path: '10 Garden' })
        if (back === undefined) throw new Error(center.state.error)
        await center.changeSetting(back)
        // The check after the allow reads the notes of the folder only.
        const reopened = scans.at(-1)?.progress
        expect(reopened?.read).toBeGreaterThan(0)
        expect((reopened?.read ?? 0) + (reopened?.stored ?? 0)).toBe(reopened?.total ?? -1)
        expect(reopened?.stored ?? 0).toBeGreaterThan(reopened?.read ?? 0)
    }, 120_000)

    test('after a restart, the view gets the last known lists at once, marked, and the ticks made on them are kept by the check', async () => {
        await using stores = await makeTestStores()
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

    test('a publication never runs from the last known lists', async () => {
        await using stores = await makeTestStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()

        // Another run holds the lock: the check of the restarted plugin fails.
        const device = nodeDevice({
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
        const { local } = nodeDevice({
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
        await using stores = await makeTestStores()
        const { center, vault, copy } = await setUp(stores)
        await ageVault(vault)
        // Past the margin of a racy time: the files get records (R121).
        await Bun.sleep(RACY_MARGIN + 200)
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
        await using stores = await makeTestStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()
        await asOtherBuild(stores, vault, copy)

        // Another run holds the lock: the check of the new build fails.
        const device = nodeDevice({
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
        await using stores = await makeTestStores()
        const { center, vault, copy } = await setUp(stores)
        await center.check()
        const device = nodeDevice({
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
        const center = new PublicationCenter({
            device: () =>
                nodeDevice({
                    vault,
                    contentStore: copy,
                    attachmentStorage: stores.attachmentStorage,
                    noteTypes: fileNoteTypesWithMatchingRules(matchingRules, asked),
                    timing: (step) => {
                        if (step === 'fetch') {
                            fetched += 1
                        }
                    }
                }),
            pull: () => pullContentStore({ contentStore: copy }),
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
        await Bun.sleep(RACY_MARGIN + 200)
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
        const { center, vault, questions } = await watched(stores)
        await appendFile(join(vault, NOTE), '\nOne more line.\n')

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(await questions()).toEqual([[NOTE]])
        expect(center.state.queue?.changed).toEqual([NOTE])
    }, 120_000)

    test('a change of the matching rules asks every published note again', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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

describe('the findings of the first real pass in the publication center (issue 154)', () => {
    test('select shown and unselect shown act on every shown row of Changed, each time, and name the rows that they leave (R132)', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) =>
            setTicks(
                queue,
                choices,
                rowsOf(queue, choices).new.map((row) => row.path),
                true
            )
        )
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
        for (const path of [SECOND, PLAN]) {
            await appendFile(join(vault, path), '\nOne more line.\n')
        }
        await center.check()
        const changed = (): Row[] => {
            const { queue, choices } = center.state
            return queue === undefined ? [] : rowsOf(queue, choices).changed
        }
        const groups = (rows: readonly Row[], group: Row['group']): Row[] =>
            rows.filter((row) => row.group === group)
        const technical = groups(changed(), 'technical').length
        expect(technical).toBeGreaterThan(0)
        expect(groups(changed(), 'movedEdited').map((row) => row.path)).toEqual([moved])
        expect(groups(changed(), 'changed').map((row) => row.path)).toEqual([SECOND, PLAN])
        // Each use, with no filter and with a filter on, three times (R132).
        for (const filter of [
            { text: '', folder: '' },
            { text: 'garden', folder: '10 Garden' },
            // A filter that shows one technical update and hides the other ones.
            { text: groups(changed(), 'technical')[0]?.path ?? '', folder: '' }
        ]) {
            for (const round of [1, 2, 3]) {
                for (const ticked of [false, true]) {
                    const shown = filterRows(changed(), filter)
                    const shownTechnical = groups(shown, 'technical').length
                    const lineBefore = !center.state.choices.holdTechnical
                    center.choose((queue, choices) =>
                        setTicks(
                            queue,
                            choices,
                            shown.map((row) => row.path),
                            ticked
                        )
                    )
                    const after = filterRows(changed(), filter)
                    expect({ round, ticked, edited: groups(after, 'changed') }).toEqual({
                        round,
                        ticked,
                        edited: groups(after, 'changed').map((row) => ({ ...row, ticked }))
                    })
                    // The technical updates follow their one line (PUB-24):
                    // "unselect shown" unticks it when one of them is shown,
                    // "select shown" ticks it when every one of them is shown.
                    const line = ticked
                        ? shownTechnical === technical || lineBefore
                        : shownTechnical === 0 && lineBefore
                    expect({ round, ticked, line: !center.state.choices.holdTechnical }).toEqual({
                        round,
                        ticked,
                        line
                    })
                    expect(groups(changed(), 'technical').every((row) => row.ticked === line)).toBe(
                        true
                    )
                    // A moved note whose text changed waits for a tick of its
                    // own (R67): "select shown" never ticks it.
                    expect(groups(after, 'movedEdited').every((row) => !row.ticked)).toBe(true)
                    if (!ticked) {
                        expect(after.filter((row) => row.ticked)).toEqual([])
                    }
                }
            }
        }
        // With no filter, "unselect shown" leaves nothing selected, the
        // technical updates and a ticked moved note included.
        center.choose((queue, choices) => toggleRow(queue, choices, moved))
        expect(groups(changed(), 'movedEdited').every((row) => row.ticked)).toBe(true)
        center.choose((queue, choices) =>
            setTicks(
                queue,
                choices,
                changed().map((row) => row.path),
                false
            )
        )
        expect(summaryOf(changed(), changed()).selected).toBe(0)
        expect(bulkText(bulkScope(changed(), changed()))).toBe(
            'Select shown leaves 1 note that needs a tick of its own.'
        )
        center.choose((queue, choices) =>
            setTicks(
                queue,
                choices,
                changed().map((row) => row.path),
                true
            )
        )
        expect(summaryOf(changed(), changed()).selected).toBe(2 + technical)
    }, 120_000)

    test('a deploy that is not set on this device is a state with what to set, and a failure stays a failure', () => {
        const kind = { push: 'ok', takedown: false } as const
        const settings = {
            siteCode: '',
            target: '',
            envFile: '',
            bun: '',
            contentStore: '/stores/copy',
            attachments: '/stores/attachments'
        }
        const notSet = deployCommandOf(settings, false, false)
        const relative = deployCommandOf(
            { ...settings, siteCode: 'site', target: '/private/target.json' },
            false,
            false
        )
        if (!('error' in notSet) || !('error' in relative)) {
            throw new Error('both settings deploy nothing')
        }
        expect(deployNotSetText(reportOfNothing(notSet.error, kind))).toBe(
            'No deployment is set on this device, so nothing was deployed: the notes are in the content store, and the site shows them after the next deploy. To deploy after each publication, set the folder of the site code and the target file of the deployment in the settings of Vault Publish, section "Deploy after a push".'
        )
        expect(deployNotSetText(reportOfNothing(relative.error, kind))).toBeUndefined()
        expect(deployNotSetText(reportOfStartError('bun was not found', kind))).toBeUndefined()
        expect(deployNotSetText(reportOfRun(1, 'it broke', kind))).toBeUndefined()
        // A takedown that deployed nothing leaves its pages live: an error, with its own text.
        const takedown = reportOfNothing(notSet.error, { push: 'ok', takedown: true })
        expect(deployNotSetText(takedown)).toBeUndefined()
        expect(takedown.error).toBe(notSet.error)
        // A deployment that is set but misses another part is an error, as
        // the line of the destination says.
        const deployment = { ...settings, siteCode: '/deploy/site', target: '/private/t.json' }
        const partial = deployCommandOf({ ...deployment, attachments: '' }, false, false)
        if (!('error' in partial)) {
            throw new Error('a missing attachment storage deploys nothing')
        }
        expect(deployNotSetText(reportOfNothing(partial.error, kind))).toBeUndefined()
        // The folder of the site code is missing with another part: no deployment is set.
        const both = deployCommandOf({ ...settings, attachments: '' }, false, false)
        if (!('error' in both)) {
            throw new Error('both settings deploy nothing')
        }
        expect(deployNotSetText(reportOfNothing(both.error, kind))).toContain(
            'set the folder of the site code, the target file of the deployment and the attachment storage in the settings'
        )
    })

    test('the text of the Rust program for a deploy that is not set is the one that the rule reads', async () => {
        const source = await readFile(
            join(import.meta.dir, '..', '..', '..', '..', 'cli', 'tests', 'deploy.rs'),
            'utf8'
        )
        const texts = [...source.matchAll(/"(nothing was deployed: [^"]* not set \([^"]*\))"/gu)]
            .map((found) => found[1])
            .filter((text): text is string => text !== undefined)
        expect(texts.length).toBeGreaterThan(0)
        const kind = { push: 'ok', takedown: false } as const
        for (const text of texts) {
            expect({ text, state: deployNotSetText(reportOfNothing(text, kind)) }).toEqual({
                text,
                state: expect.stringContaining('No deployment is set on this device') as string
            })
        }
        // The same text as the logic of the plugin, for the same settings.
        const made = deployCommandOf(
            {
                siteCode: '',
                target: '/private/t.json',
                envFile: '',
                bun: '',
                contentStore: '/stores/copy',
                attachments: '/stores/attachments'
            },
            false,
            false
        )
        expect('error' in made ? made.error : undefined).toBe(texts[0])
    })

    test('the publication report says why each skipped note stays as it is live', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        await center.publish()
        for (const path of [NOTE, SECOND]) {
            await appendFile(join(vault, path), '\nOne more line.\n')
        }
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.label()).toBe('Publish: 1 update')

        await center.publish()

        const { report } = center.state
        expect(report?.kind === 'publication' ? report.report.skipped : []).toEqual([SECOND])
        expect(report?.kind === 'publication' ? report.skipped : []).toEqual([
            { reason: 'not ticked: you unticked it', paths: [SECOND] }
        ])
    }, 60_000)

    test('a publication reads where it goes at its click, and the report names it', async () => {
        await using stores = await makeTestStores()
        let host = 'first.example.org'
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            destination: () =>
                Promise.resolve({
                    copy: '/stores/copy',
                    origin: 'https://git.example.org/store.git',
                    deploy: { kind: 'host', host }
                })
        })
        await center.check()
        expect(center.state.destination?.deploy).toEqual({
            kind: 'host',
            host: 'first.example.org'
        })
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        host = 'second.example.org'
        await center.publish()

        const { report } = center.state
        expect(report?.kind === 'publication' ? report.destination?.deploy : undefined).toEqual({
            kind: 'host',
            host: 'second.example.org'
        })
    }, 60_000)

    test('each check reads where a publication goes, and keeps the last one when it cannot', async () => {
        await using stores = await makeTestStores()
        const where: Destination[] = [
            {
                copy: '/stores/copy',
                origin: 'https://git.example.org/store.git',
                deploy: { kind: 'none' }
            },
            {
                copy: '/stores/copy',
                origin: 'https://git.example.org/store.git',
                deploy: { kind: 'host', host: 'notes.example.org' }
            }
        ]
        let asked = 0
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            destination: () => {
                const found = where[asked]
                asked += 1
                return found === undefined
                    ? Promise.reject(new Error('the settings cannot be read'))
                    : Promise.resolve(found)
            }
        })
        expect(center.state.destination).toBeUndefined()

        await center.check()
        expect(center.state.destination).toEqual(where[0])
        await center.check()
        expect(center.state.destination).toEqual(where[1])
        await center.check()
        expect(center.state.destination).toEqual(where[1])
        expect(asked).toBe(3)
    }, 60_000)
})

describe('the canvases in the publication center (issues 163 and 164)', () => {
    const BOARD = 'Boards/One.canvas'
    const MOVED_BOARD = 'Boards/Two.canvas'
    const OTHER = 'Boards/Three.canvas'
    const NEW_BOARD = 'Boards/Four.canvas'
    const LOCKED_BOARD = '90 Locked Shed/Hidden.canvas'
    /** A text of a card of a canvas that a guard excludes: it never shows in the center. */
    const SECRET = 'A card text that stays in the vault'
    const box = { x: 0, y: 0, width: 100, height: 100 }
    const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })

    /** Three published canvases: one that is edited, one that is a technical update, one that moves. */
    async function withCanvases(stores: TestStores, moved: boolean): Promise<Setup> {
        const setup = await setUp(stores)
        await mkdir(join(setup.vault, 'Boards'), { recursive: true })
        await writeFile(
            join(setup.vault, BOARD),
            board([{ id: 't', type: 'text', text: 'one', ...box }])
        )
        await writeFile(
            join(setup.vault, OTHER),
            board([{ id: 'f', type: 'file', file: SECOND, ...box }])
        )
        if (moved) {
            await writeFile(
                join(setup.vault, MOVED_BOARD),
                board([{ id: 't', type: 'text', text: 'two', ...box }])
            )
        }
        const device = nodeDevice({
            vault: setup.vault,
            contentStore: setup.copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
        const include = moved ? [BOARD, OTHER, MOVED_BOARD] : [BOARD, OTHER]
        const first = await planOf(device, { include })
        await publishOf(device, first.id, {
            time: '2031-03-01T08:00:00Z',
            device: 'garden-shed',
            face: 'command-line'
        })
        // An edit of one canvas, and the note of a card of another is published.
        await writeFile(
            join(setup.vault, BOARD),
            board([{ id: 't', type: 'text', text: 'edited', ...box }])
        )
        const second = await planOf(device, { include: [SECOND], hold: [BOARD] })
        await publishOf(device, second.id, {
            time: '2031-03-02T08:00:00Z',
            device: 'garden-shed',
            face: 'command-line'
        })
        if (moved) {
            await mkdir(join(setup.vault, 'Elsewhere'), { recursive: true })
            await rename(join(setup.vault, MOVED_BOARD), join(setup.vault, 'Elsewhere/Two.canvas'))
            await mkdir(dirnameOf(join(setup.vault, JOURNAL)), { recursive: true })
            await writeFile(
                join(setup.vault, JOURNAL),
                `{"from":"${MOVED_BOARD}","kind":"note","time":"2031-03-03T08:00:00Z","to":"Elsewhere/Two.canvas"}\n`
            )
        }
        return setup
    }

    const dirnameOf = (path: string): string => join(path, '..')

    /** The cleaned canvases and the manifest entries of the copy, by name. */
    async function canvasesOf(copy: string): Promise<Map<string, string>> {
        const found = new Map<string, string>()
        for (const entry of await readdir(copy, { recursive: true, withFileTypes: true })) {
            const path = join(entry.parentPath, entry.name)
            const name = path.slice(copy.length + 1).replaceAll('\\', '/')
            if (entry.isFile() && (name.startsWith('canvases/') || name.startsWith('manifest/'))) {
                found.set(name, await readFile(path, 'utf8'))
            }
        }
        return found
    }

    /** The state of the center as text, with its maps, to search for a text that must not be there. */
    const stateText = (center: PublicationCenter): string =>
        JSON.stringify(center.state, (_key, value: unknown) =>
            value instanceof Map ? [...value] : value instanceof Set ? [...value] : value
        )

    /** The published canvases, and a new canvas, a canvas in a folder of the deny list. */
    async function withNewCanvas(stores: TestStores): Promise<Setup> {
        const setup = await withCanvases(stores, false)
        await writeFile(
            join(setup.vault, NEW_BOARD),
            board([
                { id: 't', type: 'text', text: 'four', ...box },
                { id: 'f', type: 'file', file: NOTE, ...box, y: 200 },
                { id: 'l', type: 'link', url: 'obsidian://open?vault=x', ...box, y: 400 }
            ])
        )
        await writeFile(
            join(setup.vault, LOCKED_BOARD),
            board([{ id: 't', type: 'text', text: SECRET, ...box }])
        )
        return setup
    }

    test('a check lists the canvases in the lists of their state, with the defaults of a note', async () => {
        await using stores = await makeTestStores()
        const { center } = await withNewCanvas(stores)

        await center.check()

        const { queue, choices } = center.state
        expect(queue?.new).toContain(NEW_BOARD)
        expect(queue?.new).not.toContain(LOCKED_BOARD)
        expect(queue?.changed).toEqual([BOARD, OTHER])
        expect(queue?.technicalUpdates).toEqual([OTHER])
        if (queue === undefined) throw new Error('no queue')
        const rows = rowsOf(queue, choices)
        // A new canvas is not ticked; an edited canvas and a technical update are.
        expect(rows.new.find((one) => one.path === NEW_BOARD)?.ticked).toBe(false)
        expect(rows.changed.map((one) => [one.path, one.group, one.ticked])).toEqual([
            [BOARD, 'changed', true],
            [OTHER, 'technical', true]
        ])
        expect(center.label()).toBe('Publish: 2 updates')
        expect(stateText(center)).not.toContain(SECRET)
        expect(stateText(center)).not.toContain(LOCKED_BOARD)
    }, 120_000)

    test('publishes a ticked canvas and the changed ones, and reports their addresses', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        expect(center.label()).toBe('Publish: 1 new, 2 updates')

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report.report : undefined
        expect(report?.published).toEqual([NEW_BOARD])
        expect(report?.updated).toEqual([BOARD, OTHER])
        expect(state.report?.addresses.map((one) => one.url)).toEqual([
            'https://notes.dsebastien.net/Boards/Four.canvas',
            'https://notes.dsebastien.net/Boards/One.canvas',
            'https://notes.dsebastien.net/Boards/Three.canvas'
        ])
        const stored = await canvasesOf(copy)
        expect(stored.get(`canvases/${NEW_BOARD}`)).toContain('"text": "four"')
        expect(stored.get(`canvases/${BOARD}`)).toContain('"text": "edited"')
        for (const path of [NEW_BOARD, BOARD, OTHER]) {
            expect(state.queue?.unchanged).toContain(path)
        }
        expect(center.label()).toBe('Nothing to publish')
        expect([...stored.keys()].join()).not.toContain('Hidden')
    }, 120_000)

    test('an unticked edited canvas and an unticked technical update stay as they are live', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await withCanvases(stores, false)
        const before = await canvasesOf(copy)
        await center.check()
        center.choose((queue, choices) =>
            toggleTechnical(toggleRow(queue, toggleRow(queue, choices, NOTE), BOARD))
        )
        expect(center.label()).toBe('Publish: 1 new')

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const after = await canvasesOf(copy)
        for (const [name, text] of before) {
            expect(after.get(name), name).toBe(text)
        }
        expect(after.get(`canvases/${BOARD}`)).toContain('"text": "one"')
    }, 120_000)

    test('unpublishes a marked canvas with the next publication, and takes a canvas down at once', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await withCanvases(stores, false)
        await center.check()
        center.choose((queue, choices) => markUnpublish(queue, choices, BOARD))
        expect(center.label()).toBe('Publish: 1 update, 1 removal')

        await center.publish()

        expect(center.state.error).toBeUndefined()
        let stored = await canvasesOf(copy)
        expect(stored.has(`canvases/${BOARD}`)).toBe(false)
        const entry = [...stored.values()].find((text) => text.includes(`"path": "${BOARD}"`))
        expect(entry).toContain('"state": "unpublished"')
        expect(center.state.queue?.unpublished).toContain(BOARD)

        await center.takedown([OTHER])

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('takedown')
        stored = await canvasesOf(copy)
        expect([...stored.keys()].filter((name) => name.includes('Three'))).toEqual([])
        // Only its gone entry names it (issue 224): its paths, no card, no text.
        const naming = [...stored.values()].filter((text) => text.includes(OTHER))
        expect(naming.length).toBe(1)
        expect(JSON.parse(naming[0] ?? '{}')).toMatchObject({
            attachments: [],
            links: [],
            path: OTHER,
            state: 'unpublished'
        })
    }, 120_000)

    test('a publication gives one line per canvas with withheld cards, in the view only', async () => {
        await using stores = await makeTestStores()
        const { center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const report = center.state.report
        const withheld = report?.kind === 'publication' ? (report.withheldCards ?? []) : []
        expect(withheld).toEqual([
            {
                path: NEW_BOARD,
                cards: 2,
                files: [NOTE],
                addresses: ['obsidian://open?vault=x']
            }
        ])
        expect(withheld.map(withheldCardsText)).toEqual([
            `"${NEW_BOARD}": 2 cards will show "Not published": "${NOTE}"; addresses that cannot show: "obsidian://open?vault=x"`
        ])
        // The run log never names the notes of a withheld card.
        const log = center.state.log.map((line) => line.text).join('\n')
        expect(log).not.toContain(NOTE)
        expect(log).not.toContain('obsidian://')
    }, 120_000)

    test('a canvas on the ignored paths or in a folder of the deny list is never selectable, and shows no card', async () => {
        await using stores = await makeTestStores()
        const { vault, center } = await withNewCanvas(stores)
        await writeFile(
            join(vault, NEW_BOARD),
            board([{ id: 't', type: 'text', text: SECRET, ...box }])
        )
        await center.check()
        const review = await center.reviewSetting({ action: 'ignore', path: NEW_BOARD })
        expect(review).toMatchObject({ removes: [], affects: [] })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()

        const { queue } = center.state
        if (queue === undefined) throw new Error('no queue')
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])
        expect(queue.new).not.toContain(NEW_BOARD)
        // No tick and no select button reaches a guarded canvas.
        for (const path of [NEW_BOARD, LOCKED_BOARD]) {
            center.choose((one, choices) => toggleRow(one, choices, path))
        }
        center.choose((one, choices) =>
            setTicks(one, choices, [...one.new, NEW_BOARD, LOCKED_BOARD], true)
        )
        expect(center.state.choices.include).not.toContain(NEW_BOARD)
        expect(center.state.choices.include).not.toContain(LOCKED_BOARD)
        const planned = center.plan()
        expect([...(planned?.publish ?? []), ...(planned?.update ?? [])]).not.toContain(NEW_BOARD)
        expect([...(planned?.publish ?? []), ...(planned?.update ?? [])]).not.toContain(
            LOCKED_BOARD
        )
        expect(stateText(center)).not.toContain(SECRET)
        expect(stateText(center)).not.toContain(LOCKED_BOARD)
    }, 120_000)

    test('an unignore of a canvas is refused without its confirmation, and applied with it', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await withNewCanvas(stores)
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: NEW_BOARD })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: ignore (applied)'
        )

        // An agent asks: a proposal, which applies nothing.
        const asked = await center.serve({ tool: 'unignore', path: NEW_BOARD })
        expect((JSON.parse(asked.output) as { edit: { state: string } }).edit.state).toBe(
            'proposed'
        )
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])
        // A change from the settings while that proposal is open is refused.
        expect(await center.reviewSetting({ action: 'unignore', path: NEW_BOARD })).toBeUndefined()
        expect(center.state.error).toContain('proposal')
        const proposal = center.state.queue?.proposals[0]
        if (proposal === undefined) throw new Error('no proposal')
        await center.rejectProposal(proposal)
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])

        // A dialog that showed another review applies nothing.
        const review = await center.reviewSetting({ action: 'unignore', path: NEW_BOARD })
        expect(review).toMatchObject({ removes: [], affects: [], candidates: 1, inside: [] })
        if (review === undefined) throw new Error(center.state.error)
        const rejected = await git('-C', copy, 'rev-parse', 'HEAD')
        await center.changeSetting({ ...review, candidates: 0, inside: [BOARD] })
        expect(center.state.error).toContain('nothing is applied')
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(rejected)
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])

        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: unignore (confirmed)\n\nDevice: garden-shed\nFace: plugin\n'
        )
        expect(center.state.settings?.ignoredPaths).toEqual([])
        // The canvas is listed again, and never selected by itself.
        expect(center.state.queue?.new).toContain(NEW_BOARD)
        expect(center.state.choices.include).not.toContain(NEW_BOARD)
        expect(center.plan()?.publish).not.toContain(NEW_BOARD)
    }, 180_000)

    test('an unignore of a canvas that is still published holds its edit until the author ticks it', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await withCanvases(stores, false)
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: BOARD })
        expect(ignore).toMatchObject({ removes: [BOARD] })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.toRemove).toEqual([BOARD])

        const review = await center.reviewSetting({ action: 'unignore', path: BOARD })
        expect(review).toMatchObject({ candidates: 0, inside: [BOARD] })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        const { queue, choices } = center.state
        if (queue === undefined) throw new Error('no queue')
        expect(queue.changed).toContain(BOARD)
        const row = rowsOf(queue, choices).changed.find((one) => one.path === BOARD)
        expect(row?.ticked).toBe(false)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect((await canvasesOf(copy)).get(`canvases/${BOARD}`)).toContain('"text": "one"')
    }, 180_000)

    test('a moved canvas and a new note go out in one publication from the center', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await withCanvases(stores, true)
        const before = (await canvasesOf(copy)).get(`canvases/${MOVED_BOARD}`)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const planned = await planOfAgent(center, [NOTE])
        // The moved canvas is no update: only the edited one and the technical update are.
        expect(planned.plan.update).toEqual([BOARD, OTHER])
        expect(planned.plan.move).toEqual([{ from: MOVED_BOARD, to: 'Elsewhere/Two.canvas' }])
        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        ).toEqual([NOTE])
        const after = await canvasesOf(copy)
        // The stored cleaned canvas moves as it is: no new text of the vault.
        expect(after.has(`canvases/${MOVED_BOARD}`)).toBe(false)
        expect(before).toBeDefined()
        expect(after.get('canvases/Elsewhere/Two.canvas')).toBe(before)
        const entry = [...after.values()].find((text) =>
            text.includes('"path": "Elsewhere/Two.canvas"')
        )
        expect(entry).toContain(`"path": "${MOVED_BOARD}"`)
    }, 120_000)

    test('a moved and edited canvas moves, and its edit stays out of the store', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withCanvases(stores, true)
        await writeFile(
            join(vault, 'Elsewhere/Two.canvas'),
            board([{ id: 't', type: 'text', text: 'edited after the move', ...box }])
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const after = await canvasesOf(copy)
        expect(after.get('canvases/Elsewhere/Two.canvas')).toContain('"text": "two"')
        expect([...after.values()].join()).not.toContain('edited after the move')
        // Its update waits for a tick, as for a moved note whose text changed (R67).
        const entry = [...after.values()].find((text) =>
            text.includes('"path": "Elsewhere/Two.canvas"')
        )
        expect(entry).toContain('"updateHeld": true')
    }, 120_000)

    test('a canvas moved into a folder of the deny list goes out from the center', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withCanvases(stores, true)
        const locked = '90 Locked Shed/Two.canvas'
        await rename(join(vault, 'Elsewhere/Two.canvas'), join(vault, locked))
        const file = join(vault, JOURNAL)
        await writeFile(
            file,
            (await readFile(file, 'utf8')) +
                `{"from":"Elsewhere/Two.canvas","kind":"note","time":"2031-03-04T08:00:00Z","to":"${locked}"}\n`
        )
        await center.check()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const after = await canvasesOf(copy)
        expect([...after.keys()].filter((name) => name.includes('Two.canvas'))).toEqual([])
        expect([...after.values()].join()).not.toContain('Two.canvas')
    }, 120_000)

    test('a canvas that moved does not stop the forced removal of a note under a guard', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withCanvases(stores, true)
        const locked = '90 Locked Shed/Compost basics.md'
        await rename(join(vault, SECOND), join(vault, locked))
        const file = join(vault, JOURNAL)
        await writeFile(
            file,
            (await readFile(file, 'utf8')) +
                `{"from":"${SECOND}","kind":"note","time":"2031-03-04T08:00:00Z","to":"${locked}"}
`
        )
        await center.check()

        await center.publish()

        // The note under the guard must leave the store, whatever else waits.
        const names = [...(await canvasesOf(copy)).values()].join()
        expect(center.state.error ?? '').not.toContain('A canvas moved')
        expect(names).not.toContain('Compost basics')
    }, 120_000)

    /** A second center on the same vault and copy: Obsidian opened again, or another window. */
    function centerAgain(stores: TestStores, vault: string, copy: string): PublicationCenter {
        let minute = 30
        return new PublicationCenter({
            device: () =>
                nodeDevice({
                    vault,
                    contentStore: copy,
                    attachmentStorage: stores.attachmentStorage,
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
                }),
            pull: () => pullContentStore({ contentStore: copy }),
            now: () => new Date(Date.UTC(2031, 3, 1, 9, minute++)),
            deviceName: 'garden-shed',
            stat: (path) => statOf(vault, path)
        })
    }

    test('attack: the hold of an unignored published canvas survives Obsidian opened again', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withCanvases(stores, false)
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: BOARD })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        // While the canvas is ignored, the author writes a private card in it.
        await writeFile(
            join(vault, BOARD),
            board([{ id: 't', type: 'text', text: SECRET, ...box }])
        )
        await center.check()
        const review = await center.reviewSetting({ action: 'unignore', path: BOARD })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()
        const first = center.state.queue
        if (first === undefined) throw new Error('no queue')
        expect(
            rowsOf(first, center.state.choices).changed.find((one) => one.path === BOARD)?.ticked
        ).toBe(false)

        // Obsidian is opened again before the next publication.
        const again = centerAgain(stores, vault, copy)
        await again.check()
        const { queue, choices } = again.state
        if (queue === undefined) throw new Error(again.state.error)
        expect(queue.changed).toContain(BOARD)
        const row = rowsOf(queue, choices).changed.find((one) => one.path === BOARD)
        const ticked = row?.ticked
        // The author publishes what the center ticks (here: the other canvases).
        await again.publish()
        expect(again.state.error).toBeUndefined()
        // Rule 12: nothing of the canvas leaves the vault by itself.
        expect(JSON.stringify([...(await canvasesOf(copy))])).not.toContain(SECRET)
        expect(ticked).toBe(false)
    }, 180_000)

    // What the author ticked is published as it is at the click (decision
    // of the author, issue 223): the ticked path, also with another canvas.
    test('a ticked new canvas that changed after the check is published as it is at the click (issue 223)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        // Another program writes another canvas at the same path.
        const later = 'A card written after the check'
        await writeFile(
            join(vault, NEW_BOARD),
            board([{ id: 't', type: 'text', text: later, ...box }])
        )

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(JSON.stringify([...(await canvasesOf(copy))])).toContain(later)
    }, 120_000)

    test('attack: a ticked new canvas that a run ignored after the check is not published', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        const device = nodeDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
        const event = await editOf(
            device,
            { action: 'ignore', path: NEW_BOARD },
            { time: '2031-04-01T07:00:00Z', device: 'garden-shed', face: 'command-line' }
        )
        expect(event.state).toBe('applied')

        await center.publish()

        expect([...(await canvasesOf(copy)).keys()].join()).not.toContain('Four')
    }, 120_000)

    test('attack: a note that takes the address of a ticked new canvas is not published with it', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        await writeFile(join(vault, `${NEW_BOARD}.md`), `# ${SECRET}\n`)

        await center.publish()

        expect(await storeText(copy)).not.toContain(SECRET)
        expect([...(await canvasesOf(copy)).keys()].join()).not.toContain('Four')
        const published =
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        expect(published).not.toContain(NEW_BOARD)
        expect(published).not.toContain(`${NEW_BOARD}.md`)
    }, 120_000)

    test('attack: publish, unpublish a note of a card, ignore, unignore: no card text stays', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withCanvases(stores, false)
        const MARK = 'Shed card words'
        await writeFile(
            join(vault, BOARD),
            board([
                { id: 't', type: 'text', text: MARK, ...box },
                { id: 'f', type: 'file', file: SECOND, ...box, y: 200 }
            ])
        )
        await center.check()
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(await storeText(copy)).toContain(MARK)

        await center.check()
        center.choose((queue, choices) => markUnpublish(queue, choices, SECOND))
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect((await canvasesOf(copy)).get(`canvases/${BOARD}`) ?? '').not.toContain(SECOND)

        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: BOARD })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(await storeText(copy)).not.toContain(MARK)

        await center.check()
        const review = await center.reviewSetting({ action: 'unignore', path: BOARD })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()
        expect(center.state.choices.include).not.toContain(BOARD)
        await center.publish()
        expect(await storeText(copy)).not.toContain(MARK)
    }, 240_000)

    /**
     * A published canvas that the author ignores, fills with a private card
     * and takes off the ignored paths again, with no publication between
     * (rule 12 of "The edits of the guards", issue 164).
     */
    async function unignoredWithSecret(
        stores: TestStores,
        path: string = BOARD,
        nodes: Record<string, unknown>[] = [{ id: 't', type: 'text', text: SECRET, ...box }]
    ): Promise<Setup> {
        const setup = await withCanvases(stores, false)
        const { vault, center } = setup
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        await writeFile(join(vault, path), board(nodes))
        await center.check()
        const review = await center.reviewSetting({ action: 'unignore', path })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()
        return setup
    }

    /** The row of a path in "Changed" of a center. */
    function changedRow(center: PublicationCenter, path: string): Row | undefined {
        const { queue, choices } = center.state
        if (queue === undefined) throw new Error(center.state.error)
        return rowsOf(queue, choices).changed.find((one) => one.path === path)
    }

    /** The stored entry of a vault path, as data. */
    async function entryOf(copy: string, path: string): Promise<Record<string, unknown>> {
        for (const [name, text] of await canvasesOf(copy)) {
            const entry = JSON.parse(text) as Record<string, unknown>
            if (name.startsWith('manifest/') && entry['path'] === path) return entry
        }
        throw new Error(`no entry of ${path}`)
    }

    test('the hold of an unignored canvas is stored: a check, another window and the logic keep it', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        expect((await entryOf(copy, BOARD))['updateHeld']).toBe(true)
        // A check of the same center (its choices reconciled with the new lists).
        await center.check()
        expect(center.state.queue?.movedEdited).toEqual([BOARD])
        expect(changedRow(center, BOARD)).toMatchObject({ group: 'movedEdited', ticked: false })
        expect(center.state.choices.hold).not.toContain(BOARD)
        // Another window, open at the same time.
        const other = centerAgain(stores, vault, copy)
        await other.check()
        expect(changedRow(other, BOARD)?.ticked).toBe(false)
        // A plan without paths of the logic (the command line, an agent) holds it too.
        const device = nodeDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
        const planned = await planOf(device, { include: [] })
        expect(planned.plan.update).not.toContain(BOARD)
        expect(planned.plan.update).toContain(OTHER)
    }, 180_000)

    test('a publication of other notes keeps the hold of an unignored canvas', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        await center.check()
        await center.publish()
        expect(center.state.error).toBeUndefined()
        const report = center.state.report
        expect(report?.kind === 'publication' ? report.report.updated : []).toEqual([OTHER])
        expect(await storeText(copy)).not.toContain(SECRET)
        expect((await entryOf(copy, BOARD))['updateHeld']).toBe(true)

        const again = centerAgain(stores, vault, copy)
        await again.check()
        expect(changedRow(again, BOARD)).toMatchObject({ group: 'movedEdited', ticked: false })
        await again.publish()
        expect(await storeText(copy)).not.toContain(SECRET)
    }, 240_000)

    test('a rename of an unignored canvas keeps its hold', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        const to = 'Elsewhere/One.canvas'
        await mkdir(join(vault, 'Elsewhere'), { recursive: true })
        await rename(join(vault, BOARD), join(vault, to))
        await mkdir(dirnameOf(join(vault, JOURNAL)), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${BOARD}","kind":"note","time":"2031-04-01T10:00:00Z","to":"${to}"}\n`
        )
        await center.check()
        expect(center.state.queue?.movedEdited).toEqual([to])
        expect(changedRow(center, to)?.ticked).toBe(false)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(await storeText(copy)).not.toContain(SECRET)
        // The move is published; the text still waits, in a new window too.
        const again = centerAgain(stores, vault, copy)
        await again.check()
        expect(again.state.queue?.renamed).toEqual([])
        expect(changedRow(again, to)).toMatchObject({ group: 'movedEdited', ticked: false })
        expect((await entryOf(copy, to))['updateHeld']).toBe(true)
    }, 240_000)

    test('the hold of an unignored canvas ends when the author ticks it and publishes it', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, BOARD))
        expect(changedRow(center, BOARD)?.ticked).toBe(true)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        // The author chose it: the card is published, and the mark is gone.
        expect(await storeText(copy)).toContain(SECRET)
        expect((await entryOf(copy, BOARD))['updateHeld']).toBeUndefined()

        // A later edit is the edit of a published canvas: ticked by default.
        await writeFile(
            join(vault, BOARD),
            board([{ id: 't', type: 'text', text: 'later words', ...box }])
        )
        const again = centerAgain(stores, vault, copy)
        await again.check()
        expect(changedRow(again, BOARD)).toMatchObject({ group: 'changed', ticked: true })
    }, 240_000)

    test('an unignored canvas with its published text is a technical update, which carries no new text', async () => {
        await using stores = await makeTestStores()
        // The canvas of the technical update, ignored and taken off with its text as published.
        const nodes = [{ id: 'f', type: 'file', file: SECOND, ...box }]
        const { copy, center } = await unignoredWithSecret(stores, OTHER, nodes)
        expect((await entryOf(copy, OTHER))['updateHeld']).toBeUndefined()
        await center.check()
        expect(center.state.queue?.technicalUpdates).toEqual([OTHER])
        expect(changedRow(center, OTHER)).toMatchObject({ group: 'technical', ticked: true })
        const before = (await canvasesOf(copy)).get(`canvases/${OTHER}`)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        // The same source: only the card of the note that is published now changed.
        const after = (await canvasesOf(copy)).get(`canvases/${OTHER}`) ?? ''
        expect(after).not.toEqual(before)
        expect(after).toContain(SECOND)
        expect(await storeText(copy)).not.toContain(SECRET)
    }, 240_000)

    test('a private card in an unignored canvas of a technical update is held, not carried by the technical line', async () => {
        await using stores = await makeTestStores()
        const nodes = [
            { id: 'f', type: 'file', file: SECOND, ...box },
            { id: 't', type: 'text', text: SECRET, ...box, y: 200 }
        ]
        const { copy, center } = await unignoredWithSecret(stores, OTHER, nodes)
        await center.check()
        const { queue } = center.state
        expect(queue?.technicalUpdates).not.toContain(OTHER)
        expect(queue?.movedEdited).toEqual([OTHER])
        expect(center.state.choices.holdTechnical).toBe(false)
        expect(changedRow(center, OTHER)?.ticked).toBe(false)
        await center.publish()
        expect(await storeText(copy)).not.toContain(SECRET)
    }, 240_000)
})

/** Every file of the copy but git, as one text. */
async function storeText(copy: string): Promise<string> {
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

describe('one Publish for add, update and remove (issue 224)', () => {
    test('a removal ticked from the row menu goes with the ticked notes at the click, and one deploy with the removal follows', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        expect(center.plan()?.update).toEqual(expect.arrayContaining(EDITED) as string[])
    }, 60_000)

    test('an untick during the run starts no publication', async () => {
        await using stores = await makeTestStores()
        const { vault, center, started, during } = await duringRun(stores)
        during.act = async () => {
            await edit(vault, center)
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        }
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await settled(center)

        expect(started).toEqual(['Publish: 1 new'])
        expect(center.plan()?.update).toEqual(expect.arrayContaining(EDITED) as string[])
    }, 60_000)

    test('a failed run starts no publication for the ticks made during it', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect([...center.rowsInProgress().publishing]).toEqual([])
    }, 60_000)

    test('a removal that fails goes back to its row with one plain line, and its tick stays', async () => {
        await using stores = await makeTestStores()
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

describe('the index of facts in the publication center (issue 232, item 4b)', () => {
    /** Ages the files of the vault past the margin of a racy time: they get file records (R121). */
    async function aged(vault: string): Promise<void> {
        await ageVault(vault)
        await Bun.sleep(RACY_MARGIN + 200)
    }

    test('a check fills the index of facts of the device, which a restart reads', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await setUp(stores)
        await aged(vault)

        await center.check()

        const device = nodeDevice({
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
                ...device,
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
        await aged(setup.vault)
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

    /** The file tree of Obsidian for a test: the files and the folders of the vault as they are now, but the hidden ones. */
    async function treeOf(vault: string): Promise<FileTree> {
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

    /** A center with SECOND published, and its file record in the index once the check after the run aged. */
    async function withSecondPublished(
        stores: TestStores
    ): Promise<Setup & Seen & { readonly clear: () => void }> {
        const setup = await counted(stores)
        await setup.center.check()
        setup.center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await setup.center.publish()
        await aged(setup.vault)
        await setup.center.check()
        return setup
    }

    /** The text of a note with the ignore property. */
    async function withIgnore(vault: string, path: string): Promise<string> {
        const text = await Bun.file(join(vault, path)).text()
        return text.replace('---\n', '---\npublish_ignore: true\n')
    }

    test('a click with 3 ticks reads the 3 ticked notes and no other note, and fetches nothing, before its push (S2)', async () => {
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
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
        await using stores = await makeTestStores()
        const { vault, center, beforePush, clear } = await counted(stores)
        await center.check()
        await appendFile(join(vault, PLAN), 'A line written after the check.\n')
        center.noteChanged(PLAN, await statOf(vault, PLAN))
        // Past the margin of a racy time: the edit is settled.
        await Bun.sleep(RACY_MARGIN + 200)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        clear()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(beforePush.reads).toEqual([NOTE])
    }, 60_000)

    test('a rename with its events keeps the entry of the note: the click does not read it', async () => {
        await using stores = await makeTestStores()
        const { vault, center, beforePush, clear } = await counted(stores)
        await center.check()
        const moved = '10 Garden/Worm farm.md'
        await renameNote(vault, center, '10 Garden/Wormery.md', moved)
        await Bun.sleep(RACY_MARGIN + 200)
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        clear()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(beforePush.reads).toEqual([NOTE])
    }, 60_000)

    test('a note that gets the ignore property with no event stays on the site at the click, and leaves at the publication after the next check (rule 4, decision of 2026-12-11)', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center } = await withSecondPublished(stores)
        // Obsidian drops the event of the edit.
        await writeFile(join(vault, SECOND), await withIgnore(vault, SECOND))
        center.choose((queue, choices) => toggleRow(queue, choices, RAIN))

        await center.publish()

        const first = center.state.report
        expect(first?.kind === 'publication' ? first.report.forcedRemoved : []).toEqual([])
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(true)

        // The check after the run read the note: the next publication removes it.
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        const second = center.state.report
        expect(second?.kind === 'publication' ? second.report.forcedRemoved : []).toEqual([SECOND])
        expect(await Bun.file(join(copy, 'notes', SECOND)).exists()).toBe(false)
    }, 120_000)

    test('a record that is not the note any more reads that note only, and the plan follows its bytes', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, center, beforePush, clear } = await withSecondPublished(stores)
        // The index learns the ignore property from an event, then the edit
        // that takes it back gives no event: the record is wrong.
        const text = await Bun.file(join(vault, SECOND)).text()
        await writeFile(join(vault, SECOND), await withIgnore(vault, SECOND))
        center.noteChanged(SECOND, await statOf(vault, SECOND))
        await Bun.sleep(RACY_MARGIN + 200)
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

describe('the push is the conditional write of a click (issue 232, item 4b)', () => {
    test('a push that another device made first is refused, and the click publishes the same ticks on top of it with no line (S3)', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const theirs = await anotherDevicePushesFirst(stores, copy)
        const lines = center.state.log.length

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        ).toEqual([NOTE])
        await git('--git-dir', stores.contentStore, 'merge-base', '--is-ancestor', theirs, 'main')
        expect(await git('--git-dir', stores.contentStore, 'show', `main:notes/${NOTE}`)).toContain(
            '# Frost dates'
        )
        // No line says it (rule 23).
        const said = center.state.log.slice(lines).map((line) => line.text)
        expect(said.filter((text) => /refused|another|again/iu.test(text))).toEqual([])
    }, 120_000)

    test('a refused push whose content store holds a state that the tool did not seal leaves the copy where it was, and asks the author (rule 21)', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const theirs = await anotherDevicePushesFirst(stores, copy, false)
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        const warnings: string[] = []
        const warned = spyOn(console, 'warn').mockImplementation((text: unknown) => {
            warnings.push(String(text))
        })
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(theirs)
        expect(center.state.error).toBeDefined()
        expect(center.state.report).toBeUndefined()
        expect(warnings.some((text) => text.includes(`confirm-state --head ${theirs}`))).toBe(true)
        // A plain line that says what to do, and the button of the confirmation (rules 21 and 23).
        expect(center.state.error).toBe(NOT_SEALED)
        expect(center.state.confirmHead).toBe(theirs)
    }, 120_000)

    test('a check of a state that the tool did not seal gives a plain line and the button of the confirmation (rules 21 and 23)', async () => {
        await using stores = await makeTestStores()
        // Under another key, no commit of the store has a valid seal (R104).
        const { center, copy } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            seal: { environment: () => '6f'.repeat(32), envFile: () => Promise.resolve(undefined) }
        }))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.check()
        } finally {
            warned.mockRestore()
        }

        expect(center.state.error).toBe(NOT_SEALED)
        expect(center.state.confirmHead).toBe(head)
    }, 120_000)

    test('the copy moves to the head whose seal the click checked, not to a head that came after the check (S3)', async () => {
        await using stores = await makeTestStores()
        const heads: string[] = []
        let later = ''
        const { copy, center } = await setUp(stores, true, undefined, undefined, undefined, {
            pull: async (to) => {
                // Another publication, not sealed, arrives after the check of the seal.
                const other = join(stores.root, 'other-device')
                await rm(join(copy, '.git', 'hooks', 'pre-push'), { force: true })
                if (later === '') {
                    await writeFile(join(other, 'notes', 'Later.md'), 'A later note\n')
                    await git('-C', other, 'add', '--', 'notes/Later.md')
                    await git('-C', other, 'commit', '--quiet', '--message', 'A later publication')
                    await git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')
                    later = await git('-C', other, 'rev-parse', 'HEAD')
                }
                await pullContentStore({ contentStore: copy, ...(to === undefined ? {} : { to }) })
                heads.push(await git('-C', copy, 'rev-parse', 'HEAD'))
            }
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const theirs = await anotherDevicePushesFirst(stores, copy)

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(heads[0]).toBe(theirs)
        expect(heads).not.toContain(later)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(later)
        // The later state is not sealed: the next refused push stops there (rule 21).
        expect(center.state.error).toBeDefined()
    }, 120_000)

    test('a ticked note that gets the ignore property between the preparation and the write is not published (rule 4)', async () => {
        await using stores = await makeTestStores()
        let vaultFolder = ''
        const { vault, copy, center } = await setUp(stores, true, undefined, undefined, undefined, {
            // The author adds the ignore property while the click prepares.
            started: () => {
                const file = join(vaultFolder, NOTE)
                const text = readFileSync(file, 'utf8')
                writeFileSync(file, text.replace('---\n', '---\npublish_ignore: true\n'))
            }
        })
        vaultFolder = vault
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(
            await git('--git-dir', stores.contentStore, 'ls-tree', '-r', '--name-only', 'main')
        ).not.toContain(NOTE)
        expect(center.state.error).toBeDefined()
    }, 120_000)

    test('a ticked note moved into a folder of the deny list between the preparation and the write is not published (rule 4)', async () => {
        await using stores = await makeTestStores()
        let vaultFolder = ''
        const { vault, copy, center } = await setUp(stores, true, undefined, undefined, undefined, {
            // The author moves the note under a guard while the click prepares.
            started: () => {
                mkdirSync(join(vaultFolder, '90 Locked Shed'), { recursive: true })
                renameSync(
                    join(vaultFolder, NOTE),
                    join(vaultFolder, '90 Locked Shed', 'Frost dates explained.md')
                )
            }
        })
        vaultFolder = vault
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
        expect(
            await git('--git-dir', stores.contentStore, 'ls-tree', '-r', '--name-only', 'main')
        ).not.toContain('Frost dates explained')
        expect(center.state.error).toBeDefined()
    }, 120_000)

    test('four refused pushes in a row give one plain line, and the ticks stay (S3)', async () => {
        await using stores = await makeTestStores()
        const pushes = { tried: 0 }
        const { center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                commitAndPush: () => {
                    pushes.tried += 1
                    return Promise.reject(
                        new StoreMoved(
                            'the push to the content store was refused: another device changed the content store first'
                        )
                    )
                }
            }
        }))
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const head = await git('--git-dir', stores.contentStore, 'rev-parse', 'main')

        await center.publish()

        expect(pushes.tried).toBe(4)
        expect(center.state.error).toBe(STORE_MOVED)
        expect(center.label()).toBe('Publish: 1 new')
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(head)
    }, 120_000)
})
