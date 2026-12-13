import { afterAll, beforeAll } from 'bun:test'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser } from 'playwright-core'
import {
    BUDGET_SAMPLE_CANVAS,
    FIXTURE_CANVASES,
    FIXTURE_NOTE_TYPES,
    FIXTURE_STORE_CATALOG,
    GONE_NOTE,
    copyFixtureVault,
    launchChrome,
    makeContentStoreCopy,
    makeTestStores,
    writeBudgetSample
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status, unpublish } from '../../plugin/src/publishing/tool.ts'
import { startServer, type Server } from '../server/serve.ts'
import { processRuns, takeLock } from './content-sync-lock.ts'
import { startSiteBuild } from './test-build.ts'

// The built fixture site with the budget sample, shared by the browser specs
// that only read it (the mobile rules, the wide right rail): every new note
// of a copy of the fixture vault, its canvases and the canvas of the budget
// sample are published, then a second publication unpublishes `GONE_NOTE`, so
// that its address answers 410, and the site is built. The publication and
// the build take about half a minute alone, and twice that next to busy
// workers: the files of one run (`bun run test`) build it once.
//
// The site lives in `apps/site/.cache/sample-site/run-<pid>`, where the pid
// is the one of the parent of the test processes (the runner of `bun test`),
// so that only the files of one run share it. Each file that uses it writes a
// file of its own into `users/` (its process id, and a random part: a worker
// runs several files) and removes it when it ends; the last one removes the
// site. Everything happens under the lock of the folder (`takeLock()`): the
// first file builds while the others wait, then each finds the site ready. A
// site with no running user (its run ended or was stopped) is never used
// again: it is removed, and a later file builds it anew. The build itself is a
// build that a test starts: its own cache folder, and the lock of the content
// sync of `content-sync-lock.ts`, which is another folder. Another site that
// several files read is shared the same way, in a folder of its own name
// (`useSharedSite()`): the site of the browser tests (`browser-site.ts`).

const SITE = fileURLToPath(new URL('..', import.meta.url))
/** The folder of the shared sites: one folder per name, with its sites and its lock. */
const SHARED = join(SITE, '.cache')
/** The longest wait for the lock: a build of the site next to busy workers, a few times. */
const LOCK_WAIT_MS = 540_000
/** The file of a site whose build ended well. */
const READY = 'ready'
const USERS = 'users'
const USER = /^(\d+)-[0-9a-z]+$/u
/**
 * The longest end of a file that reads the site: Chrome closes, and the last
 * file removes the site (several thousand files), on a busy machine.
 */
const RELEASE_TIMEOUT_MS = 120_000

/**
 * Removes a folder of the sample site. Windows refuses to remove a file that
 * another process holds open (EBUSY, EPERM): what stays is a site with no
 * running user, which the next file that takes the lock removes (as a lock
 * file of `content-sync-lock.ts` that Windows keeps stays below the highest).
 */
async function removeQuietly(path: string): Promise<void> {
    try {
        await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
        // Harmless: a site with no running user is never read, and goes at the next try.
    }
}

/** The built site for one spec file; `release()` ends its use, once. */
export interface SampleSite {
    /** The exit code of the build: anything but 0 is a failed build, and then the folders are not there. */
    readonly exitCode: number
    /** The built site. */
    readonly dist: string
    /** The attachment storage of the publication: the server serves it. */
    readonly attachments: string
    release(): Promise<void>
}

/** The users of a site that still run. */
function runningUsers(site: string): string[] {
    const folder = join(site, USERS)
    if (!existsSync(folder)) return []
    return readdirSync(folder).filter((name) => {
        const pid = USER.exec(name)?.[1]
        return pid !== undefined && processRuns(Number(pid))
    })
}

/** Publishes the fixture vault with the budget sample into a new content store, and builds the site into `site`. */
async function build(site: string): Promise<number> {
    const stores = await makeTestStores()
    try {
        const vault = await copyFixtureVault(stores)
        await writeBudgetSample(vault)
        const contentStore = await makeContentStoreCopy(stores)
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore,
            attachmentStorage: stores.attachmentStorage
        })
        const queue = await status(device)
        // The canvases by their paths: the queue lists no canvas (issue 164).
        const planned = await plan(device, {
            include: [...queue.new, ...FIXTURE_CANVASES, BUDGET_SAMPLE_CANVAS]
        })
        const run = {
            time: '2031-05-01T00:00:00Z',
            device: 'phone-shed',
            face: 'command-line'
        } as const
        await publish(device, planned.id, run)
        await unpublish(device, [GONE_NOTE], run)
        const child = startSiteBuild(join(site, 'dist'), {
            env: {
                CONTENT_STORE: contentStore,
                STORE_CATALOG: FIXTURE_STORE_CATALOG,
                STORE_CATALOG_COPY: join(site, 'store-catalog.json')
            },
            stdout: 'ignore',
            stderr: 'inherit'
        })
        const exitCode = await child.exited
        if (exitCode === 0) {
            // The stores go away with this process; the site keeps its attachments.
            await rename(stores.attachmentStorage, join(site, 'attachments'))
        }
        return exitCode
    } finally {
        await stores.remove()
    }
}

/**
 * The built fixture site with the budget sample: the one of this run when
 * another spec file built it already, or a new build. Call `release()` at the
 * end of the file (`afterAll`), also after a failed build.
 */
export function useSampleSite(): Promise<SampleSite> {
    return useSharedSite('sample-site', build)
}

/**
 * A built site that the spec files of one run share, as the sample site: in
 * `apps/site/.cache/<name>/run-<pid>`, under the lock of that folder, built
 * by `build` into the folder that it gets (its output in `dist/`) when no file
 * of the run built it yet. Call `release()` at the end of the file.
 */
export async function useSharedSite(
    name: string,
    build: (site: string) => Promise<number>
): Promise<SampleSite> {
    const folder = join(SHARED, name)
    const site = join(folder, `run-${String(process.ppid)}`)
    const user = join(site, USERS, `${String(process.pid)}-${Math.random().toString(36).slice(2)}`)
    let exitCode = 0
    let released = false
    const lock = await takeLock(join(folder, 'lock'), { waitMs: LOCK_WAIT_MS })
    try {
        // The sites of runs whose files all ended, and this one when it has no running user.
        for (const entry of readdirSync(folder)) {
            const other = join(folder, entry)
            if (!entry.startsWith('run-') || runningUsers(other).length > 0) continue
            await removeQuietly(other)
        }
        if (!existsSync(join(site, READY))) {
            // A part of a build that stopped: it must go before this build (no quiet removal).
            await rm(site, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
            await mkdir(site, { recursive: true })
            exitCode = await build(site)
            if (exitCode === 0) writeFileSync(join(site, READY), '')
            else await removeQuietly(site)
        }
        if (exitCode === 0) {
            await mkdir(join(site, USERS), { recursive: true })
            writeFileSync(user, '')
        }
    } finally {
        lock.release()
    }
    return {
        exitCode,
        dist: join(site, 'dist'),
        attachments: join(site, 'attachments'),
        release: async () => {
            if (released || exitCode !== 0) return
            released = true
            const held = await takeLock(join(folder, 'lock'), { waitMs: LOCK_WAIT_MS })
            try {
                await removeQuietly(user)
                if (runningUsers(site).length === 0) await removeQuietly(site)
            } finally {
                held.release()
            }
        }
    }
}

/** The sample site, its server and Chrome, for the tests of one spec file. */
export interface SampleSiteInChrome {
    /** The exit code of the build of the site: -1 before it ends. */
    readonly exitCode: number
    /** The built site, once it is there. */
    readonly dist: string | undefined
    readonly server: Server | undefined
    readonly browser: Browser | undefined
}

/**
 * The hooks of a spec file that reads the sample site in Chrome: before its
 * tests, the site (`useSampleSite()`), a server of it and Chrome, which starts
 * while the site is built or found; after them, Chrome and the server stop
 * and the file ends its use of the site. Call it at the top of the file.
 */
export function useSampleSiteInChrome(): SampleSiteInChrome {
    let site: SampleSite | undefined
    let server: Server | undefined
    let browser: Browser | undefined
    beforeAll(async () => {
        const [built, chrome] = await Promise.allSettled([useSampleSite(), launchChrome()])
        if (built.status === 'fulfilled') site = built.value
        if (chrome.status === 'fulfilled') browser = chrome.value
        if (built.status === 'rejected') throw built.reason
        if (chrome.status === 'rejected') throw chrome.reason
        if (site?.exitCode !== 0) return
        server = await startServer({ dist: site.dist, port: 0, attachments: site.attachments })
    }, 600_000)
    afterAll(async () => {
        await browser?.close()
        await server?.stop()
        await site?.release()
    }, RELEASE_TIMEOUT_MS)
    return {
        get exitCode() {
            return site?.exitCode ?? -1
        },
        get dist() {
            return site?.exitCode === 0 ? site.dist : undefined
        },
        get server() {
            return server
        },
        get browser() {
            return browser
        }
    }
}
