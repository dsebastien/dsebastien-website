import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUDGET_SAMPLE, FIXTURE_CANVASES } from '@dsebastien-website/testing'
import { canonicalPath, folderPath, GRAPH_PATH } from '@dsebastien-website/resolver'
import {
    GROUP_IMAGE_CANVAS,
    VIDEO_CANVAS,
    startFixtureSite,
    type FixtureSite
} from './fixture-site.ts'
import { UI_CONTAINER_IMAGE } from './ui-container.ts'

// The UI tests of the site (issue 92): Playwright opens the built fixture site
// with the budget sample in real browser engines. This script builds and
// serves the site (`fixture-site.ts`, at a fixed time), names the page of
// each page type, runs the suite of `apps/site/ui/` and stops the site.
//
//     bun run ui [-- <arguments of playwright test>]
//
// The screenshots are compared only in the pinned container image
// (`ui-container.ts`), which sets UI_CONTAINER to its name: fonts and drawing
// differ between systems. Elsewhere they are skipped, and the behavior and
// accessibility tests still run.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CONFIG = join(ROOT, 'apps', 'site', 'ui', 'playwright.config.ts')
const CLI = join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')

/** The time of the publications: the dates of the pages never change. */
const TIME = '2031-05-01T00:00:00Z'

/** The note of each page type of the suite (vault paths of the fixture vault and its budget sample). */
const NOTES = {
    short: '10 Garden/Rain barrel.md',
    long: BUDGET_SAMPLE.long,
    media: BUDGET_SAMPLE.media,
    hub: BUDGET_SAMPLE.hub,
    person: '30 People/Ada Quillfeather.md'
} as const

/** A folder with no folder note: the site shows a list (URL-16). */
const LIST_FOLDER = '50 Field guide/Text'

/** The address of the page of all the backlinks of the hub note, read from its page. */
async function backlinksPage(site: FixtureSite): Promise<string> {
    const html = await (await fetch(`${site.url}${canonicalPath(NOTES.hub)}`)).text()
    const link = /href="(\/-\/backlinks\/[^"]+)"/u.exec(html)?.[1]
    if (link === undefined) {
        throw new Error('the page of the hub note has no link to the page of its backlinks')
    }
    return link
}

// The name alone is not enough: the browsers of the image must be there too.
const container = process.env['UI_CONTAINER'] === UI_CONTAINER_IMAGE && existsSync('/ms-playwright')
if (!container) {
    console.error(
        'The screenshots are skipped: they are compared only in the pinned container image ' +
            '(bun run ui:docker, or the job "ui" of CI). The behavior and accessibility tests run.'
    )
}

const stopping = new AbortController()
let site: FixtureSite | undefined
let code = 1
process.on('SIGINT', () => {
    stopping.abort()
})
process.on('SIGTERM', () => {
    stopping.abort()
})
try {
    site = await startFixtureSite({
        port: 0,
        sample: true,
        time: TIME,
        buildLog: false,
        signal: stopping.signal
    })
    const pages = {
        home: '/',
        short: canonicalPath(NOTES.short),
        long: canonicalPath(NOTES.long),
        media: canonicalPath(NOTES.media),
        hub: canonicalPath(NOTES.hub),
        person: canonicalPath(NOTES.person),
        folder: folderPath(LIST_FOLDER),
        backlinks: await backlinksPage(site),
        notFound: '/-/a-page-that-does-not-exist',
        graph: GRAPH_PATH,
        // The page of a canvas, for the gestures of its board (issue 167): no page type of the screenshots.
        canvas: canonicalPath(`${FIXTURE_CANVASES[0] ?? ''}.md`),
        // A canvas with an image behind its groups (issue 179).
        canvasImages: canonicalPath(`${GROUP_IMAGE_CANVAS}.md`),
        // A canvas with link cards of a video (issue 169).
        canvasVideos: canonicalPath(`${VIDEO_CANVAS}.md`)
    }
    const run = Bun.spawn(['node', CLI, 'test', '--config', CONFIG, ...Bun.argv.slice(2)], {
        cwd: ROOT,
        env: {
            ...process.env,
            UI_BASE_URL: site.url,
            UI_PAGES: JSON.stringify(pages),
            UI_SCREENSHOTS: container ? '1' : '0'
        },
        stdout: 'inherit',
        stderr: 'inherit'
    })
    stopping.signal.addEventListener('abort', () => {
        run.kill()
    })
    code = await run.exited
} catch (error) {
    console.error(stopping.signal.aborted ? 'Stopped.' : error)
} finally {
    await site?.stop()
}
process.exit(code)
