import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eventsOf, PROGRESS_FILE, STOP_FILE } from '@dsebastien-website/deploy-progress'

// The progress file of a deploy on a slow disk (a loaded machine): a write of
// an event takes a while. A stop must be in the file when `checkpoint()`
// throws, as the plugin reads the file at once (issue 231). Under the load of
// the parallel test runner, `deploy-progress.spec.ts` read the file before
// the event of the stop was written. Each append here waits 50 ms.
const realAppend = fs.appendFile
void mock.module('node:fs/promises', () => ({
    ...fs,
    appendFile: async (...args: Parameters<typeof fs.appendFile>) => {
        await Bun.sleep(50)
        await realAppend(...args)
    }
}))

const { DeployProgress, StopRequested } = await import('./deploy-progress.ts')

const CACHE = fileURLToPath(new URL('../../../.cache', import.meta.url))
let folder = ''

beforeAll(async () => {
    await fs.mkdir(CACHE, { recursive: true })
    folder = await fs.mkdtemp(join(CACHE, 'deploy-progress-slow-'))
})

afterAll(async () => {
    mock.restore()
    if (folder !== '') await fs.rm(folder, { recursive: true, force: true })
})

test('a stop is in the progress file when the checkpoint throws, also on a slow disk', async () => {
    await fs.writeFile(join(folder, STOP_FILE), 'stop\n')
    const progress = new DeployProgress({
        now: () => new Date(Date.UTC(2031, 3, 1)),
        write: () => undefined,
        file: join(folder, PROGRESS_FILE),
        stopFile: join(folder, STOP_FILE)
    })
    await progress.begin(false)
    const stopped = await progress.checkpoint().catch((error: unknown) => error)
    expect(stopped).toBeInstanceOf(StopRequested)
    const text = await fs.readFile(join(folder, PROGRESS_FILE), 'utf8')
    expect(eventsOf(text).map((event) => event.kind)).toEqual(['begin', 'stopping'])
})
