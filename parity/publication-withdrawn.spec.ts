import { beforeAll, describe, expect, test } from 'bun:test'
import { readdir, rename, writeFile } from 'node:fs/promises'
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
    IMAGE,
    IMAGE_KEY,
    LATER,
    PLAN,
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

// Issue 120: a held note still lists an image that came under a guard. Both
// implementations delete it from the attachment storage and write the same
// withdrawn.json into the content store, so every deployment deletes it from
// the object storage of the host.
describe.concurrent('parity of the withdrawn keys', () => {
    async function withdrawStory(toolOf: (vault: string, copy: string) => Tool): Promise<Result> {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const tool = toolOf(vault, copy)
        await tool.publish({ include: [PLAN] }, TIME)
        await rename(join(vault, IMAGE), join(vault, '90 Locked Shed', 'garden-plan.png'))
        await tool.publish({ include: [], hold: [PLAN], accept: [PLAN] }, LATER)
        return await resultOf(vault, copy)
    }

    test('both implementations write the same withdrawn.json, with the key only', async () => {
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => withdrawStory(typescriptTool),
            () => withdrawStory(rustTool)
        )

        expect(fromRust.store).toEqual(fromTypeScript.store)
        expect(fromRust.storage).toEqual(fromTypeScript.storage)
        expect(fromTypeScript.store['withdrawn.json']).toBe(
            `{\n  "keys": [\n    "${IMAGE_KEY}"\n  ]\n}\n`
        )
        expect(fromTypeScript.storage).toEqual({})
    }, 240_000)

    // Issue 160: an entry that an older version wrote lists a canvas, which
    // is no attachment now. Both implementations delete it from the
    // attachment storage and write its key into withdrawn.json, whether the
    // note is held, updated or unpublished in that first publication.
    async function canvasStory(
        toolOf: (vault: string, copy: string) => Tool,
        way: 'held' | 'updated' | 'unpublished'
    ): Promise<Result & { status: string }> {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const tool = toolOf(vault, copy)
        await tool.publish({ include: [EMBED] }, TIME)
        const folder = join(copy, 'manifest')
        for (const name of await readdir(folder)) {
            const text = await Bun.file(join(folder, name)).text()
            await writeFile(
                join(folder, name),
                text.replace(
                    '"attachments": [],',
                    `"attachments": [
    {
      "hash": "sha256:${CANVAS_KEY}",
      "link": "Bed layout.canvas",
      "path": "${CANVAS}",
      "size": 206
    }
  ],`
                )
            )
        }
        await git(copy, 'add', '--all')
        await git(copy, 'commit', '--quiet', '--message', 'An entry of an older version')
        await sealHead(copy)
        await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
        await writeFile(
            join(storageOf(copy), CANVAS_KEY),
            await Bun.file(join(vault, CANVAS)).bytes()
        )
        const queue = await tool.status()
        if (way === 'held') {
            await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
        } else if (way === 'updated') {
            // The update drops the canvas, and the plan still names the entry
            // in guardedAttachments, as for a file under a guard.
            await tool.publish({ include: [], accept: [EMBED] }, LATER)
        } else {
            await tool.unpublish([EMBED], LATER)
        }
        return { ...(await resultOf(vault, copy)), status: queue }
    }

    test.each(['held', 'updated', 'unpublished'] as const)(
        'both implementations withdraw the canvas of an older entry whose note is %s',
        async (way) => {
            const [fromTypeScript, fromRust] = await bothSidesAtOnce(
                () => canvasStory(typescriptTool, way),
                () => canvasStory(rustTool, way)
            )

            expect(fromRust.status).toEqual(fromTypeScript.status)
            expect(fromRust.store).toEqual(fromTypeScript.store)
            expect(fromRust.storage).toEqual(fromTypeScript.storage)
            expect(fromTypeScript.store['withdrawn.json']).toBe(
                `{
  "keys": [
    "${CANVAS_KEY}"
  ]
}
`
            )
            expect(fromTypeScript.storage).toEqual({})
            expect(JSON.parse(fromTypeScript.status)).toMatchObject({
                technicalUpdates: [EMBED]
            })
            // Only a held entry, until its update, still names the canvas: an
            // unpublished entry keeps the paths of its note only (issue 224).
            const naming = Object.entries(fromTypeScript.store).filter(
                ([path, text]) => path.startsWith('manifest/') && text.includes(CANVAS)
            )
            expect(naming.length).toBe(way === 'held' ? 1 : 0)
        },
        240_000
    )
})
