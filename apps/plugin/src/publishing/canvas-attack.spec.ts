import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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

// The attack review of issue 161: the ways to get a path, a heading or a text
// of a note that is not published, or under a guard, into the content store
// through a canvas. Invented names only.

setDefaultTimeout(120_000)

const RUN = { time: '2031-04-01T08:00:00Z', device: 'garden-shed', face: 'plugin' } as const
const LATER = { ...RUN, time: '2031-04-02T08:00:00Z' } as const
const LATEST = { ...RUN, time: '2031-04-03T08:00:00Z' } as const
const BOARD = 'Boards/Attack.canvas'
const COMPOST = '10 Garden/Compost basics.md'
const DRAFT = '10 Garden/Winter plan (draft).md'
const ALARM = '90 Locked Shed/Greenhouse alarm code.md'
const DISPUTE = '10 Garden/Neighbour dispute.md'
const LOCKED_IMAGE = '90 Locked Shed/Attachments/shed-key.png'

interface Setup {
    stores: TestStores
    vault: string
    copy: string
    device: Device
}

async function setUp(stores: TestStores, boards: Record<string, string> = {}): Promise<Setup> {
    const vault = await copyFixtureVault(stores)
    await mkdir(join(vault, 'Boards'), { recursive: true })
    for (const [path, text] of Object.entries(boards)) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), text)
    }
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

/** Every file of the content store: its name, then its text. */
async function everything(copy: string): Promise<string> {
    return [...(await filesOf(copy))].map(([name, text]) => `${name}\n${text}`).join('\n')
}

/** The text of the entry of a path. */
async function entryText(copy: string, path: string): Promise<string> {
    for (const [name, text] of await filesOf(copy)) {
        if (name.startsWith('manifest/') && text.includes(`"path": "${path}"`)) {
            return text
        }
    }
    return ''
}

const node = (id: string, extra: Record<string, unknown>): Record<string, unknown> => ({
    id,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    ...extra
})
const board = (nodes: Record<string, unknown>[], edges: unknown[] = []): string =>
    JSON.stringify({ nodes, edges })

describe('attack 1: file cards', () => {
    test('a card names a note that is not shown: its path, its heading and its name stay out', async () => {
        const variants = [
            COMPOST.toLowerCase(),
            `./${COMPOST}`,
            `../${COMPOST}`,
            `/${COMPOST}`,
            COMPOST.replaceAll('/', '\\'),
            `${COMPOST} `,
            COMPOST.slice(0, -3),
            "20 Library/20.02 Recipes/Cre\u0300me bru\u0302le\u0301e a\u0300 l'e\u0301rable.md"
        ]
        const cards = [
            node('c1', { type: 'file', file: DRAFT, subpath: '#Hidden heading' }),
            node('c2', { type: 'file', file: ALARM }),
            node('c3', { type: 'file', file: DISPUTE, subpath: '#^block' }),
            node('c4', { type: 'file', file: LOCKED_IMAGE }),
            node('c5', { type: 'file', file: '10 Garden/Not here at all.md', subpath: '#Ghost' }),
            ...variants.map((file, index) =>
                node(`v${String(index)}`, { type: 'file', file, subpath: '#Variant heading' })
            )
        ]
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, { [BOARD]: board(cards) })
        const recipe = "20 Library/20.02 Recipes/Crème brûlée à l'érable.md"

        await publish(device, (await plan(device, { include: [BOARD, COMPOST, recipe] })).id, RUN)

        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        const nodes = (JSON.parse(stored) as { nodes: { type: string }[] }).nodes
        expect(nodes.every((one) => one.type === 'withheld')).toBe(true)
        for (const secret of [
            'Winter plan',
            'Hidden heading',
            'Greenhouse',
            'Neighbour',
            'shed-key',
            'Not here',
            'Ghost',
            'Variant heading',
            '^block'
        ]) {
            expect(stored).not.toContain(secret)
        }
    })

    test('a card of another canvas is shown only when that canvas is published', async () => {
        await using stores = await makeMemoryStores()
        const other = 'Boards/Other.canvas'
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([node('c1', { type: 'file', file: other })]),
            [other]: board([node('t', { type: 'text', text: 'hello' })])
        })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        const first = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(first).toContain('withheld')
        expect(first).not.toContain('Other.canvas')
        await publish(device, (await plan(device, { include: [other] })).id, LATER)
        // The run that publishes the other canvas does not update this one:
        // its card shows at the next technical update (issue 163).
        expect((await filesOf(copy)).get(`canvases/${BOARD}`) ?? '').not.toContain('Other.canvas')
    })
})

// The most important question: the order of time.
describe('attack 2: a note leaves after the canvas that shows it was published', () => {
    const cards = board([
        node('c1', { type: 'file', file: COMPOST, subpath: '#Private heading' }),
        node('t1', { type: 'text', text: 'See the words of the author.' })
    ])

    test('an unpublish of the note, in a run that does not select the canvas', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, { [BOARD]: cards })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        await unpublish(device, [COMPOST], LATER)
        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(stored).not.toContain('Private heading')
        expect(stored).not.toContain('Compost basics')
    })

    test('a takedown of the note leaves no path of it in the content store', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, { [BOARD]: cards })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        await takedown(device, [COMPOST], LATER)
        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(stored).not.toContain('Private heading')
        expect(stored).not.toContain('Compost basics')
        expect(await entryText(copy, BOARD)).not.toContain('Compost basics')
    })

    test('a forced removal of the note (it comes under a guard) leaves no path of it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, { [BOARD]: cards })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        const source = await readFile(join(vault, COMPOST), 'utf8')
        await writeFile(
            join(vault, COMPOST),
            source.replace('---\n', '---\npublish_ignore: true\n')
        )
        const planned = await plan(device, { include: [] })
        expect(planned.plan.forcedRemove).toEqual([COMPOST])
        await publish(device, planned.id, LATER)
        expect((await filesOf(copy)).get(`canvases/${BOARD}`) ?? '').not.toContain(
            'Private heading'
        )
        expect(await entryText(copy, BOARD)).not.toContain('Compost basics')
    })

    test('control: the next run that selects the canvas cleans it again', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, { [BOARD]: cards })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        await unpublish(device, [COMPOST], LATER)
        await publish(device, (await plan(device, { include: [BOARD] })).id, LATEST)
        expect((await filesOf(copy)).get(`canvases/${BOARD}`) ?? '').not.toContain(
            'Private heading'
        )
    })
})

describe('attack 3 and 4: text cards, links and groups', () => {
    test('a text card with links and embeds of notes that are not published', async () => {
        await using stores = await makeMemoryStores()
        const text =
            'See [[Winter plan (draft)#Heading]] and ![[Winter plan (draft)]] and ' +
            '![[shed-key.png]] and [[Greenhouse alarm code]] and [[Neighbour dispute|x]].'
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([node('t1', { type: 'text', text })])
        })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        const body = await entryText(copy, BOARD)
        expect(body).not.toBe('')
        // Rule 4 of "The list links": a link to a note that is not published has its item.
        expect(body).toContain('Winter plan (draft).md')
        expect(body).not.toContain('Greenhouse')
        expect(body).not.toContain('Neighbour')
        expect(body).not.toContain('shed-key')
        expect(await readdir(stores.attachmentStorage, { recursive: true })).toEqual([])
    })

    // Issue 179 changed this test: the image of a group that a card could
    // show (a public image) stays, as an attachment of the canvas.
    test('a group with a background that is missing or guarded has no such key; a public one keeps it', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([
                node('g1', { type: 'group', label: 'A', background: LOCKED_IMAGE }),
                node('g2', {
                    type: 'group',
                    label: 'B',
                    background: 'Attachments/garden-plan.png'
                }),
                node('g3', { type: 'group', backgroundStyle: 'cover', background: 'x.png' })
            ])
        })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(stored.match(/"background/gu)).toEqual(['"background'])
        expect(stored).toContain('"background": "Attachments/garden-plan.png"')
        expect(stored).not.toContain('backgroundStyle')
        expect(stored).not.toContain('shed-key')
        expect(stored).not.toContain('x.png')
    })

    // The rules keep an address as it is (rule 6 of "The cleaned canvas").
    // An address of Obsidian names a note: this is the reading to judge.
    test('a link card with an obsidian:// address of a private note', async () => {
        await using stores = await makeMemoryStores()
        const url = 'obsidian://open?vault=Seb&file=90%20Locked%20Shed%2FGreenhouse%20alarm%20code'
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([
                node('l1', { type: 'link', url }),
                node('l2', { type: 'link', url: 'file:///C:/Vault/90 Locked Shed/x.md' })
            ])
        })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(stored).not.toContain('Greenhouse')
        expect(stored).not.toContain('Locked')
    })
})

describe('attack 5: unknown data and odd bytes', () => {
    const held = async (text: string): Promise<string[]> => {
        await using stores = await makeMemoryStores()
        const { device } = await setUp(stores, { [BOARD]: text })
        const planned = await plan(device, { include: [BOARD] })
        return planned.heldCanvases.map((one) => one.reason)
    }
    const text1 = (extra: string): string =>
        `{"nodes":[{"id":"a","type":"text","text":"","x":0,"y":0,"width":1,"height":1${extra}}]}`

    test('what the strict reader holds', async () => {
        const mark = String.fromCharCode(0xfeff)
        const cases = [
            '[]',
            '"x"',
            'null',
            '1',
            `${mark}{"nodes":[]}`,
            '{"nodes":[],"nodes":[]}',
            '{"nodes":[{"id":"a","id":"b","type":"text","text":"","x":0,"y":0,"width":1,"height":1}]}',
            '{"nodes":[{"id":"a\\ud800","type":"text","text":"","x":0,"y":0,"width":1,"height":1}]}',
            '{"nodes":[{"id":"a","type":"text","text":"","x":1e21,"y":0,"width":1,"height":1}]}',
            '{"nodes":[{"id":"a","type":"text","text":"","x":9007199254740993,"y":0,"width":1,"height":1}]}',
            '{"nodes":[{"id":"a","type":"text","text":"","x":0.1,"y":0,"width":1,"height":1}]}',
            '{"nodes":null}',
            text1(',"color":null')
        ]
        for (const text of cases) {
            const reasons = await held(text)
            expect(reasons.length, text).toBe(1)
        }
    })

    test('the message of a held canvas holds no byte of the file', async () => {
        const secret = 'Zebra Quokka secret path 90 Locked Shed'
        const reasons = [
            ...(await held(`{"nodes":[{"id":"${secret}","type":"text"}]}`)),
            ...(await held(`{"nodes":[{"id":"a","type":"text","text":1,"${secret}":1}]}`)),
            ...(await held(`{"${secret}":`)),
            ...(await held(`{"nodes":[{"id":"a","type":"file","file":"${secret}","x":1.5}]}`)),
            ...(await held(`{"nodes":[{"type":"${secret}"}]}`)),
            ...(await held(`{"nodes":[],"edges":[{"fromNode":"${secret}"}]}`))
        ]
        expect(reasons.length).toBe(5)
        for (const reason of reasons) {
            expect(reason).not.toContain('Zebra')
            expect(reason).not.toContain('Locked')
        }
    })

    test('keys of a plugin, __proto__, nested data and odd node kinds never reach the store', async () => {
        await using stores = await makeMemoryStores()
        const text =
            '{"__proto__":{"polluted":"PRIVATE_A"},"constructor":"PRIVATE_B","meta":{"a":{"b":"PRIVATE_C"}},' +
            '"nodes":[{"id":"n1","type":"text","text":"ok","x":0,"y":0,"width":1,"height":1,' +
            '"__proto__":"PRIVATE_D","constructor":{"prototype":"PRIVATE_E"},"styleAttributes":{"x":"PRIVATE_F"}},' +
            '{"id":"n2","type":"__proto__","file":"PRIVATE_G","x":0,"y":0,"width":1,"height":1},' +
            '{"id":"n3","type":"Text","text":"PRIVATE_H","x":0,"y":0,"width":1,"height":1},' +
            '{"id":"n4","type":"file","file":"x.png","note":"PRIVATE_I","x":1.0,"y":-0,"width":1,"height":1}],' +
            '"edges":[{"id":"e","fromNode":"n1","toNode":"n4","__proto__":"PRIVATE_J","plugin":"PRIVATE_K"},' +
            '{"id":"e2","fromNode":"n1","toNode":"n2"}]}'
        const { copy, device } = await setUp(stores, { [BOARD]: text })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        expect(await everything(copy)).not.toMatch(/PRIVATE_/u)
        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(stored).not.toContain('polluted')
        expect(stored).not.toContain('1.0')
        expect(stored).not.toContain('-0')
        expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    })

    test('line ends: a pair becomes a line feed, a lone return stays', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([node('t', { type: 'text', text: 'a\r\nb\rc\r\r\nd' })])
        })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        const stored = JSON.parse((await filesOf(copy)).get(`canvases/${BOARD}`) ?? '') as {
            nodes: { text: string }[]
        }
        expect(stored.nodes[0]?.text).toBe('a\nb\rc\r\nd')
    })

    test('a duplicate id of node, an id that is a path, an edge to a missing node', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board(
                [
                    node('dup', { type: 'text', text: 'one' }),
                    node('dup', { type: 'text', text: 'two' }),
                    node(DRAFT, { type: 'text', text: 'three' })
                ],
                [{ id: 'e', fromNode: 'dup', toNode: 'missing' }]
            )
        })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        const stored = (await filesOf(copy)).get(`canvases/${BOARD}`) ?? ''
        expect(stored).toContain('"edges": []')
    })
})

describe('attack 7: the selection and the guards', () => {
    test('a canvas in a folder of the deny list is never read or published', async () => {
        await using stores = await makeMemoryStores()
        const denied = '90 Locked Shed/Secret board.canvas'
        const { copy, device } = await setUp(stores, {
            [denied]: board([node('t', { type: 'text', text: 'TOP_SECRET' })])
        })
        expect((await status(device)).new).not.toContain(denied)
        expect(await rejectionOf(plan(device, { include: [denied] }))).toContain('deny list')
        expect(await everything(copy)).not.toContain('TOP_SECRET')
    })

    test('a folder named x.canvas, a note a.canvas.md and a name Plan.CANVAS', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            'Boards/a.canvas.md': '# A note that has a canvas name\n',
            'Boards/Upper.CANVAS': board([node('t', { type: 'text', text: 'UPPER' })]),
            'Boards/folder.canvas/inside.md': '# Inside\n'
        })
        const queue = await status(device)
        expect(queue.new).toContain('Boards/a.canvas.md')
        expect(queue.new).toContain('Boards/folder.canvas/inside.md')
        expect(queue.new).not.toContain('Boards/folder.canvas')
        expect(queue.new).not.toContain('Boards/Upper.CANVAS')
        expect(await rejectionOf(plan(device, { include: ['Boards/folder.canvas'] }))).toBeTruthy()
        await publish(device, (await plan(device, { include: ['Boards/a.canvas.md'] })).id, RUN)
        // The note a.canvas.md is published: the canvas a.canvas is held.
        await writeFile(join(vault, 'Boards', 'a.canvas'), board([]))
        const held = await plan(device, { include: ['Boards/a.canvas'] })
        expect(held.heldCanvases.map((one) => one.path)).toEqual(['Boards/a.canvas'])
        expect(held.plan.publish).toEqual([])
        await rm(join(vault, 'Boards', 'a.canvas'))
        expect(await everything(copy)).not.toContain('UPPER')
    })
})
