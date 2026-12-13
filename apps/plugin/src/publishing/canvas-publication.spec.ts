import { describe, expect, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    copyFixtureVault,
    makeContentStoreCopy,
    makeMemoryStores,
    rejectionOf,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import { plan, publish, status, takedown, unpublish } from './tool.ts'
import type { Device } from './ports.ts'

// The publication of a canvas (R129, issue 161), through the operations of
// the tool on a copy of the fixture vault: the cleaned canvas and its entry,
// the withheld cards in the plan, a canvas that is not JSON, the unpublish,
// the takedown and the forced removal. The Rust program runs the same
// scenarios (`cli/tests/canvas.rs`), and `parity/publication-canvas.spec.ts`
// compares the two.

const RUN = { time: '2031-04-01T08:00:00Z', device: 'garden-shed', face: 'plugin' } as const
const LATER = { ...RUN, time: '2031-04-02T08:00:00Z' } as const
const BOARD = 'Boards/Beds board.canvas'
const COMPOST = '10 Garden/Compost basics.md'
const DRAFT = '10 Garden/Winter plan (draft).md'
const ALARM = '90 Locked Shed/Greenhouse alarm code.md'
const DISPUTE = '10 Garden/Neighbour dispute.md'
const MISSING = '10 Garden/A note that does not exist.md'
const IMAGE = 'Attachments/garden-plan.png'
const LOCKED_IMAGE = '90 Locked Shed/Attachments/shed-key.png'
/** The words of the board that only a note that is not published, a guard or a plugin hold. */
const SECRETS = [
    'Winter plan',
    'A heading of the draft',
    'Greenhouse alarm',
    'Neighbour dispute',
    'does not exist',
    'Locked Shed',
    'shed-key',
    'mindmap',
    'pluginData'
]

/** An invented board with a card of each kind and a card of each kind of note that is not published. */
const BOARD_TEXT = `${JSON.stringify({
    nodes: [
        {
            id: 'g1',
            type: 'group',
            label: 'North bed',
            background: LOCKED_IMAGE,
            x: -40,
            y: -40,
            width: 900,
            height: 700
        },
        {
            id: 't1',
            type: 'text',
            text: 'Sow the beans after the [[Compost basics]].\r\nWater twice a week.',
            x: 0,
            y: 0,
            width: 300,
            height: 120
        },
        {
            id: 'f1',
            type: 'file',
            file: COMPOST,
            subpath: '#Compost basics',
            x: 400,
            y: 0,
            width: 300,
            height: 200
        },
        {
            id: 'f2',
            type: 'file',
            file: DRAFT,
            subpath: '#A heading of the draft',
            x: 0,
            y: 200,
            width: 300,
            height: 200,
            color: '3'
        },
        { id: 'f3', type: 'file', file: ALARM, x: 400, y: 250, width: 200, height: 100 },
        { id: 'f4', type: 'file', file: DISPUTE, x: 0, y: 450, width: 200, height: 100 },
        { id: 'f5', type: 'file', file: MISSING, x: 250, y: 450, width: 200, height: 100 },
        { id: 'f6', type: 'file', file: IMAGE, x: 500, y: 450, width: 200, height: 150 },
        { id: 'f7', type: 'file', file: LOCKED_IMAGE, x: 700, y: 450, width: 100, height: 100 },
        { id: 'p1', type: 'mindmap', file: DRAFT, x: 0, y: 0, width: 10, height: 10 },
        {
            id: 'l1',
            type: 'link',
            url: 'https://example.org/seed-swap',
            x: 800,
            y: 0,
            width: 200,
            height: 100,
            pluginData: DRAFT
        }
    ],
    edges: [
        { id: 'e1', fromNode: 't1', toNode: 'f2', label: 'the plan of the winter', toEnd: 'arrow' },
        { id: 'e2', fromNode: 'f1', fromSide: 'bottom', toNode: 'f6', toSide: 'top' },
        { id: 'e3', fromNode: 't1', toNode: 'p1' }
    ],
    pluginData: { lastOpened: DRAFT }
})}\n`

interface Setup {
    stores: TestStores
    vault: string
    copy: string
    device: Device
}

async function setUp(stores: TestStores): Promise<Setup> {
    const vault = await copyFixtureVault(stores)
    await mkdir(join(vault, 'Boards'), { recursive: true })
    await writeFile(join(vault, BOARD), BOARD_TEXT)
    const copy = await makeContentStoreCopy(stores)
    return {
        stores,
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

/** The manifest entry of a path in the copy, as data. */
async function entryOf(copy: string, path: string): Promise<Record<string, unknown> | undefined> {
    for (const [name, text] of await filesOf(copy)) {
        if (name.startsWith('manifest/')) {
            const entry = JSON.parse(text) as Record<string, unknown>
            if (entry['path'] === path) {
                return entry
            }
        }
    }
    return undefined
}

describe('the publication of a canvas', () => {
    test('writes the cleaned canvas and an entry with no aliases, and leaves the canvas as it is in the vault', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores)

        // The queue lists no canvas before issue 164; a plan takes one by its path.
        expect((await status(device)).new).not.toContain(BOARD)
        const planned = await plan(device, { include: [BOARD, COMPOST] })
        expect(planned.plan.publish).toEqual([COMPOST, BOARD])
        const report = await publish(device, planned.id, RUN)
        expect(report.published).toEqual([COMPOST, BOARD])

        const cleaned = await readFile(join(copy, 'canvases', BOARD), 'utf8')
        const board = JSON.parse(cleaned) as { nodes: Record<string, unknown>[]; edges: unknown[] }
        expect(board.nodes.map((node) => [node['id'], node['type']])).toEqual([
            ['g1', 'group'],
            ['t1', 'text'],
            ['f1', 'file'],
            ['f2', 'withheld'],
            ['f3', 'withheld'],
            ['f4', 'withheld'],
            ['f5', 'withheld'],
            ['f6', 'file'],
            ['f7', 'withheld'],
            ['l1', 'link']
        ])
        expect(board.nodes[3]).toEqual({
            color: '3',
            height: 200,
            id: 'f2',
            type: 'withheld',
            width: 300,
            x: 0,
            y: 200
        })
        expect(board.nodes[1]?.['text']).toBe(
            'Sow the beans after the [[Compost basics]].\nWater twice a week.'
        )
        expect(board.edges).toEqual([
            {
                fromNode: 't1',
                id: 'e1',
                label: 'the plan of the winter',
                toEnd: 'arrow',
                toNode: 'f2'
            },
            { fromNode: 'f1', fromSide: 'bottom', id: 'e2', toNode: 'f6', toSide: 'top' }
        ])

        const entry = await entryOf(copy, BOARD)
        expect(entry).toBeDefined()
        expect(Object.keys(entry ?? {}).sort()).toEqual([
            'attachments',
            'cleanedHash',
            'cleaningVersion',
            'fingerprints',
            'firstPublished',
            'formerPaths',
            'id',
            'lastPublished',
            'links',
            'path',
            'sourceHash',
            'state'
        ])
        expect(entry?.['cleaningVersion']).toBe(1)
        expect(entry?.['links']).toEqual([
            { link: '10 Garden/Compost basics.md', path: COMPOST },
            { link: 'Compost basics', path: COMPOST }
        ])
        expect((entry?.['attachments'] as { link: string }[]).map((item) => item.link)).toEqual([
            IMAGE
        ])
        expect(entry?.['sourceHash']).toBe(
            `sha256:${new Bun.CryptoHasher('sha256').update(BOARD_TEXT).digest('hex')}`
        )
        // The fingerprint of a canvas is its source hash (issue 163).
        expect(entry?.['fingerprints']).toEqual({
            hashes: [entry?.['sourceHash']],
            ignoredProperties: ['created', 'updated']
        })
        // The tool never writes into a canvas: no state property.
        expect(await readFile(join(vault, BOARD), 'utf8')).toBe(BOARD_TEXT)
    })

    // The heart of issue 161: no path, no heading, no title and no text of a
    // note that is not published, under a guard or missing, and no key or
    // node kind of a plugin, reaches the content store through a canvas.
    test('puts nothing of a withheld card, of a group image or of a plugin into the content store', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores)

        const planned = await plan(device, { include: [BOARD] })
        await publish(device, planned.id, RUN)

        const files = await filesOf(copy)
        const ofBoard = [
            files.get(`canvases/${BOARD}`) ?? '',
            JSON.stringify(await entryOf(copy, BOARD))
        ]
        expect(ofBoard[0]).not.toBe('')
        for (const text of ofBoard) {
            for (const secret of SECRETS) {
                expect(text).not.toContain(secret)
            }
            expect(text).not.toContain('background')
        }
    })

    test('lists the withheld cards of each canvas in the plan, and never in the stored plan', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores)

        const planned = await plan(device, { include: [BOARD] })

        expect(planned.withheldCards).toEqual([
            {
                path: BOARD,
                addresses: [],
                cards: 6,
                files: [MISSING, DISPUTE, DRAFT, ALARM, LOCKED_IMAGE, COMPOST].sort((one, two) =>
                    one < two ? -1 : one > two ? 1 : 0
                )
            }
        ])
        expect(planned.heldCanvases).toEqual([])
        const stored = await readFile(
            join(copy, '.git', 'vault-publish', 'plans', `${planned.id}.json`),
            'utf8'
        )
        expect(stored).toContain(BOARD)
        for (const secret of SECRETS) {
            expect(stored).not.toContain(secret)
        }
        expect(stored).not.toContain('withheld')
    })

    test('withholds no card of a note that the same plan publishes', async () => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores)

        const planned = await plan(device, { include: [BOARD, COMPOST] })

        expect(planned.withheldCards[0]?.files).not.toContain(COMPOST)
        expect(planned.withheldCards[0]?.cards).toBe(5)
    })

    test('holds a canvas that is not JSON with a reason, and publishes the other notes', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores)
        await writeFile(join(vault, 'Boards', 'Broken.canvas'), '{"nodes": [')
        await writeFile(
            join(vault, 'Boards', 'Odd.canvas'),
            '{"nodes": [{"id": "a", "type": "text", "text": "", "x": 0.5, "y": 0, "width": 1, "height": 1}]}'
        )

        const planned = await plan(device, {
            include: ['Boards/Broken.canvas', 'Boards/Odd.canvas', COMPOST]
        })

        expect(planned.heldCanvases.map((held) => held.path)).toEqual([
            'Boards/Broken.canvas',
            'Boards/Odd.canvas'
        ])
        expect(planned.heldCanvases[0]?.reason).toContain('not JSON')
        expect(planned.plan.publish).toEqual([COMPOST])
        const report = await publish(device, planned.id, RUN)
        expect(report.published).toEqual([COMPOST])
        expect([...(await filesOf(copy)).keys()].some((name) => name.startsWith('canvases/'))).toBe(
            false
        )
    })

    test('holds a canvas whose address a note keeps', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device } = await setUp(stores)
        await writeFile(join(vault, `${BOARD}.md`), '# Beds board\n')

        const planned = await plan(device, { include: [BOARD] })

        expect(planned.heldCanvases.map((held) => held.path)).toEqual([BOARD])
        expect(planned.plan.publish).toEqual([])
    })

    test('refuses a name that ends in .canvas in another letter case', async () => {
        await using stores = await makeMemoryStores()
        const { vault, device } = await setUp(stores)
        await writeFile(join(vault, 'Boards', 'Wall.CANVAS'), BOARD_TEXT)

        expect((await status(device)).new).not.toContain('Boards/Wall.CANVAS')
        expect(await rejectionOf(plan(device, { include: ['Boards/Wall.CANVAS'] }))).toContain(
            'is not a note or a canvas'
        )
    })
})

describe('the removal of a canvas', () => {
    test('an unpublish removes the cleaned canvas and keeps the entry as unpublished', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)

        const report = await unpublish(device, [BOARD], LATER)

        expect(report.removed).toEqual([BOARD])
        expect((await filesOf(copy)).has(`canvases/${BOARD}`)).toBe(false)
        expect((await entryOf(copy, BOARD))?.['state']).toBe('unpublished')
    })

    test('a takedown removes the cleaned canvas and leaves a gone entry with its paths only', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        const published = await entryOf(copy, BOARD)

        const report = await takedown(device, [BOARD], LATER)

        expect(report.takenDown).toEqual([BOARD])
        expect((await filesOf(copy)).has(`canvases/${BOARD}`)).toBe(false)
        // Its address answers 410 (issue 224): no alias key, no link, no attachment.
        const gone = await entryOf(copy, BOARD)
        expect(gone).toMatchObject({ state: 'unpublished', links: [], attachments: [] })
        expect(gone?.['id']).not.toBe(published?.['id'])
        expect(gone !== undefined && 'aliases' in gone).toBe(false)
    })

    test('a canvas moved into a folder of the deny list is a forced removal', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        await rename(join(vault, BOARD), join(vault, '90 Locked Shed', 'Beds board.canvas'))

        const planned = await plan(device, { include: [] })
        expect(planned.plan.forcedRemove).toEqual([BOARD])
        const report = await publish(device, planned.id, LATER)

        expect(report.forcedRemoved).toEqual([BOARD])
        expect((await filesOf(copy)).has(`canvases/${BOARD}`)).toBe(false)
        expect(await entryOf(copy, BOARD)).toBeUndefined()
    })

    test('a takedown of a note withholds its card when the canvas is gone from the vault', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        await rm(join(vault, BOARD))

        await takedown(device, [COMPOST], LATER)

        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(stored).toContain('"id": "f1"')
        expect(stored).not.toContain('"file": "10 Garden/Compost basics.md"')
        expect(stored).not.toContain('#Compost basics')
    })

    test('an unpublish of a note withholds its card in the stored canvas, in the same run', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)

        await unpublish(device, [COMPOST], LATER)

        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        const board = JSON.parse(stored) as { nodes: Record<string, unknown>[] }
        expect(board.nodes.find((node) => node['id'] === 'f1')).toEqual({
            height: 200,
            id: 'f1',
            type: 'withheld',
            width: 300,
            x: 400,
            y: 0
        })
        expect(stored).not.toContain('"file": "10 Garden/Compost basics.md"')
        const entry = await entryOf(copy, BOARD)
        expect(entry?.['links']).toEqual([{ link: 'Compost basics', path: COMPOST }])
        expect(entry?.['lastPublished']).toBe(RUN.time)
    })
})

// Point 4 of the second round: an image that only a canvas uses, whose card
// is withheld later because the image moves into a folder of the deny list.
// Its key must leave the attachment storage and go into withdrawn.json, as
// the key of an image that only a note used, also when the canvas is held.
describe('an image that only a canvas uses', () => {
    const ONLY = 'Attachments/canvas-only.png'
    const ONLY_TEXT = `${JSON.stringify({
        nodes: [{ id: 'i1', type: 'file', file: ONLY, x: 0, y: 0, width: 100, height: 100 }],
        edges: []
    })}\n`
    const ONLY_BOARD = 'Boards/Only image.canvas'

    for (const held of [false, true]) {
        test(`leaves the storage and goes into withdrawn.json when it comes under a guard${held ? ', the canvas held' : ''}`, async () => {
            await using stores = await makeMemoryStores()
            const { vault, copy, device } = await setUp(stores)
            await writeFile(join(vault, ONLY_BOARD), ONLY_TEXT)
            // Invented bytes, not those of another file of the vault.
            const image = await readFile(join(vault, IMAGE))
            const bytes = Buffer.concat([image, Buffer.from('canvas only')])
            await writeFile(join(vault, ONLY), bytes)
            const key = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
            await publish(device, (await plan(device, { include: [ONLY_BOARD] })).id, RUN)
            expect(await readdir(stores.attachmentStorage)).toContain(key)

            await rename(join(vault, ONLY), join(vault, '90 Locked Shed', 'canvas-only.png'))
            const planned = await plan(
                device,
                held ? { include: [], hold: [ONLY_BOARD] } : { include: [] }
            )
            await publish(device, planned.id, LATER)

            expect(await readdir(stores.attachmentStorage)).not.toContain(key)
            const files = await filesOf(copy)
            expect(files.get('withdrawn.json') ?? '').toContain(key)
            expect(files.get(`canvases/${ONLY_BOARD}`) ?? '').not.toContain(ONLY)
            expect(JSON.stringify(await entryOf(copy, ONLY_BOARD))).not.toContain(key)
        })
    }
})
