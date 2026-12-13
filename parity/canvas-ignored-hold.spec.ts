import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { bothSides, CARD_BOX, LIVE, SHED } from './canvas-ignored-test-setup.ts'
import { buildProgram } from './harness.ts'

// The attack review of issue 162: the list of ignored paths, the guard of one
// canvas (R129), through both implementations. Each sequence runs the same
// steps on both sides; the outcomes and the content stores must be the same,
// and nothing of a canvas on the list may stay in the content store.

setDefaultTimeout(600_000)

beforeAll(buildProgram, 600_000)

describe.concurrent('parity of the hold of an unignored canvas (issue 164)', () => {
    test('a plan without paths holds the edit of a canvas taken off the list, until the author names it', async () => {
        const PRIVATE = 'Private words of the shed'
        const edited = `{"nodes":[{"id":"t","type":"text","text":"${PRIVATE}",${CARD_BOX}}],"edges":[]}`
        const outcome = await bothSides([
            LIVE,
            { do: 'setting', action: 'ignore', path: SHED, time: '2031-09-04T08:00:00Z' },
            // While the canvas is on the list, the author writes a private card.
            { do: 'write', path: SHED, text: edited },
            { do: 'setting', action: 'unignore', path: SHED, time: '2031-09-04T08:10:00Z' },
            // An agent publishes, then publishes again: the edit waits for a tick.
            { do: 'publish', include: [], time: '2031-09-04T09:00:00Z' },
            { do: 'publish', include: [], time: '2031-09-04T10:00:00Z' },
            // The author names the canvas.
            { do: 'publish', include: [SHED], time: '2031-09-04T11:00:00Z' }
        ])

        expect(outcome.outcomes.slice(1, 3)).toEqual(['proposed,confirmed', 'proposed,confirmed'])
        for (const text of outcome.outcomes.slice(3, 5)) {
            const value = JSON.parse(text) as { update: string[]; publish: string[] }
            expect([...value.update, ...value.publish]).not.toContain(SHED)
        }
        const last = JSON.parse(outcome.outcomes[5] ?? '{}') as { update: string[] }
        expect(last.update).toContain(SHED)
        expect(outcome.store[`canvases/${SHED}`]).toContain(PRIVATE)
        const entry = Object.entries(outcome.store).find(
            ([name, text]) => name.startsWith('manifest/') && text.includes(`"path": "${SHED}"`)
        )?.[1]
        expect(entry).toBeDefined()
        expect(entry).not.toContain('updateHeld')
    })

    test('a publication without paths after the unignore writes no private card on either side', async () => {
        const PRIVATE = 'Private words of the shed'
        const edited = `{"nodes":[{"id":"t","type":"text","text":"${PRIVATE}",${CARD_BOX}}],"edges":[]}`
        const outcome = await bothSides([
            LIVE,
            { do: 'setting', action: 'ignore', path: SHED, time: '2031-09-04T08:00:00Z' },
            { do: 'write', path: SHED, text: edited },
            { do: 'setting', action: 'unignore', path: SHED, time: '2031-09-04T08:10:00Z' },
            { do: 'publish', include: [], time: '2031-09-04T09:00:00Z' }
        ])

        expect(JSON.stringify(outcome.store)).not.toContain(PRIVATE)
        const entry = Object.entries(outcome.store).find(
            ([name, text]) => name.startsWith('manifest/') && text.includes(`"path": "${SHED}"`)
        )?.[1]
        expect(entry).toContain('"updateHeld": true')
    })
})
