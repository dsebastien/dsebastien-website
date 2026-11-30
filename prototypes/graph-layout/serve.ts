// A small server for the prototype of issue 152: the page, its script
// (bundled at the first request), and the files of `.content/graph-152/`
// under `/data/`. Bound to every address, so a phone on the same network
// opens it too.
//
//     bun prototypes/graph-layout/serve.ts [data folder]
//
// Then open http://localhost:4152 (or http://<this machine>:4152 on a phone).

import { stat } from 'node:fs/promises'
import { join, normalize } from 'node:path'

const here = import.meta.dirname
const dataFolder = process.argv[2] ?? join(here, '../../.content/graph-152')
let script: { text: string; changed: number } | undefined

async function bundle(): Promise<string> {
    const result = await Bun.build({
        entrypoints: [join(here, 'app.ts')],
        target: 'browser',
        minify: true
    })
    const output = result.outputs[0]
    if (!result.success || output === undefined) {
        throw new Error(result.logs.map((log) => log.message).join('\n'))
    }
    return output.text()
}

const server = Bun.serve({
    port: 4152,
    hostname: '0.0.0.0',
    async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === '/' || url.pathname === '/index.html') {
            return new Response(Bun.file(join(here, 'index.html')), {
                headers: { 'content-type': 'text/html; charset=utf-8' }
            })
        }
        if (url.pathname === '/app.js') {
            // A new bundle after a change of the script.
            const changed = (await stat(join(here, 'app.ts'))).mtimeMs
            if (script?.changed !== changed) script = { text: await bundle(), changed }
            return new Response(script.text, {
                headers: { 'content-type': 'text/javascript; charset=utf-8' }
            })
        }
        if (url.pathname.startsWith('/data/')) {
            const name = normalize(decodeURIComponent(url.pathname.slice('/data/'.length)))
            if (name.includes('..') || name.includes(':'))
                return new Response('no', { status: 400 })
            const file = Bun.file(join(dataFolder, name))
            if (await file.exists()) return new Response(file)
        }
        return new Response('not found', { status: 404 })
    }
})

process.stdout.write(
    `The prototype: http://localhost:${String(server.port)} (data: ${dataFolder})\n`
)
