import {
    closeSync,
    existsSync,
    ftruncateSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
    writeSync
} from 'node:fs'
import { join } from 'node:path'
import type { AstroIntegration } from 'astro'

// One content sync at a time for the builds that tests start at the same
// time (`bun run test` runs the spec files in several processes). Each test
// process has its own cache of Astro (SITE_CACHE_FOLDER), but the content
// sync of every build writes the generated files of the project folder
// `.astro/` (`content-modules.mjs`, `content-assets.mjs`, the types), with a
// temporary file of one fixed name: two syncs that write a missing file at
// the same time break one of the builds (ENOENT on the rename). Astro has no
// setting for that folder. Every write into it ends before the hook
// `astro:build:start`, after the content sync.
//
// The lock is the file `lock.<n>` of the highest number in its folder,
// created with the exclusive flag and the process id of its owner, ended by
// a line end (a read during the write never takes part of an id). A build
// takes the lock when there is none, or when the highest one is free (its
// owner released it or ended), by creating `lock.<n + 1>`: only one creation
// of a number succeeds, so two builds that find the same old lock never both
// take it over. A release writes `released` into the own file and leaves it,
// so the highest number never goes down. Only a new owner removes the files
// below its own, and only after it checked that its own is the highest: a
// build that decided on an old view and created a number that a newer owner
// had removed finds the higher file, removes its own and waits. A lower file
// that Windows does not let a build remove (a reader holds it) stays: only
// the highest file counts. A build of
// real notes (no SITE_CACHE_FOLDER) takes no lock.

/** The folder of the lock of the content sync of the site in a folder (`apps/site`). */
export function syncLockFolder(site: string): string {
    return join(site, 'node_modules', '.astro-sync-lock')
}

/**
 * The line of the log of a build whose content sync, under the lock, finds
 * the generated files missing and writes them (`parallel-builds.spec.ts`).
 */
export const GENERATED_FILES_MISSING =
    'the generated files of .astro/ are missing: this content sync writes them'

/** How long a build waits for the lock before it fails. */
const LOCK_WAIT_MS = 300_000

const LOCK_FILE = /^lock\.(\d+)$/u

/** The text of a released lock file. */
const RELEASED = 'released'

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

/** The numbers of the lock files of a folder, the highest first. */
function numbersOf(folder: string): number[] {
    return readdirSync(folder)
        .map((name) => LOCK_FILE.exec(name)?.[1])
        .filter((number) => number !== undefined)
        .map(Number)
        .sort((a, b) => b - a)
}

/**
 * The owner of a lock file: its process id, `released` after a release,
 * `writing` while its owner has not written it yet, or `gone` when the file
 * was removed or cannot be read.
 */
function ownerOf(file: string): number | 'released' | 'writing' | 'gone' {
    let text: string
    try {
        text = readFileSync(file, 'utf8')
    } catch {
        return 'gone'
    }
    if (text === RELEASED) return RELEASED
    if (!text.endsWith('\n')) return 'writing'
    const pid = Number(text.slice(0, -1))
    return Number.isSafeInteger(pid) && pid > 0 ? pid : 'writing'
}

/** Removes a lock file; a file that Windows keeps (a reader holds it) stays. */
function removeLockFile(file: string): void {
    try {
        rmSync(file, { force: true })
    } catch {
        // Harmless: a file below the highest one is never read as the lock.
    }
}

/** Takes the lock of a folder, waiting while another running process holds it. */
export async function takeLock(
    folder: string,
    options: { pid?: number; waitMs?: number; runs?: (pid: number) => boolean } = {}
): Promise<Lock> {
    const pid = options.pid ?? process.pid
    const runs = options.runs ?? processRuns
    const waitMs = options.waitMs ?? LOCK_WAIT_MS
    const until = Date.now() + waitMs
    mkdirSync(folder, { recursive: true })
    for (;;) {
        const numbers = numbersOf(folder)
        const top = numbers[0]
        const owner = top === undefined ? 'gone' : ownerOf(join(folder, `lock.${String(top)}`))
        if (owner !== 'gone' || top === undefined) {
            const next = (top ?? 0) + 1
            const free =
                top === undefined ||
                owner === RELEASED ||
                (typeof owner === 'number' && !runs(owner))
            if (free) {
                const mine = join(folder, `lock.${String(next)}`)
                try {
                    writeFileSync(mine, `${String(pid)}\n`, { flag: 'wx' })
                } catch (error) {
                    if ((error as { code?: unknown }).code !== 'EEXIST') throw error
                    continue
                }
                // A newer owner removed the number after this view: wait for it.
                if ((numbersOf(folder)[0] ?? 0) > next) {
                    removeLockFile(mine)
                    continue
                }
                // Every file of the view, below the own one: released, of a process
                // that ended, or left by a build that decided on an old view.
                for (const number of numbers) {
                    removeLockFile(join(folder, `lock.${String(number)}`))
                }
                let held = true
                return {
                    release: () => {
                        if (!held) return
                        held = false
                        if (ownerOf(mine) !== pid) return
                        // The file stays, so the highest number never goes down;
                        // `r+` never creates again a file that a new owner removed.
                        const descriptor = openSync(mine, 'r+')
                        try {
                            ftruncateSync(descriptor, 0)
                            writeSync(descriptor, RELEASED)
                        } finally {
                            closeSync(descriptor)
                        }
                    }
                }
            }
        }
        if (Date.now() > until) {
            const by = typeof owner === 'number' ? `process ${String(owner)}` : 'a process'
            throw new Error(
                `the content sync waited ${String(Math.round(waitMs / 1000))} s for the lock ${folder}, held by ${by}: ` +
                    'stop that build, or remove the lock file of a process that no longer runs'
            )
        }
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
            'astro:config:done': async ({ config, logger }) => {
                if (!enabled) return
                lock = await takeLock(folder)
                process.once('exit', release)
                if (!existsSync(new URL('.astro/content-modules.mjs', config.root))) {
                    logger.info(GENERATED_FILES_MISSING)
                }
            },
            'astro:build:start': () => {
                release()
            }
        }
    }
}
