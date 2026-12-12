import { afterAll, beforeAll, expect, test } from 'bun:test'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eventsOf, PROGRESS_FILE, STOP_FILE } from '@dsebastien-website/deploy-progress'
import { DeployProgress, StopRequested } from './deploy-progress.ts'

// The progress file of a deploy on a slow disk (a loaded machine): a write of
// an event takes a while. A stop must be in the file when `checkpoint()`
// throws, as the plugin reads the file at once (issue 231). Under the load of
// the parallel test runner, `deploy-progress.spec.ts` read the file before
// the event of the stop was written. The appends of these tests are slow, or
// fail, through the option `append` of the progress.
const CACHE = fileURLToPath(new URL('../../../.cache', import.meta.url))
let folder = ''

beforeAll(async () => {
    await mkdir(CACHE, { recursive: true })
    folder = await mkdtemp(join(CACHE, 'deploy-progress-slow-'))
})

afterAll(async () => {
    if (folder !== '') await rm(folder, { recursive: true, force: true })
})

async function stopWith(
    name: string,
    append: (file: string, text: string) => Promise<void>
): Promise<{ stopped: unknown; kinds: string[] }> {
    const files = join(folder, name)
    await mkdir(files, { recursive: true })
    await writeFile(join(files, STOP_FILE), 'stop\n')
    const progress = new DeployProgress({
        now: () => new Date(Date.UTC(2031, 3, 1)),
        write: () => undefined,
        file: join(files, PROGRESS_FILE),
        stopFile: join(files, STOP_FILE),
        append
    })
    await progress.begin(false)
    const stopped = await progress.checkpoint().catch((error: unknown) => error)
    const text = await readFile(join(files, PROGRESS_FILE), 'utf8')
    return { stopped, kinds: eventsOf(text).map((event) => event.kind) }
}

test('a stop is in the progress file when the checkpoint throws, also on a slow disk', async () => {
    const slow = async (file: string, text: string): Promise<void> => {
        await Bun.sleep(50)
        await appendFile(file, text)
    }
    const { stopped, kinds } = await stopWith('slow', slow)
    expect(stopped).toBeInstanceOf(StopRequested)
    expect(kinds).toEqual(['begin', 'stopping'])
})

test('a write of the file that fails still stops the deploy with StopRequested', async () => {
    const failing = (): Promise<void> => Promise.reject(new Error('the disk is full'))
    const { stopped, kinds } = await stopWith('failing', failing)
    expect(stopped).toBeInstanceOf(StopRequested)
    expect(kinds).toEqual([])
})
