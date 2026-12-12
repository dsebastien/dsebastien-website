import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    copyFixtureVault,
    gitEnvironment,
    makeContentStoreCopy,
    makeMemoryStores,
    memoryGit,
    sealHead,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import { plan, publish, unpublish } from './tool.ts'
import type { Device } from './ports.ts'

// The image behind a group (issue 179, D10, rule 9 of "The cleaned canvas"):
// an attachment of the canvas, with the guards of an attachment of a note,
// and the order of time of its removal. The Rust program runs the same
// scenarios (`cli/tests/canvas_group_image.rs`), and
// `parity/canvas-group-image.spec.ts` compares the two. Invented names only.

setDefaultTimeout(120_000)

const RUN = { time: '2031-06-01T08:00:00Z', device: 'garden-shed', face: 'plugin' } as const
const LATER = { ...RUN, time: '2031-06-02T08:00:00Z' } as const
const BOARD = 'Boards/Shade map.canvas'
const MEADOW = 'Attachments/wide-meadow.png'
const PLAN_IMAGE = 'Attachments/garden-plan.png'
const LOCKED_IMAGE = '90 Locked Shed/Attachments/shed-key.png'
const DENY = ['80 Templates', '90 Locked Shed']

const box = { x: 0, y: 0, width: 400, height: 300 }
const group = (id: string, extra: Record<string, unknown>): Record<string, unknown> => ({
    id,
    type: 'group',
    label: `Group ${id}`,
    ...box,
    ...extra
})
const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })
const THREE_STYLES = board([
    group('cover', { background: MEADOW, backgroundStyle: 'cover' }),
    group('ratio', { background: MEADOW, backgroundStyle: 'ratio' }),
    group('repeat', { background: MEADOW, backgroundStyle: 'repeat' }),
    group('locked', { background: LOCKED_IMAGE, backgroundStyle: 'cover' })
])

/** Each image behind a group that never leaves the vault, and why. */
const REFUSED: readonly (readonly [string, string])[] = [
    ['a folder of the deny list', LOCKED_IMAGE],
    ['a file that is not an image', 'Attachments/seed-catalog.pdf'],
    ['a note', '10 Garden/Compost basics.md'],
    ['a canvas', '50 Field guide/Bed layout.canvas'],
    ['a missing file', 'Attachments/no such image.png'],
    ['a hidden file', '.trash/old-meadow.png'],
    ['a parent folder', '../Attachments/wide-meadow.png'],
    ['a parent folder inside', 'Attachments/../Attachments/wide-meadow.png'],
    ['a leading slash', '/Attachments/wide-meadow.png'],
    ['an http address', 'http://example.org/wide-meadow.png'],
    ['an https address', 'https://example.org/wide-meadow.png'],
    ['a file address', 'file:///Attachments/wide-meadow.png'],
    ['an obsidian address', 'obsidian://open?file=Attachments%2Fwide-meadow.png'],
    ['a folder in another letter case', 'attachments/wide-meadow.png'],
    ['a name in another letter case', 'Attachments/Wide-meadow.png'],
    ['an empty path', '']
]

async function setUp(
    stores: TestStores,
    text: string
): Promise<{ vault: string; copy: string; device: Device }> {
    const vault = await copyFixtureVault(stores)
    await mkdir(join(vault, 'Boards'), { recursive: true })
    await writeFile(join(vault, BOARD), text)
    await mkdir(join(vault, '.trash'), { recursive: true })
    await writeFile(join(vault, '.trash/old-meadow.png'), await readFile(join(vault, MEADOW)))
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

/** Every file of a folder, by its path with slashes, with its text, the git folder aside. */
async function filesOf(folder: string): Promise<Map<string, string>> {
    const found = new Map<string, string>()
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name)
        const name = path.slice(folder.length + 1).replaceAll('\\', '/')
        if (entry.isFile() && !name.startsWith('.git/')) {
            found.set(name, await readFile(path, 'utf8'))
        }
    }
    return found
}

/** The key of a file of the fixture vault in the attachment storage. */
async function keyOf(vault: string, path: string): Promise<string> {
    return createHash('sha256')
        .update(await readFile(join(vault, path)))
        .digest('hex')
}

/** The names of the attachment storage. */
async function storage(stores: TestStores): Promise<string[]> {
    return (await readdir(stores.attachmentStorage)).sort()
}

interface StoredGroup {
    id: string
    type: string
    label?: string
    background?: string
    backgroundStyle?: string
}

async function storedNodes(copy: string): Promise<StoredGroup[]> {
    const text = (await filesOf(copy)).get(`canvases/${BOARD}`)
    if (text === undefined) throw new Error('the canvas is not in the store')
    return (JSON.parse(text) as { nodes: StoredGroup[] }).nodes
}

/** The manifest entry of the canvas, or `undefined`. */
async function entryOf(copy: string): Promise<Record<string, unknown> | undefined> {
    for (const [name, text] of await filesOf(copy)) {
        if (name.startsWith('manifest/') && text.includes(`"path": ${JSON.stringify(BOARD)}`)) {
            return JSON.parse(text) as Record<string, unknown>
        }
    }
    return undefined
}

async function git(cwd: string, ...args: string[]): Promise<void> {
    // A copy or a content store in memory answers as git (issue 247).
    if ((await memoryGit(['-C', cwd, ...args])) !== undefined) {
        return
    }
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'ignore',
        stderr: 'pipe'
    })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) throw new Error(`git ${args.join(' ')} failed: ${errors}`)
}

/** The author writes the configuration by hand: a sealed commit, pushed. */
async function configure(copy: string, value: unknown): Promise<void> {
    await writeFile(join(copy, 'configuration.json'), JSON.stringify(value))
    await git(copy, 'add', '--', 'configuration.json')
    await git(copy, 'commit', '--quiet', '--message', 'The configuration, by hand')
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

describe('the image behind a group (issue 179)', () => {
    test('leaves the vault as an attachment of the canvas, in the three styles; an image of the deny list does not', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, THREE_STYLES)

        const planned = await plan(device, { include: [BOARD] })
        await publish(device, planned.id, RUN)

        expect(planned.plan.publish).toEqual([BOARD])
        // The image of a group is no card: the plan counts no withheld card.
        expect(planned.withheldCards).toEqual([])
        const nodes = await storedNodes(copy)
        expect(nodes.map((node) => [node.id, node.background, node.backgroundStyle])).toEqual([
            ['cover', MEADOW, 'cover'],
            ['ratio', MEADOW, 'ratio'],
            ['repeat', MEADOW, 'repeat'],
            ['locked', undefined, undefined]
        ])
        expect(nodes[3]).toEqual({ ...box, id: 'locked', type: 'group', label: 'Group locked' })
        const key = await keyOf(vault, MEADOW)
        const entry = await entryOf(copy)
        expect(entry?.['attachments']).toEqual([
            expect.objectContaining({
                link: MEADOW,
                path: MEADOW,
                hash: `sha256:${key}`,
                width: 2400,
                height: 300
            })
        ])
        expect(await storage(stores)).toEqual([key])
        const everything = [...(await filesOf(copy))].map(([name, text]) => name + text).join('\n')
        expect(everything).not.toContain('shed-key')
        expect(everything).not.toContain('Locked Shed/Attachments')
        expect(everything).not.toContain(await keyOf(vault, LOCKED_IMAGE))
    })

    test.each(REFUSED.map(([why, file]) => [why, file] as const))(
        'never leaves the vault from %s: the group shows with no image',
        async (_why, file) => {
            await using stores = await makeMemoryStores()
            const { copy, device } = await setUp(
                stores,
                board([group('g', { background: file, backgroundStyle: 'ratio' })])
            )

            const planned = await plan(device, { include: [BOARD] })
            await publish(device, planned.id, RUN)

            expect(planned.plan.publish).toEqual([BOARD])
            expect(await storedNodes(copy)).toEqual([
                { ...box, id: 'g', type: 'group', label: 'Group g' }
            ])
            expect((await entryOf(copy))?.['attachments']).toEqual([])
            expect(await storage(stores)).toEqual([])
            const everything = [...(await filesOf(copy))]
                .map(([name, text]) => name + text)
                .join('\n')
            for (const part of [
                'meadow',
                'seed-catalog',
                'shed-key',
                'example.org',
                'Bed layout'
            ]) {
                expect(everything).not.toContain(part)
            }
        }
    )

    test('an image above the size limit holds the canvas, as an image of a card does', async () => {
        await using stores = await makeMemoryStores()
        const huge = 'Attachments/huge-field.png'
        const { vault, copy, device } = await setUp(
            stores,
            board([group('g', { background: huge })])
        )
        await writeFile(join(vault, huge), '')
        await truncate(join(vault, huge), 101 * 1024 * 1024)

        const planned = await plan(device, { include: [BOARD] })
        await publish(device, planned.id, RUN)

        expect(planned.plan.publish).toEqual([])
        expect(planned.tooLarge).toEqual([{ file: huge, path: BOARD, size: 101 * 1024 * 1024 }])
        expect((await filesOf(copy)).has(`canvases/${BOARD}`)).toBe(false)
        expect(await storage(stores)).toEqual([])
    })
})

describe('the image behind a group: the order of time (issue 179)', () => {
    async function published(
        stores: TestStores
    ): Promise<{ vault: string; copy: string; device: Device; key: string }> {
        const setup = await setUp(stores, THREE_STYLES)
        await publish(setup.device, (await plan(setup.device, { include: [BOARD] })).id, RUN)
        const key = await keyOf(setup.vault, MEADOW)
        expect(await storage(stores)).toEqual([key])
        return { ...setup, key }
    }

    test('the author removes the image: the update takes it off the store and the storage, with no withdrawn key', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device, key } = await published(stores)
        await writeFile(join(vault, BOARD), board([group('cover', {})]))

        const planned = await plan(device, { include: [] })
        expect(planned.plan.update).toEqual([BOARD])
        expect(planned.attachmentsRemoved).toEqual([{ key, path: MEADOW }])
        await publish(device, planned.id, LATER)

        expect((await entryOf(copy))?.['attachments']).toEqual([])
        expect(JSON.stringify(await storedNodes(copy))).not.toContain('meadow')
        expect(await storage(stores)).toEqual([])
        expect((await filesOf(copy)).has('withdrawn.json')).toBe(false)
    })

    test('the author changes the image: the new one comes, the old one leaves', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device, key } = await published(stores)
        await writeFile(
            join(vault, BOARD),
            board([group('cover', { background: PLAN_IMAGE, backgroundStyle: 'cover' })])
        )

        const planned = await plan(device, { include: [] })
        expect(planned.attachmentsRemoved).toEqual([{ key, path: MEADOW }])
        await publish(device, planned.id, LATER)

        const next = await keyOf(vault, PLAN_IMAGE)
        expect((await storedNodes(copy))[0]?.background).toBe(PLAN_IMAGE)
        expect((await entryOf(copy))?.['attachments']).toEqual([
            expect.objectContaining({ link: PLAN_IMAGE, hash: `sha256:${next}` })
        ])
        expect(await storage(stores)).toEqual([next])
        expect((await filesOf(copy)).has('withdrawn.json')).toBe(false)
    })

    test('an unpublish of the canvas takes the image off the store and the storage', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await published(stores)

        await unpublish(device, [BOARD], LATER)

        const entry = await entryOf(copy)
        expect(entry?.['state']).toBe('unpublished')
        expect(entry?.['attachments']).toEqual([])
        expect((await filesOf(copy)).has(`canvases/${BOARD}`)).toBe(false)
        expect(await storage(stores)).toEqual([])
        expect((await filesOf(copy)).has('withdrawn.json')).toBe(false)
    })

    test('a canvas on the ignored paths: its forced removal takes the image too', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await published(stores)
        await configure(copy, { denyList: DENY, ignoredPaths: [BOARD] })

        const planned = await plan(device, { include: [], accept: [BOARD] })
        expect(planned.plan.forcedRemove).toEqual([BOARD])
        await publish(device, planned.id, LATER)

        expect(await entryOf(copy)).toBeUndefined()
        const store = await filesOf(copy)
        for (const [name, text] of store) {
            if (name !== 'configuration.json' && name !== 'edits.json') {
                expect(text, name).not.toContain('meadow')
            }
        }
        expect(await storage(stores)).toEqual([])
    })

    test.each([
        ['updated by the plan', [] as string[]],
        ['held by the plan', [BOARD]]
    ])(
        'an image that comes under a guard leaves the stored canvas and its key is withdrawn (canvas %s)',
        async (_how, hold) => {
            await using stores = await makeMemoryStores()
            const { vault, copy, device, key } = await published(stores)
            await mkdir(join(vault, '90 Locked Shed/Attachments'), { recursive: true })
            await rename(
                join(vault, MEADOW),
                join(vault, '90 Locked Shed/Attachments/wide-meadow.png')
            )

            const planned = await plan(device, { include: [], hold })
            await publish(device, planned.id, LATER)

            expect(await storedNodes(copy)).toEqual(
                ['cover', 'ratio', 'repeat', 'locked'].map((id) => ({
                    ...box,
                    id,
                    type: 'group',
                    label: `Group ${id}`
                }))
            )
            expect((await entryOf(copy))?.['attachments']).toEqual([])
            expect(await storage(stores)).toEqual([])
            expect(JSON.parse((await filesOf(copy)).get('withdrawn.json') ?? '{}')).toEqual({
                keys: [key]
            })
        }
    )

    test('an image deleted from the vault stays with the canvas that is not updated', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device, key } = await published(stores)
        await rm(join(vault, MEADOW))

        const planned = await plan(device, { include: [], hold: [BOARD] })
        await publish(device, planned.id, LATER)

        expect((await storedNodes(copy))[0]?.background).toBe(MEADOW)
        expect(await storage(stores)).toEqual([key])
    })
})
