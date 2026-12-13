import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, readdir, rm, truncate, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    changedSetUp,
    copyFixtureVault,
    crashingStore,
    type CrashPoint,
    gitEnvironment,
    makeContentStoreCopy,
    makeFromTemplate,
    makeTestStores,
    memoryGit,
    rejectionOf,
    sealHead,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import type { EditAction, EditEvent } from './edits.ts'
import { fileMainSite, fileNoteTypes } from './node/device.ts'
import type { PublicationPlan, Selection } from './plan.ts'
import type { Device } from './ports.ts'
import type { RemovedAttachment, TooLarge } from './attachments.ts'
import type { PublicationQueue } from './queue.ts'
import { edit, guards, plan, publish, status, takedown, unlock, unpublish } from './tool.ts'
import type { Face, GuardsReport, Run } from './tool.ts'

// The set-up of the tests of the publication queue (issue 33), shared by
// `queue.spec.ts` (on the content store in memory, issue 247) and the files on
// real git: `queue-git.spec.ts`, `queue-git-manifest.spec.ts`,
// `queue-git-halfway-publication.spec.ts` and `queue-git-halfway-other.spec.ts`.
// It holds the runner of the shared scenarios of `fixtures/canonical/queue.json`,
// the constants of the fixture vault, the set-up of a device and the helpers
// that write into the copy. `setUp` and `git` work on both kinds of stores.

// The shared scenarios. The Rust tests run the same file (`cli/tests/queue.rs`).
export const SCENARIOS = fileURLToPath(
    new URL('../../../../fixtures/canonical/queue.json', import.meta.url)
)

/** The lists of paths of a publication report. */
export interface ReportLists {
    attachmentsDeleted: readonly string[]
    /** A scenario before issue 135 has no list `attachmentsRemoved`: it is empty then. */
    attachmentsRemoved?: readonly RemovedAttachment[]
    attachmentsUploaded: readonly string[]
    failed: readonly string[]
    forcedRemoved: readonly string[]
    /** A scenario before issue 55 has no list `originalsNotVerified`: it is empty then. */
    originalsNotVerified?: readonly string[]
    propertyRemoved: readonly string[]
    propertySet: readonly string[]
    published: readonly string[]
    removed: readonly string[]
    skipped: readonly string[]
    updated: readonly string[]
    warnings: readonly string[]
}

/** The lists of paths of a takedown report. */
export interface TakedownLists {
    attachmentsDeleted: readonly string[]
    propertyRemoved: readonly string[]
    storageWarnings: readonly string[]
    takenDown: readonly string[]
    warnings: readonly string[]
}

/**
 * A file of a scenario: a text, bytes in hexadecimal, or a sparse file of
 * zero bytes of that size, which the test makes without writing its bytes.
 */
export type FileContent = string | { bytes: string } | { sparse: number }

export type Files = Record<string, string | null>

export type Step = { why: string } & (
    | { do: 'write'; files: Record<string, FileContent> }
    | { do: 'delete'; paths: string[] }
    | { do: 'store'; files: Record<string, string>; message?: string }
    | {
          do: 'status'
          // A scenario before issue 72 has no list `tooLarge`, one before
          // issue 74 no list `olderThanPublished`, and a queue may have no
          // list `unpublished`: they are empty then.
          queue: Omit<PublicationQueue, 'olderThanPublished' | 'tooLarge' | 'unpublished'> &
              Partial<Pick<PublicationQueue, 'olderThanPublished' | 'tooLarge' | 'unpublished'>>
          refused?: never
      }
    | { do: 'status'; refused: true; says?: string }
    | {
          do: 'plan'
          selection: Selection
          plan?: PublicationPlan
          refused?: true
          says?: string
          offline?: true
          listsNotRefreshed?: string[]
          liveQueries?: string[]
          tooLarge?: TooLarge[]
          attachmentsRemoved?: RemovedAttachment[]
          configurationChanged?: true
      }
    | {
          do: 'publish'
          selection: Selection
          time: string
          face?: Face
          report: ReportLists
          /** The texts of the warnings, in their order (issue 111). */
          warningTexts?: { path: string; message: string }[]
          refused?: never
      }
    | {
          do: 'publish'
          selection?: Selection
          stored?: true
          time: string
          face?: Face
          refused: true
          says?: string
      }
    | {
          do: 'takedown'
          paths: string[]
          time: string
          face?: Face
          report: TakedownLists
          refused?: never
      }
    | { do: 'takedown'; paths: string[]; time: string; face?: Face; refused: true; says?: string }
    | {
          do: 'unpublish'
          paths: string[]
          time: string
          face?: Face
          accept?: string[]
          report: ReportLists
          refused?: never
      }
    | {
          do: 'unpublish'
          paths: string[]
          time: string
          face?: Face
          accept?: string[]
          refused: true
          says?: string
      }
    | { do: 'crash'; selection: Selection; time: string; at: CrashPoint; takedown?: never }
    | { do: 'crash'; takedown: string[]; time: string; at: CrashPoint }
    | {
          do: 'edit'
          action: EditAction
          path: string
          time: string
          face: Face
          event: EditEvent
          refused?: never
      }
    | {
          do: 'edit'
          action: EditAction
          path: string
          time: string
          face: Face
          refused: true
          says: string
      }
    | { do: 'guards'; guards: GuardsReport }
    | { do: 'unlock' }
    | { do: 'offline' }
    | { do: 'online' }
    | { do: 'lose'; keys: string[] }
    | { do: 'storage'; files: Record<string, string> }
    | { do: 'noteTypes'; noteTypes: NoteTypesFile | null }
    | { do: 'mainSite'; answers: Record<string, unknown> }
    | { do: 'asked'; questions?: string[][] }
    | {
          do: 'expect'
          vault: Files
          store: Files
          attachmentStorage?: Record<string, FileContent>
      }
)

/** The answers of the Starter Kit of a scenario (see `fileNoteTypes`). */
export interface NoteTypesFile {
    noteTypes: Record<string, unknown>[]
    notes: Record<string, string>
}

export interface Scenario {
    name: string
    denyList: string[]
    /** The answers of the Starter Kit; by default no note has a type. */
    noteTypes?: NoteTypesFile
    /** The answers of the main site, by URL (see `fileMainSite`); by default no post is checked. */
    mainSite?: Record<string, unknown>
    vault: Record<string, FileContent>
    steps: Step[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
export const { scenarios } = (await Bun.file(SCENARIOS).json()) as { scenarios: Scenario[] }

export async function git(cwd: string, ...args: string[]): Promise<string> {
    // A copy or a content store in memory answers as git (issue 247).
    const memory = await memoryGit(['-C', cwd, ...args])
    if (memory !== undefined) {
        return memory.trimEnd()
    }
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'pipe',
        stderr: 'pipe'
    })
    const [output, errors] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ])
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
    return output.trimEnd()
}

/**
 * The path of a file for the file system. On Windows it is the verbatim form
 * (a path that starts with two backslashes, a question mark and a
 * backslash), which Windows does not change: a scenario can then hold a name
 * with a dot or a space at the end, or the name of a device, as a copy from
 * another system can.
 */
export function diskPath(path: string): string {
    return process.platform === 'win32' ? `\\\\?\\${resolve(path)}` : path
}

export async function writeFiles(
    folder: string,
    files: Record<string, FileContent>
): Promise<void> {
    for (const [path, content] of Object.entries(files)) {
        const file = diskPath(join(folder, path))
        await mkdir(dirname(file), { recursive: true })
        if (typeof content !== 'string' && 'sparse' in content) {
            await writeFile(file, '')
            await truncate(file, content.sparse)
            continue
        }
        await writeFile(
            file,
            typeof content === 'string' ? content : Buffer.from(content.bytes, 'hex')
        )
    }
}

/** Every file of the attachment storage, by its name, as a scenario writes it. */
export async function storageOf(folder: string): Promise<Record<string, FileContent>> {
    const files: Record<string, FileContent> = {}
    for (const name of await readdir(folder)) {
        const bytes = await Bun.file(join(folder, name)).bytes()
        let text: string | undefined
        try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        } catch {
            text = undefined
        }
        // A text with a control character other than a line end is written as bytes.
        files[name] =
            text !== undefined && !Array.from(bytes).some((byte) => byte < 0x20 && byte !== 0x0a)
                ? text
                : { bytes: bytes.toHex() }
    }
    return files
}

/** Commits every change of the copy and pushes it, as another device would. */
export async function commitAll(copy: string): Promise<void> {
    await git(copy, 'add', '--all')
    await git(copy, 'commit', '--quiet', '--message', 'A change of another device')
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

/** Another device: it writes files into the content store and pushes them. */
export async function pushToStore(
    copy: string,
    files: Record<string, string>,
    message = 'A change of another device'
): Promise<void> {
    await writeFiles(copy, files)
    await git(copy, 'add', '--', ...Object.keys(files))
    await git(copy, 'commit', '--quiet', '--message', message)
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

/** The text of a file, or `null` when the file does not exist. */
export async function textOf(path: string): Promise<string | null> {
    const file = Bun.file(path)
    if (!(await file.exists())) {
        return null
    }
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await file.bytes())
}

/** A scenario of the queue stops a run halfway: its recovery runs on real git (issue 247). */
export function stopsHalfway(scenario: Scenario): boolean {
    return scenario.steps.some((step) => step.do === 'crash')
}

/** A scenario of a publication that stops halfway and runs again, by its name. */
function stopsAPublication(scenario: Scenario): boolean {
    return scenario.name.startsWith('a publication ')
}

/**
 * Declares the tests of the scenarios that stop halfway, on real git (issue
 * 247): those of a publication that runs again (`publication`, in
 * `queue-git-halfway-publication.spec.ts`), or the others (in
 * `queue-git-halfway-other.spec.ts`), after `makeTemplates()`.
 */
export function describeHalfwayScenarios(publication: boolean): void {
    beforeAll(makeTemplates, 60_000)
    describe.each(
        scenarios
            .filter(
                (scenario) => stopsHalfway(scenario) && stopsAPublication(scenario) === publication
            )
            .map((scenario) => [scenario.name, scenario] as const)
    )('scenario of the publication queue: %s', (_name, scenario) => {
        test('every step gives what the shared file states', async () => {
            await using stores = await makeTestStores()
            await runScenario(stores, scenario)
        }, 120_000)
    })
}

/** Runs every step of a scenario on these stores, and checks what each step states. */
export async function runScenario(stores: TestStores, scenario: Scenario): Promise<void> {
    const vault = join(stores.root, 'vault')
    await mkdir(vault)
    await writeFiles(vault, scenario.vault)
    const copy = await makeContentStoreCopy(stores)
    await pushToStore(copy, {
        'configuration.json': JSON.stringify({ denyList: scenario.denyList })
    })
    // The Starter Kit of the scenario answers from a file that a step can change or remove.
    const answers = join(stores.root, 'note-types.json')
    await writeFile(answers, JSON.stringify(scenario.noteTypes ?? { noteTypes: [], notes: {} }))
    // The main site of the scenario answers from a file (PUB-100).
    const posts = join(stores.root, 'main-site.json')
    if (scenario.mainSite !== undefined) {
        await writeFile(posts, JSON.stringify({ answers: scenario.mainSite }))
    }
    const device = testDevice({
        vault,
        contentStore: copy,
        attachmentStorage: stores.attachmentStorage,
        noteTypes: fileNoteTypes(answers, `${answers}.asked`),
        ...(scenario.mainSite === undefined ? {} : { mainSite: fileMainSite(posts) })
    })

    // The address of the content store, for the steps "offline" and "online".
    const address = await git(copy, 'remote', 'get-url', 'origin')
    let stoppedPlan = ''
    // The plan of the last `plan` step, for a publish step with `stored`.
    let storedPlan = ''
    // A run from the face of its step: the plugin by default.
    const runAt = (time: string, face: Face = 'plugin'): Run => ({
        time,
        device: 'garden-shed',
        face
    })
    for (const [index, step] of scenario.steps.entries()) {
        const label = `step ${String(index + 1)}: ${step.why}`
        if (step.do === 'write') {
            await writeFiles(vault, step.files)
        } else if (step.do === 'delete') {
            // A path is a file, or a folder with everything in it.
            for (const path of step.paths) {
                await rm(join(vault, path), { recursive: true })
            }
        } else if (step.do === 'store') {
            // `{plan}` in the message is the plan of the last run that stopped.
            await pushToStore(copy, step.files, step.message?.replaceAll('{plan}', stoppedPlan))
        } else if (step.do === 'status') {
            if (step.refused === true) {
                expect(await rejectionOf(status(device)), label).toContain(step.says ?? '')
            } else {
                // A scenario before issue 72 states no list `tooLarge`, one
                // before issue 74 no list `olderThanPublished`, and a queue
                // with no list `unpublished` states an empty one.
                expect(await status(device), label).toEqual({
                    olderThanPublished: [],
                    tooLarge: [],
                    unpublished: [],
                    ...step.queue
                })
            }
        } else if (step.do === 'plan') {
            if (step.refused === true) {
                expect(await rejectionOf(plan(device, step.selection)), label).toContain(
                    step.says ?? ''
                )
            } else {
                const planned = await plan(device, step.selection)
                storedPlan = planned.id
                expect(planned.plan, label).toEqual(
                    step.plan ?? {
                        edits: [],
                        forcedRemove: [],
                        guardedAttachments: [],
                        move: [],
                        publish: [],
                        update: [],
                        remove: []
                    }
                )
                expect(planned.offline, label).toBe(step.offline ?? false)
                expect(planned.listsNotRefreshed, label).toEqual(step.listsNotRefreshed ?? [])
                expect(planned.liveQueries, label).toEqual(step.liveQueries ?? [])
                expect(planned.tooLarge, label).toEqual(step.tooLarge ?? [])
                expect(planned.attachmentsRemoved, label).toEqual(step.attachmentsRemoved ?? [])
                expect(planned.configurationChanged, label).toBe(step.configurationChanged ?? false)
            }
        } else if (step.do === 'crash' && step.takedown !== undefined) {
            const stopped = crashingStore(device.store, copy, step.at)
            void takedown({ ...device, store: stopped.store }, step.takedown, runAt(step.time))
            await stopped.reached
        } else if (step.do === 'crash') {
            const planned = await plan(device, step.selection)
            stoppedPlan = planned.id
            const stopped = crashingStore(device.store, copy, step.at)
            void publish({ ...device, store: stopped.store }, planned.id, {
                time: step.time,
                device: 'garden-shed',
                face: 'plugin'
            })
            await stopped.reached
        } else if (step.do === 'edit') {
            // An edit of the guards runs on the device garden-shed, from the face of the step.
            const request = { action: step.action, path: step.path }
            const run: Run = { time: step.time, device: 'garden-shed', face: step.face }
            if (step.refused === true) {
                expect(await rejectionOf(edit(device, request, run)), label).toContain(step.says)
            } else {
                expect(await edit(device, request, run), label).toEqual(step.event)
            }
        } else if (step.do === 'guards') {
            expect(await guards(device), label).toEqual(step.guards)
        } else if (step.do === 'unlock') {
            expect(await unlock(device), label).toBe(true)
        } else if (step.do === 'offline') {
            await git(copy, 'remote', 'set-url', 'origin', join(stores.root, 'unreachable'))
        } else if (step.do === 'online') {
            await git(copy, 'remote', 'set-url', 'origin', address)
        } else if (step.do === 'lose') {
            for (const key of step.keys) {
                await rm(join(stores.attachmentStorage, key))
            }
        } else if (step.do === 'storage') {
            await writeFiles(stores.attachmentStorage, step.files)
        } else if (step.do === 'asked') {
            // The questions to the Starter Kit since the last such step.
            const asked = (await textOf(`${answers}.asked`)) ?? ''
            await rm(`${answers}.asked`, { force: true })
            if (step.questions !== undefined) {
                expect(
                    asked
                        .split('\n')
                        .filter((line) => line !== '')
                        .map((line) => JSON.parse(line) as string[]),
                    label
                ).toEqual(step.questions)
            }
        } else if (step.do === 'noteTypes') {
            if (step.noteTypes === null) {
                await rm(answers)
            } else {
                await writeFile(answers, JSON.stringify(step.noteTypes))
            }
        } else if (step.do === 'mainSite') {
            await writeFile(posts, JSON.stringify({ answers: step.answers }))
        } else if (step.do === 'publish' && step.refused === true) {
            const id =
                step.stored === true
                    ? storedPlan
                    : (await plan(device, step.selection ?? { include: [] })).id
            expect(
                await rejectionOf(
                    publish(device, id, {
                        ...runAt(step.time),
                        face: step.face ?? 'plugin'
                    })
                ),
                label
            ).toContain(step.says ?? '')
        } else if (step.do === 'takedown' && step.refused === true) {
            expect(
                await rejectionOf(takedown(device, step.paths, runAt(step.time, step.face))),
                label
            ).toContain(step.says ?? '')
        } else if (step.do === 'takedown') {
            const report = await takedown(device, step.paths, runAt(step.time, step.face))
            const lists: TakedownLists = {
                ...report,
                storageWarnings: report.storageWarnings.map((entry) => entry.path),
                warnings: report.warnings.map((entry) => entry.path)
            }
            expect(lists, label).toEqual(step.report)
        } else if (step.do === 'unpublish' && step.refused === true) {
            expect(
                await rejectionOf(
                    unpublish(device, step.paths, runAt(step.time, step.face), step.accept ?? [])
                ),
                label
            ).toContain(step.says ?? '')
        } else if (step.do === 'unpublish') {
            const report = await unpublish(
                device,
                step.paths,
                runAt(step.time, step.face),
                step.accept ?? []
            )
            const lists: ReportLists = {
                ...report,
                failed: report.failed.map((entry) => entry.path),
                originalsNotVerified: report.originalsNotVerified.map((entry) => entry.path),
                warnings: report.warnings.map((entry) => entry.path)
            }
            expect(lists, label).toEqual({
                attachmentsRemoved: [],
                originalsNotVerified: [],
                ...step.report
            })
        } else if (step.do === 'publish') {
            const planned = await plan(device, step.selection)
            // A publication from the face of the step: the plugin by default.
            const report = await publish(device, planned.id, {
                time: step.time,
                device: 'garden-shed',
                face: step.face ?? 'plugin'
            })
            const lists: ReportLists = {
                ...report,
                failed: report.failed.map((entry) => entry.path),
                originalsNotVerified: report.originalsNotVerified.map((entry) => entry.path),
                warnings: report.warnings.map((entry) => entry.path)
            }
            expect(lists, label).toEqual({
                attachmentsRemoved: [],
                originalsNotVerified: [],
                ...step.report
            })
            if (step.warningTexts !== undefined) {
                expect(report.warnings, label).toEqual(step.warningTexts)
            }
        } else {
            for (const [path, text] of Object.entries(step.vault)) {
                expect(await textOf(join(vault, path)), `${label}: ${path}`).toBe(text)
            }
            for (const [path, text] of Object.entries(step.store)) {
                expect(await textOf(join(copy, path)), `${label}: ${path}`).toBe(text)
            }
            if (step.attachmentStorage !== undefined) {
                expect(await storageOf(stores.attachmentStorage), label).toEqual(
                    step.attachmentStorage
                )
            }
        }
    }
}

// The rest goes through the fixture vault. The Rust tests state the same
// expected texts (`cli/tests/queue.rs`). The hashes were computed with
// `sha256sum`, not with this code.

export const NOTE = '10 Garden/Frost dates explained.md'
export const SECOND = '10 Garden/Compost basics.md'
export const TIME = '2031-04-01T08:00:00Z'
export const LATER = '2031-04-02T09:00:00Z'
export const RUN: Run = { time: TIME, device: 'garden-shed', face: 'plugin' }
export const NOTE_ID = '203d446940c02032'
export const SECOND_ID = 'd0fd5a0726f54141'

// The note with one more line, and the hash of that text.
export const EDIT = '\nA second paragraph.\n'
// The hash of the second note.
export const SECOND_HASH = 'sha256:bcd6b6e0fe725e19061691651bd572fa6c592774832ed25732644e51e8114c36'
export const EDITED_HASH = 'sha256:ae719597cce4e0bc1f415607af4723afb0a28eb9fa09c45179bc0aca4a53605c'

export interface Setup {
    vault: string
    copy: string
    device: Device
}

export async function setUp(stores: TestStores): Promise<Setup> {
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    return {
        vault,
        copy,
        device: testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
    }
}

/**
 * Makes the templates of `setUp()` (`makeFromTemplate()`) in a `beforeAll`,
 * before the first test of a file on real git: else that test makes them,
 * and goes over the time limit of a test on a busy machine.
 */
export async function makeTemplates(): Promise<void> {
    await using stores = await makeTestStores()
    await setUp(stores)
}

/**
 * `setUp()`, then the publication of NOTE (`publishNotes()`). On git, the
 * plan and the publication run one time per test file (`changedSetUp()`): in
 * a test, they were about 50 git processes of the 66 of a test of
 * `queue-git-manifest.spec.ts` (1.5 s alone on Windows, more than 5 s on the
 * loaded machine of a whole run).
 */
export async function setUpPublished(stores: TestStores): Promise<Setup> {
    const { vault, copy } = await changedSetUp(
        stores,
        'published-note',
        async (vault, copy, attachmentStorage) => {
            const device = testDevice({ vault, contentStore: copy, attachmentStorage })
            await publishNotes({ vault, copy, device }, { include: [NOTE] })
        }
    )
    return {
        vault,
        copy,
        device: testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
    }
}

export async function publishNotes(setup: Setup, selection: Selection, run: Run = RUN) {
    const planned = await plan(setup.device, selection)
    return await publish(setup.device, planned.id, run)
}

export async function append(path: string, text: string): Promise<void> {
    await writeFile(path, (await Bun.file(path).text()) + text)
}

/** Every file of a folder with a hash of its bytes: a picture to compare before and after. */
export async function picture(folder: string): Promise<Record<string, string>> {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    const files: Record<string, string> = {}
    for (const entry of entries) {
        const path = join(entry.parentPath, entry.name)
        if (entry.isFile()) {
            const hash = new Bun.CryptoHasher('sha256').update(await Bun.file(path).bytes())
            files[path.slice(folder.length + 1)] = hash.digest('hex')
        }
    }
    return files
}

export function hashOf(text: string): string {
    return `sha256:${new Bun.CryptoHasher('sha256').update(text).digest('hex')}`
}

/** A second clone of the content store: the copy of another device. */
export async function makeContentStoreCopyOf(stores: TestStores, name: string): Promise<string> {
    const copy = join(stores.root, name)
    await makeFromTemplate(stores, copy, 'empty-deny-list', copyOfEmptyDenyList)
    return copy
}

/** Clones the content store into the copy, after it pushed an empty deny list when the store has no commit. */
async function copyOfEmptyDenyList(
    stores: Pick<TestStores, 'root' | 'contentStore'>,
    copy: string
): Promise<void> {
    // The content store needs its configuration (R67): an empty deny list,
    // pushed one time from a clone of its own when the store has no commit.
    if ((await git(stores.root, 'ls-remote', stores.contentStore, 'refs/heads/main')) === '') {
        const seed = `${copy}-seed`
        await git(stores.root, 'clone', '--quiet', stores.contentStore, seed)
        await git(seed, 'config', 'user.name', 'Other')
        await git(seed, 'config', 'user.email', 'other@example.invalid')
        await git(seed, 'config', 'commit.gpgsign', 'false')
        await git(seed, 'checkout', '--quiet', '-B', 'main')
        await writeFile(join(seed, 'configuration.json'), '{"denyList": []}\n')
        await git(seed, 'add', 'configuration.json')
        await git(seed, 'commit', '--quiet', '--message', 'An empty deny list')
        await sealHead(seed)
        await git(seed, 'push', '--quiet', 'origin', 'HEAD:main')
    }
    await git(stores.root, 'clone', '--quiet', stores.contentStore, copy)
    await git(copy, 'config', 'user.name', 'Other')
    await git(copy, 'config', 'user.email', 'other@example.invalid')
    await git(copy, 'config', 'commit.gpgsign', 'false')
}

/** The manifest entry of a note in the copy of the content store, as data. */
export async function entryOf(copy: string, path: string): Promise<Record<string, unknown>> {
    for (const file of await readdir(join(copy, 'manifest'))) {
        const entry = (await Bun.file(join(copy, 'manifest', file)).json()) as Record<
            string,
            unknown
        >
        if (entry['path'] === path) {
            return entry
        }
    }
    throw new Error(`the manifest has no entry for "${path}"`)
}
