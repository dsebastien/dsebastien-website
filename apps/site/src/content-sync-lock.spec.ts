import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { processRuns, takeLock, type Lock } from './content-sync-lock.ts'

// The lock of the content sync of the builds that tests start at the same
// time (`content-sync-lock.ts`); `parallel-builds.spec.ts` runs real builds.
const MODULE = fileURLToPath(new URL('./content-sync-lock.ts', import.meta.url))
let folder = ''

beforeAll(async () => {
    const cache = fileURLToPath(new URL('../.cache', import.meta.url))
    await mkdir(cache, { recursive: true })
    folder = await mkdtemp(join(cache, 'content-sync-lock-'))
})

afterAll(async () => {
    if (folder !== '') await rm(folder, { recursive: true, force: true })
})

/** Runs a script in a process of its own, with the module of the lock as `lock`. */
async function inProcess(script: string): Promise<void> {
    const code = `const lock = await import(${JSON.stringify(MODULE)});\n${script}`
    const child = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' })
    const [err, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited])
    if (exitCode !== 0) throw new Error(`the process failed: ${err}`)
}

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
        first.release()
        await waiting
        expect(state.second).toBeDefined()
        state.second?.release()
    })

    test('the lock of a process that ended is taken over', async () => {
        const lock = join(folder, 'stale')
        await inProcess(`await lock.takeLock(${JSON.stringify(lock)})`)
        const taken = await takeLock(lock, { waitMs: 5000 })
        taken.release()
    })

    // Several builds find the same lock of a process that ended: one only
    // takes it over, the others wait for it. The check of the owner is slow
    // here, so that each waiter sees the old lock before any takes it.
    test('builds that take over the same old lock at once hold it one after the other', async () => {
        const lock = join(folder, 'takeover')
        await inProcess(`await lock.takeLock(${JSON.stringify(lock)})`)
        const waiter = (name: string): string => `
            const slow = (pid) => {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
                return lock.processRuns(pid)
            }
            const held = await lock.takeLock(${JSON.stringify(lock)}, { runs: slow, waitMs: 30000 })
            const start = Date.now()
            await Bun.sleep(400)
            const end = Date.now()
            held.release()
            await Bun.write(${JSON.stringify(join(folder, `${name}.json`))}, JSON.stringify({ start, end }))`
        const names = ['a', 'b', 'c']
        await Promise.all(names.map((name) => inProcess(waiter(name))))
        const spans = await Promise.all(
            names.map(
                async (name) =>
                    JSON.parse(await readFile(join(folder, `${name}.json`), 'utf8')) as {
                        start: number
                        end: number
                    }
            )
        )
        spans.sort((a, b) => a.start - b.start)
        for (let at = 1; at < spans.length; at += 1) {
            expect(spans[at]?.start).toBeGreaterThanOrEqual(spans[at - 1]?.end ?? Infinity)
        }
    }, 60_000)

    // A build decides that the owner of the old lock ended, and other builds
    // take and leave the lock while it decides (inside its check of the
    // owner): the lock that it then takes must not join the lock of another.
    test('a build that decided on an old view of the lock never holds it beside another', async () => {
        const lock = join(folder, 'old-view')
        await takeLock(lock, { pid: 900, runs: () => true })
        const state: { third: Promise<Lock> | undefined } = { third: undefined }
        let decided = false
        const late = takeLock(lock, {
            pid: 203,
            waitMs: 300,
            runs: (pid) => {
                if (pid === 900 && !decided) {
                    decided = true
                    void takeLock(lock, { pid: 201, runs: (other) => other !== 900 })
                    state.third = takeLock(lock, { pid: 202, runs: (other) => other === 202 })
                    return false
                }
                return pid === 202
            }
        })
        let message = ''
        try {
            ;(await late).release()
        } catch (error) {
            message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toContain('process 202')
        ;(await state.third)?.release()
    })

    test('a build that decided before a release never holds the lock beside the next owner', async () => {
        const lock = join(folder, 'released-view')
        const first = await takeLock(lock, { pid: 301, runs: () => true })
        const state: { third: Promise<Lock> | undefined } = { third: undefined }
        let decided = false
        const late = takeLock(lock, {
            pid: 303,
            waitMs: 300,
            runs: (pid) => {
                if (pid === 301 && !decided) {
                    decided = true
                    first.release()
                    state.third = takeLock(lock, { pid: 302, runs: (other) => other === 302 })
                    return false
                }
                return pid === 302
            }
        })
        let message = ''
        try {
            ;(await late).release()
        } catch (error) {
            message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toContain('process 302')
        ;(await state.third)?.release()
    })

    test('a build that waits past the longest wait fails, and names the owner', async () => {
        const lock = join(folder, 'held')
        const held = await takeLock(lock, { pid: 104, runs: () => true })
        let message = ''
        try {
            await takeLock(lock, { pid: 105, waitMs: 100, runs: () => true })
        } catch (error) {
            message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toContain('process 104')
        held.release()
    })

    test('a release leaves the lock that another process took over', async () => {
        const lock = join(folder, 'other')
        const mine = await takeLock(lock, { pid: 106, runs: () => true })
        const theirs = await takeLock(lock, { pid: 107, runs: (pid) => pid !== 106 })
        mine.release()
        let message = ''
        try {
            await takeLock(lock, { pid: 108, waitMs: 100, runs: () => true })
        } catch (error) {
            message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toContain('process 107')
        theirs.release()
    })

    test('only ESRCH says that a process ended', () => {
        expect(processRuns(process.pid)).toBe(true)
        expect(processRuns(2 ** 22 + 12_345)).toBe(false)
    })
})
