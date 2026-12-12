import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
    contentSyncLock,
    GENERATED_FILES_MISSING,
    processRuns,
    syncLockFolder,
    takeLock,
    type Lock
} from './content-sync-lock.ts'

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

/**
 * The error of a build that decides that `decidedOn` ended while, inside its
 * check of that owner, other builds act: `whileDeciding` starts them and
 * gives the lock of `holder`, the owner after them. The late build must wait
 * for that owner past its longest wait, never hold the lock beside it.
 */
async function lateTakeError(
    lock: string,
    decidedOn: number,
    holder: number,
    whileDeciding: () => Promise<Lock>
): Promise<string> {
    let held: Promise<Lock> | undefined
    const late = takeLock(lock, {
        pid: 999,
        waitMs: 300,
        runs: (pid) => {
            if (pid === decidedOn && held === undefined) {
                held = whileDeciding()
                return false
            }
            return pid === holder
        }
    })
    let message = ''
    try {
        ;(await late).release()
    } catch (error) {
        message = error instanceof Error ? error.message : String(error)
    }
    ;(await held)?.release()
    return message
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

    test('a build that decided on an old view of the lock waits for the newer owner', async () => {
        const lock = join(folder, 'old-view')
        await takeLock(lock, { pid: 900, runs: () => true })
        const message = await lateTakeError(lock, 900, 202, async () => {
            const between = takeLock(lock, { pid: 201, runs: (other) => other !== 900 })
            const holder = takeLock(lock, { pid: 202, runs: (other) => other === 202 })
            ;(await between).release()
            return holder
        })
        expect(message).toContain('process 202')
    })

    test('a build that decided before a release waits for the next owner', async () => {
        const lock = join(folder, 'released-view')
        const first = await takeLock(lock, { pid: 301, runs: () => true })
        const message = await lateTakeError(lock, 301, 302, () => {
            first.release()
            return takeLock(lock, { pid: 302, runs: (other) => other === 302 })
        })
        expect(message).toContain('process 302')
    })

    test('a lock that cannot be read still ends the wait after the longest wait', async () => {
        const lock = join(folder, 'unreadable')
        await mkdir(join(lock, 'lock.3'), { recursive: true })
        let message = ''
        try {
            ;(await takeLock(lock, { pid: 401, waitMs: 200, runs: () => true })).release()
        } catch (error) {
            message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toContain('waited')
    })

    // Windows does not let a build remove a file that another process reads.
    test('a lower lock file that cannot be removed never stops a takeover', async () => {
        const lock = join(folder, 'kept')
        await mkdir(join(lock, 'lock.1'), { recursive: true })
        await writeFile(join(lock, 'lock.2'), 'released')
        const taken = await takeLock(lock, { pid: 403, waitMs: 200, runs: () => true })
        taken.release()
    })

    // Another process reads the file of a new lock while its owner writes it.
    test('a lock file with part of a process id is never taken over', async () => {
        const lock = join(folder, 'part')
        await mkdir(lock, { recursive: true })
        await writeFile(join(lock, 'lock.1'), '12')
        let message = ''
        try {
            ;(await takeLock(lock, { pid: 402, waitMs: 200, runs: (pid) => pid !== 12 })).release()
        } catch (error) {
            message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toContain('a process')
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

describe('the integration of the lock', () => {
    /** Runs the hooks of one build of a site folder; gives the lines that it logs. */
    async function syncOf(site: string): Promise<string[]> {
        const lines: string[] = []
        const integration = contentSyncLock(join(site, 'lock'), true)
        const done = integration.hooks['astro:config:done'] as unknown as (options: {
            config: { root: URL }
            logger: { info: (line: string) => void }
        }) => Promise<void>
        await done({
            config: { root: pathToFileURL(`${site}/`) },
            logger: { info: (line) => lines.push(line) }
        })
        ;(integration.hooks['astro:build:start'] as unknown as () => void)()
        return lines
    }

    test('a build says when its sync finds the generated files missing, and only then', async () => {
        const site = join(folder, 'site')
        await mkdir(site, { recursive: true })
        expect(await syncOf(site)).toEqual([GENERATED_FILES_MISSING])
        await mkdir(join(site, '.astro'), { recursive: true })
        await writeFile(join(site, '.astro', 'content-modules.mjs'), 'export default new Map()')
        expect(await syncOf(site)).toEqual([])
    })

    test('the folder of the lock is in the packages of the site', () => {
        expect(syncLockFolder(join('repo', 'apps', 'site'))).toBe(
            join('repo', 'apps', 'site', 'node_modules', '.astro-sync-lock')
        )
    })
})
