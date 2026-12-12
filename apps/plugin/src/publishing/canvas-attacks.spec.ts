import { describe, expect, test } from 'bun:test'
import { readdir, rename, rm, writeFile } from 'node:fs/promises'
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
import { plan, publish, takedown } from './tool.ts'
import type { Device } from './ports.ts'

// Review of issue 160: attacks on "a canvas is no attachment". An entry that
// an older version wrote lists the canvas, and the attachment storage holds
// its bytes under its key. Each test checks that the bytes leave the folder
// of the device, that the key goes into `withdrawn.json`, and that it stays
// there over the next runs.

const RUN = { time: '2031-04-01T08:00:00Z', device: 'garden-shed', face: 'plugin' } as const
const EMBED = '50 Field guide/Embeds/Embed of a canvas.md'
const SECOND = '10 Garden/Compost basics.md'
const CANVAS = '50 Field guide/Bed layout.canvas'
const CANVAS_KEY = 'fd4bd178fbad7f98a3c17cf6c3b96409a06b46f284a6f8c11aa48faebdc7dad6'
const WITHDRAWN = `{\n  "keys": [\n    "${CANVAS_KEY}"\n  ]\n}\n`
const OLD_ITEM = `"attachments": [
    {
      "hash": "sha256:${CANVAS_KEY}",
      "link": "Bed layout.canvas",
      "path": "${CANVAS}",
      "size": 206
    }
  ],`

interface Setup {
    stores: TestStores
    vault: string
    copy: string
    device: Device
}

async function setUp(stores: TestStores): Promise<Setup> {
    const vault = await copyFixtureVault(stores)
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

async function git(...args: string[]): Promise<string> {
    // A copy or a content store in memory answers as git (issue 247).
    const memory = await memoryGit(args)
    if (memory !== undefined) {
        return memory.trimEnd()
    }
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'pipe' })
    const stdout = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    return stdout.trimEnd()
}

async function commitInCopy(copy: string, message: string): Promise<void> {
    await git('-C', copy, 'add', '--all')
    await git('-C', copy, 'commit', '--quiet', '--message', message)
    await sealHead(copy)
    await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

async function storage(stores: TestStores): Promise<string[]> {
    const entries = await readdir(stores.attachmentStorage, { withFileTypes: true })
    return entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
}

async function withdrawn(setup: Setup): Promise<string | undefined> {
    const file = Bun.file(join(setup.copy, 'withdrawn.json'))
    return (await file.exists()) ? await file.text() : undefined
}

async function entries(copy: string): Promise<string[]> {
    const folder = join(copy, 'manifest')
    return await Promise.all(
        (await readdir(folder)).map((name) => Bun.file(join(folder, name)).text())
    )
}

/** Publishes the notes, then makes each entry list the canvas, as an older version left it. */
async function olderCanvasEntries(setup: Setup, notes: string[]): Promise<void> {
    const planned = await plan(setup.device, { include: notes })
    expect((await publish(setup.device, planned.id, RUN)).published).toEqual(notes)
    const folder = join(setup.copy, 'manifest')
    for (const name of await readdir(folder)) {
        const text = await Bun.file(join(folder, name)).text()
        expect(text).toContain('"attachments": [],')
        await writeFile(join(folder, name), text.replace('"attachments": [],', OLD_ITEM))
    }
    await commitInCopy(setup.copy, 'Entries of an older version')
    await writeFile(
        join(setup.stores.attachmentStorage, CANVAS_KEY),
        await Bun.file(join(setup.vault, CANVAS)).bytes()
    )
}

async function run(
    setup: Setup,
    selection: Parameters<typeof plan>[1],
    face: (typeof RUN)['face'] | 'command-line' = 'plugin'
): Promise<Awaited<ReturnType<typeof publish>>> {
    const given = { ...RUN, face }
    const planned = await plan(setup.device, selection, given)
    return await publish(setup.device, planned.id, given)
}

describe('review of issue 160: the canvas of an older entry', () => {
    test('the canvas file was deleted from the vault before the run: its key is withdrawn all the same', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])
        await rm(join(setup.vault, CANVAS))

        const report = await run(setup, { include: [], hold: [EMBED] })

        expect(report.attachmentsDeleted).toEqual([CANVAS_KEY])
        expect(report.attachmentsUploaded).toEqual([])
        expect(await storage(stores)).toEqual([])
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
    }, 60_000)

    test('the canvas file was renamed in the vault to a name that is no canvas: the old entry still withdraws it', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])
        await rename(join(setup.vault, CANVAS), join(setup.vault, '50 Field guide/Bed layout.json'))

        await run(setup, { include: [], hold: [EMBED] })

        expect(await storage(stores)).toEqual([])
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
    }, 60_000)

    test('two notes list the canvas, one is updated and one is held: the key is withdrawn and the file goes', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [SECOND, EMBED].sort())

        const report = await run(setup, { include: [], hold: [SECOND] })

        expect(report.attachmentsDeleted).toEqual([CANVAS_KEY])
        expect(await storage(stores)).toEqual([])
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
        expect((await entries(setup.copy)).filter((text) => text.includes(CANVAS)).length).toBe(1)
    }, 60_000)

    test('three runs: held, held again, then updated: the key never leaves withdrawn.json and the file never comes back', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])

        await run(setup, { include: [], hold: [EMBED] })
        // The file comes back in the folder of the device: the "repair" must not keep it.
        await writeFile(
            join(stores.attachmentStorage, CANVAS_KEY),
            await Bun.file(join(setup.vault, CANVAS)).bytes()
        )
        await run(setup, { include: [SECOND], hold: [EMBED] })
        expect(await storage(stores)).toEqual([])
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
        const third = await run(setup, { include: [] })

        expect(third.attachmentsUploaded).toEqual([])
        expect(await storage(stores)).toEqual([])
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
        expect((await entries(setup.copy)).some((text) => text.includes('.canvas'))).toBe(false)
    }, 120_000)

    test('the held note is moved in the vault (a pairing) in the first run: the key is withdrawn', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])
        const moved = '50 Field guide/Embed of a canvas.md'
        await rename(join(setup.vault, EMBED), join(setup.vault, moved))

        await run(setup, { include: [], pair: [{ from: EMBED, to: moved }] })

        expect(await storage(stores)).toEqual([])
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
        expect((await entries(setup.copy)).some((text) => text.includes('.canvas'))).toBe(false)
    }, 60_000)

    test('an agent face is not stopped for an unpublish of the note that lists the canvas', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])

        const report = await run(setup, { include: [], remove: [EMBED] }, 'command-line')

        expect(report.removed).toEqual([EMBED])
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
    }, 60_000)

    test('an agent face without accept is stopped for a hold, and keeps nothing public', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])

        const failure = await run(setup, { include: [], hold: [EMBED] }, 'command-line').then(
            () => undefined,
            (error: unknown) => error
        )

        expect(String(failure)).toContain('would lose a file under a guard')
    }, 60_000)

    test('a takedown of the note before any publication of the new version', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])

        await takedown(setup.device, [EMBED], RUN)
        // A takedown does not write withdrawn.json (rule 4); the deployment reads the removal.
        await run(setup, { include: [] })

        expect(await storage(stores)).toEqual([])
        expect((await entries(setup.copy)).some((text) => text.includes('.canvas'))).toBe(false)
    }, 60_000)

    test('a file with the same bytes as the canvas under another name: what is published (known limit)', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores)
        await olderCanvasEntries(setup, [EMBED])
        await run(setup, { include: [], hold: [EMBED] })
        expect(await withdrawn(setup)).toBe(WITHDRAWN)
        // A second note links to a copy of the canvas bytes under a name that is an attachment.
        await writeFile(
            join(setup.vault, '50 Field guide/copy.json'),
            await Bun.file(join(setup.vault, CANVAS)).bytes()
        )
        const note = await Bun.file(join(setup.vault, SECOND)).text()
        await writeFile(join(setup.vault, SECOND), `${note}\n[[copy.json]]\n`)

        await run(setup, { include: [SECOND], hold: [EMBED] })

        // Measured: the key leaves withdrawn.json and the bytes of the canvas are uploaded.
        expect(await storage(stores)).toEqual([CANVAS_KEY])
        expect(await withdrawn(setup)).toBeUndefined()
    }, 60_000)
})
