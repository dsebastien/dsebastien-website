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
// the highest file counts. A holder can hand its lock to a token instead of
// a release (`handed <pid> <token>`): only a build with that token takes it
// next, unless the holder releases it or ends. A build of real notes (no
// SITE_CACHE_FOLDER) takes no lock.
//
// The lock ends at `astro:build:start`, but the build reads the generated
// files later: Astro checks that `content-modules.mjs` exists when it
// resolves the module, and the bundler reads the file when it loads it, with
// a gap between the two that a busy machine stretches (issue 271: `Could not
// load .astro/content-modules.mjs`, `No such file or directory`). A step that
// removes the generated files (`parallel-builds.spec.ts`) must therefore wait
// for the builds that are past their sync: each build records itself in the
// folder `active/` of the lock folder from its sync until its end, and a
// holder that asks for the lock as `exclusive` gets it only when no recorded
// build still runs. New builds wait behind that holder meanwhile.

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

/** The folder of the builds that run, in the lock folder: one file per build (`<pid>-<random>`). */
const ACTIVE_FOLDER = 'active'

/** The process ids of the recorded builds that still run; the records of processes that ended are removed. */
function activeBuilds(folder: string, runs: (pid: number) => boolean): number[] {
    const active = join(folder, ACTIVE_FOLDER)
    let names: string[]
    try {
        names = readdirSync(active)
    } catch {
        return []
    }
    const running: number[] = []
    for (const name of names) {
        const pid = Number.parseInt(name, 10)
        if (!Number.isSafeInteger(pid) || pid <= 0) continue
        if (runs(pid)) running.push(pid)
        else removeLockFile(join(active, name))
    }
    return running
}

/**
 * Records a build that runs, from its sync until the returned function is
 * called (once) or its process ends. A file that Windows does not let the
 * build remove stays, harmless: a file of a process that ended is ignored by
 * `takeLock({ exclusive: true })`, which removes it.
 */
export function recordBuild(folder: string, pid = process.pid): () => void {
    const active = join(folder, ACTIVE_FOLDER)
    mkdirSync(active, { recursive: true })
    const file = join(active, `${String(pid)}-${Math.random().toString(36).slice(2)}`)
    writeFileSync(file, '')
    return () => {
        removeLockFile(file)
    }
}

/** How long a build waits for the lock before it fails. */
const LOCK_WAIT_MS = 300_000

const LOCK_FILE = /^lock\.(\d+)$/u

/** The text of a released lock file. */
const RELEASED = 'released'

/**
 * A held lock. `release` frees it, once. `handOff` ends the hold instead: it
 * keeps the lock for the builds that carry a token (SITE_SYNC_LOCK_TOKEN in
 * their environment) until one of them takes it, or until the holder ends,
 * so a test that removes the generated files makes its own builds meet them
 * missing, and no build of another test file writes them back first. After a
 * handoff, `release` frees the lock only while no build of the token took it
 * (a test whose builds all failed early); else it does nothing.
 */
export interface Lock {
    release(): void
    handOff(token: string): void
}

/** The variable of the token of a build, for a lock handed to its test (`Lock.handOff`). */
export const SYNC_TOKEN_VARIABLE = 'SITE_SYNC_LOCK_TOKEN'

/** A lock file handed to the builds of a token by its holder. */
interface Handed {
    readonly pid: number
    readonly token: string
}

const HANDED = /^handed (\d+) ([\w-]+)\n$/u
const TOKEN = /^[\w-]+$/u

/** The process that holds a lock file, also after a handoff; none when it is free, written, or gone. */
function holderOf(owner: ReturnType<typeof ownerOf>): number | undefined {
    if (typeof owner === 'number') return owner
    return typeof owner === 'object' ? owner.pid : undefined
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
 * The owner of a lock file: its process id, its holder and token after a
 * handoff, `released` after a release, `writing` while its owner has not
 * written it yet, or `gone` when the file was removed or cannot be read.
 */
function ownerOf(file: string): number | Handed | 'released' | 'writing' | 'gone' {
    let text: string
    try {
        text = readFileSync(file, 'utf8')
    } catch {
        return 'gone'
    }
    if (text === RELEASED) return RELEASED
    const handed = HANDED.exec(text)
    if (handed !== null) return { pid: Number(handed[1]), token: handed[2] ?? '' }
    if (!text.endsWith('\n')) return 'writing'
    const pid = Number(text.slice(0, -1))
    return Number.isSafeInteger(pid) && pid > 0 ? pid : 'writing'
}

/**
 * Writes the text of an own lock file; `r+` never creates again a file that a
 * new owner removed. A file that a new owner removed after the check of the
 * owner is no longer the own one: nothing to write.
 */
function rewrite(file: string, text: string): void {
    let descriptor: number
    try {
        descriptor = openSync(file, 'r+')
    } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') return
        throw error
    }
    try {
        ftruncateSync(descriptor, 0)
        writeSync(descriptor, text)
    } finally {
        closeSync(descriptor)
    }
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
    options: {
        pid?: number
        waitMs?: number
        runs?: (pid: number) => boolean
        /** The token of the build: it takes a lock handed to that token. */
        token?: string | undefined
        /**
         * Also waits, once the lock is taken, until no recorded build runs
         * (`recordBuild`): for a step that removes the generated files of
         * `.astro/`, which a build reads after its sync.
         */
        exclusive?: boolean
        /** Runs between the check of the owner and the write of the own lock file (a test acts there). */
        beforeRewrite?: (file: string) => void
    } = {}
): Promise<Lock> {
    const pid = options.pid ?? process.pid
    const runs = options.runs ?? processRuns
    const waitMs = options.waitMs ?? LOCK_WAIT_MS
    let until = Date.now() + waitMs
    mkdirSync(folder, { recursive: true })
    for (;;) {
        const numbers = numbersOf(folder)
        const top = numbers[0]
        const owner = top === undefined ? 'gone' : ownerOf(join(folder, `lock.${String(top)}`))
        if (owner !== 'gone' || top === undefined) {
            const next = (top ?? 0) + 1
            const holder = holderOf(owner)
            const free =
                top === undefined ||
                owner === RELEASED ||
                (holder !== undefined && !runs(holder)) ||
                (typeof owner === 'object' && owner.token === options.token)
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
                // `held` until a release or a handoff; `released` once, by either.
                let held = true
                let released = false
                const own = (): boolean => holderOf(ownerOf(mine)) === pid
                const lock: Lock = {
                    release: () => {
                        if (released) return
                        held = false
                        released = true
                        // The file stays, so the highest number never goes down.
                        if (!own()) return
                        options.beforeRewrite?.(mine)
                        rewrite(mine, RELEASED)
                    },
                    handOff: (token) => {
                        if (!held) throw new Error('a lock that is not held cannot be handed off')
                        if (!TOKEN.test(token)) throw new Error(`not a token of a lock: ${token}`)
                        held = false
                        if (own()) rewrite(mine, `handed ${String(pid)} ${token}\n`)
                    }
                }
                // Each wait has its own limit: the one for the builds starts now.
                until = Date.now() + waitMs
                // The builds past their sync still read `.astro/`: wait for them,
                // holding the lock, so that no new build starts meanwhile.
                while (options.exclusive === true && activeBuilds(folder, runs).length > 0) {
                    if (Date.now() > until) {
                        lock.release()
                        throw new Error(
                            `the content sync waited ${String(Math.round(waitMs / 1000))} s for the builds of ${folder} to end`
                        )
                    }
                    await new Promise((done) => setTimeout(done, 50))
                }
                return lock
            }
        }
        if (Date.now() > until) {
            const holder = holderOf(owner)
            const by = holder === undefined ? 'a process' : `process ${String(holder)}`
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
    let endBuild: (() => void) | undefined
    const release = (): void => {
        lock?.release()
        lock = undefined
    }
    const end = (): void => {
        endBuild?.()
        endBuild = undefined
    }
    return {
        name: 'content-sync-lock',
        hooks: {
            'astro:config:done': async ({ config, logger }) => {
                if (!enabled) return
                lock = await takeLock(folder, { token: process.env[SYNC_TOKEN_VARIABLE] })
                // Recorded under the lock, so a step that waits for the builds sees it.
                endBuild = recordBuild(folder)
                process.once('exit', release)
                process.once('exit', end)
                if (!existsSync(new URL('.astro/content-modules.mjs', config.root))) {
                    logger.info(GENERATED_FILES_MISSING)
                }
            },
            'astro:build:start': () => {
                release()
            },
            'astro:build:done': () => {
                end()
            }
        }
    }
}
