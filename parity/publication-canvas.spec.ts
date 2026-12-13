import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { copyFixtureVault, makeContentStoreCopy, makeTestStores } from '@dsebastien-website/testing'
import { LATER, resultOf, rustTool, TIME, typescriptTool } from './publication-test-setup.ts'
import type { Result, Tool } from './publication-test-setup.ts'
import { bothSidesAtOnce, buildProgram } from './harness.ts'

// The parity rule of `publication.spec.ts`, with its set-up in `publication-test-setup.ts`.

beforeAll(buildProgram, 600_000)

// The publication of a canvas (R129, issue 161) in both implementations: the
// cleaned canvas with its withheld cards, the entry, the lists of the plan,
// a canvas that is not JSON, a technical update after an unpublish, a
// takedown and a forced removal. Every step compares the queue, the plan,
// its lists, the report, the content store, the vault and the attachments.
describe('parity of a canvas', () => {
    const BOARD = 'Boards/Beds board.canvas'
    const SMALL = 'Boards/Small board.canvas'
    const BROKEN = 'Boards/Broken.canvas'
    const COMPOST = '10 Garden/Compost basics.md'
    const DRAFT = '10 Garden/Winter plan (draft).md'
    const node = (id: string, extra: Record<string, unknown>): Record<string, unknown> => ({
        id,
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        ...extra
    })
    const BOARD_TEXT = `${JSON.stringify({
        nodes: [
            node('g1', {
                type: 'group',
                label: 'North bed',
                background: '90 Locked Shed/Attachments/shed-key.png'
            }),
            node('t1', {
                type: 'text',
                text: 'Turn the [[Compost basics]].\r\nSee ![[garden-plan.png]] and [[Winter plan (draft)]].'
            }),
            node('f1', { type: 'file', file: COMPOST, subpath: '#Compost basics' }),
            node('f2', { type: 'file', file: DRAFT, subpath: '#A heading', color: '5' }),
            node('f3', { type: 'file', file: '90 Locked Shed/Greenhouse alarm code.md' }),
            node('f4', { type: 'file', file: '10 Garden/Neighbour dispute.md' }),
            node('f5', { type: 'file', file: 'Attachments/garden-plan.png' }),
            node('f6', { type: 'file', file: SMALL }),
            node('f7', { type: 'file', file: 'Attachments/none.png' }),
            node('p1', { type: 'mindmap', file: DRAFT }),
            node('l1', { type: 'link', url: 'https://example.org/beds', extra: DRAFT })
        ],
        edges: [
            {
                id: 'e1',
                fromNode: 't1',
                toNode: 'f2',
                label: 'later',
                fromSide: 'right',
                toEnd: 'arrow'
            },
            { id: 'e2', fromNode: 't1', toNode: 'p1' }
        ],
        pluginData: DRAFT
    })}\n`

    async function story(toolOf: (vault: string, copy: string) => Tool): Promise<unknown[]> {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await mkdir(join(vault, 'Boards'), { recursive: true })
        await writeFile(join(vault, BOARD), BOARD_TEXT)
        await writeFile(join(vault, SMALL), '{"nodes":[],"edges":[]}')
        await writeFile(join(vault, BROKEN), '{"nodes": [{"id": "a"')
        const tool = toolOf(vault, copy)
        const steps: unknown[] = [await tool.status()]
        const record = async (step: unknown): Promise<void> => {
            steps.push(step, await tool.status(), await resultOf(vault, copy))
        }
        // The board, the small board and the broken one, with one note of a card.
        await record(await tool.publish({ include: [BOARD, BROKEN, COMPOST, SMALL] }, TIME))
        // The note of a card leaves: the board is a technical update.
        await record(await tool.unpublish([COMPOST], LATER))
        await record(await tool.publish({ include: [] }, '2031-04-03T09:00:00Z'))
        // The small board moves into a folder of the deny list: a forced removal.
        await rename(join(vault, SMALL), join(vault, '90 Locked Shed', 'Small board.canvas'))
        await record(await tool.publish({ include: [], accept: [SMALL] }, '2031-04-04T09:00:00Z'))
        await record(await tool.takedown([BOARD], '2031-04-05T09:00:00Z'))
        return steps
    }

    test('both implementations publish, update and remove a canvas in the same way', async () => {
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => story(typescriptTool),
            () => story(rustTool)
        )

        expect(fromRust.length).toBe(fromTypeScript.length)
        for (const [index, step] of fromTypeScript.entries()) {
            expect(fromRust[index], `step ${String(index)}`).toEqual(step)
        }
        // The comparison has something to compare: the cleaned board of the
        // first publication, with its withheld cards.
        const first = fromTypeScript[3] as Result
        const cleaned = first.store[`canvases/${BOARD}`] ?? ''
        expect(cleaned).toContain('"type": "withheld"')
        for (const secret of [
            'Winter plan (draft).md',
            'A heading',
            'Greenhouse',
            'Neighbour',
            'mindmap',
            'shed-key',
            'none.png'
        ]) {
            expect(cleaned).not.toContain(secret)
        }
        expect(Object.keys(first.store).filter((path) => path.startsWith('canvases/'))).toEqual([
            `canvases/${BOARD}`,
            `canvases/${SMALL}`
        ])
    }, 480_000)
})
