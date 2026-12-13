import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import {
    bothSides,
    CAFE,
    DENIED,
    listOf,
    LIVE,
    OPEN,
    SECRET,
    SHED
} from './canvas-ignored-test-setup.ts'
import type { Step } from './canvas-ignored-test-setup.ts'
import { buildProgram } from './harness.ts'

// The attack review of issue 162: the list of ignored paths, the guard of one
// canvas (R129), through both implementations. Each sequence runs the same
// steps on both sides; the outcomes and the content stores must be the same,
// and nothing of a canvas on the list may stay in the content store.

setDefaultTimeout(600_000)

beforeAll(buildProgram, 600_000)

describe.concurrent('parity of the list of ignored paths (issue 162)', () => {
    test('a canvas put on the list while it is published, then taken off the list, through the edits', async () => {
        const outcome = await bothSides([
            LIVE,
            // An agent: a proposal, which takes nothing away by itself.
            { do: 'edit', action: 'ignore', path: SHED, time: '2031-09-04T08:00:00Z' },
            { do: 'edit', action: 'ignore', path: CAFE, time: '2031-09-04T08:01:00Z' },
            {
                do: 'edit',
                action: 'ignore',
                path: CAFE.normalize('NFD'),
                time: '2031-09-04T08:02:00Z',
                refused: 'there is no canvas at'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: 'Atk/.hidden/Ghost.canvas',
                time: '2031-09-04T08:03:00Z',
                refused: 'there is no canvas at'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: 'Atk/folder.canvas',
                time: '2031-09-04T08:04:00Z',
                refused: 'there is no canvas at'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: `./${SHED}`,
                time: '2031-09-04T08:05:00Z',
                refused: 'is not a vault path'
            },
            {
                do: 'edit',
                action: 'ignore',
                path: '90 Locked Shed/Secret.canvas',
                time: '2031-09-04T08:06:00Z',
                refused: 'is in a folder of the deny list'
            },
            { do: 'edit', action: 'unignore', path: CAFE, time: '2031-09-04T08:07:00Z' },
            { do: 'guards' },
            // The proposal took nothing away: the canvas is still published.
            { do: 'publish', include: [], time: '2031-09-04T09:00:00Z' }
        ])

        const [, proposed, applied] = outcome.outcomes
        expect(JSON.parse(proposed ?? '{}')).toMatchObject({
            edit: { action: 'ignore', path: SHED, state: 'proposed', removes: [SHED] }
        })
        expect(JSON.parse(applied ?? '{}')).toMatchObject({
            edit: { action: 'ignore', path: CAFE, state: 'applied' }
        })
        expect(JSON.parse(outcome.outcomes[8] ?? '{}')).toMatchObject({
            edit: { action: 'unignore', path: CAFE, state: 'proposed' }
        })
        expect(outcome.outcomes.slice(3, 8)).toEqual([
            'refused: there is no canvas at',
            'refused: there is no canvas at',
            'refused: there is no canvas at',
            'refused: is not a vault path',
            'refused: is in a folder of the deny list'
        ])
        expect(JSON.parse(outcome.outcomes[9] ?? '{}')).toMatchObject({ ignoredPaths: [CAFE] })
        expect(JSON.parse(outcome.store['configuration.json'] ?? '{}')).toEqual({
            denyList: DENIED,
            ignoredPaths: [CAFE]
        })
        expect(outcome.store[`canvases/${SHED}`]).toContain(SECRET)
    })

    test('a rename keeps the canvas under its guard, and the publication writes the moved list', async () => {
        const outcome = await bothSides([
            LIVE,
            listOf([CAFE]),
            { do: 'rename', from: 'Cafe board', to: 'Moved board', time: '2031-09-05T08:00:00Z' },
            {
                do: 'publish',
                include: ['Moved board/Café.canvas'],
                time: '2031-09-05T09:00:00Z',
                refused: 'is on the ignored paths of the configuration'
            },
            { do: 'publish', include: [], accept: [], time: '2031-09-05T10:00:00Z' },
            {
                do: 'publish',
                include: ['Moved board/Café.canvas'],
                time: '2031-09-05T11:00:00Z',
                refused: 'is on the ignored paths of the configuration'
            }
        ])

        expect(JSON.parse(outcome.store['configuration.json'] ?? '{}')).toEqual({
            denyList: DENIED,
            ignoredPaths: ['Moved board/Café.canvas']
        })
        expect(
            Object.keys(outcome.store).some((name) => name.includes('Café')),
            'no file of the canvas on the list'
        ).toBe(false)
    })
})

describe.concurrent(
    'parity of the list of ignored paths after a line of a canvas (issue 163)',
    () => {
        test('renamed while published, swapped with an open canvas, moved into a folder of the deny list', async () => {
            const MOVED = 'Atk/Moved/Shed plan.canvas'
            const LOCKED = '90 Locked Shed/Shed plan.canvas'
            const SWAP = 'Cafe board/Swap.canvas'
            const line = (from: string, to: string): Step => ({
                do: 'rename',
                kind: 'note',
                from,
                to,
                time: '2031-09-06T08:00:00Z'
            })
            const outcome = await bothSides([
                LIVE,
                listOf([SHED, CAFE]),
                line(SHED, MOVED),
                // The canvas on the list and the open, published one swap their names.
                line(CAFE, SWAP),
                line(OPEN, CAFE),
                line(SWAP, OPEN),
                {
                    do: 'publish',
                    include: [MOVED],
                    time: '2031-09-06T09:00:00Z',
                    refused: 'is on the ignored paths of the configuration'
                },
                {
                    do: 'publish',
                    include: [CAFE],
                    time: '2031-09-06T09:01:00Z',
                    refused: 'is on the ignored paths of the configuration'
                },
                {
                    do: 'publish',
                    include: [],
                    accept: [OPEN, SHED],
                    time: '2031-09-06T10:00:00Z'
                },
                line(MOVED, LOCKED),
                { do: 'publish', include: [], time: '2031-09-06T11:00:00Z' },
                { do: 'guards' }
            ])

            expect(JSON.parse(outcome.outcomes[3] ?? '{}')).toMatchObject({
                forcedRemove: [OPEN, SHED],
                move: []
            })
            expect(JSON.parse(outcome.store['configuration.json'] ?? '{}')).toEqual({
                denyList: DENIED,
                ignoredPaths: [LOCKED, CAFE, OPEN]
            })
            for (const name of Object.keys(outcome.store)) {
                expect(name.startsWith('canvases/'), name).toBe(false)
            }
            for (const [name, text] of Object.entries(outcome.store)) {
                expect(text, name).not.toContain(SECRET)
                if (name !== 'configuration.json' && name !== 'edits.json') {
                    expect(text, name).not.toContain('Shed plan')
                    expect(text, name).not.toContain('Café')
                }
            }
        })
    }
)
