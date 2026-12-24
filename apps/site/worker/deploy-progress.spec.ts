import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    eventOf,
    eventsOf,
    foldProgress,
    historyOf,
    HISTORY_FILE,
    PROGRESS_FILE,
    STOP_FILE
} from '@dsebastien-website/deploy-progress'
import type { ProgressEvent } from '@dsebastien-website/deploy-progress'
import {
    DeployProgress,
    PageCounter,
    pagesIn,
    progressOptionsOf,
    PublicOutput,
    StopRequested
} from './deploy-progress.ts'

// The events that the deploy writes (issue 231): to its standard output with
// a prefix, and into the progress file of the device, which survives a reload
// of Obsidian. The files are in a folder of this clone's cache.

const CACHE = fileURLToPath(new URL('../../../.cache', import.meta.url))

let folders: string[] = []

afterEach(async () => {
    for (const folder of folders) {
        await rm(folder, { recursive: true, force: true })
    }
    folders = []
})

async function folderOfTest(): Promise<string> {
    await mkdir(CACHE, { recursive: true })
    const folder = await mkdtemp(join(CACHE, 'deploy-progress-spec-'))
    folders.push(folder)
    return folder
}

/** A clock that the test drives, in milliseconds. */
function clock(): { now: () => Date; tick: (ms: number) => void } {
    let time = Date.UTC(2031, 3, 1, 8, 0, 0)
    return {
        now: () => new Date(time),
        tick: (ms) => {
            time += ms
        }
    }
}

async function fileEvents(folder: string): Promise<ProgressEvent[]> {
    return eventsOf(await readFile(join(folder, PROGRESS_FILE), 'utf8'))
}

function setUp(folder: string, write: (line: string) => void, time = clock()) {
    const progress = new DeployProgress({
        now: time.now,
        write,
        file: join(folder, PROGRESS_FILE),
        stopFile: join(folder, STOP_FILE),
        historyFile: join(folder, HISTORY_FILE)
    })
    return { progress, time }
}

describe('the events of the deploy script', () => {
    test('each event goes to the output with the prefix and to the progress file', async () => {
        const folder = await folderOfTest()
        const lines: string[] = []
        const { progress } = setUp(folder, (line) => lines.push(line))

        await progress.begin(false)
        await progress.step('upload', () => Promise.resolve(), 3)
        await progress.finish(true)

        const events = await fileEvents(folder)
        expect(events.map((event) => event.kind)).toEqual(['begin', 'start', 'end', 'finish'])
        expect(events[1]).toMatchObject({ step: 'upload', total: 3 })
        // The same events on the output, each as one line with the prefix.
        expect(lines.every((line) => line.startsWith('DEPLOY-PROGRESS '))).toBe(true)
        expect(lines.map(eventOf)).toEqual(events)
    })

    test('a new deploy starts a new progress file, and keeps a stop that the author asked before its first step', async () => {
        const folder = await folderOfTest()
        await writeFile(
            join(folder, PROGRESS_FILE),
            '{"kind":"begin","at":"2020-01-01T00:00:00Z","takedown":false}\n'
        )
        // The plugin clears the request of an earlier deploy before it starts
        // this one: a request that is there now is for this deploy.
        await writeFile(join(folder, STOP_FILE), 'stop\n')
        const { progress } = setUp(folder, () => undefined)

        await progress.begin(false)
        const stopped = await progress.checkpoint().catch((error: unknown) => error)

        expect(stopped).toBeInstanceOf(StopRequested)
        expect((await fileEvents(folder)).map((event) => event.kind)).toEqual(['begin', 'stopping'])
    })

    test('the end of the deploy carries its result into the file', async () => {
        const folder = await folderOfTest()
        const { progress } = setUp(folder, () => undefined)
        const result = { deploy: 'ok', live: true, url: 'https://example.org/', error: null }

        await progress.begin(false)
        await progress.finish(true, result)

        expect(foldProgress(await fileEvents(folder)).finished?.result).toEqual(result)
    })

    test('a count is sent once a second at most, and the last one always', async () => {
        const folder = await folderOfTest()
        const { progress, time } = setUp(folder, () => undefined)
        await progress.begin(false)
        await progress.step('build', async () => {
            progress.count('build', 1, 100)
            time.tick(200)
            progress.count('build', 2, 100)
            time.tick(900)
            progress.count('build', 3, 100)
            progress.count('build', 100, 100)
            await Promise.resolve()
        })
        await progress.finish(true)

        const counts = (await fileEvents(folder)).flatMap((event) =>
            event.kind === 'count' ? [event.done] : []
        )
        expect(counts).toEqual([1, 3, 100])
    })

    test('a closed output pipe never stops the deploy: the file goes on', async () => {
        const folder = await folderOfTest()
        const { progress } = setUp(folder, () => {
            throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
        })

        await progress.begin(false)
        await progress.step('check', () => Promise.resolve())
        await progress.finish(true)

        expect((await fileEvents(folder)).map((event) => event.kind)).toEqual([
            'begin',
            'start',
            'end',
            'finish'
        ])
    })

    test('a step inside another one closes it and opens it again after', async () => {
        const folder = await folderOfTest()
        const { progress } = setUp(folder, () => undefined)
        await progress.begin(false)
        await progress.step('check', async () => {
            await progress.within('removal', () => Promise.resolve(), 2)
        })
        await progress.finish(true)

        const steps = (await fileEvents(folder)).flatMap((event) =>
            event.kind === 'start' || event.kind === 'end' ? [`${event.kind} ${event.step}`] : []
        )
        expect(steps).toEqual([
            'start check',
            'end check',
            'start removal',
            'end removal',
            'start check',
            'end check'
        ])
    })

    test('the lengths of the steps of a deploy that went live join the history, the last 5 kept', async () => {
        const folder = await folderOfTest()
        for (let index = 0; index < 7; index += 1) {
            const { progress, time } = setUp(folder, () => undefined)
            await progress.begin(false)
            await progress.step('build', () => {
                time.tick((index + 1) * 1000)
                return Promise.resolve()
            })
            await progress.finish(true)
        }
        const history = historyOf(await readFile(join(folder, HISTORY_FILE), 'utf8'))
        expect(history.deploys.map((one) => one.build)).toEqual([3000, 4000, 5000, 6000, 7000])
    })

    test('a deploy that failed leaves the history as it was', async () => {
        const folder = await folderOfTest()
        const { progress } = setUp(folder, () => undefined)
        await progress.begin(false)
        await progress.step('build', () => Promise.resolve())
        await progress.finish(false)
        expect(await Bun.file(join(folder, HISTORY_FILE)).exists()).toBe(false)
    })
})

describe('the stop request', () => {
    test('a checkpoint stops the deploy when the request file is there, and says that it saw it', async () => {
        const folder = await folderOfTest()
        const { progress } = setUp(folder, () => undefined)
        await progress.begin(false)
        await progress.checkpoint()
        await writeFile(join(folder, STOP_FILE), 'stop\n')

        const error = await progress.checkpoint().catch((failure: unknown) => failure)

        expect(error).toBeInstanceOf(StopRequested)
        await progress.finish(false)
        const state = foldProgress(await fileEvents(folder))
        expect(state.stopping).toBe(true)
    })

    test('a deploy of a removal stops as any deploy (decision of the author, issue 224)', async () => {
        const folder = await folderOfTest()
        const { progress } = setUp(folder, () => undefined)
        await progress.begin(true)
        await writeFile(join(folder, STOP_FILE), 'stop\n')

        expect(await progress.stopRequested()).toBe(true)
        const error = await progress.checkpoint().catch((failure: unknown) => failure)
        expect(error).toBeInstanceOf(StopRequested)
    })

    test('a deploy that became a removal after its start says so, and stops as any deploy', async () => {
        const folder = await folderOfTest()
        const { progress } = setUp(folder, () => undefined)
        await progress.begin(false)
        progress.markTakedown()
        await writeFile(join(folder, STOP_FILE), 'stop\n')

        const error = await progress.checkpoint().catch((failure: unknown) => failure)
        expect(error).toBeInstanceOf(StopRequested)
        await progress.finish(false)

        expect(foldProgress(await fileEvents(folder)).takedown).toBe(true)
    })

    test('with no file given, nothing is written and nothing stops', async () => {
        const lines: string[] = []
        const progress = new DeployProgress({
            now: () => new Date(),
            write: (line) => lines.push(line)
        })
        await progress.begin(false)
        await progress.checkpoint()
        await progress.finish(true)
        expect(lines.length).toBe(2)
    })
})

describe('the environment of the deploy', () => {
    test('the progress file and the files beside it come from one variable', () => {
        const options = progressOptionsOf(
            { DEPLOY_PROGRESS_FILE: join('x', 'run', PROGRESS_FILE) },
            () => undefined
        )
        expect(options.file).toBe(join('x', 'run', PROGRESS_FILE))
        expect(options.stopFile).toBe(join('x', 'run', STOP_FILE))
        expect(options.historyFile).toBe(join('x', 'run', HISTORY_FILE))
    })

    test('without the variable the events go to the output only', () => {
        const options = progressOptionsOf({}, () => undefined)
        expect(options.file).toBeUndefined()
        expect(options.stopFile).toBeUndefined()
    })

    test('the pages of the build are counted from the lines of its output', () => {
        const output = ['  ├─ /a/index.html (+3ms)', '  ├─ /b/index.html (+1ms)', 'ok', ''].join(
            '\n'
        )
        expect(pagesIn(output)).toBe(2)
        expect(pagesIn('building client\n')).toBe(0)
    })

    test('the last page of a folder of the build counts too, and a line split across two pieces counts once', () => {
        const counter = new PageCounter()

        counter.add('  ├─ /a/index.html (+3ms)\n  └─ /b/index.html (+1ms)\n  ├')
        const total = counter.add('─ /c/index.html (+2ms)\nbuilding client\n  └─ /d/index.html')

        expect(total).toBe(3)
        // The last line counts once the output ends.
        expect(counter.end()).toBe(4)
        expect(pagesIn('  └─ /a/index.html\n')).toBe(1)
    })
})

// The review of issue 290: others can read the log of a build at Cloudflare.
describe('the output of a build that others can read', () => {
    test('shows the known lines of the error output, and counts the others', () => {
        const output = new PublicOutput('errors')
        const shown =
            output.add('$ astro build\n[store-catalog] old copy\n[Error] manifest/sec') +
            output.add(
                'ret.json is not a manifest entry\n    at Secret note.md\nFATAL ERROR: heap\n# Fatal process out of memory: Zone\n'
            ) +
            output.add('the note "Secret') +
            output.end()
        expect(shown).toBe(
            '$ astro build\n[store-catalog] old copy\nFATAL ERROR: heap\n# Fatal process out of memory: Zone\n'
        )
        expect(output.hidden).toBe(3)
    })

    test('hides the warnings of the standard output, but the ones of the site checks', () => {
        const output = new PublicOutput('text')
        const lines = [
            '08:00:01   ├─ /-/note/a.html (+3ms)',
            '08:00:02 [WARN] [site-checks] a has 1 link(s) that lead to no page',
            '\u001b[33m08:00:03 [WARN] [glob-loader] Secret note.md\u001b[39m',
            '  also Secret note.md',
            '08:00:04 [build] Complete!'
        ]
        const shown = output.add(`${lines.join('\n')}\n`) + output.end()
        expect(shown).toBe(`${[lines[0], lines[1], lines[4]].join('\n')}\n`)
        expect(output.hidden).toBe(2)
    })
})
