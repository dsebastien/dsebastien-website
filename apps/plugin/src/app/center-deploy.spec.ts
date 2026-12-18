import { describe, expect, spyOn, test } from 'bun:test'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeMemoryStores,
    testDevice
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import { NO_CHOICES, toggleRow, REMOVAL_FAILED } from '../publishing/center.ts'
import { fileNoteTypes } from '../publishing/node/device.ts'
import {
    deploymentText,
    lastText,
    reportOfNothing,
    reportOfStartError,
    reportOfRun,
    reportOfStop,
    startedText
} from '../publishing/deploy.ts'
import type { DeployKind, Deployment, DeployReport } from '../publishing/deploy.ts'
import {
    onlyDeployProgressChanged,
    deployLogLine,
    deployText,
    DEPLOY_FAILED,
    DEPLOY_TOO_LONG,
    shownWarnings,
    PublicationCenter,
    CANCEL_TOO_LATE,
    runLineText,
    FALLBACK,
    isTechnical,
    PULL_FAILED
} from './center.ts'
import { PUSH_NOT_KNOWN, TAKEDOWN_NOT_KNOWN, UNPUBLISH_NOT_KNOWN } from './messages.ts'
import { STOP_ASKED, STOPPED } from '../publishing/progress-view.ts'
import type { Device } from '../publishing/ports.ts'
import {
    NOTE,
    SECOND,
    git,
    setUp,
    LIVE_LINE,
    RESULT,
    fakeDeploy,
    memoryMarker,
    deployEnd,
    live,
    holdingAfterPush,
    deployAsked,
    quietCheckDone,
    memoryRecord,
    eventAt,
    jsonl,
    timers
} from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the deploy after a push, its progress,
// its queue and its Stop, and its plain lines. It runs the operations of the logic on a device
// with the content store in memory (`makeMemoryStores()`, issue 247): a copy of the fixture vault,
// a copy of the content store and an attachment storage made for the test. The set-up is in
// `center-test-setup.ts`.

describe('the deploy starts at the push (issue 231)', () => {
    test('a publication deploys at its push, and its run ends with no check while the deploy runs (issue 232, S4)', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        // A check after the push would wait here: none comes.
        hold.arm()

        await center.publish()

        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.state.activity).toBe('idle')
        expect(center.state.deployment?.running).toBe(true)
        expect(center.state.queue?.unchanged).toContain(NOTE)
        hold.letGo()
        fake.release()
        await deployEnd(center)
        // One deploy: the end of the run asks for no second one.
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('a takedown deploys at its push, with --takedown', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        fake.runs.length = 0
        fake.held = true
        hold.arm()

        const taking = center.takedown([NOTE])
        await deployAsked(fake)

        expect(fake.runs).toEqual([{ push: 'ok', takedown: true }])
        hold.letGo()
        await taking
        fake.release()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: true }])
    }, 60_000)

    test('an agent publication deploys at its push, and gets the report of a deploy that started', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        const planned = await center.serve({
            tool: 'plan',
            include: [NOTE],
            hold: [],
            remove: [],
            pair: []
        })
        const { id } = JSON.parse(planned.output) as { id: string }
        hold.arm()

        const serving = center.serve({ tool: 'publish', plan: id })
        await deployAsked(fake)

        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        hold.letGo()
        const outcome = await serving
        expect(outcome.deploy).toBe(startedText({ push: 'ok', takedown: false }))
        fake.release()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)
})

describe('the progress of a deploy in the center (issue 231)', () => {
    const building = (done: number): string =>
        jsonl(
            { kind: 'begin', at: eventAt(0), takedown: false },
            { kind: 'start', step: 'check', at: eventAt(0) },
            { kind: 'end', step: 'check', at: eventAt(10) },
            { kind: 'start', step: 'build', at: eventAt(10) },
            { kind: 'count', step: 'build', at: eventAt(110), done, total: 400 }
        )

    async function running(options: { history?: string; minutes?: number } = {}): Promise<{
        center: PublicationCenter
        fake: ReturnType<typeof fakeDeploy>
        record: ReturnType<typeof memoryRecord>
        timer: ReturnType<typeof timers>
    }> {
        const stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const record = memoryRecord()
        record.history = options.history
        const timer = timers()
        const { center } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            record: () => record,
            later: timer.later,
            // By default, 100 seconds after the start of the build of the file above.
            now: () => new Date(Date.UTC(2031, 3, 1, 8, options.minutes ?? 1, 50))
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        return { center, fake, record, timer }
    }

    test('the step, its count and the time left come from the progress file, with the medians of the history', async () => {
        const history = JSON.stringify({
            deploys: [{ check: 10_000, build: 400_000, switch: 60_000, live: 20_000 }]
        })
        const { center, record, timer } = await running({ history })
        record.text = building(100)

        await timer.fire()

        const view = center.state.deployProgress
        expect(view?.state.current).toMatchObject({ step: 'build', done: 100, total: 400 })
        // 300 pages left at one page a second, then 60 s and 20 s.
        expect(view?.leftMs).toBe(300_000 + 60_000 + 20_000)
        expect(view?.slow).toBeUndefined()
    }, 60_000)

    test('a step that runs much longer than its median is marked slow', async () => {
        const history = JSON.stringify({ deploys: [{ build: 30_000 }] })
        // More than twice the median, and more than 2 minutes more.
        const { center, record, timer } = await running({ history, minutes: 5 })
        record.text = building(100)

        await timer.fire()

        expect(center.state.deployProgress?.slow).toBe('build')
    }, 60_000)

    test('Stop asks the deploy with a file, and a step that stops at once is stopped by the deploy', async () => {
        const { center, record, timer } = await running()
        record.text = building(100)
        await timer.fire()

        expect(center.stopDeploy()).toBe(true)
        await Bun.sleep(10)

        expect(record.stops).toBe(1)
        expect(record.kills).toBe(0)
        expect(center.state.stopNote).toBe(
            'Stopping. Your notes stay saved, and the site stays as it was.'
        )
    }, 60_000)

    test('Stop during the switch to the new version waits for its end, and never kills it', async () => {
        const { center, record, timer } = await running()
        record.text = jsonl(
            { kind: 'begin', at: eventAt(0), takedown: false },
            { kind: 'start', step: 'switch', at: eventAt(10) }
        )
        await timer.fire()

        center.stopDeploy()
        await timer.fire()
        await timer.fire()

        expect(record.stops).toBe(1)
        expect(record.kills).toBe(0)
        expect(center.state.stopNote).toContain('as soon as this step can end safely')
    }, 60_000)

    test('the deploy of a removal stops as any deploy (decision of the author, issue 224)', async () => {
        const stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const record = memoryRecord()
        const timer = timers()
        const { center } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            record: () => record,
            later: timer.later
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        fake.release()
        await deployEnd(center)
        fake.held = true
        await center.takedown([NOTE])
        record.text = building(100)
        await timer.fire()

        expect(center.stopDeploy()).toBe(true)

        expect(record.stops).toBe(1)
        expect(center.state.stopNote).toBe(STOP_ASKED)
        fake.release()
    }, 60_000)

    test('a deploy without progress is stopped at once, as before', async () => {
        const { center, record } = await running()

        expect(center.stopDeploy()).toBe(true)
        await Bun.sleep(10)

        expect(record.stops).toBe(1)
        expect(center.state.deployment?.running).toBe(true)
    }, 60_000)

    test('after a reload the center follows the deploy that still runs from the progress file, and Stop works', async () => {
        await using stores = await makeMemoryStores()
        const record = memoryRecord()
        record.alive = true
        record.text = building(100)
        const timer = timers()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            record: () => record,
            later: timer.later,
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 1, 50))
        })

        await center.resume()

        expect(center.state.deployment).toEqual({ running: true })
        expect(center.state.deployProgress?.state.current?.step).toBe('build')
        expect(center.stopDeploy()).toBe(true)
        await Bun.sleep(10)
        expect(record.stops).toBe(1)

        // The deploy ends: the center stops following it, and says its end as for its own deploy.
        record.alive = false
        record.text += jsonl({ kind: 'finish', at: eventAt(130), ok: true, result: RESULT })
        await timer.fire()
        expect(center.state.deployment).toMatchObject({
            running: false,
            report: { live: true, url: 'https://preview.example.org/' }
        })
        expect(center.state.deployProgress).toBeUndefined()
        expect(center.state.log.at(-1)?.text).toBe(
            'Deploy done: live at https://preview.example.org/'
        )
    }, 60_000)

    test('a deploy that is not asked again after a reload leaves the center as it was when none runs', async () => {
        await using stores = await makeMemoryStores()
        const record = memoryRecord()
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            record: () => record,
            later: timers().later
        })
        await center.resume()
        expect(center.state.deployment).toBeUndefined()
    }, 60_000)
})

describe('the render of the progress of a deploy (issue 231)', () => {
    test('a change of the progress alone asks for the panel only, never for the lists', () => {
        const before = { activity: 'idle', log: [], history: [], choices: NO_CHOICES } as const
        const view = {
            state: { takedown: false, steps: [], stopping: false },
            stopRequested: false
        }
        expect(onlyDeployProgressChanged(before, { ...before, deployProgress: view })).toBe(true)
        expect(onlyDeployProgressChanged(before, { ...before, activity: 'publishing' })).toBe(false)
        expect(
            onlyDeployProgressChanged(
                { ...before, deployProgress: view },
                { ...before, deployProgress: view }
            )
        ).toBe(false)
    })
})

describe('"This publication" and the write timings (issue 231)', () => {
    test('one row per ticked note: waiting, then saved at the push, then online together at the end of the deploy', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const hold = holdingAfterPush()
        const { center } = await setUp(stores, true, fake.deploy, undefined, hold.wrap)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        hold.arm()

        const publishing = center.publish()
        await deployAsked(fake)
        expect(center.state.publication?.rows).toEqual([
            { path: NOTE, kind: 'new', state: 'saved' }
        ])
        hold.letGo()
        await publishing
        fake.release()
        await deployEnd(center)

        expect(center.state.publication?.rows).toEqual([
            { path: NOTE, kind: 'new', state: 'online' }
        ])
        center.closePublication()
        expect(center.state.publication).toBeUndefined()
    }, 60_000)

    test('a failed deploy leaves the rows saved, and the status asks for attention until the center is opened', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy((kind) => reportOfRun(1, 'broken\n', kind))
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)

        expect(center.state.publication?.rows.map((row) => row.state)).toEqual(['saved'])
        expect(center.state.attention).toBe(true)
        center.acknowledge()
        expect(center.state.attention).toBeUndefined()
    }, 60_000)

    test('the timing table of a write goes to the console with the git steps and the steps of the center', async () => {
        await using stores = await makeMemoryStores()
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const { center } = await setUp(stores, true, undefined, undefined, undefined, {
                timings: {
                    take: () => [
                        { step: 'fetch', ms: 8400 },
                        { step: 'commit', ms: 1200 },
                        { step: 'push', ms: 61_000 }
                    ]
                }
            })
            await center.check()
            center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
            await center.publish()

            const table = warn.mock.calls
                .map((call) => String(call[0]))
                .find((text) => text.includes('write timings'))
            expect(table).toContain('fetch: 8.4 s')
            expect(table).toContain('commit: 1.2 s')
            expect(table).toContain('push: 1 min 1 s')
            expect(table).toContain('before the push')
            expect(table).toContain('after the push')
        } finally {
            warn.mockRestore()
        }
    }, 60_000)
})

describe('a push during a deploy (issue 231)', () => {
    test('an edit of the guards that pushes during the deploy of a takedown gets one more deploy, and the first one shows no failure', async () => {
        await using stores = await makeMemoryStores()
        let calls = -1
        // The first deploy after the publication fails when it ends: the copy moved under it.
        const fake = fakeDeploy((kind) => {
            calls += 1
            return calls === 1
                ? reportOfRun(1, 'the copy of the content store moved during the build', kind)
                : live(kind)
        })
        const marker = memoryMarker()
        const { center } = await setUp(stores, true, fake.deploy, () => marker)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        calls = 0
        fake.runs.length = 0
        fake.held = true
        await center.takedown([NOTE])
        await deployAsked(fake)

        const outcome = await center.serve({ tool: 'deny', path: '10 Garden' })
        expect(outcome.failure).toBeUndefined()
        fake.held = false
        fake.release()
        while (fake.runs.length < 2 || center.state.deployment?.running !== false) {
            await Bun.sleep(5)
        }

        expect(fake.runs).toEqual([
            { push: 'ok', takedown: true },
            { push: 'ok', takedown: true }
        ])
        const lines = center.state.log.map((line) => line.text)
        expect(lines.filter((line) => line.startsWith('Deploy failed'))).toEqual([])
        expect(center.state.error).toBeUndefined()
        expect(center.state.deployment).toMatchObject({ running: false })
        expect(JSON.stringify(center.state.log)).not.toContain('--takedown')
    }, 90_000)
})

describe('the queue of the deploys, the Stop and the rows (review of issue 231)', () => {
    const building = jsonl(
        { kind: 'begin', at: eventAt(0), takedown: false },
        { kind: 'start', step: 'build', at: eventAt(10) },
        { kind: 'count', step: 'build', at: eventAt(20), done: 10, total: 400 }
    )

    /** A center after a reload, while the deploy of the earlier load runs. */
    async function following(stores: TestStores): Promise<{
        center: PublicationCenter
        fake: ReturnType<typeof fakeDeploy>
        record: ReturnType<typeof memoryRecord>
        timer: ReturnType<typeof timers>
    }> {
        const fake = fakeDeploy(live)
        const record = memoryRecord()
        record.alive = true
        record.text = building
        const timer = timers()
        const { center } = await setUp(stores, true, fake.deploy, undefined, undefined, {
            record: () => record,
            later: timer.later,
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 0, 30))
        })
        await center.resume()
        return { center, fake, record, timer }
    }

    /** The followed deploy ends, with the result line when `result` is given. */
    async function followedEnds(
        record: ReturnType<typeof memoryRecord>,
        timer: ReturnType<typeof timers>,
        ok: boolean,
        result?: Record<string, unknown>
    ): Promise<void> {
        record.alive = false
        record.text += jsonl({
            kind: 'finish',
            at: eventAt(60),
            ok,
            ...(result === undefined ? {} : { result })
        })
        await timer.fire()
    }

    test('a publication while a deploy of an earlier load runs waits for its end, then one deploy follows', async () => {
        await using stores = await makeMemoryStores()
        const { center, fake, record, timer } = await following(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        // The protection of a takedown at load asks for a deploy too.
        void center.deploy()
        await Bun.sleep(20)

        expect(fake.runs).toEqual([])
        await followedEnds(record, timer, true, RESULT)
        await deployAsked(fake)
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        const lines = center.state.log.map((line) => line.text)
        expect(lines.filter((line) => line.startsWith('Deploy failed'))).toEqual([])
    }, 60_000)

    test('an edit of the guards while a deploy of an earlier load runs gets one deploy after it', async () => {
        await using stores = await makeMemoryStores()
        const { center, fake, record, timer } = await following(stores)
        await center.check()

        const outcome = await center.serve({ tool: 'deny', path: '10 Garden' })
        await Bun.sleep(20)

        expect(outcome.failure).toBeUndefined()
        expect(fake.runs).toEqual([])
        await followedEnds(record, timer, true, RESULT)
        await deployAsked(fake)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('a deploy of an earlier load that fails asks for attention, with its line', async () => {
        await using stores = await makeMemoryStores()
        const { center, record, timer } = await following(stores)

        const console = spyOn(globalThis.console, 'warn').mockImplementation(() => undefined)
        try {
            await followedEnds(record, timer, false, {
                ...RESULT,
                deploy: 'failed',
                live: false,
                error: 'the upload failed'
            })
            // The raw text goes to the console only (rule 23, issue 224).
            expect(
                console.mock.calls.some((call) =>
                    call.some((one) => String(one).includes('the upload failed'))
                )
            ).toBe(true)
        } finally {
            console.mockRestore()
        }

        expect(center.state.deployment).toMatchObject({ running: false })
        expect(center.state.attention).toBe(true)
        expect(center.state.log.at(-1)?.text).toBe(`Deploy failed: ${DEPLOY_FAILED}`)
        // The report keeps it for an agent and the output of the deploy.
        expect(
            center.state.deployment?.running === false
                ? center.state.deployment.report.error
                : undefined
        ).toBe('the upload failed')
    }, 60_000)

    test('a deploy of an earlier load that the author stopped keeps the Stop line', async () => {
        await using stores = await makeMemoryStores()
        const { center, record, timer } = await following(stores)

        expect(center.stopDeploy()).toBe(true)
        // Stopped by force: no end in the file.
        record.alive = false
        await timer.fire()

        expect(center.state.stopNote).toBe(STOPPED)
        expect(center.state.attention).toBeUndefined()
    }, 60_000)

    test('the late force of a Stop never reaches the deploy that follows the stopped one', async () => {
        await using stores = await makeMemoryStores()
        const signals: AbortSignal[] = []
        const ends: ((deployment: Deployment) => void)[] = []
        const deploy = (_kind: DeployKind, signal: AbortSignal): Promise<Deployment> => {
            signals.push(signal)
            return new Promise((resolve) => ends.push(resolve))
        }
        const record = memoryRecord()
        const timer = timers()
        const { center } = await setUp(stores, true, deploy, undefined, undefined, {
            record: () => record,
            later: timer.later,
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 0, 30))
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        record.text = building
        await timer.fire()
        expect(center.stopDeploy()).toBe(true)
        // A deploy asked after the Stop follows the stopped one.
        void center.deploy(true)
        ends[0]?.({
            report: reportOfStop('author', 30, { push: 'ok', takedown: false }),
            output: ''
        })
        while (signals.length < 2) {
            await Bun.sleep(5)
        }
        // The grace of the Stop ends while the deploy of the takedown runs.
        await timer.fire()

        expect(signals[1]?.aborted).toBe(false)
        ends[1]?.({ report: live({ push: 'ok', takedown: true }), output: '' })
        await deployEnd(center)
    }, 60_000)

    test('Stop also drops the deploy that waits, when it holds no takedown, and its line stays', async () => {
        await using stores = await makeMemoryStores()
        const runs: DeployKind[] = []
        const deploy = (kind: DeployKind, signal: AbortSignal): Promise<Deployment> => {
            runs.push(kind)
            return new Promise((resolve) => {
                signal.addEventListener('abort', () => {
                    resolve({ report: reportOfStop('author', 30, kind), output: '' })
                })
            })
        }
        const { center } = await setUp(stores, true, deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const waiting = center.deploy()

        expect(center.stopDeploy()).toBe(true)
        await waiting
        await deployEnd(center)
        await Bun.sleep(20)

        expect(runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.state.stopNote).toBe(STOPPED)
    }, 60_000)

    test('the rows of a publication turn online only with the deploy that holds their push', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployAsked(fake)
        // A second publication pushes while the deploy of the first one runs.
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()

        fake.release()
        while (fake.runs.length < 2) {
            await Bun.sleep(5)
        }
        expect(center.state.publication?.rows.map((row) => row.state)).toEqual(['saved'])
        fake.release()
        await deployEnd(center)

        expect(center.state.publication?.rows).toEqual([
            { path: SECOND, kind: 'new', state: 'online' }
        ])
    }, 60_000)
})

describe('the deploy after a push (issue 32, PUB-42)', () => {
    test('a publication deploys after its push, and the center stays usable while it runs', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect(center.state.deployment).toEqual({ running: true })
        expect(center.state.activity).toBe('idle')
        await center.check()
        expect(center.state.error).toBeUndefined()
        fake.release()
        await deployEnd(center)
        const { state } = center
        expect(fake.runs).toEqual([{ takedown: false, push: 'ok' }])
        expect(state.report?.kind).toBe('publication')
        expect(state.deployment).toEqual({
            running: false,
            report: live({ push: 'ok', takedown: false }),
            output: `Building the site\n${LIVE_LINE}\n`
        })
        expect(state.log.map((line) => line.text)).toContain(
            'Deploy done: live at https://preview.example.org/'
        )
    }, 60_000)

    test('a failed deploy never turns the publication into a failure', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy((push) => reportOfRun(1, 'error: the build broke\n', push))
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(state.deployment?.running === false ? state.deployment.report.deploy : '').toBe(
            'failed'
        )
        // The deploy starts at the push, so its line can come before the end of the check.
        expect(state.log.map((line) => line.text)).toContain(`Deploy failed: ${DEPLOY_FAILED}`)
    }, 60_000)

    test('a missing setting deploys nothing and says which one, after the push', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy((kind) =>
            reportOfNothing('nothing was deployed: the folder of the site code is not set', kind)
        )
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.unchanged).toEqual([NOTE])
        expect(center.state.log.map((line) => line.text)).toContain(
            `Deploy failed: ${DEPLOY_FAILED}`
        )
    }, 60_000)

    test('a deploy with no publication is a run of its own: it takes the place of the report and sets the line (issue 265)', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        expect(center.state.report?.kind).toBe('publication')
        await center.check()
        expect(center.state.lastRun?.line).toBe(false)

        await center.deploy()
        await deployEnd(center)

        expect(center.state.report).toBeUndefined()
        expect(center.state.deployment?.running).toBe(false)
        expect(center.state.lastRun?.line).toBe(true)
        expect(runLineText(center.state)).toBe('The site is live (https://preview.example.org/).')
    }, 60_000)

    test('the deploy of a publication never takes its report away: the report stays with the deploy inside (issue 265)', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const report = center.state.report
        expect(report?.kind).toBe('publication')
        fake.held = false
        fake.release()
        await deployEnd(center)
        await quietCheckDone(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.state.report).toBe(report)
        expect(center.state.deployment?.running).toBe(false)
        // The deploy and the checks that the run starts keep the line (issue 265).
        expect(center.state.lastRun?.line).toBe(true)
    }, 60_000)

    test('a deploy asked meanwhile joins the deploy of the next publication: its report stays (issue 265)', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const again = center.deploy()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()
        const second = center.state.report
        expect(second?.kind).toBe('publication')
        fake.held = false
        fake.release()
        fake.release()
        await again
        await deployEnd(center)
        await quietCheckDone(center)
        expect(center.state.report).toBe(second)
        expect(fake.runs.at(-1)?.push).toBe('ok')
    }, 60_000)

    test('a publication on a device that deploys nothing shows no deploy of an earlier run (issue 265)', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        await quietCheckDone(center)
        expect(center.state.lastRun?.deploys).toBe(true)
        // The device now deploys nothing: the deploy that stays in the state is the one before.
        delete (center as unknown as { host: { deploy?: unknown } }).host.deploy
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))

        await center.publish()

        expect(center.state.deployment?.running).toBe(false)
        expect(center.state.lastRun?.deploys).toBe(false)
        expect(runLineText({ report: center.state.report })).toBe('Published 1 note.')
    }, 60_000)

    test('a check that is refused because the center is busy keeps the line (issue 265)', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        let refused: Promise<{ refused: boolean; line: boolean | undefined }> | undefined
        let asked = false
        center.subscribe(() => {
            if (center.state.activity === 'publishing' && !asked) {
                asked = true
                refused = center.check().then((result) => ({
                    refused: 'refused' in result,
                    line: center.state.lastRun?.line
                }))
            }
        })

        await center.publish()

        expect(await refused).toEqual({ refused: true, line: true })
    }, 60_000)

    test('the check that opens the center keeps the line; the check of the author takes it (issue 265)', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        await quietCheckDone(center)
        expect(center.state.lastRun?.line).toBe(true)

        await center.check(false, true)
        expect(center.state.lastRun?.line).toBe(true)

        await center.check()
        expect(center.state.lastRun?.line).toBe(false)
        expect(center.state.report?.kind).toBe('publication')
    }, 60_000)

    test('a takedown never waits for a deploy, and its deploy follows with --takedown', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        await center.takedown([NOTE])
        // A deploy again asked meanwhile is the same deploy after the current one.
        const again = center.deploy()

        expect(center.state.report?.kind).toBe('takedown')
        expect(fake.runs).toEqual([{ takedown: false, push: 'ok' }])
        fake.held = false
        fake.release()
        expect((await again)?.push).toBe('ok')
        await deployEnd(center)
        expect(fake.runs).toEqual([
            { takedown: false, push: 'ok' },
            { takedown: true, push: 'ok' }
        ])
    }, 60_000)

    test('a takedown writes its entry before its push, holds its commit after it, and shows that it waits', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const marker = memoryMarker()
        const { center, copy } = await setUp(stores, true, fake.deploy, () => marker)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        expect(marker.added).toEqual([])

        await center.takedown([NOTE])

        const after = await git('-C', copy, 'rev-parse', 'HEAD')
        expect(marker.added).toEqual([{ above: head }])
        expect([...marker.held.values()]).toEqual([{ commit: after }])
        expect(center.state.takedownWaits).toBe(true)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        fake.held = false
        fake.release()
        await deployEnd(center)
        expect(fake.runs.at(-1)).toEqual({ push: 'ok', takedown: true })
    }, 60_000)

    test('a takedown that pushed nothing removes its entry', async () => {
        await using stores = await makeMemoryStores()
        const marker = memoryMarker()
        const { center, copy } = await setUp(stores, true, fakeDeploy(live).deploy, () => marker)
        await center.check()
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        await center.takedown([NOTE])

        expect(center.state.error).toContain('is the path of no manifest entry')
        expect(marker.added).toEqual([{ above: head }])
        expect(marker.held.size).toBe(0)
        expect(center.state.takedownWaits).toBe(false)
    }, 60_000)

    test('the author stops a deploy, and the deploy of a removal that waits goes too (issue 224)', async () => {
        await using stores = await makeMemoryStores()
        const runs: DeployKind[] = []
        // A deploy that runs until it is stopped, then one that ends at once.
        const deploy = (kind: DeployKind, signal: AbortSignal): Promise<Deployment> => {
            runs.push(kind)
            if (runs.length > 1) {
                return Promise.resolve({ report: live(kind), output: '' })
            }
            return new Promise((resolve) => {
                signal.addEventListener('abort', () => {
                    resolve({ report: reportOfStop('author', 30, kind), output: '' })
                })
            })
        }
        const { center } = await setUp(stores, true, deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await center.takedown([NOTE])

        const stopped = center.stopDeploy()
        await deployEnd(center)

        expect(stopped).toBe(true)
        expect(center.state.log.map((line) => line.text)).toContain(`Deploy stopped: ${STOPPED}`)
        await Bun.sleep(50)
        // The next deploy removes the note again (rule 16).
        expect(runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.stopDeploy()).toBe(false)
    }, 60_000)

    test('the deploy tool asks for --takedown when the agent does', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)

        await center.serve({ tool: 'deploy', takedown: true })

        expect(fake.runs).toEqual([{ push: 'skipped', takedown: true }])
    }, 60_000)

    test('a run that fails after its push still deploys, and says that the push happened', async () => {
        await using stores = await makeMemoryStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const fake = fakeDeploy(live)
        // The end of the run fails: the journal of a run that pushed stays.
        const broken = (): Device => {
            const device = testDevice({
                vault,
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage,
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
            })
            return {
                ...device,
                local: {
                    ...device.local,
                    removeJournal: () => Promise.reject(new Error('the disk is full'))
                }
            }
        }
        let minute = 0
        const center = new PublicationCenter({
            device: broken,
            pull: () => Promise.resolve(),
            now: () => new Date(Date.UTC(2031, 3, 1, 8, minute++)),
            deviceName: 'garden-shed',
            deploy: fake.deploy
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()
        await deployEnd(center)

        expect(center.state.error).toBe(
            'The push happened, so the deploy starts, but a later step of the run failed: the disk is full'
        )
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('a publication that stops before its push deploys nothing', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center } = await setUp(stores, true, fake.deploy)

        await center.publish()

        expect(center.state.error).toBe('check the vault first')
        expect(center.state.deployment).toBeUndefined()
        expect(fake.runs).toEqual([])
    }, 60_000)

    test('an agent gets the report of a deploy that started with its publication, and never waits for the build', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        fake.held = true
        const { center } = await setUp(stores, true, fake.deploy)
        const planned = await center.serve({
            tool: 'plan',
            include: [NOTE],
            hold: [],
            remove: [],
            pair: []
        })
        const { id } = JSON.parse(planned.output) as { id: string }

        const outcome = await center.serve({ tool: 'publish', plan: id })

        expect(outcome.failure).toBeUndefined()
        expect(outcome.deploy).toBe(startedText({ push: 'ok', takedown: false }))
        expect(JSON.parse(outcome.output)).toMatchObject({ published: [NOTE] })
        expect(center.state.deployment).toEqual({ running: true })
        fake.release()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
    }, 60_000)

    test('the deploy tool starts a deploy again, and reads the last report with no deploy', async () => {
        const fake = fakeDeploy(live)
        fake.held = true
        const saved: string[] = []
        const record = {
            started: () => Promise.resolve(),
            ended: () => Promise.resolve(),
            running: () => Promise.resolve(false),
            saveLast: (text: string) => {
                saved.push(text)
                return Promise.resolve()
            },
            last: () => Promise.resolve(saved.at(-1))
        }
        const center = new PublicationCenter({
            device: () => {
                throw new Error('no device')
            },
            pull: () => Promise.resolve(),
            now: () => new Date(Date.UTC(2031, 3, 1, 8, 0)),
            deviceName: 'garden-shed',
            deploy: async (kind) => {
                const deployment = await fake.deploy(kind)
                await record.saveLast(deploymentText(deployment.report))
                return deployment
            },
            record: () => record
        })

        const started = await center.serve({ tool: 'deploy' })
        const during = await center.serve({ tool: 'deploy', last: true })
        fake.release()
        await deployEnd(center)
        const after = await center.serve({ tool: 'deploy', last: true })

        expect(started).toEqual({ output: startedText({ push: 'skipped', takedown: false }) })
        expect(during).toEqual({ output: lastText(undefined, true, false) })
        expect(after).toEqual({
            output: lastText(
                deploymentText(live({ push: 'skipped', takedown: false })),
                false,
                false
            )
        })
        expect(fake.runs).toEqual([{ push: 'skipped', takedown: false }])
    }, 60_000)
})

describe('rule 23: no internal term in the deploy lines of the center (issue 224)', () => {
    const INTERNAL =
        /takedown|--|marker|commit|manifest|public_note|revision|bun |code 1|origin\/|[A-Z]:\\|\/tmp\//iu

    test('only the plain lines of a deploy for the author are shown, every other warning goes to the console', () => {
        const report = reportOfStartError('the deploy could not start', {
            push: 'ok',
            takedown: true
        })
        const broken =
            'The page of "Garden/Idea.md" is offline: its properties cannot be read. Fix the note, then publish it again.'
        const warnings = shownWarnings([
            ...report.warnings,
            '1 takedown(s) came after the content of this release and wait for their deploy: the next deploy runs with --takedown',
            'a file can still be public: the attachment storage kept files of a takedown, of a forced removal or under a guard',
            'the live robots.txt cannot be read (fetch failed)',
            broken
        ])
        expect(warnings).toEqual([broken])
    })

    test('a deploy that did not put the notes online gives one plain line, never its raw text', () => {
        const kind: DeployKind = { push: 'ok', takedown: true }
        const failures: DeployReport[] = [
            reportOfStartError('bun run build:site ended with the code 1', kind),
            reportOfRun(1, '', kind),
            reportOfNothing(
                'the copy of the content store is at 0123abc, not at origin/main (4567def)',
                kind
            ),
            reportOfNothing('nothing was deployed: C:\\wks\\site is not a folder', kind)
        ]
        for (const report of failures) {
            expect(deployText(report)).toBe(DEPLOY_FAILED)
            expect(deployLogLine(report)).toBe(`Deploy failed: ${DEPLOY_FAILED}`)
        }
        expect(deployText(reportOfStop('time', 30, kind))).toBe(DEPLOY_TOO_LONG)
        expect(deployText(reportOfStop('author', 30, kind))).toBe(STOPPED)
        expect(deployText(live(kind))).toBeUndefined()
        for (const text of [DEPLOY_FAILED, DEPLOY_TOO_LONG, STOPPED]) {
            expect(text).not.toMatch(INTERNAL)
        }
    })

    test('the log of the center gets the plain line of a failed deploy, and the console its detail', async () => {
        await using stores = await makeMemoryStores()
        const raw = 'bun run build:site ended with the code 1'
        const fake = fakeDeploy((kind) => reportOfStartError(raw, kind))
        const { center } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const console = spyOn(globalThis.console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
            await deployEnd(center)
            expect(
                console.mock.calls.some((call) => call.some((one) => String(one).includes(raw)))
            ).toBe(true)
        } finally {
            console.mockRestore()
        }

        const lines = center.state.log.map((line) => line.text)
        expect(lines).toContain(`Deploy failed: ${DEPLOY_FAILED}`)
        expect(lines.join('\n')).not.toContain(raw)
    }, 60_000)

    test('a technical message of a failed step gives the plain line of its kind; a plain message stays', () => {
        for (const raw of [
            'git pull --ff-only origin main failed: fatal: not possible to fast-forward',
            'fatal: unable to access the remote: connection refused',
            'the commit 0123456789abcdef0123456789abcdef01234567 is not known',
            'the program ended with the exit code 128'
        ]) {
            expect(isTechnical(raw), raw).toBe(true)
        }
        // A message of the tool that says what to fix stays, also with the
        // folder of a setting.
        for (const plain of [
            'the folder of the attachment storage does not exist: "C:\\stores\\none". Set the folder of the attachment storage in the settings of Vault Publish',
            'the run journal of this device cannot be read (.git/vault-publish/journal.json of the copy): correct the copy by hand, then remove the journal',
            REMOVAL_FAILED,
            DEPLOY_FAILED,
            CANCEL_TOO_LATE,
            PULL_FAILED,
            ...Object.values(FALLBACK)
        ]) {
            expect(isTechnical(plain), plain).toBe(false)
        }
    })

    test('a pull that fails with a technical message shows one plain line, and the console the detail', async () => {
        await using stores = await makeMemoryStores()
        const raw = 'git pull --ff-only origin main failed: fatal: refusing to merge'
        const { center } = await setUp(stores, true, undefined, undefined, undefined, {
            pull: () => Promise.reject(new Error(raw))
        })
        const console = spyOn(globalThis.console, 'warn').mockImplementation(() => undefined)
        try {
            await center.pull()
        } finally {
            console.mockRestore()
        }

        expect(center.state.error).toBe(PULL_FAILED)
        const visible = [center.state.error, ...center.state.log.map((line) => line.text)]
        for (const line of visible) {
            expect(isTechnical(line ?? ''), line).toBe(false)
        }
    }, 60_000)

    test('the messages of a push with no known result name no internal term', () => {
        const internal = /takedown|--|marker|commit|manifest|public_note|revision/iu
        for (const message of [PUSH_NOT_KNOWN, UNPUBLISH_NOT_KNOWN, TAKEDOWN_NOT_KNOWN]) {
            expect(message).not.toMatch(internal)
        }
    })
})
