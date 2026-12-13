import { expect } from 'bun:test'
import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FIXTURE_NOTE_TYPES, gitEnvironment } from '@dsebastien-website/testing'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import type { CanonicalValue } from '../apps/plugin/src/publishing/canonical.ts'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import type { Selection } from '../apps/plugin/src/publishing/plan.ts'
import { plan, publish, status, takedown, unpublish } from '../apps/plugin/src/publishing/tool.ts'
import { buildRustProgram, runRustProgram } from './harness.ts'

// The shared set-up of the parity tests of a publication: the two
// implementations as tools with the same faces, and what each one left behind.
// The tests are in `publication.spec.ts` (a first publication, the queue, an
// unpublish and a takedown, renames, the guards, a run that stops halfway),
// `publication-withdrawn.spec.ts` and `publication-withdrawn-sequences.spec.ts`
// (the withdrawn keys) and `publication-canvas.spec.ts` (a canvas): one file
// per topic, so that the workers of the runner share them.

export const TIME = '2031-04-01T08:00:00Z'
export const DEVICE = 'garden-shed'
export const LATER = '2031-04-02T09:00:00Z'

/** What one implementation left behind: each file as text, by its path. */
export interface Result {
    /** The stored plans, without their ids: the records, sorted. */
    plans: string[]
    /** The files of the content store, the git folder left out. */
    store: Record<string, string>
    /** The files of the vault. Attachments are compared as their bytes in hexadecimal. */
    vault: Record<string, string>
    /** The files of the attachment storage, by their names, as their bytes in hexadecimal. */
    storage: Record<string, string>
}

/** The files of a folder, as text by their paths, the git folder left out. */
export async function filesOf(folder: string): Promise<Record<string, string>> {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    const files: Record<string, string> = {}
    for (const entry of entries) {
        const path = join(entry.parentPath, entry.name)
        const name = path.slice(folder.length + 1).replaceAll('\\', '/')
        // A symbolic link is not a file here: `isFile` is false for it.
        if (entry.isFile() && !name.startsWith('.git/')) {
            const bytes = await Bun.file(path).bytes()
            // With the byte order mark kept: it is a part of what the implementations write.
            files[name] = name.endsWith('.png')
                ? bytes.toHex()
                : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
        }
    }
    return Object.fromEntries(Object.entries(files).sort(([one], [two]) => (one < two ? -1 : 1)))
}

/** The files of the attachment storage of a copy, by their names, as their bytes in hexadecimal. */
async function storageFilesOf(copy: string): Promise<Record<string, string>> {
    const files: Record<string, string> = {}
    for (const entry of await readdir(storageOf(copy), { withFileTypes: true })) {
        files[entry.name] = entry.isFile()
            ? (await Bun.file(join(storageOf(copy), entry.name)).bytes()).toHex()
            : 'not a file'
    }
    return Object.fromEntries(Object.entries(files).sort(([one], [two]) => (one < two ? -1 : 1)))
}

export async function resultOf(vault: string, copy: string): Promise<Result> {
    const plans = await filesOf(join(copy, '.git', 'vault-publish', 'plans'))
    return {
        plans: Object.values(plans).sort(),
        store: await filesOf(copy),
        vault: await filesOf(vault),
        storage: await storageFilesOf(copy)
    }
}

/**
 * The attachment storage of the test of a copy: `makeTestStores` makes it
 * next to the copy, in the folder of the test.
 */
export function storageOf(copy: string): string {
    return join(dirname(copy), 'attachment-storage')
}

export type Implementation = (
    vault: string,
    copy: string,
    include: readonly string[],
    time?: string
) => Promise<void>

export const typescript: Implementation = async (vault, copy, include, time = TIME) => {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storageOf(copy)
    })
    const planned = await plan(device, { include })
    await publish(device, planned.id, { time, device: DEVICE, face: 'command-line' })
}
let program: string | undefined

/** Builds the Rust program: in a `beforeAll` of each spec file, as cargo can take minutes. */
export async function buildProgram(): Promise<void> {
    program = await buildRustProgram()
}

/** The Rust program that `buildProgram()` built. */
export function rustProgram(): string {
    if (program === undefined) {
        throw new Error('buildProgram() must run in a beforeAll of the spec file')
    }
    return program
}

export const rust: Implementation = async (vault, copy, include, time = TIME) => {
    const places = ['--vault', vault, '--content-store', copy]
    const planned = await runRustProgram(rustProgram(), [
        'plan',
        ...places,
        ...include.flatMap((path) => ['--include', path])
    ])
    expect(withoutListWarnings(planned.stderr)).toBe('')
    const output: unknown = JSON.parse(new TextDecoder().decode(planned.stdout))
    const id = typeof output === 'object' && output !== null && 'id' in output ? output.id : ''
    const published = await runRustProgram(rustProgram(), [
        'publish',
        ...places,
        '--attachment-storage',
        storageOf(copy),
        '--no-deploy',
        '--plan',
        String(id),
        '--time',
        time
    ])
    expect(published.stderr).toBe('')
}

/** Runs one implementation on stores of its own and gives what it left behind. */
/** One implementation on one vault and one copy of the content store. Every result is text in the canonical form. */
export interface Tool {
    status(): Promise<string>
    /** Makes the plan of a selection, applies it, and gives the plan and the lists of paths of the report. */
    publish(
        selection: Selection,
        time: string
    ): Promise<{ plan: string; lists: string; report: string }>
    /** Unpublishes the notes in one step, and gives the lists of paths of the report. */
    unpublish(paths: readonly string[], time: string): Promise<string>
    /** Takes the notes down, and gives the lists of paths of the report. */
    takedown(paths: readonly string[], time: string): Promise<string>
}

/** The lists of paths of a report: the texts for a person are outside the parity rule. */
function reportLists(report: Record<string, unknown>): string {
    const pathsOf = (list: unknown): string[] =>
        Array.isArray(list)
            ? list.map((item: unknown) => {
                  if (typeof item === 'string') {
                      return item
                  }
                  // A move: its two paths (R66).
                  const { path, from, to } = item as { path?: string; from?: string; to?: string }
                  return path ?? `${from ?? ''} -> ${to ?? ''}`
              })
            : []
    return toCanonicalJson(
        Object.fromEntries(Object.keys(report).map((key) => [key, pathsOf(report[key])]))
    )
}

export function typescriptTool(vault: string, copy: string): Tool {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storageOf(copy)
    })
    return {
        status: async () => toCanonicalJson(await status(device)),
        async publish(selection, time) {
            const planned = await plan(device, selection)
            const report = await publish(device, planned.id, {
                time,
                device: DEVICE,
                face: 'command-line'
            })
            return {
                plan: toCanonicalJson(planned.plan),
                // The frozen lists of the plan (R71) and its notes held for the
                // size limit of an attachment (issue 72), compared too.
                lists: toCanonicalJson({
                    // The attachments that leave the site (issue 135).
                    attachmentsRemoved: planned.attachmentsRemoved,
                    // A change of configuration.json by hand (issue 108).
                    configurationChanged: planned.configurationChanged,
                    listsNotRefreshed: planned.listsNotRefreshed,
                    liveQueries: planned.liveQueries,
                    tooLarge: planned.tooLarge,
                    // The canvases of the plan (issue 161): the reasons are
                    // texts for a person, so only the held paths.
                    withheldCards: planned.withheldCards,
                    heldCanvases: planned.heldCanvases.map((held) => held.path)
                }),
                report: reportLists(report)
            }
        },
        async unpublish(paths, time) {
            const run = { time, device: DEVICE, face: 'command-line' } as const
            return reportLists(await unpublish(device, paths, run))
        },
        async takedown(paths, time) {
            const run = { time, device: DEVICE, face: 'command-line' } as const
            return reportLists(await takedown(device, paths, run))
        }
    }
}

/**
 * The error output of the Rust program without the warnings of a plan about
 * its frozen lists (R71) and a change of the configuration by hand (issue
 * 108): the TypeScript face has no such output, and the values themselves
 * are compared.
 */
function withoutListWarnings(stderr: string): string {
    return stderr
        .split('\n')
        .filter(
            (line) =>
                !/^warning: \d+ notes of the plan have (Dataview lists|a live Dataview or Bases block)/u.test(
                    line
                ) &&
                // The warning of configurationChanged (issue 108): the value
                // itself is compared.
                !line.startsWith(
                    'warning: configuration.json changed since the last publication'
                ) &&
                // A takedown with --no-deploy waits for its deploy (issue 32):
                // status says so, outside its report.
                !line.startsWith('warning: a takedown waits for a deploy that succeeds') &&
                // The canvases of a plan (issue 161): the values themselves
                // are compared.
                !/^warning: ".*" (is held|has \d+ withheld cards?)/u.test(line)
        )
        .join('\n')
}

export function rustTool(vault: string, copy: string): Tool {
    const places = ['--vault', vault, '--content-store', copy]
    const run = async (command: string, args: readonly string[]): Promise<string> => {
        const result = await runRustProgram(rustProgram(), [command, ...places, ...args])
        expect(withoutListWarnings(result.stderr), command).toBe('')
        return new TextDecoder().decode(result.stdout)
    }
    return {
        status: () => run('status', []),
        async publish(selection, time) {
            const planned = JSON.parse(
                await run('plan', [
                    ...selection.include.map((path) => `--include=${path}`),
                    ...(selection.hold ?? []).map((path) => `--hold=${path}`),
                    ...(selection.remove ?? []).map((path) => `--remove=${path}`),
                    ...(selection.pair ?? []).flatMap((pairing) => [
                        '--pair',
                        pairing.from,
                        pairing.to
                    ]),
                    ...(selection.accept ?? []).map((path) => `--accept=${path}`)
                ])
            ) as {
                id: string
                plan: Record<string, CanonicalValue>
                attachmentsRemoved: CanonicalValue
                configurationChanged: boolean
                listsNotRefreshed: string[]
                liveQueries: string[]
                tooLarge: CanonicalValue
                withheldCards: CanonicalValue
                heldCanvases: { path: string }[]
            }
            const report = JSON.parse(
                await run('publish', [
                    '--attachment-storage',
                    storageOf(copy),
                    '--no-deploy',
                    '--plan',
                    planned.id,
                    '--time',
                    time,
                    '--device',
                    DEVICE
                ])
            ) as Record<string, unknown>
            return {
                plan: toCanonicalJson(planned.plan),
                // The frozen lists of the plan (R71) and its notes held for the
                // size limit of an attachment (issue 72), compared too.
                lists: toCanonicalJson({
                    // The attachments that leave the site (issue 135).
                    attachmentsRemoved: planned.attachmentsRemoved,
                    // A change of configuration.json by hand (issue 108).
                    configurationChanged: planned.configurationChanged,
                    listsNotRefreshed: planned.listsNotRefreshed,
                    liveQueries: planned.liveQueries,
                    tooLarge: planned.tooLarge,
                    // The canvases of the plan (issue 161): the reasons are
                    // texts for a person, so only the held paths.
                    withheldCards: planned.withheldCards,
                    heldCanvases: planned.heldCanvases.map((held) => held.path)
                }),
                report: reportLists(report)
            }
        },
        async unpublish(paths, time) {
            const output = await run('unpublish', [
                '--attachment-storage',
                storageOf(copy),
                '--no-deploy',
                ...paths.map((path) => `--path=${path}`),
                '--time',
                time,
                '--device',
                DEVICE
            ])
            return reportLists(JSON.parse(output) as Record<string, unknown>)
        },
        async takedown(paths, time) {
            const result = await runRustProgram(rustProgram(), [
                'takedown',
                '--vault',
                vault,
                '--content-store',
                copy,
                '--attachment-storage',
                storageOf(copy),
                '--no-deploy',
                ...paths.map((path) => `--path=${path}`),
                '--time',
                time,
                '--device',
                DEVICE
            ])
            expect(result.stderr, 'takedown').toBe('')
            return reportLists(
                JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, unknown>
            )
        }
    }
}

export async function git(cwd: string, ...args: string[]): Promise<void> {
    const child = Bun.spawn(['git', ...args], { cwd, env: gitEnvironment(), stderr: 'pipe' })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
}

export const IMAGE = 'Attachments/garden-plan.png'
export const IMAGE_KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
export const PLAN = '10 Garden/Garden plan.md'

// Issue 160: an entry that an older version wrote lists a canvas, which is no
// attachment now (`publication-withdrawn*.spec.ts`).
export const EMBED = '50 Field guide/Embeds/Embed of a canvas.md'
export const CANVAS = '50 Field guide/Bed layout.canvas'
export const CANVAS_KEY = 'fd4bd178fbad7f98a3c17cf6c3b96409a06b46f284a6f8c11aa48faebdc7dad6'
