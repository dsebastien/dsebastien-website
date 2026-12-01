// The server of the prototype of issue 153. It proxies the preview host of the
// site and adds the prototype to every HTML page: one style sheet and one
// classic script at the end of the head. It keeps the Content-Security-Policy
// of the site as it is: the additions are files of the same address
// (`'self'`), so they run under the real policy, and nothing inline is added.
// It answers 404 for the service worker of the site, and it serves the
// scripts of the two graphs built from the graph code of this worktree, with
// the view of the prototype (`graph/view.ts`) in place of the view of the site.
//
// Run: bun prototypes/animations/serve.ts   (then open http://localhost:4153)
// A phone on the same network opens http://<address of this machine>:4153.

import { fileURLToPath } from 'node:url'
import type { BunPlugin } from 'bun'

const UPSTREAM = process.env['PROTO_UPSTREAM'] ?? 'https://notes-preview.dsebastien.net'
const PORT = Number(process.env['PROTO_PORT'] ?? '4153')
const HERE = fileURLToPath(new URL('.', import.meta.url))
const SITE_GRAPH = fileURLToPath(new URL('../../apps/site/src/graph/', import.meta.url))
const PROTO_VIEW = fileURLToPath(new URL('./graph/view.ts', import.meta.url))

/** The scripts of the two graphs: the entry modules of the build, by their name without hash. */
const GRAPH_ENTRIES: readonly { pattern: RegExp; entry: string }[] = [
    {
        pattern: /^\/_astro\/graph\.astro_astro_type_script_index_0_lang\.[\w-]+\.js$/,
        entry: 'graph-entry.ts'
    },
    {
        pattern: /^\/_astro\/LocalGraph\.astro_astro_type_script_index_0_lang\.[\w-]+\.js$/,
        entry: 'local-entry.ts'
    }
]

/** The headers of the preview host that the local address must not keep. */
const DROPPED = [
    'content-encoding',
    'content-length',
    'transfer-encoding',
    'strict-transport-security',
    'alt-svc',
    'report-to',
    'nel',
    'server-timing'
]

const same = (path: string): string => path.replaceAll('\\', '/').toLowerCase()

/** The view of the site gives way to the view of the prototype. */
const viewPlugin: BunPlugin = {
    name: 'prototype-view',
    setup(build) {
        build.onResolve({ filter: /^\.\/view\.ts$/ }, (args) =>
            same(args.importer).startsWith(same(SITE_GRAPH)) ? { path: PROTO_VIEW } : undefined
        )
    }
}

/** The files of one build, by their name. */
type Outputs = Map<string, { text: string; type: string }>

async function build(entry: string, format: 'esm' | 'iife'): Promise<Outputs> {
    const result = await Bun.build({
        entrypoints: [HERE + entry],
        format,
        target: 'browser',
        splitting: format === 'esm',
        minify: true,
        naming: { entry: '[name].[ext]', chunk: 'proto-[name]-[hash].[ext]' },
        plugins: [viewPlugin]
    })
    if (!result.success) throw new AggregateError(result.logs, `the build of ${entry} failed`)
    const outputs: Outputs = new Map()
    for (const output of result.outputs) {
        const name = output.path.replaceAll('\\', '/').split('/').pop() ?? ''
        outputs.set(name, { text: await output.text(), type: 'text/javascript; charset=utf-8' })
    }
    return outputs
}

/** The chunks of the graph builds, which the entries import from `/_astro/`. */
const chunks: Outputs = new Map()

/** Builds a script at each request, so a change of its source shows at the next load. */
async function script(entry: string, format: 'esm' | 'iife'): Promise<Response> {
    try {
        const outputs = await build(entry, format)
        const main = (entry.split('/').pop() ?? entry).replace(/\.ts$/, '.js')
        for (const [name, file] of outputs) if (name !== main) chunks.set(name, file)
        const file = outputs.get(main)
        if (file === undefined) throw new Error(`no ${main} in the build`)
        return new Response(file.text, {
            headers: { 'content-type': file.type, 'cache-control': 'no-store' }
        })
    } catch (error) {
        console.error(error)
        return new Response('/* the build failed: see the console of the server */', {
            status: 500,
            headers: { 'content-type': 'text/javascript' }
        })
    }
}

const ADDITIONS =
    '<link rel="stylesheet" href="/__proto/animations.css">' +
    '<script src="/__proto/client.js"></script>'

async function proxy(request: Request, url: URL): Promise<Response> {
    const headers = new Headers(request.headers)
    for (const name of ['host', 'accept-encoding', 'origin', 'referer', 'connection']) {
        headers.delete(name)
    }
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
    const upstream = await fetch(UPSTREAM + url.pathname + url.search, {
        method: request.method,
        headers,
        redirect: 'manual',
        ...(hasBody ? { body: await request.arrayBuffer() } : {})
    })
    const answer = new Headers(upstream.headers)
    for (const name of DROPPED) answer.delete(name)
    const location = answer.get('location')
    if (location !== null) answer.set('location', location.replace(UPSTREAM, url.origin))
    if (!(answer.get('content-type') ?? '').includes('text/html')) {
        return new Response(upstream.body, { status: upstream.status, headers: answer })
    }
    // The HTML is never cached here, so a choice of the panel shows at once on every page.
    answer.set('cache-control', 'no-store')
    answer.delete('etag')
    const html = (await upstream.text())
        .replaceAll(UPSTREAM, url.origin)
        .replace('</head>', `${ADDITIONS}</head>`)
    return new Response(html, { status: upstream.status, headers: answer })
}

const server = Bun.serve({
    port: PORT,
    hostname: '0.0.0.0',
    idleTimeout: 60,
    async fetch(request) {
        const url = new URL(request.url)
        const path = url.pathname
        if (path === '/-/sw.js') return new Response('Not in the prototype', { status: 404 })
        if (path === '/__proto/animations.css') {
            return new Response(Bun.file(HERE + 'animations.css'), {
                headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' }
            })
        }
        if (path === '/__proto/client.js') return script('client.ts', 'iife')
        for (const { pattern, entry } of GRAPH_ENTRIES) {
            if (pattern.test(path)) return script(`graph/${entry}`, 'esm')
        }
        const chunk = chunks.get(path.slice('/_astro/'.length))
        if (path.startsWith('/_astro/proto-') && chunk !== undefined) {
            return new Response(chunk.text, {
                headers: { 'content-type': chunk.type, 'cache-control': 'no-store' }
            })
        }
        try {
            return await proxy(request, url)
        } catch (error) {
            console.error(error)
            return new Response('The preview host did not answer.', { status: 502 })
        }
    }
})

console.warn(`The prototype of issue 153 runs on http://localhost:${String(server.port)}`)
