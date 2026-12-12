import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    makeContentStoreCopy,
    makeMemoryStores,
    testDevice,
    type TestStores
} from '@dsebastien-website/testing'
import { plan, publish, unpublish } from './tool.ts'
import type { Device } from './ports.ts'

// Issue 163: the technical updates, the renames and the fingerprints of a
// canvas, as sequences of runs. After each run the content store must hold
// nothing of a note that is not published. Invented names only.

setDefaultTimeout(120_000)

const at = (day: number): { time: string; device: string; face: 'plugin' } => ({
    time: `2031-04-${String(day).padStart(2, '0')}T08:00:00Z`,
    device: 'garden-shed',
    face: 'plugin'
})
const BOARD = 'Boards/One.canvas'
const SECOND = 'Boards/Two.canvas'
const COMPOST = '10 Garden/Compost basics.md'
const TRELLIS = '10 Garden/Bean trellis.md'
const HEAD = 'Private heading of compost'
const JOURNAL = '.obsidian/plugins/dsebastien-vault-publish/renames/0123456789abcdef.jsonl'

async function setUp(
    stores: TestStores,
    files: Record<string, string>
): Promise<{ vault: string; copy: string; device: Device }> {
    const vault = await copyFixtureVault(stores)
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), text)
    }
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

/** The stored cleaned canvases, by their paths in the store. */
async function storedCanvases(copy: string): Promise<Map<string, string>> {
    return new Map([...(await filesOf(copy))].filter(([name]) => name.startsWith('canvases/')))
}

/** The kinds of the nodes of a stored canvas, with the file of each shown file card. */
async function cardsOf(copy: string, path: string): Promise<string[]> {
    const text = (await filesOf(copy)).get(`canvases/${path}`)
    if (text === undefined) {
        return []
    }
    const value = JSON.parse(text) as { nodes: { type: string; file?: string }[] }
    return value.nodes.map((node) => (node.file === undefined ? node.type : `file ${node.file}`))
}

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

const box = { x: 0, y: 0, width: 100, height: 100 }
const card = (id: string, file: string, subpath?: string): Record<string, unknown> => ({
    id,
    type: 'file',
    file,
    ...(subpath === undefined ? {} : { subpath }),
    ...box
})
const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })
const text = (id: string, words: string): Record<string, unknown> => ({
    id,
    type: 'text',
    text: words,
    ...box
})

async function run(
    device: Device,
    selection: Parameters<typeof plan>[1],
    day: number
): Promise<Awaited<ReturnType<typeof plan>>> {
    const planned = await plan(device, selection)
    await publish(device, planned.id, at(day))
    return planned
}

async function journalLine(vault: string, from: string, to: string, day: number): Promise<void> {
    const file = join(vault, JOURNAL)
    await mkdir(dirname(file), { recursive: true })
    const before = await readFile(file, 'utf8').catch(() => '')
    const line = `{"from":${JSON.stringify(from)},"kind":"note","time":"${at(day).time}","to":${JSON.stringify(to)}}\n`
    await writeFile(file, before + line)
}

async function moveFile(vault: string, from: string, to: string): Promise<void> {
    await mkdir(dirname(join(vault, to)), { recursive: true })
    await rename(join(vault, from), join(vault, to))
}

describe('technical updates of a canvas', () => {
    test('a note of a card that a later run publishes shows only after the next plan updates the canvas', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD] }, 1)
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])

        // A run that publishes the note and does not select the canvas.
        const second = await run(device, { include: [COMPOST] }, 2)
        expect(second.plan.update).toEqual([])
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])

        // The next plan without paths takes the technical update.
        const third = await run(device, { include: [] }, 3)
        expect(third.plan.update).toEqual([BOARD])
        expect(await cardsOf(copy, BOARD)).toEqual([`file ${COMPOST}`])

        // Unpublished again: the same run withholds the card.
        await unpublish(device, [COMPOST], at(4))
        expect([...(await storedCanvases(copy)).values()].join()).not.toContain('Compost')
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
    })

    test('a card of a canvas follows the state of that canvas', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', SECOND)]),
            [SECOND]: board([text('t', 'words')])
        })
        await run(device, { include: [BOARD] }, 1)
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])

        await run(device, { include: [SECOND] }, 2)
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])
        const third = await run(device, { include: [] }, 3)
        expect(third.plan.update).toEqual([BOARD])
        expect(await cardsOf(copy, BOARD)).toEqual([`file ${SECOND}`])

        await unpublish(device, [SECOND], at(4))
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
    })

    test('a card whose note a text card also links to, when the note leaves this vault', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`), text('t', `[[${COMPOST}]]`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        expect(await cardsOf(copy, BOARD)).toEqual([`file ${COMPOST}`, 'text'])
        await rm(join(vault, COMPOST))

        // The note is only missing: it stays published, and its card is
        // withheld at the next update, as the scan cannot show it.
        const second = await run(device, { include: [] }, 2)
        expect(second.plan.update).toEqual([BOARD])
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld', 'text'])
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
    })

    test('a hold keeps the technical update out, and the stored canvas as it is', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', SECOND)]),
            [SECOND]: board([text('t', 'words')])
        })
        await run(device, { include: [BOARD] }, 1)
        await run(device, { include: [SECOND] }, 2)
        const before = (await storedCanvases(copy)).get(`canvases/${BOARD}`)

        const held = await run(device, { include: [], hold: [BOARD] }, 3)

        expect(held.plan.update).toEqual([])
        expect((await storedCanvases(copy)).get(`canvases/${BOARD}`)).toBe(before)
    })

    test('a canvas that is no longer JSON is held: the store keeps its last text, and a removal still rewrites it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`), card('b', TRELLIS)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        await run(device, { include: [TRELLIS] }, 2)
        await writeFile(join(vault, BOARD), '{"nodes": [')

        const third = await run(device, { include: [], remove: [COMPOST] }, 3)

        expect(third.heldCanvases.map((one) => one.path)).toEqual([BOARD])
        expect(third.plan.update).toEqual([])
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld', 'withheld'])
        expect([...(await storedCanvases(copy)).values()].join()).not.toContain('Compost')
    })
})

describe('an unpublished canvas', () => {
    test('keeps no item of links and attachments in its entry', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([
                card('a', COMPOST, `#${HEAD}`),
                card('b', 'Attachments/garden-plan.png'),
                text('t', `[[${TRELLIS}]]`)
            ])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        expect((await entryOf(copy, BOARD))?.['attachments']).not.toEqual([])

        await unpublish(device, [BOARD], at(2))

        const entry = await entryOf(copy, BOARD)
        expect(entry?.['state']).toBe('unpublished')
        expect(entry?.['links']).toEqual([])
        expect(entry?.['attachments']).toEqual([])
    })
})

describe('the fingerprints of a canvas', () => {
    test('an older canvas is not taken by a plan without paths, only by its path', async () => {
        await using stores = await makeMemoryStores()
        const first = board([text('t', 'first')])
        const { vault, device, copy } = await setUp(stores, { [BOARD]: first })
        await run(device, { include: [BOARD] }, 1)
        await writeFile(join(vault, BOARD), board([text('t', 'second')]))
        await run(device, { include: [] }, 2)
        const entry = await entryOf(copy, BOARD)
        expect((entry?.['fingerprints'] as { hashes: string[] } | undefined)?.hashes.length).toBe(2)

        // A device that lags behind has the first text again.
        await writeFile(join(vault, BOARD), first)
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
        expect((await plan(device, { include: [BOARD] })).plan.update).toEqual([BOARD])
    })
})

describe('the renames of a canvas', () => {
    test('a line of the journal moves the canvas with its former path', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([text('t', 'words')])
        })
        await run(device, { include: [BOARD] }, 1)
        const moved = 'Elsewhere/Moved.canvas'
        await moveFile(vault, BOARD, moved)
        await journalLine(vault, BOARD, moved, 2)

        const second = await run(device, { include: [] }, 3)

        expect(second.plan.move).toEqual([{ from: BOARD, to: moved }])
        const stored = await storedCanvases(copy)
        expect([...stored.keys()]).toEqual([`canvases/${moved}`])
        const entry = await entryOf(copy, moved)
        expect(entry?.['formerPaths']).toEqual([{ path: BOARD, time: at(2).time }])
    })

    test('a pairing moves a canvas, and never pairs a canvas with a note', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([text('t', 'words')])
        })
        await run(device, { include: [BOARD] }, 1)
        const moved = 'Elsewhere/Moved.canvas'
        await moveFile(vault, BOARD, moved)

        const refused = await plan(device, {
            include: [],
            pair: [{ from: BOARD, to: TRELLIS }]
        }).then(
            () => '',
            (error: unknown) => (error instanceof Error ? error.message : String(error))
        )
        expect(refused).toContain('a pairing pairs two notes or two canvases')
        const second = await run(device, { include: [], pair: [{ from: BOARD, to: moved }] }, 2)

        expect(second.plan.move).toEqual([{ from: BOARD, to: moved }])
        expect([...(await storedCanvases(copy)).keys()]).toEqual([`canvases/${moved}`])
        expect((await entryOf(copy, moved))?.['formerPaths']).toEqual([
            { path: BOARD, time: at(2).time }
        ])
    })

    test('two canvases swapped by renames swap their entries', async () => {
        await using stores = await makeMemoryStores()
        const one = board([text('t', 'one')])
        const two = board([text('t', 'two')])
        const { vault, copy, device } = await setUp(stores, { [BOARD]: one, [SECOND]: two })
        await run(device, { include: [BOARD, SECOND] }, 1)
        const swap = 'Boards/Swap.canvas'
        await moveFile(vault, BOARD, swap)
        await journalLine(vault, BOARD, swap, 2)
        await moveFile(vault, SECOND, BOARD)
        await journalLine(vault, SECOND, BOARD, 2)
        await moveFile(vault, swap, SECOND)
        await journalLine(vault, swap, SECOND, 2)

        const swapped = await run(device, { include: [] }, 3)

        expect(swapped.plan.move).toEqual([
            { from: BOARD, to: SECOND },
            { from: SECOND, to: BOARD }
        ])
        expect(swapped.plan.update).toEqual([])
        expect((await entryOf(copy, BOARD))?.['formerPaths']).toEqual([
            { path: SECOND, time: at(2).time }
        ])
        const stored = await storedCanvases(copy)
        expect(stored.get(`canvases/${BOARD}`)).toContain('two')
        expect(stored.get(`canvases/${SECOND}`)).toContain('one')
    })

    test('a canvas moved into a folder of the deny list leaves the store', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([text('t', 'words')])
        })
        await run(device, { include: [BOARD] }, 1)
        const locked = '90 Locked Shed/One.canvas'
        await moveFile(vault, BOARD, locked)
        await journalLine(vault, BOARD, locked, 2)

        const second = await run(device, { include: [], accept: [BOARD] }, 3)

        expect(second.plan.forcedRemove).toEqual([BOARD])
        expect([...(await storedCanvases(copy)).keys()]).toEqual([])
        expect(await entryOf(copy, BOARD)).toBeUndefined()
    })

    test('a rename of a note of a card leaves no old path, and the card shows the new one', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        const moved = '10 Garden/Compost renamed.md'
        await moveFile(vault, COMPOST, moved)
        await journalLine(vault, COMPOST, moved, 2)

        // The canvas file still names the old path: the card is withheld.
        await run(device, { include: [] }, 3)
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])
        // Obsidian writes the new path into the canvas: an edit.
        await writeFile(join(vault, BOARD), board([card('a', moved, `#${HEAD}`)]))
        await run(device, { include: [] }, 4)
        expect(await cardsOf(copy, BOARD)).toEqual([`file ${moved}`])
        expect([...(await storedCanvases(copy)).values()].join()).not.toContain('basics')
    })

    test('a note of a card moved into a folder of the deny list', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        const locked = '90 Locked Shed/Compost basics.md'
        await moveFile(vault, COMPOST, locked)
        await journalLine(vault, COMPOST, locked, 2)

        await run(device, { include: [], accept: [COMPOST] }, 3)

        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])
        expect([...(await storedCanvases(copy)).values()].join()).not.toContain('Compost')
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
    })

    test('a note of a card renamed onto the name of another note', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`), card('b', TRELLIS)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        // The unpublished note goes, and the published one takes its name.
        await rm(join(vault, TRELLIS))
        await moveFile(vault, COMPOST, TRELLIS)
        await journalLine(vault, COMPOST, TRELLIS, 2)

        await run(device, { include: [] }, 3)
        await run(device, { include: [] }, 4)

        // The card of the old name shows the published note at that path.
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld', `file ${TRELLIS}`])
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
    })

    test('a canvas deleted from the vault, then its note unpublished', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        await rm(join(vault, BOARD))

        await run(device, { include: [], remove: [COMPOST] }, 2)

        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])
        expect([...(await storedCanvases(copy)).values()].join()).not.toContain('Compost')
    })
})

describe('a note of the plan that the run leaves out', () => {
    test('is not shown by a canvas of the same run', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        // A file in the place of the folder of the note: its cleaned note cannot be written.
        await mkdir(join(copy, 'notes'), { recursive: true })
        await writeFile(join(copy, 'notes/10 Garden'), 'A file in the place of a folder\n')

        const planned = await plan(device, { include: [BOARD, COMPOST] })
        const report = await publish(device, planned.id, at(1))

        expect(report.failed.map((one) => one.path)).toEqual([COMPOST])
        expect(report.published).toEqual([BOARD])
        expect(await cardsOf(copy, BOARD)).toEqual(['withheld'])
        expect([...(await storedCanvases(copy)).values()].join()).not.toContain('Compost')
        const entry = JSON.stringify(await entryOf(copy, BOARD))
        expect(entry).not.toContain('Compost')
    })
})
