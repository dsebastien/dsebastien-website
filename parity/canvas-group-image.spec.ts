import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeTestStores
} from '@dsebastien-website/testing'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import { plan, publish, unpublish } from '../apps/plugin/src/publishing/tool.ts'
import { bothSidesAtOnce, buildRustProgram, runRustProgram } from './harness.ts'

// The image behind a group (issue 179, D10): one sequence of runs through both
// implementations, from the first publication to the unpublish. After each
// run, the two content stores must hold the same bytes and the two attachment
// storages the same keys. Invented names only.

setDefaultTimeout(600_000)

const DEVICE = 'garden-shed'
const BOARD = 'Boards/Shade map.canvas'
const MEADOW = 'Attachments/wide-meadow.png'
const PLAN_IMAGE = 'Attachments/garden-plan.png'
const LOCKED_IMAGE = '90 Locked Shed/Attachments/shed-key.png'
const REFUSED = [
    LOCKED_IMAGE,
    'Attachments/seed-catalog.pdf',
    '10 Garden/Compost basics.md',
    '50 Field guide/Bed layout.canvas',
    'Attachments/no such image.png',
    '../Attachments/wide-meadow.png',
    '/Attachments/wide-meadow.png',
    'https://example.org/wide-meadow.png',
    'obsidian://open?file=Attachments%2Fwide-meadow.png',
    'attachments/wide-meadow.png',
    ''
]

let program: string

beforeAll(async () => {
    program = await buildRustProgram()
}, 600_000)

const group = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    type: 'group',
    label: `Group ${id}`,
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    ...extra
})
const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })

/** A run of a sequence: a plan with its selection and its publication, or an unpublish. */
type Step =
    | {
          readonly kind: 'plan'
          readonly include?: readonly string[]
          readonly hold?: readonly string[]
          readonly accept?: readonly string[]
      }
    | { readonly kind: 'unpublish'; readonly path: string }

interface Tool {
    run(vault: string, copy: string, step: Step, time: string): Promise<string>
}

const storageOf = (copy: string): string => join(dirname(copy), 'attachment-storage')

const viaTypeScript: Tool = {
    async run(vault, copy, step, time) {
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore: copy,
            attachmentStorage: storageOf(copy)
        })
        const run = { time, device: DEVICE, face: 'command-line' } as const
        if (step.kind === 'unpublish') {
            await unpublish(device, [step.path], run)
            return ''
        }
        const planned = await plan(device, {
            include: step.include ?? [],
            hold: step.hold ?? [],
            accept: step.accept ?? []
        })
        await publish(device, planned.id, run)
        return toCanonicalJson({
            plan: planned.plan,
            attachmentsRemoved: planned.attachmentsRemoved,
            withheldCards: planned.withheldCards,
            tooLarge: planned.tooLarge
        })
    }
}

const viaRust: Tool = {
    async run(vault, copy, step, time) {
        const places = ['--vault', vault, '--content-store', copy]
        const publishing = ['--attachment-storage', storageOf(copy), '--no-deploy']
        if (step.kind === 'unpublish') {
            const done = await runRustProgram(program, [
                'unpublish',
                ...places,
                ...publishing,
                `--path=${step.path}`,
                '--time',
                time,
                '--device',
                DEVICE
            ])
            expect(done.exitCode, done.stderr).toBe(0)
            return ''
        }
        const planned = await runRustProgram(program, [
            'plan',
            ...places,
            ...(step.include ?? []).map((path) => `--include=${path}`),
            ...(step.hold ?? []).map((path) => `--hold=${path}`),
            ...(step.accept ?? []).map((path) => `--accept=${path}`)
        ])
        expect(planned.exitCode, planned.stderr).toBe(0)
        const record = JSON.parse(new TextDecoder().decode(planned.stdout)) as {
            id: string
            plan: never
            attachmentsRemoved: never
            withheldCards: never
            tooLarge: never
        }
        const published = await runRustProgram(program, [
            'publish',
            ...places,
            ...publishing,
            '--plan',
            record.id,
            '--time',
            time,
            '--device',
            DEVICE
        ])
        expect(published.exitCode, published.stderr).toBe(0)
        return toCanonicalJson({
            plan: record.plan,
            attachmentsRemoved: record.attachmentsRemoved,
            withheldCards: record.withheldCards,
            tooLarge: record.tooLarge
        })
    }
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

/** After each run: the plan, the content store and the keys of the attachment storage. */
interface Snapshot {
    readonly plan: string
    readonly store: Record<string, string>
    readonly storage: string[]
}

async function sequence(tool: Tool): Promise<Snapshot[]> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await mkdir(join(vault, 'Boards'), { recursive: true })
    const write = (nodes: Record<string, unknown>[]): Promise<void> =>
        writeFile(join(vault, BOARD), board(nodes))
    const snapshots: Snapshot[] = []
    const step = async (one: Step, time: string): Promise<void> => {
        const planned = await tool.run(vault, copy, one, time)
        snapshots.push({
            plan: planned,
            store: await storeOf(copy),
            storage: (await readdir(storageOf(copy))).sort()
        })
    }
    // 1. The three styles, a group with no style, and every image that never leaves.
    await write([
        group('cover', { background: MEADOW, backgroundStyle: 'cover' }),
        group('ratio', { background: MEADOW, backgroundStyle: 'ratio', color: '2' }),
        group('repeat', { background: MEADOW, backgroundStyle: 'repeat' }),
        group('plain', { background: PLAN_IMAGE }),
        ...REFUSED.map((file, index) => group(`r${String(index)}`, { background: file }))
    ])
    await step({ kind: 'plan', include: [BOARD] }, '2031-06-01T08:00:00Z')
    // 2. The author changes one image and removes another one: an edit.
    await write([
        group('cover', { background: PLAN_IMAGE, backgroundStyle: 'cover' }),
        group('ratio', { backgroundStyle: 'ratio' }),
        group('repeat', { background: MEADOW, backgroundStyle: 'repeat' })
    ])
    await step({ kind: 'plan' }, '2031-06-02T08:00:00Z')
    // 3. The image comes under a guard, and the plan holds the canvas: the
    //    stored canvas is rewritten and the key is withdrawn.
    await mkdir(join(vault, '90 Locked Shed/Attachments'), { recursive: true })
    await rename(join(vault, MEADOW), join(vault, '90 Locked Shed/Attachments/wide-meadow.png'))
    await step({ kind: 'plan', hold: [BOARD], accept: [BOARD] }, '2031-06-03T08:00:00Z')
    // 4. The technical update of the canvas, then its unpublish.
    await step({ kind: 'plan' }, '2031-06-04T08:00:00Z')
    await step({ kind: 'unpublish', path: BOARD }, '2031-06-05T08:00:00Z')
    return snapshots
}

describe('parity of the image behind a group (issue 179)', () => {
    test('both implementations write the same bytes and keep the same keys after each run', async () => {
        const [ts, rs] = await bothSidesAtOnce(
            () => sequence(viaTypeScript),
            () => sequence(viaRust)
        )

        expect(rs.length).toBe(ts.length)
        for (const [index, one] of ts.entries()) {
            const other = rs[index]
            expect(other?.plan, `run ${String(index + 1)}`).toBe(one.plan)
            expect(other?.storage, `run ${String(index + 1)}`).toEqual(one.storage)
            expect(Object.keys(other?.store ?? {}).sort()).toEqual(Object.keys(one.store).sort())
            for (const [name, text] of Object.entries(one.store)) {
                expect(other?.store[name], `run ${String(index + 1)}: ${name}`).toBe(text)
            }
        }
        // The first run keeps the images of the vault that may leave, and no other one.
        const first = ts[0]?.store[`canvases/${BOARD}`] ?? ''
        expect(first.match(/"background":/gu)?.length).toBe(4)
        for (const part of ['shed-key', 'seed-catalog', 'example.org', 'obsidian:', 'Bed layout']) {
            expect(JSON.stringify(ts[0]?.store), part).not.toContain(part)
        }
        expect(ts[0]?.storage.length).toBe(2)
        // The third run: the image under a guard is gone from the stored
        // canvas, and its key is withdrawn.
        expect(ts[2]?.store[`canvases/${BOARD}`]).not.toContain('meadow')
        expect(ts[2]?.store['withdrawn.json']).toContain('"keys"')
        expect(ts[4]?.storage).toEqual([])
    })
})
