import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeTestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import { plan, publish, unpublish } from '../apps/plugin/src/publishing/tool.ts'
import type { Selection } from '../apps/plugin/src/publishing/plan.ts'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import { sha256Hex } from '../apps/plugin/src/publishing/hash.ts'
import { bothSidesAtOnce, buildRustProgram, runRustProgram } from './harness.ts'

// Issue 163: the technical updates, the renames and the fingerprints of a
// canvas, as sequences of runs through both implementations. After each step
// the two content stores hold the same bytes, and no stored canvas shows a
// card of a note or a canvas that the manifest does not have as published.

setDefaultTimeout(600_000)

const DEVICE = 'garden-shed'
const BOARD = 'Boards/One.canvas'
const SECOND = 'Boards/Two.canvas'
const COMPOST = '10 Garden/Compost basics.md'
const TRELLIS = '10 Garden/Bean trellis.md'
const HEAD = 'Private heading of compost'
const JOURNAL = '.obsidian/plugins/dsebastien-vault-publish/renames/0123456789abcdef.jsonl'

const at = (day: number): string => `2031-04-${String(day).padStart(2, '0')}T08:00:00Z`
const box = { x: 0, y: 0, width: 100, height: 100 }
const card = (id: string, file: string, subpath?: string): Record<string, unknown> => ({
    id,
    type: 'file',
    file,
    ...(subpath === undefined ? {} : { subpath }),
    ...box
})
const text = (id: string, words: string): Record<string, unknown> => ({
    id,
    type: 'text',
    text: words,
    ...box
})
const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })

type Step =
    | { do: 'publish'; selection: Partial<Selection>; day: number }
    | { do: 'unpublish'; path: string; day: number }
    | { do: 'write'; path: string; text: string }
    | { do: 'delete'; path: string }
    | { do: 'move'; from: string; to: string; line?: number }
    | { do: 'block'; folder: string }

interface Sequence {
    name: string
    files: Record<string, string>
    steps: Step[]
}

let program: string

beforeAll(async () => {
    program = await buildRustProgram()
}, 600_000)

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

/** The invariant: a stored canvas shows a card of a note or a canvas only when the manifest has it as published. */
function shownButNotPublished(store: Record<string, string>): string[] {
    const published = new Set<string>()
    for (const [name, content] of Object.entries(store)) {
        if (name.startsWith('manifest/')) {
            const entry = JSON.parse(content) as { path: string; state: string }
            if (entry.state === 'published') {
                published.add(entry.path)
            }
        }
    }
    const wrong: string[] = []
    for (const [name, content] of Object.entries(store)) {
        if (!name.startsWith('canvases/')) {
            continue
        }
        const value = JSON.parse(content) as { nodes: { type: string; file?: string }[] }
        for (const node of value.nodes) {
            if (
                node.type === 'file' &&
                node.file !== undefined &&
                (node.file.endsWith('.md') || node.file.endsWith('.canvas')) &&
                !published.has(node.file)
            ) {
                wrong.push(`${name}: ${node.file}`)
            }
        }
    }
    return wrong
}

async function vaultStep(vault: string, copy: string, step: Step): Promise<void> {
    if (step.do === 'write') {
        await mkdir(dirname(join(vault, step.path)), { recursive: true })
        await writeFile(join(vault, step.path), step.text)
    } else if (step.do === 'delete') {
        await rm(join(vault, step.path))
    } else if (step.do === 'move') {
        await mkdir(dirname(join(vault, step.to)), { recursive: true })
        await rename(join(vault, step.from), join(vault, step.to))
        if (step.line !== undefined) {
            const file = join(vault, JOURNAL)
            await mkdir(dirname(file), { recursive: true })
            const before = await readFile(file, 'utf8').catch(() => '')
            const line = `{"from":${JSON.stringify(step.from)},"kind":"note","time":"${at(step.line)}","to":${JSON.stringify(step.to)}}\n`
            await writeFile(file, before + line)
        }
    } else if (step.do === 'block') {
        // A file in the place of a folder of the copy: a note below it cannot be written.
        await mkdir(join(copy, 'notes'), { recursive: true })
        await writeFile(join(copy, 'notes', step.folder), 'A file in the place of a folder\n')
    }
}

type Runner = (vault: string, copy: string, storage: string, step: Step) => Promise<void>

const viaTypeScript: Runner = async (vault, copy, storage, step) => {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storage
    })
    const run = (day: number) => ({ time: at(day), device: DEVICE, face: 'command-line' }) as const
    if (step.do === 'publish') {
        const planned = await plan(device, { include: [], ...step.selection })
        await publish(device, planned.id, run(step.day))
    } else if (step.do === 'unpublish') {
        await unpublish(device, [step.path], run(step.day))
    } else {
        await vaultStep(vault, copy, step)
    }
}

const viaRust: Runner = async (vault, copy, storage, step) => {
    const places = ['--vault', vault, '--content-store', copy]
    const tail = (day: number): string[] => [
        '--attachment-storage',
        storage,
        '--no-deploy',
        '--time',
        at(day),
        '--device',
        DEVICE
    ]
    if (step.do === 'publish') {
        const selection = step.selection
        const planned = await runRustProgram(program, [
            'plan',
            ...places,
            ...(selection.include ?? []).map((path) => `--include=${path}`),
            ...(selection.hold ?? []).map((path) => `--hold=${path}`),
            ...(selection.remove ?? []).map((path) => `--remove=${path}`),
            ...(selection.accept ?? []).map((path) => `--accept=${path}`),
            ...(selection.pair ?? []).flatMap((pairing) => ['--pair', pairing.from, pairing.to])
        ])
        expect(planned.exitCode, planned.stderr).toBe(0)
        const id = (JSON.parse(new TextDecoder().decode(planned.stdout)) as { id: string }).id
        // A run that leaves a note out ends with a failure and still publishes.
        await runRustProgram(program, ['publish', ...places, ...tail(step.day), '--plan', id])
    } else if (step.do === 'unpublish') {
        const done = await runRustProgram(program, [
            'unpublish',
            ...places,
            ...tail(step.day),
            `--path=${step.path}`
        ])
        expect(done.exitCode, done.stderr).toBe(0)
    } else {
        await vaultStep(vault, copy, step)
    }
}

async function play(sequence: Sequence, runner: Runner): Promise<Record<string, string>[]> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    for (const [path, content] of Object.entries(sequence.files)) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), content)
    }
    const stores_: Record<string, string>[] = []
    for (const step of sequence.steps) {
        await runner(vault, copy, stores.attachmentStorage, step)
        stores_.push(await storeOf(copy))
    }
    return stores_
}

const withCard = board([card('a', COMPOST, `#${HEAD}`), card('b', SECOND)])

const sequences: Sequence[] = [
    {
        name: 'a note and a canvas of cards are published, unpublished and published again',
        files: { [BOARD]: withCard, [SECOND]: board([text('t', 'two')]) },
        steps: [
            { do: 'publish', selection: { include: [BOARD] }, day: 1 },
            { do: 'publish', selection: { include: [COMPOST, SECOND] }, day: 2 },
            { do: 'publish', selection: {}, day: 3 },
            { do: 'unpublish', path: COMPOST, day: 4 },
            { do: 'publish', selection: { remove: [SECOND] }, day: 5 },
            { do: 'publish', selection: { include: [COMPOST] }, day: 6 },
            { do: 'publish', selection: { hold: [BOARD] }, day: 7 },
            { do: 'publish', selection: {}, day: 8 }
        ]
    },
    {
        name: 'a note of a card is renamed, moved under a guard, and renamed onto another note',
        files: { [BOARD]: board([card('a', COMPOST, `#${HEAD}`), card('b', TRELLIS)]) },
        steps: [
            { do: 'publish', selection: { include: [BOARD, COMPOST] }, day: 1 },
            { do: 'move', from: COMPOST, to: '10 Garden/Compost renamed.md', line: 2 },
            { do: 'publish', selection: {}, day: 3 },
            { do: 'delete', path: TRELLIS },
            { do: 'move', from: '10 Garden/Compost renamed.md', to: TRELLIS, line: 4 },
            { do: 'publish', selection: {}, day: 5 },
            { do: 'publish', selection: {}, day: 6 },
            { do: 'move', from: TRELLIS, to: '90 Locked Shed/Bean trellis.md', line: 7 },
            { do: 'publish', selection: { accept: [TRELLIS] }, day: 8 }
        ]
    },
    {
        name: 'canvases renamed, swapped, paired, moved under a guard and deleted',
        files: {
            [BOARD]: board([text('t', 'one'), card('c', SECOND)]),
            [SECOND]: board([text('t', 'two'), card('n', COMPOST, `#${HEAD}`)])
        },
        steps: [
            { do: 'publish', selection: { include: [BOARD, SECOND, COMPOST] }, day: 1 },
            { do: 'move', from: BOARD, to: 'Boards/Swap.canvas', line: 2 },
            { do: 'move', from: SECOND, to: BOARD, line: 2 },
            { do: 'move', from: 'Boards/Swap.canvas', to: SECOND, line: 2 },
            { do: 'publish', selection: {}, day: 3 },
            { do: 'move', from: SECOND, to: 'Elsewhere/Two.canvas' },
            {
                do: 'publish',
                selection: { pair: [{ from: SECOND, to: 'Elsewhere/Two.canvas' }] },
                day: 4
            },
            { do: 'publish', selection: {}, day: 5 },
            { do: 'move', from: BOARD, to: '90 Locked Shed/One.canvas', line: 6 },
            { do: 'publish', selection: { accept: [BOARD] }, day: 7 },
            { do: 'delete', path: 'Elsewhere/Two.canvas' },
            { do: 'unpublish', path: COMPOST, day: 8 }
        ]
    },
    {
        name: 'an older canvas, a canvas that is no longer JSON, and a note that the run leaves out',
        files: { [BOARD]: board([text('t', 'first'), card('n', COMPOST, `#${HEAD}`)]) },
        steps: [
            { do: 'block', folder: '10 Garden' },
            { do: 'publish', selection: { include: [BOARD, COMPOST] }, day: 1 },
            {
                do: 'write',
                path: BOARD,
                text: board([text('t', 'second'), card('n', COMPOST, `#${HEAD}`)])
            },
            { do: 'publish', selection: {}, day: 2 },
            {
                do: 'write',
                path: BOARD,
                text: board([text('t', 'first'), card('n', COMPOST, `#${HEAD}`)])
            },
            { do: 'publish', selection: {}, day: 3 },
            { do: 'publish', selection: { include: [BOARD] }, day: 4 },
            { do: 'write', path: BOARD, text: '{"nodes": [' },
            { do: 'publish', selection: {}, day: 5 }
        ]
    }
]

describe.concurrent('parity of the order of time of a canvas (issue 163)', () => {
    for (const sequence of sequences) {
        test(sequence.name, async () => {
            const [ts, rs] = await bothSidesAtOnce(
                () => play(sequence, viaTypeScript),
                () => play(sequence, viaRust)
            )
            for (const [index, step] of sequence.steps.entries()) {
                const one = ts[index] ?? {}
                const two = rs[index] ?? {}
                const where = `step ${String(index + 1)} (${step.do})`
                expect(Object.keys(two).sort(), where).toEqual(Object.keys(one).sort())
                for (const [name, content] of Object.entries(one)) {
                    expect(two[name], `${where}: ${name}`).toBe(content)
                }
                expect(shownButNotPublished(one), where).toEqual([])
            }
            // Something was published, and the canvases were in the store.
            expect(
                ts.some((store) => Object.keys(store).some((name) => name.startsWith('canvases/')))
            ).toBe(true)
        })
    }
})

// Attack review of issue 164: the key holdCanvases left the TypeScript logic.
// A stored plan of an older build of the plugin, and a plan of the center
// with canvases, given to each implementation and each face.
describe.concurrent('attack: the stored plans of the center after issue 164', () => {
    type Side = 'plugin' | 'command-line' | 'rust'

    /** A vault with a published canvas that is edited since, and a new canvas. */
    async function prepared(stores: Awaited<ReturnType<typeof makeTestStores>>) {
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await mkdir(join(vault, 'Boards'), { recursive: true })
        await writeFile(join(vault, BOARD), board([text('t', 'first'), card('c', COMPOST)]))
        await viaTypeScript(vault, copy, stores.attachmentStorage, {
            do: 'publish',
            selection: { include: [BOARD, COMPOST] },
            day: 1
        })
        await writeFile(join(vault, BOARD), board([text('t', 'second edit'), card('c', TRELLIS)]))
        await writeFile(join(vault, SECOND), board([text('t', 'a new board'), card('c', COMPOST)]))
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        return { vault, copy, device }
    }

    async function publishOn(
        side: Side,
        stores: Awaited<ReturnType<typeof makeTestStores>>,
        vault: string,
        copy: string,
        device: ReturnType<typeof nodeDevice>,
        id: string
    ): Promise<string> {
        if (side === 'rust') {
            const done = await runRustProgram(program, [
                'publish',
                '--vault',
                vault,
                '--content-store',
                copy,
                '--attachment-storage',
                stores.attachmentStorage,
                '--no-deploy',
                '--time',
                at(2),
                '--device',
                DEVICE,
                '--plan',
                id
            ])
            return done.exitCode === 0
                ? 'done'
                : `refused: ${done.stderr.replace(/^error: /, '').split('.')[0] ?? ''}`
        }
        try {
            await publish(device, id, { time: at(2), device: DEVICE, face: side })
            return 'done'
        } catch (error) {
            return `refused: ${(error as Error).message.split('.')[0] ?? ''}`
        }
    }

    for (const old of [true, false]) {
        test(`a plan ${old ? 'stored by an older build, with holdCanvases' : 'of the center now'}: same outcome and bytes on every side`, async () => {
            // The three sides run at the same time, each on stores of its own.
            const sides = await Promise.all(
                (['plugin', 'command-line', 'rust'] as const).map(async (side) => {
                    await using stores = await makeTestStores()
                    const { vault, copy, device } = await prepared(stores)
                    const made = await plan(device, { include: [SECOND] })
                    let id = made.id
                    if (old) {
                        const record = (await device.local.load(made.id)) ?? ''
                        const value = JSON.parse(record) as {
                            selection: Record<string, unknown>
                            plan: { update: string[]; publish: string[] }
                        }
                        value.selection['holdCanvases'] = true
                        value.plan.update = value.plan.update.filter(
                            (path) => !path.endsWith('.canvas')
                        )
                        value.plan.publish = value.plan.publish.filter(
                            (path) => !path.endsWith('.canvas')
                        )
                        const text = toCanonicalJson(value as never)
                        id = sha256Hex(text).slice(0, 16)
                        await device.local.save(id, text)
                    }
                    const before = await storeOf(copy)
                    const outcome = `${side}: ${(await publishOn(side, stores, vault, copy, device, id)).replace(id, '<id>')}`
                    const after = await storeOf(copy)
                    if (old) {
                        expect(after).toEqual(before)
                    }
                    if (old) expect(JSON.stringify(after)).not.toContain('second edit')
                    return { outcome, after }
                })
            )
            const outcomes = sides.map(({ outcome }) => outcome)
            const results = sides.map(({ after }) => after)
            const expected = old
                ? 'refused: the plan <id> is stale: a note of the plan, the publication queue, a rename journal, the configuration or the content store changed'
                : 'done'
            expect(outcomes).toEqual([
                `plugin: ${expected}`,
                `command-line: ${expected}`,
                `rust: ${expected}`
            ])
            expect(results[1]).toEqual(results[0])
            expect(results[2]).toEqual(results[0])
            expect(shownButNotPublished(results[0] ?? {})).toEqual([])
        })
    }
})
