import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { processRuns, takeLock, type Lock } from './content-sync-lock.ts'

// The lock of the content sync of the builds that tests start at the same
// time (`content-sync-lock.ts`); `parallel-builds.spec.ts` runs real builds.
let folder = ''

beforeAll(async () => {
    const cache = fileURLToPath(new URL('../.cache', import.meta.url))
    await mkdir(cache, { recursive: true })
    folder = await mkdtemp(join(cache, 'content-sync-lock-'))
})

afterAll(async () => {
    if (folder !== '') await rm(folder, { recursive: true, force: true })
})

describe('the lock of the content sync', () => {
    test('a second build waits until the first one releases the lock', async () => {
        const lock = join(folder, 'wait')
        const first = await takeLock(lock, { pid: 101, runs: () => true })
        const state: { second: Lock | undefined } = { second: undefined }
        const waiting = takeLock(lock, { pid: 102, runs: () => true }).then((taken) => {
            state.second = taken
        })
        await Bun.sleep(200)
        expect(state.second).toBeUndefined()
        first?.release()
        await waiting
        expect(state.second).toBeDefined()
        state.second?.release()
        expect(existsSync(lock)).toBe(false)
    })

    test('the lock of a process that ended is taken over', async () => {
        const lock = join(folder, 'stale')
        await mkdir(lock)
        await writeFile(join(lock, 'pid'), '999999')
        const taken = await takeLock(lock, { pid: 103, runs: (pid) => pid !== 999999 })
        expect(taken).toBeDefined()
        taken?.release()
    })

    test('a build goes on without the lock after the longest wait', async () => {
        const lock = join(folder, 'held')
        const held = await takeLock(lock, { pid: 104, runs: () => true })
        expect(await takeLock(lock, { pid: 105, waitMs: 100, runs: () => true })).toBeUndefined()
        held?.release()
    })

    test('a release leaves the lock that another process took', async () => {
        const lock = join(folder, 'other')
        const mine = await takeLock(lock, { pid: 106, runs: () => true })
        await writeFile(join(lock, 'pid'), '107')
        mine?.release()
        expect(existsSync(lock)).toBe(true)
    })

    test('only ESRCH says that a process ended', () => {
        expect(processRuns(process.pid)).toBe(true)
        expect(processRuns(2 ** 22 + 12_345)).toBe(false)
    })
})
