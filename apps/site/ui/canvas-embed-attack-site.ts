import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { testSealKey } from '@dsebastien-website/testing'
import { startServer } from '../server/serve.ts'
import { SITE, buildEmbedAttackSite } from '../src/canvas/embed-attack-fixture.ts'

// The site of the UI attack test of issue 166 (`canvas-embed-attack.ui.ts`):
// the fixture vault of the review of issue 166 (invented notes that embed and
// link canvases), built one time per run of the UI tests (the first worker
// builds it, the others wait for it) and served by one server per worker. It
// prints the address of its server as one line of JSON, and stops when its
// input closes. Its argument is the address of the fixture site of the run,
// which names the build of the run. Invented names only.
//
//     bun apps/site/ui/canvas-embed-attack-site.ts <name of the run>

process.env['VAULT_PUBLISH_SEAL_KEY'] = testSealKey()
const run = createHash('sha256')
    .update(process.argv[2] ?? '')
    .digest('hex')
    .slice(0, 12)
const root = join(SITE, '.cache', `ui-embed-attack-${run}`)
const ready = join(root, 'ready.json')

interface Ready {
    dist: string
    attachments: string
}

async function built(): Promise<Ready> {
    await mkdir(join(SITE, '.cache'), { recursive: true })
    let first = true
    try {
        await mkdir(root)
    } catch {
        first = false
    }
    if (first) {
        const dist = join(root, 'dist')
        const { site, exitCode } = await buildEmbedAttackSite(dist)
        if (exitCode !== 0)
            throw new Error(`the build of the site stopped with ${String(exitCode)}`)
        const done: Ready = { dist, attachments: site.stores.attachmentStorage }
        await writeFile(ready, JSON.stringify(done))
        return done
    }
    const until = Date.now() + 600_000
    while (Date.now() < until) {
        try {
            return JSON.parse(await readFile(ready, 'utf8')) as Ready
        } catch {
            await Bun.sleep(500)
        }
    }
    throw new Error('the site of the review was not built in time')
}

const site = await built()
const server = await startServer({ dist: site.dist, port: 0, attachments: site.attachments })
process.stdout.write(`${JSON.stringify({ url: server.url })}\n`)
const stop = (): void => {
    void server.stop().then(() => process.exit(0))
}
process.stdin.on('end', stop)
process.stdin.on('close', stop)
process.stdin.resume()
