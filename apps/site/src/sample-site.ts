import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    BUDGET_SAMPLE_CANVAS,
    FIXTURE_CANVASES,
    FIXTURE_NOTE_TYPES,
    FIXTURE_STORE_CATALOG,
    GONE_NOTE,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    writeBudgetSample
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status, unpublish } from '../../plugin/src/publishing/tool.ts'
import { processRuns, takeLock } from './content-sync-lock.ts'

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
// sync of `content-sync-lock.ts`, which is another folder.

const SITE = fileURLToPath(new URL('..', import.meta.url))
const FOLDER = join(SITE, '.cache', 'sample-site')
/** The longest wait for the lock: a build of the site next to busy workers, a few times. */
const LOCK_WAIT_MS = 540_000
/** The file of a site whose build ended well. */
const READY = 'ready'
const USERS = 'users'
const USER = /^(\d+)-[0-9a-z]+$/u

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
        const child = Bun.spawn(['bun', 'run', 'build', '--outDir', join(site, 'dist')], {
            cwd: SITE,
            env: {
                ...process.env,
                // `bun test` sets NODE_ENV to `test`, and the build inherits it: the
                // same site, byte for byte, in three times the time (10 s against
                // 35 s alone on Windows). A deploy builds with `production`.
                NODE_ENV: 'production',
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
export async function useSampleSite(): Promise<SampleSite> {
    const site = join(FOLDER, `run-${String(process.ppid)}`)
    const user = join(site, USERS, `${String(process.pid)}-${Math.random().toString(36).slice(2)}`)
    let exitCode = 0
    let released = false
    const lock = await takeLock(join(FOLDER, 'lock'), { waitMs: LOCK_WAIT_MS })
    try {
        // The sites of runs whose files all ended, and this one when it has no running user.
        for (const name of readdirSync(FOLDER)) {
            const other = join(FOLDER, name)
            if (!name.startsWith('run-') || runningUsers(other).length > 0) continue
            await rm(other, { recursive: true, force: true })
        }
        if (!existsSync(join(site, READY))) {
            await rm(site, { recursive: true, force: true })
            await mkdir(site, { recursive: true })
            exitCode = await build(site)
            if (exitCode === 0) writeFileSync(join(site, READY), '')
            else await rm(site, { recursive: true, force: true })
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
            const held = await takeLock(join(FOLDER, 'lock'), { waitMs: LOCK_WAIT_MS })
            try {
                await rm(user, { force: true })
                if (runningUsers(site).length === 0)
                    await rm(site, { recursive: true, force: true })
            } finally {
                held.release()
            }
        }
    }
}
