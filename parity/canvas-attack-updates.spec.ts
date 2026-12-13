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
import { bothSidesAtOnce, buildRustProgram, runRustProgram } from './harness.ts'

// Issue 163, the attack review: sequences of runs through both implementations. After each step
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

// What a sequence must never leave in any byte of the store: the text of a
// note that is not published, and the old name of a note that moved away.
const SECRET = 'OTHER_SECRET_TEXT'

function leaks(store: Record<string, string>, needles: string[]): string[] {
    return Object.entries(store).flatMap(([name, content]) =>
        needles.filter((needle) => content.includes(needle)).map((needle) => `${name}: ${needle}`)
    )
}

const sequences: (Sequence & { never: string[]; from: number })[] = [
    {
        name: 'a held canvas, a note of a card renamed, then swapped onto an unpublished name',
        never: ['Compost basics', HEAD, SECRET],
        from: 4,
        files: { [BOARD]: board([card('a', COMPOST, `#${HEAD}`)]) },
        steps: [
            { do: 'publish', selection: { include: [BOARD, COMPOST] }, day: 1 },
            { do: 'move', from: COMPOST, to: '10 Garden/Compost temporary.md', line: 2 },
            { do: 'delete', path: TRELLIS },
            { do: 'write', path: COMPOST, text: `The other note.\n${SECRET}\n` },
            { do: 'publish', selection: { hold: [BOARD] }, day: 3 },
            { do: 'publish', selection: {}, day: 4 },
            { do: 'publish', selection: {}, day: 5 }
        ]
    },
    {
        name: 'a held canvas and a removal, then the canvas deleted and a later removal',
        never: ['Compost basics', 'Bean trellis', HEAD],
        from: 3,
        files: { [BOARD]: board([card('a', COMPOST, `#${HEAD}`), card('b', TRELLIS)]) },
        steps: [
            { do: 'publish', selection: { include: [BOARD, COMPOST, TRELLIS] }, day: 1 },
            { do: 'publish', selection: { hold: [BOARD], remove: [COMPOST] }, day: 2 },
            { do: 'delete', path: BOARD },
            { do: 'publish', selection: { hold: [BOARD], remove: [TRELLIS] }, day: 3 }
        ]
    },
    {
        name: 'an unpublished canvas and a taken down note: no technical update brings them back',
        never: ['Compost basics', HEAD],
        from: 2,
        files: { [BOARD]: board([card('a', COMPOST, `#${HEAD}`)]) },
        steps: [
            { do: 'publish', selection: { include: [BOARD, COMPOST] }, day: 1 },
            { do: 'unpublish', path: BOARD, day: 2 },
            { do: 'unpublish', path: COMPOST, day: 3 },
            { do: 'write', path: BOARD, text: board([card('a', COMPOST), text('t', 'edited')]) },
            { do: 'publish', selection: { include: [COMPOST] }, day: 4 },
            { do: 'publish', selection: {}, day: 5 }
        ]
    },
    {
        name: 'a canvas renamed onto the name of a note that keeps the URL, and canvases of each other',
        never: [],
        from: 0,
        files: {
            [BOARD]: board([card('a', SECOND), text('t', 'one')]),
            [SECOND]: board([card('a', BOARD), card('b', COMPOST, `#${HEAD}`)]),
            '10 Garden/Plot.canvas.md': 'The note keeps the URL.\n'
        },
        steps: [
            {
                do: 'publish',
                selection: { include: [BOARD, SECOND, '10 Garden/Plot.canvas.md'] },
                day: 1
            },
            { do: 'publish', selection: {}, day: 2 },
            { do: 'move', from: BOARD, to: '10 Garden/Plot.canvas', line: 3 },
            { do: 'publish', selection: {}, day: 4 },
            { do: 'publish', selection: {}, day: 5 },
            { do: 'unpublish', path: BOARD, day: 6 }
        ]
    },
    {
        name: 'a moved canvas whose file at the new path is older than the published version',
        never: ['FIRST_TEXT'],
        from: 2,
        files: { [BOARD]: board([text('t', 'FIRST_TEXT')]) },
        steps: [
            { do: 'publish', selection: { include: [BOARD] }, day: 1 },
            { do: 'write', path: BOARD, text: board([text('t', 'SECOND_TEXT')]) },
            { do: 'publish', selection: {}, day: 2 },
            { do: 'move', from: BOARD, to: 'Elsewhere/One.canvas', line: 3 },
            { do: 'write', path: 'Elsewhere/One.canvas', text: board([text('t', 'FIRST_TEXT')]) },
            { do: 'publish', selection: {}, day: 4 },
            { do: 'publish', selection: {}, day: 5 }
        ]
    }
]

describe.concurrent('parity of the attacks on canvas updates and renames (issue 163)', () => {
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
                // The needles are of the notes that must not be in a canvas or its entry.
                const canvases = Object.fromEntries(
                    Object.entries(one).filter(
                        ([name, content]) =>
                            name.startsWith('canvases/') ||
                            (name.startsWith('manifest/') && content.includes('.canvas"'))
                    )
                )
                if (index >= sequence.from) {
                    expect(leaks(canvases, sequence.never), where).toEqual([])
                }
            }
        })
    }
})
