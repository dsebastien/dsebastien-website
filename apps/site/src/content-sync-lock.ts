import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AstroIntegration } from 'astro'

// One content sync at a time for the builds that tests start at the same
// time (`bun run test` runs the spec files in several processes). Each test
// process has its own cache of Astro (SITE_CACHE_FOLDER), but the content
// sync of every build writes the generated files of the project folder
// `.astro/` (`content-modules.mjs`, `content-assets.mjs`, the types), with a
// temporary file of one fixed name: two syncs that write a missing file at
// the same time break one of the builds (ENOENT on the rename). Astro has no
// setting for that folder. The lock is a folder (its creation is atomic)
// with the process id of its owner; the content sync runs between the hooks
// `astro:config:done` and `astro:build:start`. A lock whose owner ended is
// taken over. A build of real notes (no SITE_CACHE_FOLDER) takes no lock.

/** How long a build waits for the lock before it goes on without it. */
const LOCK_WAIT_MS = 180_000

/** A held lock: release it once. */
export interface Lock {
    release(): void
}

/** True when a process runs: only ESRCH says that it ended. */
export function processRuns(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (error as { code?: unknown }).code !== 'ESRCH'
    }
}

function ownerOf(folder: string): number | undefined {
    try {
        const pid = Number(readFileSync(join(folder, 'pid'), 'utf8'))
        return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined
    } catch {
        return undefined
    }
}

/**
 * Takes the lock of a folder, waiting while another process holds it.
 * Returns undefined when the wait passed `waitMs`: the build goes on.
 */
export async function takeLock(
    folder: string,
    options: { pid?: number; waitMs?: number; runs?: (pid: number) => boolean } = {}
): Promise<Lock | undefined> {
    const pid = options.pid ?? process.pid
    const runs = options.runs ?? processRuns
    const until = Date.now() + (options.waitMs ?? LOCK_WAIT_MS)
    for (;;) {
        try {
            mkdirSync(folder)
            writeFileSync(join(folder, 'pid'), String(pid))
            let held = true
            return {
                release: () => {
                    if (!held) return
                    held = false
                    if (ownerOf(folder) === pid) rmSync(folder, { recursive: true, force: true })
                }
            }
        } catch (error) {
            if ((error as { code?: unknown }).code !== 'EEXIST') throw error
        }
        const owner = ownerOf(folder)
        // A lock whose owner ended, or a folder whose owner did not write its id yet.
        if (owner !== undefined && !runs(owner)) {
            rmSync(folder, { recursive: true, force: true })
            continue
        }
        if (Date.now() > until) return undefined
        // The build runs in Node: no Bun.sleep.
        await new Promise((done) => setTimeout(done, 50))
    }
}

/** The integration: the lock around the content sync of a build that a test starts. */
export function contentSyncLock(folder: string, enabled: boolean): AstroIntegration {
    let lock: Lock | undefined
    const release = (): void => {
        lock?.release()
        lock = undefined
    }
    return {
        name: 'content-sync-lock',
        hooks: {
            'astro:config:done': async ({ logger }) => {
                if (!enabled) return
                lock = await takeLock(folder)
                if (lock === undefined) logger.warn(`no lock of the content sync: ${folder}`)
                process.once('exit', release)
            },
            'astro:build:start': () => {
                release()
            }
        }
    }
}
