import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import {
    bothSides,
    CAFE,
    COMPOST,
    listOf,
    LIVE,
    nextRun,
    NOT_A_CANVAS,
    NOT_A_LIST,
    NOT_A_PATH,
    OPEN,
    SECRET,
    SHED,
    UNNAMED
} from './canvas-ignored-test-setup.ts'
import type { Step } from './canvas-ignored-test-setup.ts'
import { buildProgram } from './harness.ts'

// The attack review of issue 162: the list of ignored paths, the guard of one
// canvas (R129), through both implementations. Each sequence runs the same
// steps on both sides; the outcomes and the content stores must be the same,
// and nothing of a canvas on the list may stay in the content store.

setDefaultTimeout(600_000)

beforeAll(buildProgram, 600_000)

describe('parity of the list of ignored paths (issue 162)', () => {
    test('a list that the tool cannot read, or whose entry names no canvas, stops every run on both sides', async () => {
        const wrong: [unknown, string][] = [
            [[SHED.toLowerCase()], UNNAMED],
            [['ATK/Shed plan.canvas'], UNNAMED],
            [[CAFE.normalize('NFD')], UNNAMED],
            [['Atk/.hidden/Ghost.canvas'], UNNAMED],
            [['Atk/folder.canvas'], UNNAMED],
            [['Atk/Nothing here.canvas'], UNNAMED],
            [[`./${SHED}`], NOT_A_PATH],
            [[`../${SHED}`], NOT_A_PATH],
            [[`/${SHED}`], NOT_A_PATH],
            [[SHED.replace('/', '\\')], NOT_A_PATH],
            [[`${SHED}/`], NOT_A_PATH],
            [['Atk//Shed plan.canvas'], NOT_A_PATH],
            [[''], NOT_A_PATH],
            [[`${SHED} `], NOT_A_CANVAS],
            [['Atk/Shed plan.CANVAS'], NOT_A_CANVAS],
            [['Atk'], NOT_A_CANVAS],
            [[COMPOST], NOT_A_CANVAS],
            [[`${SHED}.md`], NOT_A_CANVAS],
            [SHED, NOT_A_LIST],
            [null, NOT_A_LIST],
            [3, NOT_A_LIST],
            [{ [SHED]: true }, NOT_A_LIST],
            [[SHED, 3], NOT_A_LIST],
            [[[SHED]], NOT_A_LIST],
            [[SHED, OPEN, SHED], 'the ignored paths name "Atk/Shed plan.canvas" two times']
        ]
        const steps: Step[] = [LIVE]
        for (const [index, [value, reason]] of wrong.entries()) {
            steps.push(
                listOf(value),
                nextRun(`2031-09-02T08:${String(index).padStart(2, '0')}:00Z`, reason)
            )
        }
        // Then a list that names the canvas: it leaves the store.
        steps.push(listOf([SHED]), nextRun('2031-09-03T08:00:00Z'))
        const outcome = await bothSides(steps)

        const refusals = outcome.outcomes.slice(1, -1)
        expect(refusals).toEqual(wrong.map(([, reason]) => `refused: ${reason}`))
        expect(JSON.parse(outcome.outcomes.at(-1) ?? '{}')).toMatchObject({
            forcedRemove: [SHED]
        })
        expect(outcome.store[`canvases/${SHED}`]).toBeUndefined()
        for (const [name, text] of Object.entries(outcome.store)) {
            expect(text, name).not.toContain(SECRET)
            if (name !== 'configuration.json') {
                expect(text, name).not.toContain('Shed plan')
            }
        }
        // The card of the canvas on the list is a withheld card.
        expect(outcome.store[`canvases/${OPEN}`]).toContain('"type": "withheld"')
    })
})
