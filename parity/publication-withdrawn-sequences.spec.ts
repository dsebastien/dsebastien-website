import { beforeAll, describe, expect, test } from 'bun:test'
import { readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    sealHead
} from '@dsebastien-website/testing'
import {
    CANVAS,
    CANVAS_KEY,
    EMBED,
    git,
    LATER,
    resultOf,
    rustTool,
    storageOf,
    TIME,
    typescriptTool
} from './publication-test-setup.ts'
import type { Result, Tool } from './publication-test-setup.ts'
import { bothSidesAtOnce, buildProgram } from './harness.ts'

// The parity rule of `publication.spec.ts`, with its set-up in `publication-test-setup.ts`.

beforeAll(buildProgram, 600_000)

describe.concurrent('parity of the withdrawn keys', () => {
    // The scenarios of the review of issue 160 (canvas-attacks.spec.ts), in
    // both implementations. Each compares the queue before and after the
    // runs, the content store and the attachment folder.
    const SECOND = '10 Garden/Compost basics.md'
    const MOVED = '50 Field guide/Embed of a canvas.md'

    type Sequence = (tool: Tool, vault: string, copy: string) => Promise<void>

    const SEQUENCES: Record<string, { notes: string[]; runs: Sequence }> = {
        'the canvas file was deleted from the vault before the run': {
            notes: [EMBED],
            runs: async (tool, vault) => {
                await rm(join(vault, CANVAS))
                await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
            }
        },
        'the canvas file was renamed in the vault to a name that is no canvas': {
            notes: [EMBED],
            runs: async (tool, vault) => {
                await rename(join(vault, CANVAS), join(vault, '50 Field guide/Bed layout.json'))
                await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
            }
        },
        'two notes list the canvas, one is updated and one is held': {
            notes: [SECOND, EMBED],
            runs: async (tool) => {
                await tool.publish(
                    { include: [], hold: [SECOND], accept: [SECOND, EMBED].sort() },
                    LATER
                )
            }
        },
        'three runs: held, held again with the file put back in the folder, then updated': {
            notes: [EMBED],
            runs: async (tool, vault, copy) => {
                await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
                await writeFile(
                    join(storageOf(copy), CANVAS_KEY),
                    await Bun.file(join(vault, CANVAS)).bytes()
                )
                await tool.publish(
                    { include: [SECOND], hold: [EMBED], accept: [EMBED] },
                    '2031-04-03T09:00:00Z'
                )
                await tool.publish({ include: [], accept: [EMBED] }, '2031-04-04T09:00:00Z')
            }
        },
        'the held note is moved in the first run': {
            notes: [EMBED],
            runs: async (tool, vault) => {
                await rename(join(vault, EMBED), join(vault, MOVED))
                await tool.publish(
                    { include: [], pair: [{ from: EMBED, to: MOVED }], accept: [MOVED] },
                    LATER
                )
            }
        }
    }

    async function sequenceStory(
        toolOf: (vault: string, copy: string) => Tool,
        name: string
    ): Promise<Result & { before: string; after: string }> {
        const sequence = SEQUENCES[name]
        if (sequence === undefined) {
            throw new Error(`no sequence ${name}`)
        }
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const tool = toolOf(vault, copy)
        await tool.publish({ include: [...sequence.notes].sort() }, TIME)
        const folder = join(copy, 'manifest')
        for (const file of await readdir(folder)) {
            const text = await Bun.file(join(folder, file)).text()
            await writeFile(
                join(folder, file),
                text.replace(
                    '"attachments": [],',
                    `"attachments": [{ "hash": "sha256:${CANVAS_KEY}", "link": "Bed layout.canvas", "path": "${CANVAS}", "size": 206 }],`
                )
            )
        }
        await git(copy, 'add', '--all')
        await git(copy, 'commit', '--quiet', '--message', 'Entries of an older version')
        await sealHead(copy)
        await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
        await writeFile(
            join(storageOf(copy), CANVAS_KEY),
            await Bun.file(join(vault, CANVAS)).bytes()
        )
        const before = await tool.status()
        await sequence.runs(tool, vault, copy)
        const after = await tool.status()
        return { ...(await resultOf(vault, copy)), before, after }
    }

    test.each(Object.keys(SEQUENCES))(
        'both implementations withdraw the canvas of an older entry: %s',
        async (name) => {
            const [fromTypeScript, fromRust] = await bothSidesAtOnce(
                () => sequenceStory(typescriptTool, name),
                () => sequenceStory(rustTool, name)
            )

            expect(fromRust.before).toEqual(fromTypeScript.before)
            expect(fromRust.after).toEqual(fromTypeScript.after)
            expect(fromRust.store).toEqual(fromTypeScript.store)
            expect(fromRust.storage).toEqual(fromTypeScript.storage)
            expect(fromTypeScript.store['withdrawn.json']).toBe(
                `{\n  "keys": [\n    "${CANVAS_KEY}"\n  ]\n}\n`
            )
            expect(fromTypeScript.storage).toEqual({})
        },
        480_000
    )
})
