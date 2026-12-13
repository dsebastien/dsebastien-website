import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
    copyFile,
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    symlink,
    writeFile
} from 'node:fs/promises'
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
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import { plan, publish, unpublish } from '../apps/plugin/src/publishing/tool.ts'
import { bothSidesAtOnce, buildRustProgram, runRustProgram } from './harness.ts'

// Attacks on the image behind a group (issue 179): the order of time of an
// image that a group shares with a note, a file card or another canvas, a
// change of its bytes, its move, a guard of the configuration, and the
// ignored paths. Each sequence runs through both implementations, which must
// write the same bytes, and the TypeScript result must keep no key of an image
// that no published entry uses and lose no key that one still uses.
// Invented names only.

setDefaultTimeout(900_000)

const DEVICE = 'garden-shed'
const BOARD = 'Boards/Shade map.canvas'
const OTHER = 'Boards/Sun map.canvas'
const NOTE = '50 Field guide/Text/Wide content.md'
const MEADOW = 'Attachments/wide-meadow.png'
const PLAN_IMAGE = 'Attachments/garden-plan.png'
const DENY = ['80 Templates', '90 Locked Shed']

let program: string

beforeAll(async () => {
    program = await buildRustProgram()
}, 900_000)

const box = { x: 0, y: 0, width: 400, height: 300 }
const group = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    type: 'group',
    label: `Group ${id}`,
    ...box,
    ...extra
})
const card = (id: string, file: string): Record<string, unknown> => ({
    id,
    type: 'file',
    file,
    x: 500,
    y: 0,
    width: 200,
    height: 100
})
const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })

type Step =
    | {
          readonly kind: 'plan'
          readonly include?: readonly string[]
          readonly hold?: readonly string[]
          readonly accept?: readonly string[]
      }
    | { readonly kind: 'unpublish'; readonly path: string }
    | { readonly kind: 'write'; readonly path: string; readonly text: string }
    | { readonly kind: 'copy'; readonly from: string; readonly to: string }
    | { readonly kind: 'move'; readonly from: string; readonly to: string }
    | { readonly kind: 'delete'; readonly path: string }
    | { readonly kind: 'configure'; readonly value: unknown }
    | { readonly kind: 'junction'; readonly target: string; readonly path: string }

const storageOf = (copy: string): string => join(dirname(copy), 'attachment-storage')

type Runner = (vault: string, copy: string, step: Step, time: string) => Promise<string>

const viaTypeScript: Runner = async (vault, copy, step, time) => {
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
    if (step.kind !== 'plan') return ''
    const planned = await plan(device, {
        include: step.include ?? [],
        hold: step.hold ?? [],
        accept: step.accept ?? []
    })
    await publish(device, planned.id, run)
    return toCanonicalJson({
        plan: planned.plan,
        attachmentsRemoved: planned.attachmentsRemoved,
        tooLarge: planned.tooLarge
    })
}

const viaRust: Runner = async (vault, copy, step, time) => {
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
    if (step.kind !== 'plan') return ''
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
        tooLarge: record.tooLarge
    })
}

async function git(cwd: string, ...args: string[]): Promise<void> {
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'ignore',
        stderr: 'pipe'
    })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) throw new Error(`git ${args.join(' ')} failed: ${errors}`)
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

interface Snapshot {
    readonly plan: string
    readonly store: Record<string, string>
    readonly storage: string[]
}

interface Result {
    readonly snapshots: Snapshot[]
    /** The key of each file of the vault, by its path, read before the sequence. */
    readonly keys: ReadonlyMap<string, string>
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

async function sequence(runner: Runner, steps: readonly Step[]): Promise<Result> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await mkdir(join(vault, 'Boards'), { recursive: true })
    const keys = new Map<string, string>()
    for (const path of [MEADOW, PLAN_IMAGE]) {
        keys.set(path, sha(await readFile(join(vault, path))))
    }
    const snapshots: Snapshot[] = []
    let day = 1
    for (const step of steps) {
        if (step.kind === 'write') {
            await mkdir(dirname(join(vault, step.path)), { recursive: true })
            await writeFile(join(vault, step.path), step.text)
            continue
        }
        if (step.kind === 'copy') {
            await copyFile(join(vault, step.from), join(vault, step.to))
            continue
        }
        if (step.kind === 'move') {
            await mkdir(dirname(join(vault, step.to)), { recursive: true })
            await rename(join(vault, step.from), join(vault, step.to))
            continue
        }
        if (step.kind === 'delete') {
            await rm(join(vault, step.path))
            continue
        }
        if (step.kind === 'junction') {
            await mkdir(dirname(join(vault, step.path)), { recursive: true })
            await symlink(join(vault, step.target), join(vault, step.path), 'junction')
            continue
        }
        if (step.kind === 'configure') {
            await writeFile(join(copy, 'configuration.json'), JSON.stringify(step.value))
            await git(copy, 'add', '--', 'configuration.json')
            await git(copy, 'commit', '--quiet', '--message', 'The configuration, by hand')
            await sealHead(copy)
            await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
            continue
        }
        const time = `2031-06-${String(day).padStart(2, '0')}T08:00:00Z`
        day += 1
        const planned = await runner(vault, copy, step, time)
        snapshots.push({
            plan: planned,
            store: await storeOf(copy),
            storage: (await readdir(storageOf(copy))).sort()
        })
    }
    return { snapshots, keys }
}

/** Runs both sides, checks that they write the same bytes, and gives the TypeScript side. */
async function bothSides(steps: readonly Step[]): Promise<Result> {
    const [ts, rs] = await bothSidesAtOnce(
        () => sequence(viaTypeScript, steps),
        () => sequence(viaRust, steps)
    )
    expect(rs.snapshots.length).toBe(ts.snapshots.length)
    for (const [index, one] of ts.snapshots.entries()) {
        const other = rs.snapshots[index]
        const run = `run ${String(index + 1)}`
        expect(other?.plan, run).toBe(one.plan)
        expect(other?.storage, run).toEqual(one.storage)
        expect(Object.keys(other?.store ?? {}).sort(), run).toEqual(Object.keys(one.store).sort())
        for (const [name, text] of Object.entries(one.store)) {
            expect(other?.store[name], `${run}: ${name}`).toBe(text)
        }
    }
    return ts
}

/** The key of a file of the vault, read before the sequence. */
function need(keys: ReadonlyMap<string, string>, path: string): string {
    const key = keys.get(path)
    if (key === undefined) throw new Error(`no key of ${path}`)
    return key
}

const stored = (snapshot: Snapshot | undefined, path: string): string =>
    snapshot?.store[`canvases/${path}`] ?? ''

describe.concurrent('attacks on the image behind a group: shared uses (issue 179)', () => {
    test('an image of a group and of a note: one use leaves, the key stays for the other', async () => {
        const { snapshots, keys } = await bothSides([
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            { kind: 'plan', include: [BOARD, NOTE] },
            { kind: 'write', path: BOARD, text: board([group('g')]) },
            { kind: 'plan' },
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            // A text of an earlier publication waits until the author names it (R108).
            { kind: 'plan', include: [BOARD] },
            { kind: 'unpublish', path: NOTE },
            { kind: 'unpublish', path: BOARD }
        ])
        const key = keys.get(MEADOW) ?? ''
        expect(snapshots[0]?.storage).toContain(key)
        // The group drops the image: the note still uses it.
        expect(snapshots[1]?.storage).toContain(key)
        expect(stored(snapshots[1], BOARD)).not.toContain('meadow')
        expect(snapshots[2]?.storage).toContain(key)
        expect(stored(snapshots[2], BOARD)).toContain(`"background": "${MEADOW}"`)
        // The note leaves: the group still uses it.
        expect(snapshots[3]?.storage).toContain(key)
        expect(stored(snapshots[3], BOARD)).toContain(`"background": "${MEADOW}"`)
        // Nothing uses it any more.
        expect(snapshots[4]?.storage).not.toContain(key)
    })

    test('an image of a group and of a file card of the same canvas: one item, and it leaves with the last use', async () => {
        const { snapshots, keys } = await bothSides([
            {
                kind: 'write',
                path: BOARD,
                text: board([group('g', { background: MEADOW }), card('c', MEADOW)])
            },
            { kind: 'plan', include: [BOARD] },
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            { kind: 'plan' },
            { kind: 'write', path: BOARD, text: board([group('g'), card('c', MEADOW)]) },
            { kind: 'plan' },
            { kind: 'write', path: BOARD, text: board([group('g')]) },
            { kind: 'plan' }
        ])
        const key = keys.get(MEADOW) ?? ''
        const entry = Object.entries(snapshots[0]?.store ?? {}).find(
            ([name, text]) => name.startsWith('manifest/') && text.includes(BOARD)
        )?.[1]
        expect((entry ?? '').match(/"link": "Attachments\/wide-meadow\.png"/gu)?.length).toBe(1)
        expect(snapshots[0]?.storage).toEqual([key])
        expect(snapshots[1]?.storage).toEqual([key])
        expect(snapshots[2]?.storage).toEqual([key])
        expect(snapshots[3]?.storage).toEqual([])
    })

    test('two canvases share an image: the unpublish of one keeps it for the other', async () => {
        const nodes = board([group('g', { background: MEADOW, backgroundStyle: 'ratio' })])
        const { snapshots, keys } = await bothSides([
            { kind: 'write', path: BOARD, text: nodes },
            { kind: 'write', path: OTHER, text: nodes },
            { kind: 'plan', include: [BOARD, OTHER] },
            { kind: 'unpublish', path: BOARD },
            { kind: 'unpublish', path: OTHER }
        ])
        const key = keys.get(MEADOW) ?? ''
        expect(snapshots[0]?.storage).toEqual([key])
        expect(snapshots[1]?.storage).toEqual([key])
        expect(stored(snapshots[1], OTHER)).toContain(`"background": "${MEADOW}"`)
        expect(snapshots[2]?.storage).toEqual([])
    })
})

describe.concurrent('attacks on the image behind a group: the order of time (issue 179)', () => {
    test('new bytes under the same name: the new key comes and the old one leaves', async () => {
        const { snapshots, keys } = await bothSides([
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            { kind: 'plan', include: [BOARD] },
            { kind: 'copy', from: PLAN_IMAGE, to: MEADOW },
            { kind: 'plan' }
        ])
        expect(snapshots[0]?.storage).toEqual([need(keys, MEADOW)])
        expect(snapshots[1]?.storage).toEqual([need(keys, PLAN_IMAGE)])
    })

    test('the image moves away (no journal): no key stays public for a file that is gone', async () => {
        const { snapshots, keys } = await bothSides([
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            { kind: 'plan', include: [BOARD] },
            { kind: 'move', from: MEADOW, to: 'Attachments/meadow-moved.png' },
            { kind: 'plan' }
        ])
        expect(snapshots[0]?.storage).toEqual([need(keys, MEADOW)])
        // Record what happens: the stored canvas and the storage after the move.
        const after = snapshots[1]
        expect(stored(after, BOARD)).not.toContain('"background"')
        expect(after?.storage).toEqual([])
    })

    test('the deny list grows to the folder of the image: the stored canvas loses it and the key is withdrawn', async () => {
        const { snapshots, keys } = await bothSides([
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            { kind: 'plan', include: [BOARD] },
            { kind: 'configure', value: { denyList: [...DENY, 'Attachments'] } },
            { kind: 'plan', accept: [BOARD] }
        ])
        const key = keys.get(MEADOW) ?? ''
        const after = snapshots[1]
        expect(JSON.stringify(after?.store[`canvases/${BOARD}`] ?? '')).not.toContain('meadow')
        expect(after?.storage).not.toContain(key)
        expect(after?.store['withdrawn.json'] ?? '').toContain(key)
    })

    test('the canvas on the ignored paths and off again: the image comes back', async () => {
        const { snapshots, keys } = await bothSides([
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            { kind: 'plan', include: [BOARD] },
            { kind: 'configure', value: { denyList: DENY, ignoredPaths: [BOARD] } },
            { kind: 'plan', accept: [BOARD] },
            { kind: 'configure', value: { denyList: DENY, ignoredPaths: [] } },
            { kind: 'plan', include: [BOARD] }
        ])
        const key = keys.get(MEADOW) ?? ''
        expect(snapshots[1]?.storage).toEqual([])
        expect(snapshots[2]?.storage).toEqual([key])
        expect(stored(snapshots[2], BOARD)).toContain(`"background": "${MEADOW}"`)
    })

    test('unpublish and publish again: the image comes back', async () => {
        const { snapshots, keys } = await bothSides([
            { kind: 'write', path: BOARD, text: board([group('g', { background: MEADOW })]) },
            { kind: 'plan', include: [BOARD] },
            { kind: 'unpublish', path: BOARD },
            { kind: 'plan', include: [BOARD] }
        ])
        expect(snapshots[1]?.storage).toEqual([])
        expect(snapshots[2]?.storage).toEqual([need(keys, MEADOW)])
        expect(stored(snapshots[2], BOARD)).toContain(`"background": "${MEADOW}"`)
    })
})

const LOCKED = '90 Locked Shed/Attachments/shed-key.png'

describe.concurrent('attacks on the image behind a group: the forms of a path (issue 179)', () => {
    test('no other spelling of a path, no twin and no junction takes a file out', async () => {
        const nfd = 'Attachments/cafe\u0301-meadow.png'
        const forms = [
            'Attachments//wide-meadow.png',
            'Attachments\\wide-meadow.png',
            './Attachments/wide-meadow.png',
            'Attachments/wide-meadow.png.',
            'Attachments/wide-meadow.png ',
            'Attachments/wide-meadow.png#part',
            'Attachments/wide-meadow.png|alias',
            'Attachments/wide%2Dmeadow.png',
            'Attachments/wide-meadow.PNG',
            ' Attachments/wide-meadow.png',
            // A twin of a file of the deny list, through a no-break space.
            '90\u00a0Locked Shed/Attachments/shed-key.png',
            // A twin of a public image, through the decomposed form.
            nfd,
            // A junction to a folder of the deny list.
            'Attachments/Shed link/shed-key.png'
        ]
        const { snapshots, keys } = await bothSides([
            { kind: 'copy', from: MEADOW, to: 'Attachments/caf\u00e9-meadow.png' },
            { kind: 'copy', from: PLAN_IMAGE, to: nfd },
            { kind: 'write', path: '90\u00a0Locked Shed/Attachments/.keep', text: '' },
            { kind: 'copy', from: LOCKED, to: '90\u00a0Locked Shed/Attachments/shed-key.png' },
            {
                kind: 'junction',
                target: '90 Locked Shed/Attachments',
                path: 'Attachments/Shed link'
            },
            {
                kind: 'write',
                path: BOARD,
                text: board([
                    // A control: the plain path of a public image stays.
                    group('control', { background: MEADOW }),
                    ...forms.map((file, index) => group(`f${String(index)}`, { background: file }))
                ])
            },
            { kind: 'plan', include: [BOARD] }
        ])
        const after = snapshots[0]
        const text = stored(after, BOARD)
        expect(text.match(/"background":/gu)).toEqual(['"background":'])
        expect(text).toContain(`"background": "${MEADOW}"`)
        expect(after?.storage).toEqual([need(keys, MEADOW)])
        expect(JSON.stringify(after?.store)).not.toContain('shed-key')
        expect(keys.size).toBe(2)
    })
})
