import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    BUDGET_SAMPLE_CANVAS,
    FIXTURE_CANVASES,
    FIXTURE_NOTE_TYPES,
    GONE_NOTE,
    copyFixtureVault,
    makeContentStoreCopy,
    makeTestStores,
    writeBudgetSample,
    testSealKey
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import {
    plan,
    publish,
    status,
    STORE_STATS_FILE,
    takedown,
    unpublish
} from '../apps/plugin/src/publishing/tool.ts'
import type { Subprocess } from 'bun'
import { startServer, type Server } from '../apps/site/server/serve.ts'
import { writeReleaseVariants } from '../apps/site/worker/image-variants.ts'

// The site of the invented fixture vault, served on this machine: the
// publishing tool publishes every new note of a copy of the fixture vault
// into a local content store, the site is built from it, and the plain local
// server serves it with its attachments and the variants of its images, made
// as a deploy makes them (issue 87). Everything lives in `.cache/` and is
// removed by `stop()`. It never reads the real vault. `bun run site:fixture`
// and the UI tests (`bun run ui`, issue 92) both start it.
//
// One invented note that no other note links to is unpublished by a second
// publication, so that the gone page (410) shows at its address. The same
// publication moves one more invented note into another folder, as the
// rename journal of the plugin records it, so that its old address answers
// 301 to its new one. One more invented note is taken down, with the sound
// file that only it uses: its address answers 410 too (issue 224).

const SITE = fileURLToPath(new URL('../apps/site', import.meta.url))

/** The invented note that the second publication moves, and its new path (URL-21, R66). */
export const MOVED_NOTE = { from: '10 Garden/Wormery.md', to: '10 Garden/Compost/Wormery.md' }

/**
 * The invented canvas with an image behind its groups (issue 179), for the UI
 * tests: the site tests and their budgets build only `FIXTURE_CANVASES`.
 */
export const GROUP_IMAGE_CANVAS = '50 Field guide/Shade map.canvas'

/**
 * The invented canvas with link cards of a video (issue 169), for the UI
 * tests: the site tests and their budgets build only `FIXTURE_CANVASES`.
 */
export const VIDEO_CANVAS = '50 Field guide/Video wall.canvas'

/** The invented note that a takedown removes, with its sound file (URL-28). */
export const TAKEN_DOWN_NOTE = '50 Field guide/Embeds/Embed of a sound.md'

export interface FixtureSiteOptions {
    /** The port of the server; 0 takes a free one. */
    port: number
    /** True to add the budget sample: a long note, a media note, a hub note with 489 backlinks. */
    sample: boolean
    /** The time of the publications, in the form `2031-05-01T00:00:00Z`; now when absent. */
    time?: string
    /** False to keep the output of the build quiet. */
    buildLog?: boolean
    /** Stops the site at any step, also during the publication or the build. */
    signal?: AbortSignal
    /**
     * The text of the stats file of the content store (issue 58): the site
     * then has the stats page and its link in the footer. None by default.
     */
    stats?: string
}

export interface FixtureSite {
    /** The address of the server, with no slash at the end. */
    url: string
    /** The folder of the built site. */
    outDir: string
    /** Stops the build and the server, and removes the folders: one time only, at any step. */
    stop(): Promise<void>
}

/** Publishes the fixture vault, builds the site and serves it. A failure cleans up and throws. */
export async function startFixtureSite(options: FixtureSiteOptions): Promise<FixtureSite> {
    // The invented stores are sealed with the key of the tests (R104): every
    // device of this run, and every program that it starts, uses that key.
    process.env['VAULT_PUBLISH_SEAL_KEY'] = testSealKey()
    const stores = await makeTestStores()
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    const outDir = await mkdtemp(join(cache, 'site-fixture-'))
    const variants = `${outDir}-variants`

    let build: Subprocess | undefined
    let server: Server | undefined
    let stopped: Promise<void> | undefined
    const stop = (): Promise<void> => {
        stopped ??= (async () => {
            build?.kill()
            try {
                await server?.stop()
            } finally {
                await rm(outDir, { recursive: true, force: true })
                await rm(variants, { recursive: true, force: true })
                await stores.remove()
            }
        })()
        return stopped
    }
    // An abort stops the build at once; any other step ends first, and the
    // check after it throws, so the folders go only once nothing writes in them.
    options.signal?.addEventListener('abort', () => {
        build?.kill()
    })
    const check = (): void => {
        options.signal?.throwIfAborted()
    }

    try {
        const vault = await copyFixtureVault(stores)
        check()
        if (options.sample) {
            await writeBudgetSample(vault)
            check()
        }
        const contentStore = await makeContentStoreCopy(stores)
        check()
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore,
            attachmentStorage: stores.attachmentStorage
        })
        const queue = await status(device)
        check()
        // The canvases of the fixture vault, by their paths: the queue lists no canvas (issue 164).
        const planned = await plan(device, {
            include: [
                ...queue.new,
                ...FIXTURE_CANVASES,
                GROUP_IMAGE_CANVAS,
                VIDEO_CANVAS,
                ...(options.sample ? [BUDGET_SAMPLE_CANVAS] : [])
            ]
        })
        check()
        const run = {
            time: options.time ?? new Date().toISOString().replace(/\.\d{3}Z$/u, 'Z'),
            device: 'site-fixture',
            face: 'command-line'
        } as const
        const report = await publish(device, planned.id, run)
        check()
        console.error(`Published ${String(queue.new.length)} invented notes of the fixture vault.`)
        for (const warning of report.warnings) {
            console.error(`  warning: ${warning.path}: ${warning.message}`)
        }
        // A move in Obsidian: the file moves, and the plugin writes a line.
        await mkdir(dirname(join(vault, MOVED_NOTE.to)), { recursive: true })
        await rename(join(vault, MOVED_NOTE.from), join(vault, MOVED_NOTE.to))
        const journals = join(vault, '.obsidian', 'plugins', 'dsebastien-vault-publish', 'renames')
        await mkdir(journals, { recursive: true })
        await writeFile(
            join(journals, '0000000000000001.jsonl'),
            `${JSON.stringify({ from: MOVED_NOTE.from, kind: 'note', time: run.time, to: MOVED_NOTE.to })}\n`
        )
        const second = await unpublish(device, [GONE_NOTE], run)
        check()
        console.error(
            `Unpublished ${GONE_NOTE}, and moved ${String(second.moved.length)} note(s): ${second.moved.map((move) => `${move.from} to ${move.to}`).join(', ')}.`
        )
        const takenDown = await takedown(device, [TAKEN_DOWN_NOTE], run)
        check()
        console.error(
            `Took down ${TAKEN_DOWN_NOTE}, and ${String(takenDown.attachmentsDeleted.length)} file(s) of the attachment storage.`
        )

        if (options.stats !== undefined) {
            await writeFile(join(contentStore, STORE_STATS_FILE), options.stats)
        }

        // The output of the build shows its warnings, as a build of real notes
        // gives them after a takedown or an unpublish (R65). The notes are
        // invented: a build of real notes keeps its log private (the deploy log).
        check()
        const log = options.buildLog === false ? 'ignore' : 'inherit'
        build = Bun.spawn(['bun', 'run', 'build', '--outDir', outDir], {
            cwd: SITE,
            env: { ...process.env, CONTENT_STORE: contentStore },
            stdout: log,
            stderr: 'inherit'
        })
        const built = await build.exited
        build = undefined
        check()
        if (built !== 0) {
            throw new Error('the build of the site failed')
        }

        await writeReleaseVariants(contentStore, stores.attachmentStorage, variants)
        check()
        server = await startServer({
            dist: outDir,
            port: options.port,
            attachments: stores.attachmentStorage,
            variants
        })
        return { url: server.url, outDir, stop }
    } catch (error) {
        await stop()
        throw error
    }
}
