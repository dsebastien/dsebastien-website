import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
    BUDGET_SAMPLE,
    BUDGET_SAMPLE_CANVAS,
    FIXTURE_CANVASES,
    GONE_NOTE
} from '@dsebastien-website/testing'
import { canonicalPath } from '@dsebastien-website/resolver'
import {
    GROUP_IMAGE_CANVAS,
    MOVED_NOTE,
    TAKEN_DOWN_NOTE,
    VIDEO_CANVAS,
    startFixtureSite,
    type FixtureSite
} from './fixture-site.ts'

// The site of the invented fixture vault, to click through on this machine
// (`fixture-site.ts` publishes, builds and serves it). Everything is removed
// when the command stops. It never reads the real vault.
//
//     bun run site:fixture [--port 4322] [--sample]
//
// With `--sample`, the vault also holds the budget sample: invented notes as
// large as the large published notes (a long note with a long outline, a media
// note, a hub note with 489 backlinks and its page with all of them).
//
// The server error page (500) is printed as a file to open in a browser: a
// working server never gives it.

const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
        port: { type: 'string', default: '4322' },
        sample: { type: 'boolean', default: false }
    },
    strict: true
})

let site: FixtureSite | undefined
const stopping = new AbortController()

/** Stops the site. Before it serves, the abort stops the publication or the build, which cleans up. */
function stop(): void {
    if (site === undefined) {
        stopping.abort()
        return
    }
    void site.stop().then(() => process.exit(0))
}

process.on('SIGINT', stop)
process.on('SIGTERM', stop)

try {
    site = await startFixtureSite({
        port: Number(values.port),
        sample: values.sample,
        signal: stopping.signal
    })
    console.error(`The site of the fixture vault is on ${site.url} (Ctrl+C stops it).`)
    console.error(`  the gone page (410): ${site.url}${canonicalPath(GONE_NOTE)}`)
    console.error(`  a note taken down (410): ${site.url}${canonicalPath(TAKEN_DOWN_NOTE)}`)
    console.error(
        `  the old address of a note that moved (301): ${site.url}${canonicalPath(MOVED_NOTE.from)}`
    )
    console.error(`  the server error page (500), as a file: ${join(site.outDir, '500.html')}`)
    // The pages of the canvases (issue 165): the address of a canvas is the one of a note `<path>.md`.
    for (const path of [
        ...FIXTURE_CANVASES,
        GROUP_IMAGE_CANVAS,
        VIDEO_CANVAS,
        ...(values.sample ? [BUDGET_SAMPLE_CANVAS] : [])
    ]) {
        console.error(`  a canvas: ${site.url}${canonicalPath(`${path}.md`)}`)
    }
    if (values.sample) {
        for (const path of Object.values(BUDGET_SAMPLE)) {
            console.error(`  ${site.url}${canonicalPath(path)}`)
        }
    }
} catch (error) {
    // `startFixtureSite()` removed its folders before it threw.
    console.error(stopping.signal.aborted ? 'Stopped.' : error)
    process.exit(stopping.signal.aborted ? 0 : 1)
}
