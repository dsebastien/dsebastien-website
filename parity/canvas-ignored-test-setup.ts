import { expect } from 'bun:test'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    testSealKey
} from '@dsebastien-website/testing'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import type { EditAction } from '../apps/plugin/src/publishing/edits.ts'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import {
    parseTreeListing,
    sealedFiles,
    sealOf,
    withSeal
} from '../apps/plugin/src/publishing/seal.ts'
import {
    changeStoreSetting,
    edit,
    guards,
    plan,
    publish,
    reviewStoreSetting
} from '../apps/plugin/src/publishing/tool.ts'
import { buildRustProgram, runRustProgram } from './harness.ts'

// The shared set-up of the parity tests of the list of ignored paths (issue 162):
// the two implementations as tools, and the sequences of steps that run on both
// sides. The tests are in `canvas-ignored.spec.ts` (the edits, a rename, issue 163),
// `canvas-ignored-list.spec.ts` (a list that the tool cannot read) and
// `canvas-ignored-hold.spec.ts` (issue 164): one file per topic, so that the
// workers of the runner share them.

const DEVICE = 'garden-shed'
export const SHED = 'Atk/Shed plan.canvas'
export const OPEN = 'Atk/Open board.canvas'
export const CAFE = 'Cafe board/Café.canvas'
export const COMPOST = '10 Garden/Compost basics.md'
export const SECRET = 'Shed secret words'
export const DENIED = ['80 Templates', '90 Locked Shed']
const JOURNAL = '.obsidian/plugins/dsebastien-vault-publish/renames/00000000000000ab.jsonl'

let program: string | undefined

/** Builds the Rust program: in a `beforeAll` of each spec file, as cargo can take minutes. */
export async function buildProgram(): Promise<void> {
    program = await buildRustProgram()
}

/** The Rust program that `buildProgram()` built. */
function rustProgram(): string {
    if (program === undefined) {
        throw new Error('buildProgram() must run in a beforeAll of the spec file')
    }
    return program
}

export const base = '"x":0,"y":0,"width":10,"height":10'
const SHED_TEXT = `{"nodes":[{"id":"t","type":"text","text":"${SECRET}",${base}}],"edges":[]}`
// A card of the canvas of the list, and a card of a published note.
const OPEN_TEXT = `{"nodes":[{"id":"s","type":"file","file":"${SHED}",${base}},{"id":"c","type":"file","file":"${COMPOST}",${base}}],"edges":[]}`

/** One step of a sequence, and the part of its refusal that both sides write. */
export type Step =
    | {
          readonly do: 'configuration'
          readonly value: unknown
      }
    | {
          readonly do: 'publish'
          readonly include: readonly string[]
          readonly accept?: readonly string[]
          readonly time: string
          readonly refused?: string
      }
    | {
          readonly do: 'edit'
          readonly action: EditAction
          readonly path: string
          readonly time: string
          readonly refused?: string
      }
    | {
          readonly do: 'rename'
          readonly from: string
          readonly to: string
          readonly time: string
          /** `note` for one canvas (issue 163); a folder by default. */
          readonly kind?: 'note'
      }
    | { readonly do: 'guards' }
    | {
          /** The author changes a setting in the publication center: the face plugin, on both sides (issue 164). */
          readonly do: 'setting'
          readonly action: 'ignore' | 'unignore'
          readonly path: string
          readonly time: string
      }
    | { readonly do: 'write'; readonly path: string; readonly text: string }

interface Tool {
    publish(step: Extract<Step, { do: 'publish' }>): Promise<string>
    edit(step: Extract<Step, { do: 'edit' }>): Promise<string>
    guards(): Promise<string>
}

const storageOf = (copy: string): string => join(dirname(copy), 'attachment-storage')

/** `refused:` and the stated part of the reason, or the whole message (which then differs between the two sides). */
function refusal(message: string, reason: string | undefined): string {
    return `refused: ${reason !== undefined && message.includes(reason) ? reason : message}`
}

function typescriptTool(vault: string, copy: string): Tool {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storageOf(copy)
    })
    const runAt = (time: string) => ({ time, device: DEVICE, face: 'command-line' }) as const
    return {
        async publish(step) {
            try {
                const planned = await plan(device, {
                    include: step.include,
                    accept: step.accept ?? []
                })
                await publish(device, planned.id, runAt(step.time))
                return toCanonicalJson(planned.plan)
            } catch (error) {
                return refusal(error instanceof Error ? error.message : '', step.refused)
            }
        },
        async edit(step) {
            try {
                const event = await edit(device, step, runAt(step.time))
                return toCanonicalJson({ edit: event })
            } catch (error) {
                return refusal(error instanceof Error ? error.message : '', step.refused)
            }
        },
        guards: async () => toCanonicalJson(await guards(device))
    }
}

function rustTool(vault: string, copy: string): Tool {
    const places = ['--vault', vault, '--content-store', copy]
    const call = async (args: readonly string[]) => {
        const result = await runRustProgram(rustProgram(), [
            args[0] ?? '',
            ...places,
            ...args.slice(1)
        ])
        return {
            code: result.exitCode,
            out: new TextDecoder().decode(result.stdout),
            errors: result.stderr
        }
    }
    return {
        async publish(step) {
            const planned = await call([
                'plan',
                ...step.include.map((path) => `--include=${path}`),
                ...(step.accept ?? []).map((path) => `--accept=${path}`)
            ])
            if (planned.code !== 0) {
                return refusal(planned.errors, step.refused)
            }
            const record = JSON.parse(planned.out) as { id: string; plan: never }
            const published = await call([
                'publish',
                '--attachment-storage',
                storageOf(copy),
                '--no-deploy',
                '--plan',
                record.id,
                '--time',
                step.time,
                '--device',
                DEVICE
            ])
            return published.code === 0
                ? toCanonicalJson(record.plan)
                : refusal(published.errors, step.refused)
        },
        async edit(step) {
            const result = await call([
                step.action,
                '--path',
                step.path,
                '--time',
                step.time,
                '--device',
                DEVICE
            ])
            return result.code === 0 ? result.out : refusal(result.errors, step.refused)
        },
        guards: async () => (await call(['guards'])).out
    }
}

/** Runs git in a folder and gives its output. The input goes to its standard input. */
async function git(cwd: string, args: readonly string[], input = ''): Promise<string> {
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdin: new TextEncoder().encode(input),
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
    return output
}

/**
 * The author, or another device, writes the configuration by hand: a sealed
 * commit, pushed. The commit is the one of `git commit` and `sealHead()`, made
 * from the index with its seal at once: a list of wrong configurations makes
 * dozens of them, and each git process counts on Windows.
 */
async function writeConfiguration(copy: string, value: unknown): Promise<void> {
    await writeFile(join(copy, 'configuration.json'), JSON.stringify(value))
    await git(copy, ['add', '--', 'configuration.json'])
    const tree = (await git(copy, ['write-tree'])).trim()
    const head = (await git(copy, ['rev-parse', 'HEAD'])).trim()
    const listing = await git(copy, ['ls-tree', '-r', '-z', '--full-tree', tree])
    const key = Uint8Array.from(Buffer.from(testSealKey(), 'hex'))
    const seal = sealOf(key, [head], sealedFiles(parseTreeListing(listing)))
    const message = withSeal('The configuration, by hand', seal)
    const commit = (await git(copy, ['commit-tree', tree, '-p', head, '-F', '-'], message)).trim()
    await git(copy, ['update-ref', 'HEAD', commit, head])
    await git(copy, ['push', '--quiet', 'origin', 'HEAD:main'])
}

async function storeOf(copy: string): Promise<Record<string, string>> {
    const found: Record<string, string> = {}
    for (const entry of await readdir(copy, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name)
        const name = path.slice(copy.length + 1).replaceAll('\\', '/')
        if (entry.isFile() && !name.startsWith('.git/')) {
            found[name] = await readFile(path, 'utf8')
        }
    }
    return found
}

export interface Outcome {
    readonly outcomes: string[]
    readonly store: Record<string, string>
}

async function run(toolOf: (vault: string, copy: string) => Tool, steps: readonly Step[]) {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await mkdir(join(vault, 'Atk/.hidden'), { recursive: true })
    await mkdir(join(vault, 'Atk/folder.canvas'), { recursive: true })
    await mkdir(join(vault, 'Cafe board'), { recursive: true })
    await writeFile(join(vault, SHED), SHED_TEXT)
    await writeFile(join(vault, OPEN), OPEN_TEXT)
    await writeFile(join(vault, CAFE), SHED_TEXT)
    await writeFile(join(vault, 'Atk/.hidden/Ghost.canvas'), SHED_TEXT)
    await writeFile(join(vault, 'Atk/folder.canvas/Inner.canvas'), SHED_TEXT)
    const tool = toolOf(vault, copy)
    const outcomes: string[] = []
    for (const step of steps) {
        if (step.do === 'configuration') {
            await writeConfiguration(copy, step.value)
        } else if (step.do === 'publish') {
            outcomes.push(await tool.publish(step))
        } else if (step.do === 'edit') {
            outcomes.push(await tool.edit(step))
        } else if (step.do === 'guards') {
            outcomes.push(await tool.guards())
        } else if (step.do === 'write') {
            await writeFile(join(vault, step.path), step.text)
        } else if (step.do === 'setting') {
            // Only the view confirms an edit of the guards: TypeScript on both sides.
            const device = nodeDevice({
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
                vault,
                contentStore: copy,
                attachmentStorage: storageOf(copy)
            })
            const review = await reviewStoreSetting(device, step)
            const events = await changeStoreSetting(device, review, {
                time: step.time,
                device: DEVICE,
                face: 'plugin'
            })
            outcomes.push(events.map((event) => event.state).join(','))
        } else {
            // A rename in Obsidian: the file moves, and the journal of the device says so.
            await mkdir(dirname(join(vault, step.to)), { recursive: true })
            await rename(join(vault, step.from), join(vault, step.to))
            await mkdir(dirname(join(vault, JOURNAL)), { recursive: true })
            const before = await readFile(join(vault, JOURNAL), 'utf8').catch(() => '')
            const kind = step.kind ?? 'folder'
            await writeFile(
                join(vault, JOURNAL),
                `${before}${JSON.stringify({ from: step.from, kind, time: step.time, to: step.to })}\n`
            )
        }
    }
    return { outcomes, store: await storeOf(copy) } satisfies Outcome
}

export async function bothSides(steps: readonly Step[]): Promise<Outcome> {
    const fromTypeScript = await run(typescriptTool, steps)
    const fromRust = await run(rustTool, steps)
    expect(fromRust.outcomes).toEqual(fromTypeScript.outcomes)
    expect(Object.keys(fromRust.store).sort()).toEqual(Object.keys(fromTypeScript.store).sort())
    for (const [name, text] of Object.entries(fromTypeScript.store)) {
        expect(fromRust.store[name], name).toBe(text)
    }
    return fromTypeScript
}

export const listOf = (ignoredPaths: unknown): Step => ({
    do: 'configuration',
    value: { denyList: DENIED, ignoredPaths }
})
export const LIVE: Step = {
    do: 'publish',
    include: [SHED, OPEN, COMPOST],
    time: '2031-09-01T08:00:00Z'
}
/** A publication of the author, who names the canvas, or the refusal of every run. */
export const nextRun = (time: string, refused?: string): Step => ({
    do: 'publish',
    include: [],
    accept: [SHED],
    time,
    ...(refused === undefined ? {} : { refused })
})
export const UNNAMED = 'which is not a canvas of the vault, with exactly that name'
export const NOT_A_PATH = 'is not a vault path'
export const NOT_A_CANVAS = 'is not a canvas: its name does not end in .canvas'
export const NOT_A_LIST = 'the ignored paths must be a list of canvases'
