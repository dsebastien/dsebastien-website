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
import {
    changeStoreSetting,
    edit,
    guards,
    plan,
    publish,
    reviewStoreSetting
} from '../apps/plugin/src/publishing/tool.ts'
import { buildRustProgram, runRustProgram } from './harness.ts'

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
async function writeConfiguration(copy: string, value: unknown): Promise<void> {
    await writeFile(join(copy, 'configuration.json'), JSON.stringify(value))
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

async function bothSides(steps: readonly Step[]): Promise<Outcome> {
    const fromTypeScript = await run(typescriptTool, steps)
    const fromRust = await run(rustTool, steps)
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
    time: '2031-09-01T08:00:00Z'
}
/** A publication of the author, who names the canvas, or the refusal of every run. */
const nextRun = (time: string, refused?: string): Step => ({
    do: 'publish',
    include: [],
    accept: [SHED],
    time,
    ...(refused === undefined ? {} : { refused })
})
const UNNAMED = 'which is not a canvas of the vault, with exactly that name'
const NOT_A_PATH = 'is not a vault path'
const NOT_A_CANVAS = 'is not a canvas: its name does not end in .canvas'
const NOT_A_LIST = 'the ignored paths must be a list of canvases'

describe('parity of the list of ignored paths (issue 162)', () => {
    test('a list that the tool cannot read, or whose entry names no canvas, stops every run on both sides', async () => {
        const wrong: [unknown, string][] = [
            [[SHED.toLowerCase()], UNNAMED],
            [['ATK/Shed plan.canvas'], UNNAMED],
            [[CAFE.normalize('NFD')], UNNAMED],
            [['Atk/.hidden/Ghost.canvas'], UNNAMED],
            [['Atk/folder.canvas'], UNNAMED],
            [['Atk/Nothing here.canvas'], UNNAMED],
            [[`./${SHED}`], NOT_A_PATH],
            [[`../${SHED}`], NOT_A_PATH],
            [[`/${SHED}`], NOT_A_PATH],
            [[SHED.replace('/', '\\')], NOT_A_PATH],
            [[`${SHED}/`], NOT_A_PATH],
            [['Atk//Shed plan.canvas'], NOT_A_PATH],
            [[''], NOT_A_PATH],
            [[`${SHED} `], NOT_A_CANVAS],
            [['Atk/Shed plan.CANVAS'], NOT_A_CANVAS],
            [['Atk'], NOT_A_CANVAS],
            [[COMPOST], NOT_A_CANVAS],
            [[`${SHED}.md`], NOT_A_CANVAS],
            [SHED, NOT_A_LIST],
            [null, NOT_A_LIST],
            [3, NOT_A_LIST],
            [{ [SHED]: true }, NOT_A_LIST],
            [[SHED, 3], NOT_A_LIST],
            [[[SHED]], NOT_A_LIST],
            [[SHED, OPEN, SHED], 'the ignored paths name "Atk/Shed plan.canvas" two times']
        ]
        const steps: Step[] = [LIVE]
        for (const [index, [value, reason]] of wrong.entries()) {
            steps.push(
                listOf(value),
                nextRun(`2031-09-02T08:${String(index).padStart(2, '0')}:00Z`, reason)
            )
        }
        // Then a list that names the canvas: it leaves the store.
        steps.push(listOf([SHED]), nextRun('2031-09-03T08:00:00Z'))
        const outcome = await bothSides(steps)

        const refusals = outcome.outcomes.slice(1, -1)
        expect(refusals).toEqual(wrong.map(([, reason]) => `refused: ${reason}`))
        expect(JSON.parse(outcome.outcomes.at(-1) ?? '{}')).toMatchObject({
            forcedRemove: [SHED]
        })
        expect(outcome.store[`canvases/${SHED}`]).toBeUndefined()
        for (const [name, text] of Object.entries(outcome.store)) {
            expect(text, name).not.toContain(SECRET)
            if (name !== 'configuration.json') {
                expect(text, name).not.toContain('Shed plan')
            }
        }
        // The card of the canvas on the list is a withheld card.
        expect(outcome.store[`canvases/${OPEN}`]).toContain('"type": "withheld"')
    })

    test('a canvas put on the list while it is published, then taken off the list, through the edits', async () => {
        const outcome = await bothSides([
            LIVE,
            // An agent: a proposal, which takes nothing away by itself.
            { do: 'edit', action: 'ignore', path: SHED, time: '2031-09-04T08:00:00Z' },
            { do: 'edit', action: 'ignore', path: CAFE, time: '2031-09-04T08:01:00Z' },
            {
                do: 'edit',
                action: 'ignore',
                path: CAFE.normalize('NFD'),
                time: '2031-09-04T08:02:00Z',
                refused: 'there is no canvas at'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: 'Atk/.hidden/Ghost.canvas',
                time: '2031-09-04T08:03:00Z',
                refused: 'there is no canvas at'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: 'Atk/folder.canvas',
                time: '2031-09-04T08:04:00Z',
                refused: 'there is no canvas at'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: `./${SHED}`,
                time: '2031-09-04T08:05:00Z',
                refused: 'is not a vault path'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: '90 Locked Shed/Secret.canvas',
                time: '2031-09-04T08:06:00Z',
                refused: 'is in a folder of the deny list'
            },
            { do: 'edit', action: 'unignore', path: CAFE, time: '2031-09-04T08:07:00Z' },
            { do: 'guards' },
            // The proposal took nothing away: the canvas is still published.
            { do: 'publish', include: [], time: '2031-09-04T09:00:00Z' }
        ])

        const [, proposed, applied] = outcome.outcomes
        expect(JSON.parse(proposed ?? '{}')).toMatchObject({
            edit: { action: 'ignore', path: SHED, state: 'proposed', removes: [SHED] }
        })
        expect(JSON.parse(applied ?? '{}')).toMatchObject({
            edit: { action: 'ignore', path: CAFE, state: 'applied' }
        })
        expect(JSON.parse(outcome.outcomes[8] ?? '{}')).toMatchObject({
            edit: { action: 'unignore', path: CAFE, state: 'proposed' }
        })
        expect(outcome.outcomes.slice(3, 8)).toEqual([
            'refused: there is no canvas at',
            'refused: there is no canvas at',
            'refused: there is no canvas at',
            'refused: is not a vault path',
            'refused: is in a folder of the deny list'
        ])
        expect(JSON.parse(outcome.outcomes[9] ?? '{}')).toMatchObject({ ignoredPaths: [CAFE] })
        expect(JSON.parse(outcome.store['configuration.json'] ?? '{}')).toEqual({
            denyList: DENIED,
            ignoredPaths: [CAFE]
        })
        expect(outcome.store[`canvases/${SHED}`]).toContain(SECRET)
    })

    test('a rename keeps the canvas under its guard, and the publication writes the moved list', async () => {
        const outcome = await bothSides([
            LIVE,
            listOf([CAFE]),
            { do: 'rename', from: 'Cafe board', to: 'Moved board', time: '2031-09-05T08:00:00Z' },
            {
                do: 'publish',
                include: ['Moved board/Café.canvas'],
                time: '2031-09-05T09:00:00Z',
                refused: 'is on the ignored paths of the configuration'
            },
            { do: 'publish', include: [], accept: [], time: '2031-09-05T10:00:00Z' },
            {
                do: 'publish',
                include: ['Moved board/Café.canvas'],
                time: '2031-09-05T11:00:00Z',
                refused: 'is on the ignored paths of the configuration'
            }
        ])

        expect(JSON.parse(outcome.store['configuration.json'] ?? '{}')).toEqual({
            denyList: DENIED,
            ignoredPaths: ['Moved board/Café.canvas']
        })
        expect(
            Object.keys(outcome.store).some((name) => name.includes('Café')),
            'no file of the canvas on the list'
        ).toBe(false)
    })
})

describe('parity of the list of ignored paths after a line of a canvas (issue 163)', () => {
    test('renamed while published, swapped with an open canvas, moved into a folder of the deny list', async () => {
        const MOVED = 'Atk/Moved/Shed plan.canvas'
        const LOCKED = '90 Locked Shed/Shed plan.canvas'
        const SWAP = 'Cafe board/Swap.canvas'
        const line = (from: string, to: string): Step => ({
            do: 'rename',
            kind: 'note',
            from,
            to,
            time: '2031-09-06T08:00:00Z'
        })
        const outcome = await bothSides([
            LIVE,
            listOf([SHED, CAFE]),
            line(SHED, MOVED),
            // The canvas on the list and the open, published one swap their names.
            line(CAFE, SWAP),
            line(OPEN, CAFE),
            line(SWAP, OPEN),
            {
                do: 'publish',
                include: [MOVED],
                time: '2031-09-06T09:00:00Z',
                refused: 'is on the ignored paths of the configuration'
            },
            {
                do: 'publish',
                include: [CAFE],
                time: '2031-09-06T09:01:00Z',
                refused: 'is on the ignored paths of the configuration'
            },
            {
                do: 'publish',
                include: [],
                accept: [OPEN, SHED],
                time: '2031-09-06T10:00:00Z'
            },
            line(MOVED, LOCKED),
            { do: 'publish', include: [], time: '2031-09-06T11:00:00Z' },
            { do: 'guards' }
        ])

        expect(JSON.parse(outcome.outcomes[3] ?? '{}')).toMatchObject({
            forcedRemove: [OPEN, SHED],
            move: []
        })
        expect(JSON.parse(outcome.store['configuration.json'] ?? '{}')).toEqual({
            denyList: DENIED,
            ignoredPaths: [LOCKED, CAFE, OPEN]
        })
        for (const name of Object.keys(outcome.store)) {
            expect(name.startsWith('canvases/'), name).toBe(false)
        }
        for (const [name, text] of Object.entries(outcome.store)) {
            expect(text, name).not.toContain(SECRET)
            if (name !== 'configuration.json' && name !== 'edits.json') {
                expect(text, name).not.toContain('Shed plan')
                expect(text, name).not.toContain('Café')
            }
        }
    })
})

describe('parity of the hold of an unignored canvas (issue 164)', () => {
    test('a plan without paths holds the edit of a canvas taken off the list, until the author names it', async () => {
        const PRIVATE = 'Private words of the shed'
        const edited = `{"nodes":[{"id":"t","type":"text","text":"${PRIVATE}",${base}}],"edges":[]}`
        const outcome = await bothSides([
            LIVE,
            { do: 'setting', action: 'ignore', path: SHED, time: '2031-09-04T08:00:00Z' },
            // While the canvas is on the list, the author writes a private card.
            { do: 'write', path: SHED, text: edited },
            { do: 'setting', action: 'unignore', path: SHED, time: '2031-09-04T08:10:00Z' },
            // An agent publishes, then publishes again: the edit waits for a tick.
            { do: 'publish', include: [], time: '2031-09-04T09:00:00Z' },
            { do: 'publish', include: [], time: '2031-09-04T10:00:00Z' },
            // The author names the canvas.
            { do: 'publish', include: [SHED], time: '2031-09-04T11:00:00Z' }
        ])

        expect(outcome.outcomes.slice(1, 3)).toEqual(['proposed,confirmed', 'proposed,confirmed'])
        for (const text of outcome.outcomes.slice(3, 5)) {
            const value = JSON.parse(text) as { update: string[]; publish: string[] }
            expect([...value.update, ...value.publish]).not.toContain(SHED)
        }
        const last = JSON.parse(outcome.outcomes[5] ?? '{}') as { update: string[] }
        expect(last.update).toContain(SHED)
        expect(outcome.store[`canvases/${SHED}`]).toContain(PRIVATE)
        const entry = Object.entries(outcome.store).find(
            ([name, text]) => name.startsWith('manifest/') && text.includes(`"path": "${SHED}"`)
        )?.[1]
        expect(entry).toBeDefined()
        expect(entry).not.toContain('updateHeld')
    })

    test('a publication without paths after the unignore writes no private card on either side', async () => {
        const PRIVATE = 'Private words of the shed'
        const edited = `{"nodes":[{"id":"t","type":"text","text":"${PRIVATE}",${base}}],"edges":[]}`
        const outcome = await bothSides([
            LIVE,
            { do: 'setting', action: 'ignore', path: SHED, time: '2031-09-04T08:00:00Z' },
            { do: 'write', path: SHED, text: edited },
            { do: 'setting', action: 'unignore', path: SHED, time: '2031-09-04T08:10:00Z' },
            { do: 'publish', include: [], time: '2031-09-04T09:00:00Z' }
        ])

        expect(JSON.stringify(outcome.store)).not.toContain(PRIVATE)
        const entry = Object.entries(outcome.store).find(
            ([name, text]) => name.startsWith('manifest/') && text.includes(`"path": "${SHED}"`)
        )?.[1]
        expect(entry).toContain('"updateHeld": true')
    })
})

describe('attack: the hold of an unignored canvas on both sides, second look (issue 164)', () => {
    test('a move, a publication of another note and the end of the hold write the same bytes', async () => {
        const PRIVATE = 'Private words of the yard'
        const MOVED = 'Atk/Moved shed.canvas'
        const edited = `{"nodes":[{"id":"t","type":"text","text":"${PRIVATE}",${base}}],"edges":[]}`
        const outcome = await bothSides([
            LIVE,
            { do: 'setting', action: 'ignore', path: SHED, time: '2031-09-04T08:00:00Z' },
            { do: 'write', path: SHED, text: edited },
            { do: 'setting', action: 'unignore', path: SHED, time: '2031-09-04T08:10:00Z' },
            { do: 'rename', from: SHED, to: MOVED, kind: 'note', time: '2031-09-04T08:20:00Z' },
            // A plan that names another note, then a plan without paths.
            { do: 'publish', include: [OPEN], time: '2031-09-04T09:00:00Z' },
            { do: 'publish', include: [], time: '2031-09-04T09:30:00Z' },
            // The author takes the private card away: the hold ends (R81).
            { do: 'write', path: MOVED, text: SHED_TEXT },
            { do: 'publish', include: [], time: '2031-09-04T10:00:00Z' }
        ])
        expect(JSON.stringify(outcome.store)).not.toContain(PRIVATE)
        const entry = Object.entries(outcome.store).find(
            ([name, text]) => name.startsWith('manifest/') && text.includes(`"path": "${MOVED}"`)
        )?.[1]
        expect(entry).toBeDefined()
        expect(entry).not.toContain('updateHeld')
    })
})
