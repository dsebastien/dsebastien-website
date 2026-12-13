import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    sealHead
} from '@dsebastien-website/testing'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import type { EditAction } from '../apps/plugin/src/publishing/edits.ts'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import { edit, guards, plan, publish } from '../apps/plugin/src/publishing/tool.ts'
import { bothSidesAtOnce, buildRustProgram, runRustProgram } from './harness.ts'

// The attack review of issue 162: the list of ignored paths, the guard of one
// canvas (R129), through both implementations. Each sequence runs the same
// steps on both sides; the outcomes and the content stores must be the same,
// and nothing of a canvas on the list may stay in the content store.

setDefaultTimeout(600_000)

const DEVICE = 'garden-shed'
const SHED = 'Atk/Shed plan.canvas'
const OPEN = 'Atk/Open board.canvas'
const CAFE = 'Cafe board/Café.canvas'
const COMPOST = '10 Garden/Compost basics.md'
const SECRET = 'Shed secret words'
const DENIED = ['80 Templates', '90 Locked Shed']
const JOURNAL = '.obsidian/plugins/dsebastien-vault-publish/renames/00000000000000ab.jsonl'

let program: string

beforeAll(async () => {
    program = await buildRustProgram()
}, 600_000)

const base = '"x":0,"y":0,"width":10,"height":10'
const SHED_TEXT = `{"nodes":[{"id":"t","type":"text","text":"${SECRET}",${base}}],"edges":[]}`
// A card of the canvas of the list, and a card of a published note.
const OPEN_TEXT = `{"nodes":[{"id":"s","type":"file","file":"${SHED}",${base}},{"id":"c","type":"file","file":"${COMPOST}",${base}}],"edges":[]}`

/** One step of a sequence, and the part of its refusal that both sides write. */
type Step =
    | {
          readonly do: 'configuration'
          readonly value: unknown
          readonly raw?: string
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
          readonly kind?: 'folder' | 'none'
      }
    | { readonly do: 'guards' }

interface Tool {
    publish(step: Extract<Step, { do: 'publish' }>): Promise<string>
    edit(step: Extract<Step, { do: 'edit' }>): Promise<string>
    guards(): Promise<string>
}

const storageOf = (copy: string): string => join(dirname(copy), 'attachment-storage')

/** `refused:` and the stated part of the reason, or the whole message (which then differs between the two sides). */
function refusal(rawMessage: string, reason: string | undefined): string {
    const message = rawMessage.trim().replace(/^error: /u, '')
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
        const result = await runRustProgram(program, [args[0] ?? '', ...places, ...args.slice(1)])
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

async function git(cwd: string, ...args: string[]): Promise<void> {
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'ignore',
        stderr: 'pipe'
    })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
}

/** The author, or another device, writes the configuration by hand: a sealed commit, pushed. */
async function writeConfiguration(copy: string, value: unknown, raw?: string): Promise<void> {
    await writeFile(join(copy, 'configuration.json'), raw ?? JSON.stringify(value))
    await git(copy, 'add', '--', 'configuration.json')
    await git(copy, 'commit', '--quiet', '--message', 'The configuration, by hand')
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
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

interface Outcome {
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
            await writeConfiguration(copy, step.value, step.raw)
        } else if (step.do === 'publish') {
            outcomes.push(await tool.publish(step))
        } else if (step.do === 'edit') {
            outcomes.push(await tool.edit(step))
        } else if (step.do === 'guards') {
            outcomes.push(await tool.guards())
        } else {
            // A rename in Obsidian: the file moves, and the journal of the device says so.
            await mkdir(dirname(join(vault, step.to)), { recursive: true })
            await rename(join(vault, step.from), join(vault, step.to))
            if (step.kind === 'none') {
                continue
            }
            await mkdir(dirname(join(vault, JOURNAL)), { recursive: true })
            await writeFile(
                join(vault, JOURNAL),
                `${JSON.stringify({ from: step.from, kind: step.kind ?? 'folder', time: step.time, to: step.to })}\n`
            )
        }
    }
    return { outcomes, store: await storeOf(copy) } satisfies Outcome
}

async function bothSides(steps: readonly Step[]): Promise<Outcome> {
    const [fromTypeScript, fromRust] = await bothSidesAtOnce(
        () => run(typescriptTool, steps),
        () => run(rustTool, steps)
    )
    expect(fromRust.outcomes).toEqual(fromTypeScript.outcomes)
    expect(Object.keys(fromRust.store).sort()).toEqual(Object.keys(fromTypeScript.store).sort())
    for (const [name, text] of Object.entries(fromTypeScript.store)) {
        expect(fromRust.store[name], name).toBe(text)
    }
    return fromTypeScript
}

const listOf = (ignoredPaths: unknown): Step => ({
    do: 'configuration',
    value: { denyList: DENIED, ignoredPaths }
})
const LIVE: Step = {
    do: 'publish',
    include: [SHED, OPEN, COMPOST],
    time: '2031-10-01T08:00:00Z'
}
const raw = (text: string): Step => ({ do: 'configuration', value: undefined, raw: text })
const NEW_SHED = 'Atk/Moved plan.canvas'

describe.concurrent('the attacks on the list of ignored paths (issue 162, second look)', () => {
    test('a run without the confirmation of a forced removal stops on both sides, then the removal', async () => {
        const outcome = await bothSides([
            LIVE,
            listOf([SHED]),
            { do: 'publish', include: [], time: '2031-10-02T08:00:00Z', refused: SHED },
            { do: 'publish', include: [], accept: [SHED], time: '2031-10-02T09:00:00Z' },
            // Taken off the list: not published again by itself.
            listOf([]),
            { do: 'publish', include: [], time: '2031-10-03T08:00:00Z' }
        ])
        expect(outcome.outcomes[1]?.startsWith('refused')).toBe(true)
        expect(outcome.store[`canvases/${SHED}`]).toBeUndefined()
        for (const [name, text] of Object.entries(outcome.store)) {
            if (name !== 'configuration.json') {
                expect(text, name).not.toContain(SECRET)
            }
        }
    })

    test('a canvas on the list is refused by the selection, with the same words', async () => {
        const outcome = await bothSides([
            listOf([SHED]),
            {
                do: 'publish',
                include: [SHED],
                time: '2031-10-04T08:00:00Z',
                refused: 'is on the ignored paths of the configuration'
            }
        ])
        expect(outcome.outcomes[0]).toBe('refused: is on the ignored paths of the configuration')
        expect(outcome.store[`canvases/${SHED}`]).toBeUndefined()
    })

    test('the near name of the key reads as no list on neither side: the canvas is open', async () => {
        const names = ['IgnoredPaths', 'ignoredpaths', 'ignoredPath', 'ignored_paths']
        const steps: Step[] = []
        for (const [index, name] of names.entries()) {
            steps.push({
                do: 'configuration',
                value: { denyList: DENIED, [name]: [SHED] }
            })
            steps.push({
                do: 'publish',
                include: [SHED],
                time: `2031-10-05T08:0${String(index)}:00Z`,
                refused: 'x'
            })
        }
        const outcome = await bothSides(steps)
        // The author believes that the canvas is guarded: every run must stop.
        expect(outcome.outcomes.map((one) => one.startsWith('refused'))).toEqual(
            names.map(() => true)
        )
    })

    test('a text of the file that the two readers must refuse in the same words', async () => {
        const list = `"ignoredPaths":["${SHED}"]`
        const texts = [
            `{"denyList":[],${list},"ignoredPaths":[]}`,
            `\uFEFF{"denyList":[],${list}}`,
            `{"denyList":[],"ignoredPaths":["Atk/\ud800.canvas"]}`,
            `{"denyList":[],"ignoredPaths":["Atk/\u0000.canvas"]}`,
            `{"denyList":[],"ignoredPaths":[${JSON.stringify(SHED)}, ${JSON.stringify(SHED)}]}`,
            `[]`
        ]
        const steps: Step[] = [LIVE]
        for (const [index, text] of texts.entries()) {
            steps.push(raw(text))
            steps.push({
                do: 'publish',
                include: [],
                accept: [SHED],
                time: `2031-10-06T08:0${String(index)}:00Z`,
                refused: 'x'
            })
        }
        const outcome = await bothSides(steps)
        expect(outcome.outcomes.slice(1).every((one) => one.startsWith('refused'))).toBe(true)
        expect(outcome.store[`canvases/${SHED}`]).toContain(SECRET)
    })

    test('a rename of one canvas has no journal line: every run stops, on both sides', async () => {
        const unnamed = 'which is not a canvas of the vault, with exactly that name'
        const outcome = await bothSides([
            LIVE,
            listOf([SHED]),
            { do: 'rename', from: SHED, to: NEW_SHED, time: '2031-10-07T08:00:00Z', kind: 'none' },
            { do: 'publish', include: [NEW_SHED], time: '2031-10-07T09:00:00Z', refused: unnamed },
            {
                do: 'publish',
                include: [],
                accept: [SHED],
                time: '2031-10-07T10:00:00Z',
                refused: unnamed
            },
            // An agent puts the new path on the list: the old entry still stops the runs.
            { do: 'edit', action: 'ignore', path: NEW_SHED, time: '2031-10-07T10:30:00Z' },
            {
                do: 'publish',
                include: [],
                accept: [SHED],
                time: '2031-10-07T11:00:00Z',
                refused: unnamed
            },
            // Taking the old entry off the list is a looser edit: a proposal.
            { do: 'edit', action: 'unignore', path: SHED, time: '2031-10-07T11:30:00Z' },
            {
                do: 'publish',
                include: [],
                accept: [SHED],
                time: '2031-10-07T12:00:00Z',
                refused: unnamed
            }
        ])
        expect(outcome.outcomes.filter((one) => one.startsWith('refused'))).toHaveLength(4)
        expect(JSON.parse(outcome.outcomes[3] ?? '{}')).toMatchObject({
            edit: { state: 'applied' }
        })
        expect(JSON.parse(outcome.outcomes[5] ?? '{}')).toMatchObject({
            edit: { state: 'proposed' }
        })
    })
})
