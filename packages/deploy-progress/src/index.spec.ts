import { describe, expect, test } from 'bun:test'
import {
    eventOf,
    foldProgress,
    historyOf,
    historyText,
    leftText,
    medianMs,
    progressLine,
    slowStep,
    stepText,
    stopPolicy,
    timeLeftMs,
    withDeploy
} from './index.ts'
import type { History, ProgressEvent, StepId } from './index.ts'

// The events of a deploy (issue 231): one line per step start, count and
// end. The script writes them, the plugin reads them. Times are in whole
// seconds of a day, in the helper below.

const at = (seconds: number): string => new Date(Date.UTC(2031, 3, 1, 8, 0, seconds)).toISOString()
const ms = (seconds: number): number => Date.UTC(2031, 3, 1, 8, 0, seconds)

const start = (step: StepId, seconds: number): ProgressEvent => ({
    kind: 'start',
    step,
    at: at(seconds)
})
const end = (step: StepId, seconds: number): ProgressEvent => ({
    kind: 'end',
    step,
    at: at(seconds)
})

describe('the event lines of a deploy', () => {
    test('a line of the output is the prefix and one JSON object, and reads back', () => {
        const event: ProgressEvent = {
            kind: 'count',
            step: 'build',
            at: at(5),
            done: 8400,
            total: 20777
        }
        const line = progressLine(event)
        expect(line.startsWith('DEPLOY-PROGRESS {')).toBe(true)
        expect(eventOf(line)).toEqual(event)
    })

    test('a line of the progress file has no prefix, and reads too', () => {
        expect(eventOf('{"kind":"end","step":"upload","at":"2031-04-01T08:00:09.000Z"}')).toEqual({
            kind: 'end',
            step: 'upload',
            at: '2031-04-01T08:00:09.000Z'
        })
    })

    test('a line that is no event is read as nothing', () => {
        for (const line of [
            '',
            'Building the site',
            'DEPLOY-PROGRESS not json',
            'DEPLOY-RESULT {"build":"ok"}',
            '{"kind":"start","step":"nothing","at":"2031-04-01T08:00:00.000Z"}',
            '{"kind":"count","step":"build","at":"2031-04-01T08:00:00.000Z","done":-1}',
            '{"kind":"count","step":"build","at":"not a time","done":1}',
            '{"kind":"start","step":"build"}',
            '[1]'
        ]) {
            expect(eventOf(line)).toBeUndefined()
        }
    })
})

describe('the state that the events give', () => {
    test('the current step is the last one that started and did not end', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('check', 0),
            end('check', 4),
            start('build', 4),
            { kind: 'count', step: 'build', at: at(30), done: 100, total: 400 }
        ])
        expect(state.current?.step).toBe('build')
        expect(state.current).toMatchObject({ done: 100, total: 400 })
        expect(state.steps.map((one) => one.step)).toEqual(['check', 'build'])
        expect(state.finished).toBeUndefined()
    })

    test('a finished deploy has no current step', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: true },
            start('check', 0),
            end('check', 4),
            { kind: 'finish', at: at(5), ok: true }
        ])
        expect(state.current).toBeUndefined()
        expect(state.finished).toEqual({ at: ms(5), ok: true })
        expect(state.takedown).toBe(true)
    })

    test('the end of a deploy carries its result, so that a later load of the plugin reads it', () => {
        const result = { deploy: 'ok', live: true, url: 'https://example.org/', error: null }
        const line = progressLine({ kind: 'finish', at: at(5), ok: true, result })

        const event = eventOf(line)
        const state = foldProgress(event === undefined ? [] : [event])

        expect(event).toEqual({ kind: 'finish', at: at(5), ok: true, result })
        expect(state.finished).toEqual({ at: ms(5), ok: true, result })
        // A result that is no object is left out, and the end still counts.
        expect(eventOf(`{"kind":"finish","at":"${at(5)}","ok":false,"result":[1]}`)).toEqual({
            kind: 'finish',
            at: at(5),
            ok: false
        })
    })

    test('a new begin starts again: only the last deploy of a file counts', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('check', 0),
            { kind: 'begin', at: at(50), takedown: false },
            start('upload', 50)
        ])
        expect(state.steps.map((one) => one.step)).toEqual(['upload'])
    })

    test('the stop request that the script saw is kept', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('switch', 0),
            { kind: 'stopping', at: at(3) }
        ])
        expect(state.stopping).toBe(true)
    })
})

const deploy = (times: Partial<Record<string, number>>): Record<string, number> =>
    times as Record<string, number>

describe('the history of the last deploys', () => {
    test('a deploy that went live adds the length of each step that ended', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('check', 0),
            end('check', 10),
            start('build', 10),
            end('build', 400),
            start('switch', 400),
            { kind: 'finish', at: at(450), ok: true }
        ])
        expect(withDeploy({ deploys: [] }, state).deploys).toEqual([
            { check: 10_000, build: 390_000 }
        ])
    })

    test('a deploy that failed or that stopped adds nothing', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('check', 0),
            end('check', 10),
            { kind: 'finish', at: at(12), ok: false }
        ])
        expect(withDeploy({ deploys: [] }, state).deploys).toEqual([])
    })

    test('it keeps the last 5 deploys', () => {
        let history: History = { deploys: [] }
        for (let index = 1; index <= 7; index += 1) {
            const state = foldProgress([
                { kind: 'begin', at: at(0), takedown: false },
                start('build', 0),
                end('build', index),
                { kind: 'finish', at: at(index), ok: true }
            ])
            history = withDeploy(history, state)
        }
        expect(history.deploys.map((one) => one.build)).toEqual([3000, 4000, 5000, 6000, 7000])
    })

    test('the text of the file reads back, and a broken file is no history', () => {
        const history: History = { deploys: [deploy({ build: 5000 }), deploy({ check: 1000 })] }
        expect(historyOf(historyText(history))).toEqual(history)
        expect(historyOf(undefined)).toEqual({ deploys: [] })
        expect(historyOf('{"deploys":[{"build":"slow"}]}')).toEqual({ deploys: [] })
        expect(historyOf('not json')).toEqual({ deploys: [] })
    })

    test('the median of a step is taken over the deploys that ran it', () => {
        const history: History = {
            deploys: [
                deploy({ build: 100 }),
                deploy({ check: 7 }),
                deploy({ build: 300 }),
                deploy({ build: 200 }),
                deploy({ build: 900 })
            ]
        }
        expect(medianMs(history, 'build')).toBe(250)
        expect(medianMs(history, 'check')).toBe(7)
        expect(medianMs(history, 'upload')).toBeUndefined()
    })
})

describe('the time left', () => {
    const history: History = {
        deploys: [
            deploy({ check: 10_000, build: 400_000, switch: 60_000, live: 20_000 }),
            deploy({ check: 12_000, build: 500_000, switch: 80_000, live: 10_000 })
        ]
    }

    test('it is the rest of the current step from its count rate, plus the medians of the steps to run', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('check', 0),
            end('check', 10),
            start('build', 10),
            { kind: 'count', step: 'build', at: at(110), done: 100, total: 400 }
        ])
        // 300 pages left at 1 page a second, then switch 70 s and live 15 s.
        expect(timeLeftMs(state, history, ms(110))).toBe(300_000 + 70_000 + 15_000)
    })

    test('a step with no count uses its median minus the time spent', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('build', 0)
        ])
        expect(timeLeftMs(state, history, ms(100))).toBe(450_000 - 100_000 + 70_000 + 15_000)
    })

    test('a step that ran longer than its median has no rest, and the steps after it still count', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('build', 0)
        ])
        expect(timeLeftMs(state, history, ms(900))).toBe(70_000 + 15_000)
    })

    test('with no history and no count it is not known', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('build', 0)
        ])
        expect(timeLeftMs(state, { deploys: [] }, ms(10))).toBeUndefined()
    })

    test('with no history, a count still gives the rest of its step', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('upload', 0),
            { kind: 'count', step: 'upload', at: at(20), done: 10, total: 30 }
        ])
        expect(timeLeftMs(state, { deploys: [] }, ms(20))).toBe(40_000)
    })

    test('a finished deploy has none', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            { kind: 'finish', at: at(1), ok: true }
        ])
        expect(timeLeftMs(state, history, ms(2))).toBeUndefined()
    })
})

describe('a slow step', () => {
    const history: History = { deploys: [deploy({ build: 400_000 }), deploy({ build: 400_000 })] }
    const running = foldProgress([{ kind: 'begin', at: at(0), takedown: false }, start('build', 0)])

    test('it runs more than twice its median and at least 2 minutes more', () => {
        expect(slowStep(running, history, ms(799), 30 * 60_000)).toBeUndefined()
        expect(slowStep(running, history, ms(801), 30 * 60_000)).toBe('build')
    })

    test('twice the median is not enough when the median is small', () => {
        const small: History = { deploys: [deploy({ build: 20_000 })] }
        // 3 times the median, but 40 s more only.
        expect(slowStep(running, small, ms(60), 30 * 60_000)).toBeUndefined()
        // More than twice, and more than 2 minutes more.
        expect(slowStep(running, small, ms(141), 30 * 60_000)).toBe('build')
    })

    test('2 minutes more is not enough when the step is under twice its median', () => {
        const long: History = { deploys: [deploy({ build: 3_600_000 })] }
        expect(slowStep(running, long, ms(3_800), 90 * 60_000)).toBeUndefined()
    })

    test('with no history there is no warning before the time limit of the settings', () => {
        expect(slowStep(running, { deploys: [] }, ms(29 * 60), 30 * 60_000)).toBeUndefined()
        expect(slowStep(running, { deploys: [] }, ms(30 * 60), 30 * 60_000)).toBe('build')
    })
})

describe('the texts', () => {
    test('a step with a count says it, with thousands separators', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('build', 0),
            { kind: 'count', step: 'build', at: at(2), done: 8400, total: 20777 }
        ])
        expect(state.current === undefined ? '' : stepText(state.current)).toBe(
            'Building 8,400 of 20,777 pages'
        )
    })

    test('a count with no total says the count only', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('build', 0),
            { kind: 'count', step: 'build', at: at(2), done: 120 }
        ])
        expect(state.current === undefined ? '' : stepText(state.current)).toBe(
            'Building: 120 pages so far'
        )
    })

    test('a step with no count says its name', () => {
        const state = foldProgress([
            { kind: 'begin', at: at(0), takedown: false },
            start('switch', 0)
        ])
        expect(state.current === undefined ? '' : stepText(state.current)).toBe(
            'Putting the new version online'
        )
    })

    test('the time left in minutes, rounded up', () => {
        expect(leftText(5 * 60_000 + 1)).toBe('6 min left')
        expect(leftText(59_000)).toBe('less than 1 min left')
        expect(leftText(65 * 60_000)).toBe('1 h 5 min left')
        expect(leftText(120 * 60_000)).toBe('2 h left')
    })

    test('the policy of a stop by step', () => {
        expect(stopPolicy('build')).toBe('now')
        expect(stopPolicy('upload')).toBe('now')
        expect(stopPolicy('switch')).toBe('wait')
        expect(stopPolicy('removal')).toBe('wait')
        expect(stopPolicy('cleanup')).toBe('wait')
    })
})
