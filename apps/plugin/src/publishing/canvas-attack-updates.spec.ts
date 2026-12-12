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
import { plan, publish, status, takedown, unpublish } from './tool.ts'
import type { Device } from './ports.ts'

// The attack review of issue 163: sequences of runs, with holds, renames,
// fingerprints and the lists that a face shows. After each run the content
// store must hold nothing of a note that is not published. Invented names only.

setDefaultTimeout(120_000)

const at = (day: number): { time: string; device: string; face: 'plugin' } => ({
    time: `2031-05-${String(day).padStart(2, '0')}T08:00:00Z`,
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
    for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), content)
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

/** Every byte of the store that a canvas can reach: canvases and their entries. */
async function ofCanvases(copy: string): Promise<string> {
    return [...(await filesOf(copy))]
        .filter(
            ([name, content]) =>
                name.startsWith('canvases/') ||
                (name.startsWith('manifest/') && content.includes('.canvas"'))
        )
        .map(([name, content]) => `${name}\n${content}`)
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
const text = (id: string, words: string): Record<string, unknown> => ({
    id,
    type: 'text',
    text: words,
    ...box
})
const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })

async function run(
    device: Device,
    selection: Partial<Parameters<typeof plan>[1]>,
    day: number
): Promise<Awaited<ReturnType<typeof plan>>> {
    const planned = await plan(device, { include: [], ...selection })
    await publish(device, planned.id, at(day))
    return planned
}

async function journalRow(vault: string, from: string, to: string, day: number): Promise<void> {
    const file = join(vault, JOURNAL)
    await mkdir(dirname(file), { recursive: true })
    const before = await readFile(file, 'utf8').catch(() => '')
    const row = `{"from":${JSON.stringify(from)},"kind":"note","time":"${at(day).time}","to":${JSON.stringify(to)}}\n`
    await writeFile(file, before + row)
}

async function moveFile(vault: string, from: string, to: string, day?: number): Promise<void> {
    await mkdir(dirname(join(vault, to)), { recursive: true })
    await rename(join(vault, from), join(vault, to))
    if (day !== undefined) {
        await journalRow(vault, from, to, day)
    }
}

describe('attack 1: a note of a card is published and unpublished by runs that skip the canvas', () => {
    test('with the vault file of the canvas changed to add a card of a note that is not published', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD] }, 1)
        await run(device, { include: [COMPOST] }, 2)
        await run(device, {}, 3)
        expect(await ofCanvases(copy)).toContain(HEAD)
        await writeFile(
            join(vault, BOARD),
            board([card('a', COMPOST, `#${HEAD}`), card('b', TRELLIS)])
        )

        await unpublish(device, [COMPOST], at(4))

        const stored = await ofCanvases(copy)
        expect(stored).not.toContain('Compost')
        expect(stored).not.toContain(HEAD)
        expect(stored).not.toContain('Bean trellis')
    })

    test('with a takedown, and with the canvas no longer JSON', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD] }, 1)
        await run(device, { include: [COMPOST] }, 2)
        await run(device, {}, 3)
        await writeFile(join(vault, BOARD), '\u0000{not json')

        await takedown(device, [COMPOST], at(4))

        expect(await ofCanvases(copy)).not.toContain('Compost')
    })
})

describe('attack 2: a hold and a removal', () => {
    test('a held canvas, a note of a card renamed: no old path stays in the store', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        await moveFile(vault, COMPOST, '10 Garden/Compost renamed.md', 2)

        await run(device, { hold: [BOARD] }, 3)

        const stored = await ofCanvases(copy)
        expect(stored).not.toContain('Compost basics')
        expect(stored).not.toContain(HEAD)
    })

    test('a held canvas, a note of a card moved under a guard', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`), text('t', 'Words of the author')])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        await moveFile(vault, COMPOST, '90 Locked Shed/Compost basics.md', 2)

        await run(device, { hold: [BOARD], accept: [COMPOST] }, 3)

        expect(await ofCanvases(copy)).not.toContain('Compost')
    })

    test('a held canvas, a removal, the canvas deleted from the vault, a later removal', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`), card('b', TRELLIS)])
        })
        await run(device, { include: [BOARD, COMPOST, TRELLIS] }, 1)
        await run(device, { hold: [BOARD], remove: [COMPOST] }, 2)
        await rm(join(vault, BOARD))
        await run(device, { hold: [BOARD], remove: [TRELLIS] }, 3)

        const stored = await ofCanvases(copy)
        expect(stored).not.toContain('Compost')
        expect(stored).not.toContain('Bean trellis')
    })
})

describe('attack 3: renames', () => {
    test('a note is renamed onto the old name of a note that is not published', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        await moveFile(vault, COMPOST, '10 Garden/Compost temporary.md', 2)
        // The note that is not published takes the old name.
        const other = (await readFile(join(vault, TRELLIS), 'utf8')) + '\nOTHER_TEXT\n'
        await rm(join(vault, TRELLIS))
        await writeFile(join(vault, COMPOST), other)
        await journalRow(vault, TRELLIS, COMPOST, 2)

        // Two runs: the canvas file still names the old path.
        await run(device, {}, 3)
        await run(device, {}, 4)

        expect(await ofCanvases(copy)).not.toContain('Compost basics')
        for (const [name, content] of await filesOf(copy)) {
            expect(content.includes('OTHER_TEXT'), name).toBe(false)
        }
    })

    test('a canvas renamed onto the name of a note X.canvas.md that is published', async () => {
        await using stores = await makeMemoryStores()
        const note = '10 Garden/Plot.canvas.md'
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([text('t', 'words')]),
            [note]: 'The note keeps the URL.\n'
        })
        await run(device, { include: [BOARD, note] }, 1)
        await moveFile(vault, BOARD, '10 Garden/Plot.canvas', 2)

        await run(device, {}, 3)

        // Two entries must never answer for one canonical URL: the note keeps it.
        const entries = [...(await filesOf(copy))]
            .filter(([name]) => name.startsWith('manifest/'))
            .map(([, content]) => JSON.parse(content) as { path: string; state: string })
            .filter((entry) => entry.state === 'published')
        const urls = entries.map((entry) => entry.path.replace(/\.md$/, ''))
        expect(new Set(urls).size).toBe(urls.length)
    })

    test('a moved canvas whose file at the new path is older keeps the published version', async () => {
        await using stores = await makeMemoryStores()
        const first = board([text('t', 'FIRST_TEXT')])
        const { vault, copy, device } = await setUp(stores, { [BOARD]: first })
        await run(device, { include: [BOARD] }, 1)
        await writeFile(join(vault, BOARD), board([text('t', 'SECOND_TEXT')]))
        await run(device, {}, 2)
        // A device that lags behind: the first text, at a new path.
        const moved = 'Elsewhere/One.canvas'
        await moveFile(vault, BOARD, moved, 3)
        await writeFile(join(vault, moved), first)

        await run(device, {}, 4)
        await run(device, {}, 5)

        const stored = await ofCanvases(copy)
        expect(stored).toContain('SECOND_TEXT')
        expect(stored).not.toContain('FIRST_TEXT')
    })
})

describe('attack 4: the fingerprint', () => {
    test('a canvas with a byte order mark, line ends and number forms is no change at the next plan', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]:
                '{\r\n "nodes": [{"id":"t","type":"text","text":"a\\r\\nb","x":1.0,"y":-0,' +
                '"width":1e2,"height":100}],\r\n "edges": []\r\n}\r\n'
        })
        await run(device, { include: [BOARD] }, 1)
        expect((await filesOf(copy)).has(`canvases/${BOARD}`)).toBe(true)

        const next = await plan(device, { include: [] })

        expect(next.plan.update).toEqual([])
    })

    test('a canvas with a byte order mark is held, and nothing of it is stored', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: '﻿' + board([text('t', 'BOM_TEXT')])
        })
        const planned = await run(device, { include: [BOARD] }, 1)
        expect(planned.heldCanvases.map((one) => one.path)).toEqual([BOARD])
        expect(await ofCanvases(copy)).not.toContain('BOM_TEXT')
    })

    test('a change of the vault file that changes what is published is a change of the source', async () => {
        await using stores = await makeMemoryStores()
        const base = (extra: Record<string, unknown>): string =>
            board([{ ...card('a', COMPOST), ...extra }, text('z', 'words')])
        const { vault, device } = await setUp(stores, { [BOARD]: base({}) })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        for (const change of [
            { color: '3' },
            { x: 5 },
            { subpath: '#Other' },
            { file: TRELLIS },
            { unknownKey: 1 }
        ]) {
            await writeFile(join(vault, BOARD), base(change))
            expect((await plan(device, { include: [] })).plan.update).toEqual([BOARD])
            await writeFile(join(vault, BOARD), base({}))
        }
    })
})

describe('attack 6: canvases that name each other', () => {
    test('two canvases with a card of each other reach a stable state', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', SECOND), card('c', COMPOST)]),
            [SECOND]: board([card('a', BOARD)])
        })
        await run(device, { include: [BOARD, SECOND] }, 1)
        await run(device, {}, 2)
        await run(device, {}, 3)
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
        await unpublish(device, [BOARD], at(4))
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
        const second = (await filesOf(copy)).get(`canvases/${SECOND}`) ?? ''
        expect(second).not.toContain('One.canvas')
        expect(second).toContain('withheld')
    })
})

describe('attack 7: what a face shows', () => {
    test('the queue lists no canvas, and the plan of a face names the canvases that it updates and moves', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST)]),
            [SECOND]: board([text('t', 'two')])
        })
        await run(device, { include: [BOARD, SECOND] }, 1)
        await run(device, { include: [COMPOST] }, 2)
        await moveFile(vault, SECOND, 'Elsewhere/Two.canvas', 3)

        const queue = await status(device)
        const planned = await plan(device, { include: [] })

        const lists = JSON.stringify([
            queue.changed,
            queue.new,
            queue.technicalUpdates,
            queue.toRemove,
            queue.renamed,
            queue.pairings,
            queue.missing,
            queue.unchanged,
            queue.unpublished
        ])
        expect(lists).not.toContain('.canvas')
        expect(await ofCanvases(copy)).not.toBe('')
        // The plan that the publication center states holds them.
        expect(planned.plan.update).toEqual([BOARD])
        expect(planned.plan.move.map((move) => move.to)).toEqual(['Elsewhere/Two.canvas'])
    })
})

describe('an unpublished canvas', () => {
    test('an unpublished canvas keeps no path of a note that leaves after it', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        await unpublish(device, [BOARD], at(2))
        await unpublish(device, [COMPOST], at(3))

        // The entry of the unpublished canvas lists `links` of its last publication.
        expect(await ofCanvases(copy)).not.toContain('Compost')
    })

    test('an image that only the unpublished canvas used is withdrawn, and the lists come back', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST), card('i', 'Attachments/garden-plan.png')])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        expect(await readdir(stores.attachmentStorage, { recursive: true })).not.toEqual([])

        await unpublish(device, [BOARD], at(2))
        await run(device, {}, 3)

        expect(await readdir(stores.attachmentStorage, { recursive: true })).toEqual([])
        expect(await ofCanvases(copy)).not.toContain('garden-plan')

        await run(device, { include: [BOARD] }, 4)
        const body = await ofCanvases(copy)
        expect(body).toContain('garden-plan.png')
        expect(body).toContain('Compost basics.md')
    })

    test('a taken down canvas keeps no path of a note that leaves after it', async () => {
        await using stores = await makeMemoryStores()
        const { copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST, `#${HEAD}`)])
        })
        await run(device, { include: [BOARD, COMPOST] }, 1)
        await takedown(device, [BOARD], at(2))
        await takedown(device, [COMPOST], at(3))

        expect(await ofCanvases(copy)).not.toContain('Compost')
    })
})

describe('a canvas that the author did not select', () => {
    test('a technical update never brings back a canvas that was unpublished or taken down', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, device } = await setUp(stores, {
            [BOARD]: board([card('a', COMPOST)]),
            [SECOND]: board([card('a', COMPOST)])
        })
        await run(device, { include: [BOARD, SECOND, COMPOST] }, 1)
        await unpublish(device, [BOARD], at(2))
        await takedown(device, [SECOND], at(3))
        await unpublish(device, [COMPOST], at(4))
        await writeFile(join(vault, BOARD), board([card('a', COMPOST), text('t', 'changed')]))
        await run(device, { include: [COMPOST] }, 5)
        await run(device, {}, 6)

        const stored = [...(await filesOf(copy)).keys()].filter((name) =>
            name.startsWith('canvases/')
        )
        expect(stored).toEqual([])
        expect((await plan(device, { include: [] })).plan.update).toEqual([])
    })
})
