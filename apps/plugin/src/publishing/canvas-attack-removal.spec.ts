import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    type TestStores
} from '@dsebastien-website/testing'
import { nodeDevice } from './node/device.ts'
import { plan, publish, takedown, unpublish } from './tool.ts'
import type { Device } from './ports.ts'

// The second look at issue 161: the stored canvases after a removal, and the
// link cards. Invented names only.

setDefaultTimeout(120_000)

const RUN = { time: '2031-04-01T08:00:00Z', device: 'garden-shed', face: 'plugin' } as const
const LATER = { ...RUN, time: '2031-04-02T08:00:00Z' } as const
const BOARD = 'Boards/One.canvas'
const SECOND = 'Boards/Two.canvas'
const COMPOST = '10 Garden/Compost basics.md'
const HEAD = 'Private heading of compost'
const IMAGE = 'Attachments/garden-plan.png'

async function setUp(
    stores: TestStores,
    boards: Record<string, string>
): Promise<{ vault: string; copy: string; device: Device }> {
    const vault = await copyFixtureVault(stores)
    for (const [path, text] of Object.entries(boards)) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), text)
    }
    const copy = await makeContentStoreCopy(stores)
    return {
        vault,
        copy,
        device: nodeDevice({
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

/** The text of the store that a path of the note could be in: canvases, their entries, the withdrawn list. */
async function ofCanvases(copy: string): Promise<string> {
    return [...(await filesOf(copy))]
        .filter(
            ([name, text]) =>
                name.startsWith('canvases/') ||
                (name.startsWith('manifest/') && text.includes('.canvas"'))
        )
        .map(([name, text]) => `${name}\n${text}`)
        .join('\n')
}

const box = { x: 0, y: 0, width: 100, height: 100 }
const card = (id: string, file: string, subpath?: string): Record<string, unknown> => ({
    id,
    type: 'file',
    file,
    ...(subpath === undefined ? {} : { subpath }),
    ...box
})
const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })
const TWO_CARDS = board([
    card('a', COMPOST, `#${HEAD}`),
    card('b', COMPOST),
    card('c', IMAGE),
    { id: 'g', type: 'group', label: 'g', background: COMPOST, ...box }
])

describe('removal rewrites the stored canvases', () => {
    test('an unpublish of a note on two cards of two canvases leaves no path of it', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUp(stores, { [BOARD]: TWO_CARDS, [SECOND]: TWO_CARDS })
        await publish(device, (await plan(device, { include: [BOARD, SECOND, COMPOST] })).id, RUN)
        expect(await ofCanvases(copy)).toContain(HEAD)

        await unpublish(device, [COMPOST], LATER)

        const text = await ofCanvases(copy)
        expect(text).not.toContain('Compost basics')
        expect(text).not.toContain(HEAD)
        expect(text).toContain('garden-plan.png')
    })

    test('a takedown, with the vault file of the canvas deleted', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, device } = await setUp(stores, { [BOARD]: TWO_CARDS })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        await rm(join(vault, BOARD))

        await takedown(device, [COMPOST], LATER)

        expect(await ofCanvases(copy)).not.toContain('Compost basics')
    })

    test('an unpublish, with the vault file of the canvas renamed, or no longer JSON', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: TWO_CARDS,
            [SECOND]: TWO_CARDS
        })
        await publish(device, (await plan(device, { include: [BOARD, SECOND, COMPOST] })).id, RUN)
        await rename(join(vault, BOARD), join(vault, 'Boards/Renamed.canvas'))
        await writeFile(join(vault, SECOND), '{"nodes": [')

        await unpublish(device, [COMPOST], LATER)

        const text = await ofCanvases(copy)
        expect(text).not.toContain('Compost basics')
        expect(text).not.toContain(HEAD)
    })

    test('a canvas and its note removed in one run', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUp(stores, { [BOARD]: TWO_CARDS })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)

        await unpublish(device, [BOARD, COMPOST], LATER)

        const files = await filesOf(copy)
        expect(files.has(`canvases/${BOARD}`)).toBe(false)
        expect(await ofCanvases(copy)).not.toContain(HEAD)
    })

    test('a canvas selected in the run that removes the note, with a changed vault file', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, device } = await setUp(stores, { [BOARD]: TWO_CARDS })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        await writeFile(
            join(vault, BOARD),
            board([card('a', COMPOST, `#${HEAD}`), card('z', IMAGE)])
        )

        const planned = await plan(device, { include: [BOARD], remove: [COMPOST] })
        await publish(device, planned.id, LATER)

        const text = await ofCanvases(copy)
        expect(text).not.toContain('Compost basics')
        expect(text).not.toContain(HEAD)
    })

    test('a rename of the note, with a pairing, leaves no old path in the stored canvas', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, device } = await setUp(stores, { [BOARD]: TWO_CARDS })
        await publish(device, (await plan(device, { include: [BOARD, COMPOST] })).id, RUN)
        const moved = '10 Garden/Compost renamed.md'
        await rename(join(vault, COMPOST), join(vault, moved))

        const planned = await plan(device, { include: [], pair: [{ from: COMPOST, to: moved }] })
        await publish(device, planned.id, LATER)

        expect(await ofCanvases(copy)).not.toContain('Compost basics')
    })

    test('a note put under a guard by a folder of the deny list moves the image too', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, device } = await setUp(stores, { [BOARD]: TWO_CARDS })
        await publish(device, (await plan(device, { include: [BOARD] })).id, RUN)
        expect(await ofCanvases(copy)).toContain('garden-plan.png')
        await mkdir(join(vault, '90 Locked Shed/Attachments'), { recursive: true })
        await rename(join(vault, IMAGE), join(vault, '90 Locked Shed/Attachments/garden-plan.png'))

        const planned = await plan(device, { include: [] })
        await publish(device, planned.id, LATER)

        expect(await ofCanvases(copy)).not.toContain('garden-plan.png')
    })
})

describe('link cards', () => {
    const urls: [string, boolean][] = [
        ['https://example.org/a', true],
        ['http://example.org', true],
        ['HTTP://example.org', false],
        ['Https://example.org', false],
        [' https://example.org', false],
        ['https://example.org ', false],
        ['https://exa\tmple.org', false],
        ['https://exa\nmple.org', false],
        ['https://exa\u0000mple.org', false],
        ['https://exa\u0085mple.org', false],
        ['https://exa mple.org', true],
        ['http:/x', false],
        ['http:x', false],
        ['//host/x', false],
        ['http://', false],
        ['https://', false],
        // User information can hold a password: withheld (decision of the last round).
        ['https://user:pass@host.example/x', false],
        ['https://example.org/é', true],
        [`https://example.org/${'a'.repeat(100_000)}`, true],
        ['https://example.org/90 Locked Shed/Greenhouse', false],
        ['obsidian://open?file=Greenhouse', false],
        ['javascript:alert(1)', false]
    ]

    test('only an absolute http or https address stays, and the plan holds it only in the tool', async () => {
        await using stores = await makeTestStores()
        const nodes = urls.map(([url], index) => ({
            id: `l${String(index)}`,
            type: 'link',
            url,
            ...box
        }))
        const { copy, device } = await setUp(stores, { [BOARD]: board(nodes) })
        const planned = await plan(device, { include: [BOARD] })
        const report = await publish(device, planned.id, RUN)

        const stored = JSON.parse((await filesOf(copy)).get(`canvases/${BOARD}`) ?? '') as {
            nodes: { id: string; type: string; url?: string }[]
        }
        for (const [index, [url, kept]] of urls.entries()) {
            const one = stored.nodes[index]
            expect(one?.type, url).toBe(kept ? 'link' : 'withheld')
            if (kept) {
                expect(one?.url, url).toBe(url)
            }
        }
        const everything = [...(await filesOf(copy))].map(([name, text]) => name + text).join('\n')
        expect(everything).not.toContain('Greenhouse')
        expect(everything).not.toContain('alert(1)')
        // The stored plan, the report and the journal.
        const record = await readFile(
            join(copy, '.git', 'vault-publish', 'plans', `${planned.id}.json`),
            'utf8'
        )
        expect(record).not.toContain('Greenhouse')
        expect(record).not.toContain('alert(1)')
        expect(JSON.stringify(report)).not.toContain('Greenhouse')
        const gitFolder = join(copy, '.git', 'vault-publish')
        for (const entry of await readdir(gitFolder, { recursive: true, withFileTypes: true })) {
            if (entry.isFile()) {
                const text = await readFile(join(entry.parentPath, entry.name), 'utf8')
                expect(text, entry.name).not.toContain('Greenhouse')
                expect(text, entry.name).not.toContain('alert(1)')
            }
        }
    })
})
