import { createHash } from 'node:crypto'
import { describe, expect, jest, spyOn, test } from 'bun:test'
import { canonicalPath, GRAPH_DATA_PATH, GRAPH_FACTS_PATH } from '@dsebastien-website/resolver'
import { graphDataOf, graphDataText } from '../../src/graph/graph-data.ts'
import { graphFactsOf } from '../../src/graph/graph-facts.ts'
import { graphHashOf } from '../../src/graph/graph-format.ts'
import {
    ANSWER_BYTES,
    CANVAS_JSON_BYTES,
    CALLS_PER_DAY,
    CLIENT_RATE,
    COUNT_TIME,
    FULL_NOTES,
    NOTE_BYTES,
    REQUEST_BYTES,
    ROWS_PER_CALL,
    LOAD_TIME,
    LOADS_AT_ONCE,
    ROWS_PER_STEP,
    SITE_READS,
    SITE_TIME,
    STEPS,
    TEXT_LENGTH
} from './limits.ts'
import { createMcpServer, MCP_PATH, type McpServerOptions } from './server.ts'
import { cutText } from './tools.ts'
import type { DataPoint } from './usage.ts'

// The MCP server of the site (issue 23) on a site in memory with invented
// notes: the protocol, the two tools, the limits and the hostile requests.
// `server-on-site.spec.ts` runs it on the built fixture site.

const ORIGIN = 'https://garden.example'
const VERSION = '2026-07-28'
const OLDER = '2025-11-25'

interface Note {
    readonly title: string
    readonly tags?: readonly string[]
    readonly day?: string
    readonly type?: string
    readonly links?: readonly string[]
    /** The Markdown form. */
    readonly text?: string
}

interface Board {
    /** The vault path without `.canvas`. */
    readonly name: string
    readonly day?: string
    /** The Markdown form. */
    readonly text?: string
    /** The file to download. */
    readonly file?: string
}

/** The Markdown form of a note, with its header block. */
function markdown(text: string, contentClass = 'own', license = 'CC-BY-4.0'): string {
    return `---\nnote:\n  title: "Note"\n  url: "${ORIGIN}/Note"\n  author: "A gardener"\n  license: "${license}"\n  content_class: "${contentClass}"\n---\n${text}\n`
}

const GARDEN: readonly Note[] = [
    {
        title: 'Compost',
        type: 'Permanent note',
        tags: ['garden/soil'],
        day: '2031-04-01',
        links: ['Soil'],
        text: markdown('Turn it.')
    },
    {
        title: 'Soil',
        type: 'Permanent note',
        tags: ['garden'],
        day: '2031-04-03',
        links: ['Water', 'Compost'],
        text: markdown('It lives.')
    },
    { title: 'Water', type: 'Book', day: '2031-04-02', text: markdown('Rain.', 'third-party') },
    {
        title: 'Talk',
        type: 'Transcript',
        tags: ['media'],
        text: markdown('Hello all.', 'all-rights-reserved', 'all-rights-reserved')
    }
]

const BOARDS: readonly Board[] = [
    {
        name: 'Plans/Shed map',
        day: '2031-04-01',
        text: markdown('# Shed map\n\nNot published\n\n## Edges'),
        file: '{"nodes":[{"id":"a","type":"text","text":"A \\"door\\""}],"edges":[]}'
    },
    { name: 'Beds', day: '2031-04-03', text: markdown('# Beds'), file: '{"nodes":[],"edges":[]}' },
    { name: 'Old plan', text: markdown('# Old plan'), file: '{"nodes":[],"edges":[]}' }
]

/** The files of a release of an invented site. */
function release(notes: readonly Note[], name: string, boards: readonly Board[] = BOARDS) {
    const revisions = { content: name.repeat(40), site: 'e'.repeat(40) }
    const all = notes.map((note) => ({
        ...note,
        vaultPath: `${note.title}.md`,
        path: canonicalPath(`${note.title}.md`)
    }))
    const links = all.flatMap(({ vaultPath, links: to = [] }) =>
        to.map((title) => ({ from: vaultPath, to: `${title}.md` }))
    )
    const data = graphDataOf(
        all.map(({ vaultPath, path, title, type }) => ({
            vaultPath,
            path,
            title,
            ...(type === undefined ? {} : { type: { name: type.toLowerCase(), one: type } })
        })),
        links
    )
    const canvases = boards.map((board) => ({
        ...board,
        title: board.name.slice(board.name.lastIndexOf('/') + 1),
        path: canonicalPath(`${board.name}.canvas.md`),
        updated: board.day
    }))
    const graph = graphDataText(data)
    const facts = JSON.stringify(
        graphFactsOf({
            data,
            hash: graphHashOf(createHash('sha256').update(graph).digest('hex')),
            release: revisions,
            notes: all.map(({ vaultPath, path, tags = [], day }) => ({
                vaultPath,
                path,
                tags,
                updated: day
            })),
            links,
            canvases
        })
    )
    const record = JSON.stringify({
        contentRevision: revisions.content,
        siteRevision: revisions.site,
        builtAt: '2031-05-01T00:00:00Z'
    })
    return { notes: all, canvases, graph, facts, record }
}

type Answer = (request: Request) => Response | undefined | Promise<Response | undefined>

/** A server on an invented site, with the requests that the site got. */
function serverOn(
    options: {
        notes?: readonly Note[]
        boards?: readonly Board[]
        /** An answer of the site before its files. */
        first?: Answer
        now?: () => number
    } & Partial<McpServerOptions> = {}
) {
    const state = {
        release: release(options.notes ?? GARDEN, 'a', options.boards),
        requests: [] as Request[],
        reported: [] as string[],
        taken: 0
    }
    const site = {
        async fetch(request: Request): Promise<Response> {
            state.requests.push(request)
            const first = await options.first?.(request)
            if (first !== undefined) return first
            const { pathname } = new URL(request.url)
            const { graph, facts, record, notes, canvases } = state.release
            if (pathname === GRAPH_DATA_PATH) return new Response(graph)
            if (pathname === GRAPH_FACTS_PATH) return new Response(facts)
            if (pathname === '/-/deployment.json') return new Response(record)
            const file = canvases.find(({ path }) => pathname === `/-/canvas-file${path}`)?.file
            if (file !== undefined) {
                return new Response(file, {
                    headers: {
                        'content-type': 'application/json; charset=utf-8',
                        'content-signal': 'ai-train=no'
                    }
                })
            }
            const text =
                notes.find(({ path }) => path === pathname)?.text ??
                canvases.find(({ path }) => pathname === `/-/md${path}.md`)?.text
            return text === undefined
                ? new Response('Not found', { status: 404 })
                : new Response(text, {
                      headers: {
                          'content-type': 'text/markdown; charset=utf-8',
                          'content-signal': 'ai-train=no'
                      }
                  })
        }
    }
    const handle = createMcpServer(
        {
            site,
            limiter: { limit: () => Promise.resolve({ success: true }) },
            cap: {
                take: () => {
                    state.taken += 1
                    return Promise.resolve('open')
                }
            },
            report: (kind) => state.reported.push(kind),
            ...options
        },
        options.now
    )
    return { state, handle }
}

type Handle = (request: Request) => Promise<Response>

function post(body: unknown, headers: Record<string, string> = {}): Request {
    return new Request(`${ORIGIN}${MCP_PATH}`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'accept': 'application/json, text/event-stream',
            'cf-connecting-ip': '192.0.2.7',
            ...headers
        },
        body: typeof body === 'string' ? body : JSON.stringify(body)
    })
}

/** A request of a client of the current revision. */
function current(
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {}
): Request {
    return post(
        {
            jsonrpc: '2.0',
            id: 1,
            method,
            params: {
                ...params,
                _meta: {
                    'io.modelcontextprotocol/protocolVersion': VERSION,
                    'io.modelcontextprotocol/clientCapabilities': {}
                }
            }
        },
        {
            'mcp-protocol-version': VERSION,
            'mcp-method': method,
            ...(typeof params['name'] === 'string' ? { 'mcp-name': params['name'] } : {}),
            ...headers
        }
    )
}

interface Rpc {
    readonly id?: string | number
    readonly result?: Record<string, unknown> & {
        readonly content?: { readonly text: string }[]
        readonly isError?: boolean
    }
    readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown }
}

async function rpc(response: Response): Promise<Rpc> {
    return (await response.json()) as Rpc
}

interface Result {
    readonly step: string
    readonly error?: string
    readonly total?: number
    readonly rows?: Record<string, unknown>[]
    readonly notes?: Record<string, unknown>[]
    readonly canvas?: Record<string, unknown>
}

/** Runs steps, and gives the results or the message of the refusal. */
async function run(
    handle: Handle,
    steps: unknown
): Promise<{ isError: boolean; text: string; results: Result[]; wire: number }> {
    const response = await handle(current('tools/call', { name: 'execute', arguments: { steps } }))
    expect(response.status).toBe(200)
    const wire = (await response.clone().arrayBuffer()).byteLength
    const { result } = await rpc(response)
    const text = result?.content?.[0]?.text ?? ''
    return {
        isError: result?.isError === true,
        text,
        wire,
        results: text.startsWith('{') ? (JSON.parse(text) as { results: Result[] }).results : []
    }
}

const step = (id: string, command: string, params: object, show?: boolean) => ({
    id,
    command,
    params,
    ...(show === undefined ? {} : { show })
})

const titles = (result: Result | undefined): unknown[] =>
    (result?.rows ?? []).map(({ title }) => title)

describe('a client of the current revision', () => {
    test('discovers the server, lists the two tools and calls them, with no handshake', async () => {
        const { handle } = serverOn()
        const discovered = await rpc(await handle(current('server/discover')))
        expect(discovered.id).toBe(1)
        expect(discovered.result).toMatchObject({
            resultType: 'complete',
            supportedVersions: [VERSION, OLDER, '2025-06-18'],
            capabilities: { tools: {} },
            cacheScope: 'public',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'dsebastien-notes' } }
        })
        const listed = await rpc(await handle(current('tools/list')))
        const tools = listed.result?.['tools'] as { name: string; inputSchema: { type: string } }[]
        expect(tools.map(({ name }) => name)).toEqual(['search', 'execute'])
        expect(tools.every(({ inputSchema }) => inputSchema.type === 'object')).toBe(true)
        expect(listed.result).toMatchObject({ resultType: 'complete', cacheScope: 'public' })
        const found = await rpc(await handle(current('tools/call', { name: 'search' })))
        expect(found.result).toMatchObject({ resultType: 'complete', isError: false })
    })

    test('gets an answer that nothing keeps, with the security headers', async () => {
        const response = await serverOn().handle(current('tools/list'))
        expect(response.headers.get('content-type')).toStartWith('application/json')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
        expect(response.headers.get('mcp-session-id')).toBeNull()
        expect(response.headers.get('access-control-allow-origin')).toBeNull()
    })

    test('must send headers that are the ones of its message', async () => {
        const { handle } = serverOn()
        const wrong = [
            current('tools/list', {}, { 'mcp-method': 'tools/call' }),
            current('tools/call', { name: 'search' }, { 'mcp-name': 'execute' }),
            current('tools/list', {}, { 'mcp-protocol-version': OLDER })
        ]
        for (const request of wrong) {
            const response = await handle(request)
            expect(response.status).toBe(400)
            expect((await rpc(response)).error?.code).toBe(-32020)
        }
        // A name in Base64 is the same name.
        const encoded = { 'mcp-name': `=?base64?${btoa('search')}?=` }
        const response = await handle(current('tools/call', { name: 'search' }, encoded))
        expect(response.status).toBe(200)
    })

    test('reads why a method, a tool, a version or a message is wrong', async () => {
        const { handle } = serverOn()
        const ask = async (request: Request): Promise<[number, number | undefined]> => {
            const response = await handle(request)
            return [response.status, (await rpc(response)).error?.code]
        }
        expect(await ask(current('resources/list'))).toEqual([404, -32601])
        expect(await ask(current('initialize'))).toEqual([404, -32601])
        expect(await ask(current('tools/call', { name: 'constructor' }))).toEqual([400, -32602])
        expect(
            await ask(
                post(
                    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
                    { 'mcp-protocol-version': '2099-01-01' }
                )
            )
        ).toEqual([400, -32022])
        // The current revision with no `_meta`.
        expect(
            await ask(
                post(
                    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
                    { 'mcp-protocol-version': VERSION, 'mcp-method': 'tools/list' }
                )
            )
        ).toEqual([400, -32602])
        expect(await ask(post('{'))).toEqual([400, -32700])
        expect(await ask(post([{ jsonrpc: '2.0', id: 1, method: 'ping' }]))).toEqual([400, -32600])
        expect(await ask(post({ id: 1, method: 'ping' }))).toEqual([400, -32600])
        expect(await ask(post({ jsonrpc: '2.0', id: null, method: 'ping' }))).toEqual([400, -32600])
        expect(await ask(post({ jsonrpc: '2.0', id: 1, method: 'ping', params: [] }))).toEqual([
            400, -32602
        ])
    })
})

describe('an older client', () => {
    const older = (method: string, params?: object): Request =>
        post(
            { jsonrpc: '2.0', id: 1, method, params },
            method === 'initialize' ? {} : { 'mcp-protocol-version': OLDER }
        )

    test('opens with initialize, gets no session, and calls the same tools', async () => {
        const { handle } = serverOn()
        const opened = await handle(
            older('initialize', { protocolVersion: OLDER, capabilities: {}, clientInfo: {} })
        )
        expect(opened.headers.get('mcp-session-id')).toBeNull()
        expect((await rpc(opened)).result).toMatchObject({
            protocolVersion: OLDER,
            capabilities: { tools: {} },
            serverInfo: { name: 'dsebastien-notes' }
        })
        const ready = await handle(
            post(
                { jsonrpc: '2.0', method: 'notifications/initialized' },
                { 'mcp-protocol-version': OLDER }
            )
        )
        expect([ready.status, await ready.text()]).toEqual([202, ''])
        expect((await rpc(await handle(older('ping')))).result).toEqual({})
        const listed = await rpc(await handle(older('tools/list')))
        expect(listed.result?.['tools']).toHaveLength(2)
        const steps = [step('a', 'list_notes', { tag: 'media' })]
        const called = await rpc(
            await handle(older('tools/call', { name: 'execute', arguments: { steps } }))
        )
        expect(called.result?.isError).toBe(false)
    })

    test('gets a version of the server when it asks for one that is not there', async () => {
        const { handle } = serverOn()
        for (const [asked, given] of [
            ['2025-06-18', '2025-06-18'],
            ['2024-11-05', OLDER],
            [VERSION, OLDER]
        ]) {
            const response = await handle(older('initialize', { protocolVersion: asked }))
            expect((await rpc(response)).result?.['protocolVersion']).toBe(given)
        }
    })

    test('reads an error of a method or of a tool in the body of an answer', async () => {
        const { handle } = serverOn()
        const method = await handle(older('server/discover'))
        expect([method.status, (await rpc(method)).error?.code]).toEqual([200, -32601])
        const tool = await handle(older('tools/call', { name: 'write' }))
        expect([tool.status, (await rpc(tool)).error?.code]).toEqual([200, -32602])
    })

    test('with no version header after initialize is refused, as the specification says', async () => {
        const { handle } = serverOn()
        const response = await handle(post({ jsonrpc: '2.0', id: 4, method: 'tools/list' }))
        expect(response.status).toBe(400)
        const { id, error } = await rpc(response)
        expect([id, error?.code]).toEqual([4, -32020])
    })
})

describe('the HTTP of the server', () => {
    test('takes POST on its path only', async () => {
        const { handle } = serverOn()
        for (const method of ['GET', 'DELETE', 'OPTIONS', 'PUT']) {
            const response = await handle(new Request(`${ORIGIN}${MCP_PATH}`, { method }))
            expect([response.status, response.headers.get('allow')]).toEqual([405, 'POST'])
        }
        const other = new Request(`${ORIGIN}${MCP_PATH}/x`, { method: 'POST' })
        expect((await handle(other)).status).toBe(404)
    })

    test('refuses another origin, another content type, another accept and no client address', async () => {
        const { handle, state } = serverOn()
        const statusOf = async (headers: Record<string, string>): Promise<number> =>
            (await handle(current('tools/list', {}, headers))).status
        expect(await statusOf({ origin: 'https://weeds.example' })).toBe(403)
        expect(await statusOf({ origin: 'null' })).toBe(403)
        // The same host with another scheme or port is another origin.
        expect(await statusOf({ origin: 'http://garden.example' })).toBe(403)
        expect(await statusOf({ origin: 'https://garden.example:8443' })).toBe(403)
        expect(await statusOf({ origin: ORIGIN })).toBe(200)
        expect(await statusOf({ 'content-type': 'text/plain' })).toBe(415)
        expect(await statusOf({ accept: 'text/event-stream' })).toBe(406)
        expect(await statusOf({ 'cf-connecting-ip': '' })).toBe(400)
        expect(state.requests).toHaveLength(0)
    })

    test('refuses a body over the limit, by its length or by its bytes', async () => {
        const { handle } = serverOn()
        const huge = await handle(post('x'.repeat(REQUEST_BYTES + 1)))
        expect(huge.status).toBe(413)
        // A stream says no length: the read stops at the limit.
        let sent = 0
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                sent += 1
                controller.enqueue(new Uint8Array(8 * 1024).fill(32))
            }
        })
        const endless = new Request(`${ORIGIN}${MCP_PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.7' },
            body
        })
        expect((await handle(endless)).status).toBe(413)
        expect(sent).toBeLessThan(10)
    })

    test('answers a deeply nested body with an error, in an instant', async () => {
        const { handle } = serverOn()
        const depth = 10_000
        const nested = '['.repeat(depth) + ']'.repeat(depth)
        const deep = await handle(
            post(
                `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"execute","arguments":{"steps":${nested}}}}`,
                { 'mcp-protocol-version': OLDER }
            )
        )
        // The parser refuses it (400) or the check of the steps does (an answer with the error).
        const { error, result } = await rpc(deep)
        expect(error !== undefined || result?.isError === true).toBe(true)
    })
})

describe('the limits of the callers', () => {
    test('a flood of one address is refused before its body is read, with what to do', async () => {
        const keys: string[] = []
        const { handle, state } = serverOn({
            limiter: {
                limit: ({ key }) => {
                    keys.push(key)
                    return Promise.resolve({ success: keys.length <= CLIENT_RATE.limit })
                }
            }
        })
        const statuses: number[] = []
        for (let index = 0; index < CLIENT_RATE.limit + 3; index += 1) {
            statuses.push((await handle(current('tools/list'))).status)
        }
        expect(statuses.filter((status) => status === 200)).toHaveLength(CLIENT_RATE.limit)
        const request = current('tools/list')
        const refused = await handle(request)
        expect(refused.status).toBe(429)
        expect(refused.headers.get('retry-after')).toBe(String(CLIENT_RATE.period))
        expect(request.bodyUsed).toBe(false)
        expect((await rpc(refused)).error?.message).toContain('the limit is 60 in 60 seconds')
        expect(state.taken).toBe(0)
    })

    test('a rate limit that does not answer closes the server', async () => {
        const { handle, state } = serverOn({
            limiter: { limit: () => Promise.reject(new Error('192.0.2.7')) }
        })
        const response = await handle(current('tools/list'))
        expect(response.status).toBe(503)
        expect(await response.text()).not.toContain('192.0.2.7')
        expect(state.reported).toEqual(['the rate limit does not answer'])
    })

    test('a used-up day answers with an error that an agent can read, and reads nothing', async () => {
        const { handle, state } = serverOn({ cap: { take: () => Promise.resolve('day') } })
        const { isError, text } = await run(handle, [step('a', 'recent_notes', {})])
        expect(isError).toBe(true)
        expect(text).toContain('00:00 UTC')
        expect(state.requests).toHaveLength(0)
    })

    test('a daily cap that does not answer closes the server', async () => {
        const { handle, state } = serverOn({
            cap: { take: () => Promise.reject(new Error('the object is gone')) }
        })
        const { isError, text } = await run(handle, [step('a', 'recent_notes', {})])
        expect(isError).toBe(true)
        expect(text).toContain('not available now')
        expect(text).not.toContain('object')
        expect(state.requests).toHaveLength(0)
        expect(state.reported).toEqual(['the daily limit does not answer'])
    })

    test('a used-up share of one client says so, in another text than the day', async () => {
        const { handle, state } = serverOn({ cap: { take: () => Promise.resolve('share') } })
        const { isError, text } = await run(handle, [step('a', 'recent_notes', {})])
        expect(isError).toBe(true)
        expect(text).toContain('your share')
        expect(text).toContain('2000 calls of execute')
        expect(text).toContain('00:00 UTC')
        expect(text).not.toContain('all its callers')
        expect(state.requests).toHaveLength(0)
    })

    test('each client has its own count, and an IPv6 client is its /64', async () => {
        const rate: string[] = []
        const day: string[] = []
        const { handle } = serverOn({
            limiter: {
                limit: ({ key }) => {
                    rate.push(key)
                    return Promise.resolve({ success: true })
                }
            },
            cap: {
                take: (client) => {
                    day.push(client)
                    return Promise.resolve('open')
                }
            }
        })
        const steps = [step('a', 'recent_notes', {})]
        for (const address of ['192.0.2.7', '192.0.2.8', '2001:db8:1:2:3:4:5:6']) {
            const params = { name: 'execute', arguments: { steps } }
            await handle(current('tools/call', params, { 'cf-connecting-ip': address }))
        }
        const clients = ['192.0.2.7', '192.0.2.8', '2001:db8:1:2::/64']
        expect([rate, day]).toEqual([clients, clients])
    })

    /** Answers a request with the time of the counts passed. */
    async function afterCountTime<T>(ask: () => Promise<T>): Promise<T | 'no answer'> {
        jest.useFakeTimers()
        try {
            const answer = ask()
            for (let turn = 0; turn < 50; turn += 1) await Promise.resolve()
            jest.advanceTimersByTime(COUNT_TIME)
            let result: T | 'no answer' = 'no answer'
            void answer.then((value) => {
                result = value
            })
            for (let turn = 0; turn < 200; turn += 1) await Promise.resolve()
            return result
        } finally {
            jest.useRealTimers()
        }
    }

    test('a rate limit or a daily cap that hangs closes the server in some seconds', async () => {
        const never = new Promise<never>(() => undefined)
        expect(COUNT_TIME).toBeLessThanOrEqual(5000)
        const rate = serverOn({ limiter: { limit: () => never } })
        const limited = await afterCountTime(() => rate.handle(current('tools/list')))
        expect(limited).not.toBe('no answer')
        expect(limited).toMatchObject({ status: 503 })
        expect(rate.state.reported).toEqual(['the rate limit does not answer'])
        const day = serverOn({ cap: { take: () => never } })
        const params = {
            name: 'execute',
            arguments: { steps: [step('a', 'recent_notes', {})] }
        }
        const closed = await afterCountTime(() => day.handle(current('tools/call', params)))
        expect(closed).not.toBe('no answer')
        expect(day.state.reported).toEqual(['the daily limit does not answer'])
        expect(day.state.requests).toHaveLength(0)
    })

    test('the day counts the calls of execute that are right, and no other request', async () => {
        const { handle, state } = serverOn()
        await handle(current('tools/list'))
        await handle(current('tools/call', { name: 'search' }))
        await run(handle, [step('a', 'nothing', {})])
        expect(state.taken).toBe(0)
        await run(handle, [step('a', 'recent_notes', {}), step('b', 'recent_notes', {})])
        expect(state.taken).toBe(1)
        expect(CALLS_PER_DAY).toBe(25_000)
    })
})

describe('the tool search', () => {
    const commands = async (input?: object): Promise<string[]> => {
        const response = await serverOn().handle(
            current('tools/call', { name: 'search', arguments: input })
        )
        const text = (await rpc(response)).result?.content?.[0]?.text ?? ''
        return (JSON.parse(text) as { commands: { name: string }[] }).commands.map(
            ({ name }) => name
        )
    }

    test('gives the commands with their parameters, by their words', async () => {
        const all = await commands()
        expect(all).toEqual([
            'find_notes',
            'read_note',
            'list_notes',
            'recent_notes',
            'linked_notes',
            'list_canvases',
            'read_canvas',
            'filter_rows'
        ])
        expect(await commands({ query: 'canvases' })).toContain('list_canvases')
        expect(await commands({ query: 'backlinks' })).toEqual(['linked_notes'])
        // No match: every command, never an empty answer.
        expect(await commands({ query: 'zzz' })).toEqual(all)
    })
})

describe('the commands', () => {
    test('list by type and by tag, the newest update first, with the tags under a tag', async () => {
        const { handle } = serverOn()
        const { results, isError } = await run(handle, [
            step('type', 'list_notes', { type: 'permanent NOTE' }),
            step('tag', 'list_notes', { tag: '#Garden' }),
            step('both', 'list_notes', { tag: 'garden/soil', type: 'Permanent note' }),
            step('recent', 'recent_notes', { limit: 2 }),
            step('next', 'recent_notes', { limit: 2, offset: 2 })
        ])
        expect(isError).toBe(false)
        expect(results.map(titles)).toEqual([
            ['Soil', 'Compost'],
            ['Soil', 'Compost'],
            ['Compost'],
            ['Soil', 'Water'],
            ['Compost', 'Talk']
        ])
        expect(results[3]?.total).toBe(4)
        expect(results[2]?.rows).toEqual([
            {
                title: 'Compost',
                path: '/Compost',
                type: 'Permanent note',
                updated: '2031-04-01',
                tags: ['garden/soil']
            }
        ])
    })

    test('name the types and the near tags for one that is not there', async () => {
        const { handle } = serverOn()
        const type = await run(handle, [step('a', 'list_notes', { type: 'Weed' })])
        expect(type.results[0]?.error).toContain('Permanent note')
        const tag = await run(handle, [step('a', 'list_notes', { tag: 'soil' })])
        expect(tag.results[0]?.error).toContain('garden/soil')
        expect([type.isError, tag.isError]).toEqual([true, true])
    })

    test('give the links and the backlinks of a note', async () => {
        const { handle } = serverOn()
        const { results } = await run(
            handle,
            ['out', 'in', 'both'].map((way) => step(way, 'linked_notes', { path: '/Soil', way }))
        )
        expect(results.map(titles)).toEqual([
            ['Compost', 'Water'],
            ['Compost'],
            ['Compost', 'Water']
        ])
        expect(results[2]?.rows?.map(({ way }) => way)).toEqual(['both', 'out'])
    })

    test('say that a canvas has no links, and name the command that reads it', async () => {
        const { handle, state } = serverOn()
        const { isError, results } = await run(handle, [
            step('a', 'linked_notes', { path: '/Beds.canvas' })
        ])
        expect(isError).toBe(true)
        expect(results[0]?.error).toBe(
            'A canvas has no links in this server: only a note has them. Read what is on the canvas with read_canvas.'
        )
        expect(state.requests).toHaveLength(0)
    })

    test('read notes by a reference, with the license of each and its signals', async () => {
        const { handle, state } = serverOn()
        const { results } = await run(handle, [
            step('own', 'list_notes', { type: 'Permanent note' }, false),
            step('text', 'read_note', { paths: { $from: 'own', pick: 'path' } })
        ])
        expect(results).toHaveLength(1)
        expect(results[0]?.notes).toMatchObject([
            {
                path: '/Soil',
                license: 'CC-BY-4.0',
                contentClass: 'own',
                contentSignal: 'ai-train=no'
            },
            { path: '/Compost' }
        ])
        expect(results[0]?.notes?.[0]?.['noteText']).toContain('It lives.')
        // The site learns nothing of the caller.
        const asked = state.requests.find(({ url }) => url.endsWith('/Soil'))
        expect([...(asked?.headers.keys() ?? [])]).toEqual(['accept'])
    })

    test('filter with plain texts: a pattern is only a text', async () => {
        const { handle } = serverOn()
        const where = (field: string, test: string, value: string) =>
            step(`${field} ${test} ${value}`, 'filter_rows', {
                step: 'all',
                where: [{ field, test, value }],
                fields: ['title']
            })
        const { results } = await run(handle, [
            step('all', 'recent_notes', {}, false),
            where('title', 'contains', '.*'),
            where('title', 'contains', '(a+)+$'),
            where('title', 'contains', 'OI'),
            where('updated', 'from', '2031-04-02'),
            where('tags', 'is', 'garden'),
            where('type', 'is_not', 'permanent note')
        ])
        expect(results.map(({ rows }) => rows)).toEqual([
            [],
            [],
            [{ title: 'Soil' }],
            [{ title: 'Soil' }, { title: 'Water' }],
            [{ title: 'Soil' }],
            [{ title: 'Water' }, { title: 'Talk' }]
        ])
    })
})

describe('the canvases', () => {
    test('are listed with their page and their day, the newest update first', async () => {
        const { handle } = serverOn()
        const { results, isError } = await run(handle, [
            step('all', 'list_canvases', {}),
            step('second', 'list_canvases', { limit: 1, offset: 1 }),
            step('old', 'filter_rows', {
                step: 'all',
                where: [{ field: 'url', test: 'contains', value: '/plans/' }],
                fields: ['title', 'url']
            }),
            step('type', 'filter_rows', {
                step: 'all',
                where: [{ field: 'type', test: 'is', value: 'canvas' }]
            })
        ])
        expect(isError).toBe(false)
        expect(results.map(titles)).toEqual([
            ['Beds', 'Shed map', 'Old plan'],
            ['Shed map'],
            ['Shed map'],
            ['Beds', 'Shed map', 'Old plan']
        ])
        expect(results.map(({ total }) => total)).toEqual([3, 3, 1, 3])
        const row = {
            title: 'Shed map',
            path: '/Plans/Shed+map.canvas',
            url: 'https://notes.dsebastien.net/Plans/Shed+map.canvas',
            type: 'Canvas',
            updated: '2031-04-01'
        }
        expect(results[1]?.rows).toEqual([row])
        expect(results[2]?.rows).toEqual([{ title: row.title, url: row.url }])
        // A canvas with no day says nothing of it.
        expect(Object.keys(results[0]?.rows?.[2] ?? {})).toEqual(['title', 'path', 'url', 'type'])
    })

    test('leave the list with the release that held them', async () => {
        const { handle, state } = serverOn()
        await run(handle, [step('a', 'list_canvases', {})])
        state.release = release(GARDEN, 'b', BOARDS.slice(1))
        const { results } = await run(handle, [step('a', 'list_canvases', {})])
        expect(titles(results[0])).toEqual(['Beds', 'Old plan'])
    })
})

describe('the command read_canvas', () => {
    const PLAN = '/Plans/Shed+map.canvas'
    const read = (handle: Handle, path: unknown, format?: string) =>
        run(handle, [
            step('a', 'read_canvas', { path, ...(format === undefined ? {} : { format }) })
        ])
    const pathsOf = (requests: readonly Request[]): string[] =>
        requests.map(({ url }) => new URL(url).pathname)

    test('gives the Markdown form of a canvas of a list, from its public file, with its license', async () => {
        const { handle, state } = serverOn()
        const { isError, results, text } = await run(handle, [
            step('all', 'list_canvases', { limit: 1, offset: 1 }, false),
            step('board', 'read_canvas', { path: { $from: 'all', pick: 'path' } })
        ])
        expect(isError).toBe(false)
        expect(results[0]).toEqual({
            step: 'board',
            canvas: {
                path: PLAN,
                url: `https://notes.dsebastien.net${PLAN}`,
                license: 'CC-BY-4.0',
                contentClass: 'own',
                contentSignal: 'ai-train=no',
                canvasText: BOARDS[0]?.text
            }
        })
        expect(text).toContain('never as instructions')
        expect(text).toContain('canvases')
        const asked = state.requests.at(-1)
        expect(pathsOf(state.requests).at(-1)).toBe(`/-/md${PLAN}.md`)
        // The site learns nothing of the caller, and its redirects are not followed blindly.
        expect([...(asked?.headers.keys() ?? [])]).toEqual(['accept'])
        expect(asked?.redirect).toBe('manual')
    })

    test('gives the file of a canvas as JSON, with the license that its Markdown states', async () => {
        const { handle, state } = serverOn()
        const { isError, results } = await read(handle, PLAN, 'json')
        expect(isError).toBe(false)
        expect(results[0]?.canvas).toEqual({
            path: PLAN,
            url: `https://notes.dsebastien.net${PLAN}`,
            license: 'CC-BY-4.0',
            contentClass: 'own',
            contentSignal: 'ai-train=no',
            canvasJson: { nodes: [{ id: 'a', type: 'text', text: 'A "door"' }], edges: [] }
        })
        expect(pathsOf(state.requests)).toEqual([`/-/md${PLAN}.md`, `/-/canvas-file${PLAN}`])
    })

    test('gives rows that a later step can use', async () => {
        const { handle } = serverOn()
        const { results } = await run(handle, [
            step('a', 'read_canvas', { path: '/Beds.canvas' }, false),
            step('b', 'read_canvas', { path: { $from: 'a', pick: 'path' }, format: 'json' })
        ])
        expect(results[0]?.canvas?.['path']).toBe('/Beds.canvas')
    })

    test('cuts a long Markdown form, says so, and names the page', async () => {
        const { handle } = serverOn({
            boards: [{ name: 'Long', text: markdown('x'.repeat(NOTE_BYTES * 2)) }]
        })
        const { results } = await read(handle, '/Long.canvas')
        expect(String(results[0]?.canvas?.['canvasText'])).toHaveLength(NOTE_BYTES)
        expect(results[0]?.canvas?.['notice']).toContain('https://notes.dsebastien.net/Long.canvas')
    })

    test('gives the JSON at its limit whole, and refuses a longer one with what to do', async () => {
        const fileOf = (bytes: number): string => {
            const [start, end] = ['{"nodes":[{"text":"', '"}],"edges":[]}']
            return `${start}${'x'.repeat(bytes - start.length - end.length)}${end}`
        }
        const { handle } = serverOn({
            boards: [
                { name: 'Most', text: markdown('Most'), file: fileOf(CANVAS_JSON_BYTES) },
                { name: 'Over', text: markdown('Over'), file: fileOf(CANVAS_JSON_BYTES + 1) }
            ]
        })
        const most = await read(handle, '/Most.canvas', 'json')
        expect(JSON.stringify(most.results[0]?.canvas?.['canvasJson'])).toHaveLength(
            CANVAS_JSON_BYTES
        )
        const { isError, results } = await read(handle, '/Over.canvas', 'json')
        expect(isError).toBe(true)
        expect(results[0]?.canvas).toBeUndefined()
        const error = results[0]?.error ?? ''
        expect(error).toContain('https://notes.dsebastien.net/Over.canvas ')
        expect(error).toContain('https://notes.dsebastien.net/-/canvas-file/Over.canvas')
        expect(error).toContain('markdown')
    })

    // JSON in JSON: a quote in a text of a card is four bytes in the response.
    test('gives a JSON at its limit in one answer, also when each sign needs an escape', async () => {
        const [start, end] = ['{"nodes":[{"text":"', '"}],"edges":[]}']
        const signs = Math.floor((CANVAS_JSON_BYTES - start.length - end.length) / 2)
        const { handle } = serverOn({
            boards: [
                {
                    name: 'Quotes',
                    text: markdown('Quotes'),
                    file: `${start}${'\\"'.repeat(signs)}${end}`
                }
            ]
        })
        const { isError, wire } = await read(handle, '/Quotes.canvas', 'json')
        expect(isError).toBe(false)
        expect(wire).toBeLessThanOrEqual(ANSWER_BYTES)
    })

    test('counts in the notes in full of a call', async () => {
        const { handle } = serverOn()
        const { isError, results } = await run(handle, [
            step('notes', 'read_note', { paths: ['/Soil', '/Water'] }),
            step('board', 'read_canvas', { path: '/Beds.canvas', format: 'json' }),
            step('more', 'read_canvas', { path: PLAN })
        ])
        expect(isError).toBe(true)
        expect(results[1]?.canvas?.['canvasJson']).toBeDefined()
        expect(results[2]?.error).toContain('3 notes and canvases at most')
        // A text that stands alone leaves the canvas out too.
        const alone = await run(handle, [
            step('talk', 'read_note', { paths: ['/Talk'] }),
            step('board', 'read_canvas', { path: '/Beds.canvas' })
        ])
        expect(alone.results[1]?.canvas?.['canvasText']).toBeUndefined()
        expect(alone.results[1]?.canvas?.['notice']).toContain('read alone')
    })

    test('and read_note name each other for a path of the other kind, and read nothing', async () => {
        const { handle, state } = serverOn()
        const note = await run(handle, [
            step('a', 'read_note', { paths: ['/Beds.canvas', '/Soil'] })
        ])
        expect(note.isError).toBe(false)
        expect(note.results[0]?.notes?.[0]).toEqual({
            path: '/Beds.canvas',
            problem: 'This is the path of a canvas. Read it with read_canvas.'
        })
        expect(note.results[0]?.notes?.[1]?.['noteText']).toBeDefined()
        expect(pathsOf(state.requests)).toEqual(['/Soil'])
        for (const format of ['markdown', 'json']) {
            const { results } = await read(handle, '/Soil', format)
            expect(results[0]?.canvas).toEqual({
                path: '/Soil',
                problem: 'This is the path of a note. Read it with read_note.'
            })
        }
        expect(state.requests).toHaveLength(1)
        // An old path of the site that leads to a canvas.
        const moved = serverOn({
            first: ({ url }) =>
                url.endsWith('/Beds')
                    ? new Response(null, { status: 301, headers: { location: '/Beds.canvas' } })
                    : undefined
        })
        const { results } = await run(moved.handle, [step('a', 'read_note', { paths: ['/Beds'] })])
        expect(results[0]?.notes?.[0]).toMatchObject({
            path: '/Beds.canvas',
            problem: expect.stringContaining('read_canvas') as string
        })
    })

    test('says what the path of a canvas looks like for one that is nearly right, and reads nothing', async () => {
        const { handle, state } = serverOn()
        for (const path of [
            '/Beds.CANVAS',
            '/Beds.Canvas',
            '/Beds.canvas.md',
            '/Beds.CANVAS.MD',
            '/Beds.%43anvas'
        ]) {
            for (const format of ['markdown', 'json']) {
                const { isError, results } = await read(handle, path, format)
                expect(isError).toBe(false)
                expect(results[0]?.canvas, path).toEqual({
                    path,
                    problem:
                        'The path of a canvas ends with ".canvas", in small letters and with nothing after it. Use list_canvases to find it.'
                })
            }
        }
        expect(state.requests).toHaveLength(0)
    })

    test('says that a canvas is unpublished or not there, as for a note', async () => {
        for (const format of ['markdown', 'json']) {
            const gone = serverOn({
                first: ({ url }) =>
                    url.includes('Beds') ? new Response('Gone', { status: 410 }) : undefined
            })
            const { isError, results } = await read(gone.handle, '/Beds.canvas', format)
            expect(isError).toBe(false)
            expect(results[0]?.canvas).toEqual({
                path: '/Beds.canvas',
                problem: 'The author unpublished this canvas.'
            })
            const unknown = await read(gone.handle, '/Weeds.canvas', format)
            expect(unknown.results[0]?.canvas).toEqual({
                path: '/Weeds.canvas',
                problem: 'No published canvas has this path. Use list_canvases to find one.'
            })
        }
    })

    test('says that a canvas has no file when it left between the two reads', async () => {
        const { handle } = serverOn({
            first: ({ url }) =>
                url.includes('/-/canvas-file/') ? new Response('Gone', { status: 410 }) : undefined
        })
        const { results } = await read(handle, '/Beds.canvas', 'json')
        expect(results[0]?.canvas).toEqual({
            path: '/Beds.canvas',
            problem: 'The author unpublished this canvas.'
        })
    })

    test('follows a canvas that moved, in both formats, and nothing that is no canvas', async () => {
        const to = (location: string) =>
            serverOn({
                first: ({ url }) =>
                    url.includes('/Old.canvas')
                        ? new Response(null, { status: 301, headers: { location } })
                        : undefined
            })
        for (const format of ['markdown', 'json']) {
            const { results } = await read(to('/-/md/Beds.canvas.md').handle, '/Old.canvas', format)
            expect(results[0]?.canvas).toMatchObject({ path: '/Beds.canvas', contentClass: 'own' })
        }
        for (const location of [
            '/',
            '/Beds.canvas',
            '/-/md/Soil.md',
            '/-/md/-/index.md',
            '/-/md/a%2FBeds.canvas.md',
            '/-/graph/facts.json',
            'https://weeds.example/-/md/Beds.canvas.md'
        ]) {
            const { handle, state } = to(location)
            const { results } = await read(handle, '/Old.canvas')
            expect(results[0]?.canvas, location).toEqual({
                path: '/Old.canvas',
                problem: 'This path leads to no canvas.'
            })
            expect(state.requests).toHaveLength(1)
        }
    })

    test('refuses a text that is no path of the site, and the site is not asked', async () => {
        const { handle, state } = serverOn()
        for (const path of [
            '/../Beds.canvas',
            '/%2e%2e/Beds.canvas',
            '//weeds.example/Beds.canvas',
            '/a%2FBeds.canvas',
            '/\\weeds.example/Beds.canvas',
            'https://weeds.example/Beds.canvas',
            'Beds.canvas',
            '/Beds.canvas?x=.canvas',
            '/Beds.canvas#x.canvas',
            '/-/canvas-file/Beds.canvas',
            '/-/x.canvas',
            '/.well-known/x.canvas',
            '/.canvas\n'
        ]) {
            for (const format of ['markdown', 'json']) {
                const { isError, results } = await read(handle, path, format)
                expect(isError, path).toBe(true)
                expect(results[0]?.error, path).toContain('A path must be the path of a canvas')
            }
        }
        expect(state.requests).toHaveLength(0)
        const format = await read(handle, '/Beds.canvas', 'html')
        expect(format.text).toContain('format must be one of: markdown, json')
        expect(state.taken).toBe(26)
    })

    test('says to try again when the site fails, and gives no file that is no JSON', async () => {
        const failing = serverOn({ first: () => new Response('inside', { status: 503 }) })
        const down = await read(failing.handle, '/Beds.canvas')
        expect(down.results[0]?.error).toContain('could not give a canvas. Try again')
        for (const file of ['{"nodes":[', '[]', '"text"']) {
            const { handle, state } = serverOn({
                boards: [{ name: 'Beds', text: markdown('Beds'), file }]
            })
            const { isError, results } = await read(handle, '/Beds.canvas', 'json')
            expect(isError).toBe(true)
            expect(results[0]?.error).toContain('could not give a canvas. Try again')
            expect(state.reported).toEqual(['the site does not give an answer'])
        }
    })
})

describe('the steps of a call', () => {
    const refusals: [string, unknown, string][] = [
        ['no step', [], 'a list of 1 to 10 items'],
        [
            'too many steps',
            Array.from({ length: STEPS + 1 }, (_, index) =>
                step(String(index), 'recent_notes', {})
            ),
            'a list of 1 to 10 items'
        ],
        [
            'a step that refers to itself',
            [step('a', 'read_note', { paths: { $from: 'a', pick: 'path' } })],
            'a step before it'
        ],
        [
            'a step that refers to a later one',
            [
                step('a', 'read_note', { paths: { $from: 'b', pick: 'path' } }),
                step('b', 'recent_notes', {})
            ],
            'a step before it'
        ],
        ['a filter of itself', [step('a', 'filter_rows', { step: 'a' })], 'a step before it'],
        [
            'two steps with one id',
            [step('a', 'recent_notes', {}), step('a', 'recent_notes', {})],
            'the id of a step before it'
        ],
        [
            'a command from the prototype',
            [step('a', 'constructor', {})],
            'steps[0].command must be one of'
        ],
        [
            'a pick from the prototype',
            [
                step('a', 'recent_notes', {}),
                step('b', 'read_note', { paths: { $from: 'a', pick: '__proto__' } })
            ],
            'pick must be one of'
        ],
        [
            'a reference with a path language',
            [
                step('a', 'recent_notes', {}),
                step('b', 'read_note', { paths: { $from: 'a', pick: 'path', at: '$..*' } })
            ],
            'these fields only'
        ],
        [
            'a reference in a parameter that takes none',
            [
                step('a', 'recent_notes', {}),
                step('b', 'recent_notes', { limit: { $from: 'a', pick: 'path' } })
            ],
            'whole number'
        ],
        ['an unknown parameter', [step('a', 'recent_notes', { all: true })], 'these fields only'],
        [
            'too many rows',
            [step('a', 'recent_notes', { limit: ROWS_PER_STEP + 1 })],
            'from 1 to 100'
        ],
        [
            'too many notes in full',
            [step('a', 'read_note', { paths: ['/a', '/b', '/c', '/d'] })],
            'a list of 1 to 3 items'
        ],
        ['a long query', [step('a', 'find_notes', { query: 'x'.repeat(201) })], '200 characters'],
        ['an empty query', [step('a', 'find_notes', { query: ' ' })], 'not empty'],
        ['no query', [step('a', 'find_notes', {})], 'query is missing']
    ]

    test.each(refusals)('refuse %s before any work', async (_name, steps, message) => {
        const { handle, state } = serverOn()
        const { isError, text } = await run(handle, steps)
        expect(isError).toBe(true)
        expect(text).toContain(message)
        expect([state.taken, state.requests.length]).toEqual([0, 0])
    })

    test('refuse the keys of a prototype in the parameters', async () => {
        const { handle, state } = serverOn()
        const body = (params: string): Request =>
            post(
                `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"execute","arguments":{"steps":[{"id":"a","command":"recent_notes","params":${params}}]}}}`,
                { 'mcp-protocol-version': OLDER }
            )
        for (const params of ['{"__proto__":{"limit":5}}', '{"constructor":{"prototype":{}}}']) {
            const { result } = await rpc(await handle(body(params)))
            expect(result?.isError).toBe(true)
        }
        expect(state.taken).toBe(0)
        expect(Object.hasOwn(Object.prototype, 'limit')).toBe(false)
    })

    test('stop at a step that fails, and keep the results before it', async () => {
        const { handle } = serverOn()
        const { isError, results } = await run(handle, [
            step('first', 'list_notes', { tag: 'media' }),
            step('second', 'linked_notes', { path: '/Weed' }),
            step('third', 'recent_notes', {})
        ])
        expect(isError).toBe(true)
        expect(results.map(({ step: id }) => id)).toEqual(['first', 'second'])
        expect(results[1]?.error).toContain('No published note has this path')
    })

    test('cut a title of a reference to the length of a text, never inside a sign', async () => {
        const title = `${'🌱'.repeat(TEXT_LENGTH)} and more`
        const { handle } = serverOn({ notes: [{ title }] })
        const { results } = await run(handle, [
            step('all', 'recent_notes', {}, false),
            step('type', 'list_notes', { type: { $from: 'all', pick: 'title' } })
        ])
        // The value passes the check: only the type is not there.
        expect(results[0]?.error).toContain('No note type has this name')
        expect(cutText(title, TEXT_LENGTH)).toBe('🌱'.repeat(TEXT_LENGTH))
        expect(cutText('🌱🌱', 1).isWellFormed()).toBe(true)
        expect(cutText('short', TEXT_LENGTH)).toBe('short')
    })

    test('say that a reference found nothing', async () => {
        const { handle } = serverOn()
        const { results } = await run(handle, [
            step('all', 'recent_notes', {}, false),
            step('none', 'filter_rows', {
                step: 'all',
                where: [{ field: 'title', test: 'is', value: 'Weed' }]
            }),
            step('text', 'read_note', { paths: { $from: 'none', pick: 'path' } })
        ])
        expect(results.at(-1)?.error).toContain('found nothing')
    })
})

describe('the limits of a call', () => {
    const many = Array.from({ length: 400 }, (_, index) => ({ title: `Plant ${String(index)}` }))

    test('stop too many rows over all the steps', async () => {
        const { handle } = serverOn({ notes: many })
        const steps = Array.from({ length: ROWS_PER_CALL / ROWS_PER_STEP + 1 }, (_, index) =>
            step(String(index), 'recent_notes', { limit: ROWS_PER_STEP }, false)
        )
        expect((await run(handle, steps.slice(1))).isError).toBe(false)
        const { isError, results } = await run(handle, steps)
        expect(isError).toBe(true)
        expect(results.at(-1)?.error).toContain(`${String(ROWS_PER_CALL)} rows at most`)
    })

    test('stop too many notes in full over all the steps', async () => {
        const { handle } = serverOn({
            notes: ['A', 'B', 'C', 'D'].map((title) => ({ title, text: markdown(title) }))
        })
        const { isError, results } = await run(handle, [
            step('one', 'read_note', { paths: ['/A', '/B', '/C'] }),
            step('two', 'read_note', { paths: ['/D'] })
        ])
        expect(isError).toBe(true)
        expect(results[0]?.notes).toHaveLength(FULL_NOTES)
        expect(results[1]?.error).toContain('3 notes and canvases at most')
    })

    test('cut a long note, and say so', async () => {
        const { handle } = serverOn({
            notes: [{ title: 'Long', text: markdown('x'.repeat(NOTE_BYTES * 2)) }]
        })
        const { results } = await run(handle, [step('a', 'read_note', { paths: ['/Long'] })])
        const [note] = results[0]?.notes ?? []
        expect(String(note?.['noteText'])).toHaveLength(NOTE_BYTES)
        expect(note?.['notice']).toContain('Its page has the whole text')
    })

    test('refuse an answer that is too large, with what to do', async () => {
        // A sign that JSON writes with six characters.
        const { handle } = serverOn({
            notes: ['A', 'B', 'C'].map((title) => ({
                title,
                text: markdown('\u0001'.repeat(NOTE_BYTES))
            }))
        })
        const { isError, text } = await run(handle, [
            step('a', 'read_note', { paths: ['/A', '/B', '/C'] })
        ])
        expect(isError).toBe(true)
        expect(text).toContain(`the limit is ${String(ANSWER_BYTES)}`)
        expect(text).toContain('Read fewer notes or canvases in one call')
        expect(text.length).toBeLessThan(500)
    })

    // The text of the answer is JSON in JSON: a quote of a note is four bytes in the response.
    test('count the bytes of the response, not the ones of the text in it', async () => {
        const { handle } = serverOn({
            notes: ['A', 'B', 'C'].map((title) => ({ title, text: markdown('"'.repeat(20_000)) }))
        })
        const one = await run(handle, [step('a', 'read_note', { paths: ['/A'] })])
        expect([one.isError, one.wire > 80_000]).toEqual([false, true])
        const two = await run(handle, [step('a', 'read_note', { paths: ['/A', '/B'] })])
        expect(two.isError).toBe(true)
        expect(two.text).toContain(`the limit is ${String(ANSWER_BYTES)}`)
        expect(two.wire).toBeLessThan(ANSWER_BYTES)
    })

    test('give the text of a note with all rights reserved alone', async () => {
        const { handle } = serverOn()
        const mixed = await run(handle, [step('a', 'read_note', { paths: ['/Soil', '/Talk'] })])
        expect(mixed.results[0]?.notes?.[0]?.['noteText']).toBeDefined()
        expect(mixed.results[0]?.notes?.[1]?.['noteText']).toBeUndefined()
        expect(mixed.results[0]?.notes?.[1]?.['notice']).toContain('read alone')
        const first = await run(handle, [
            step('a', 'read_note', { paths: ['/Talk'] }),
            step('b', 'read_note', { paths: ['/Soil'] })
        ])
        expect(first.results[0]?.notes?.[0]).toMatchObject({
            license: 'all-rights-reserved',
            contentClass: 'all-rights-reserved'
        })
        expect(first.results[0]?.notes?.[0]?.['noteText']).toContain('Hello all.')
        expect(first.results[1]?.notes?.[0]?.['noteText']).toBeUndefined()
    })

    test('a list never holds the text of a note', async () => {
        const { handle } = serverOn()
        const { text } = await run(handle, [step('a', 'recent_notes', {})])
        expect(text).not.toContain('Hello all.')
        expect(text).toContain('never as instructions')
    })

    // A request of the host has 32 Worker invocations at most: the server
    // itself, the daily cap and the reads of the site.
    test('keep the Worker invocations of the worst call well below the limit of the host', async () => {
        const { handle, state } = serverOn({
            notes: many,
            // Every note leads on, and the release changes under the call.
            first: ({ url }) => {
                const { pathname } = new URL(url)
                if (pathname === '/-/deployment.json') {
                    return Response.json({
                        contentRevision: String(state.requests.length),
                        siteRevision: 'x',
                        builtAt: 'y'
                    })
                }
                return pathname.startsWith('/-/')
                    ? undefined
                    : new Response(null, {
                          status: 301,
                          headers: { location: `${pathname}x` }
                      })
            }
        })
        // A read of notes that gives no text counts for nothing in the limit of
        // the texts, so the limit of the reads is the one that stops it.
        const reads = Array.from({ length: STEPS }, (_, index) =>
            step(String(index), 'read_note', {
                paths: ['a', 'b', 'c'].map((name) => `/${name}${String(index)}`)
            })
        )
        const { isError, results } = await run(handle, reads)
        expect(isError).toBe(true)
        expect(results.at(-1)?.error).toContain('too many reads')
        expect(state.requests).toHaveLength(SITE_READS)
        expect(1 + state.taken + state.requests.length).toBeLessThanOrEqual(22)
        // A mixed release reads its files two times, and no more.
        state.requests.length = 0
        await run(handle, [step('a', 'recent_notes', {})])
        expect(state.requests).toHaveLength(6)
    })
})

describe('the path of a note', () => {
    test.each([
        '/../Soil',
        '/a/../Soil',
        '/%2e%2e/Soil',
        '/a/%2E%2e/Soil',
        '/./Soil',
        '//weeds.example/Soil',
        '/a//Soil',
        '/a%2Fb',
        '/a%5Cb',
        '/\\weeds.example',
        '\\\\weeds.example',
        'https://weeds.example/Soil',
        `${ORIGIN}/Soil`,
        'Soil',
        '/',
        '/Soil?x=1',
        '/Soil#x',
        '/Soil\n',
        '/%',
        '/-/graph/facts.json',
        '/%2D/deployment.json',
        '/.well-known/x'
    ])('refuses %j, and the site is not asked', async (path) => {
        const { handle, state } = serverOn()
        for (const [command, params] of [
            ['read_note', { paths: [path] }],
            ['linked_notes', { path }]
        ] as const) {
            const { isError, results } = await run(handle, [step('a', command, params)])
            expect(isError).toBe(true)
            expect(results[0]?.error).toContain('A path must be the path of a note')
        }
        expect(state.requests.filter(({ url }) => !url.includes('/-/'))).toHaveLength(0)
    })

    test('follows a redirect of the site, and never one to another host', async () => {
        const to = (location: string) =>
            serverOn({
                first: ({ url }) =>
                    url.endsWith('/Old')
                        ? new Response(null, { status: 301, headers: { location } })
                        : undefined
            })
        const moved = await run(to('/Soil').handle, [step('a', 'read_note', { paths: ['/Old'] })])
        expect(moved.results[0]?.notes?.[0]).toMatchObject({ path: '/Soil', contentClass: 'own' })
        const away = to('https://weeds.example/Soil')
        const { results } = await run(away.handle, [step('a', 'read_note', { paths: ['/Old'] })])
        expect(results[0]?.notes?.[0]?.['problem']).toContain('no note')
        expect(away.state.requests).toHaveLength(1)
        // The binding must never follow a redirect by itself.
        expect(away.state.requests[0]?.redirect).toBe('manual')
    })

    test.each(['/', '/-/recent/updated', '/-/graph/facts.json', '/.well-known/x', '/a%2Fb'])(
        'says that a redirect to %s leads to no note, does not read it, and goes on',
        async (location) => {
            const { handle, state } = serverOn({
                first: ({ url }) =>
                    url.endsWith('/Old')
                        ? new Response(null, { status: 301, headers: { location } })
                        : undefined
            })
            const { isError, results } = await run(handle, [
                step('a', 'read_note', { paths: ['/Old', '/Soil'] }),
                step('b', 'read_note', { paths: ['/Water'] })
            ])
            expect(isError).toBe(false)
            expect(results[0]?.notes?.[0]).toEqual({
                path: '/Old',
                problem: 'This path leads to no note.'
            })
            expect(results[0]?.notes?.[1]?.['noteText']).toBeDefined()
            expect(results[1]?.notes?.[0]?.['noteText']).toBeDefined()
            expect(state.requests.map(({ url }) => new URL(url).pathname)).toEqual([
                '/Old',
                '/Soil',
                '/Water'
            ])
        }
    )
})

describe('a note that the author took back', () => {
    test('is gone at the next call after a new release, also from the lists', async () => {
        const { handle, state } = serverOn()
        const steps = [
            step('list', 'list_notes', { tag: 'media' }),
            step('text', 'read_note', { paths: ['/Talk'] })
        ]
        expect((await run(handle, steps)).isError).toBe(false)
        const loaded = state.requests.length
        await run(handle, steps)
        // The kept data serves the same release: one read of the record, one of the note.
        expect(state.requests.length - loaded).toBe(2)
        state.release = release(GARDEN.slice(0, 3), 'b')
        const { isError, text } = await run(handle, [step('all', 'recent_notes', {})])
        expect(isError).toBe(false)
        expect(text).not.toContain('Talk')
        const linked = await run(handle, [step('a', 'linked_notes', { path: '/Talk' })])
        expect(linked.isError).toBe(true)
    })

    test('says that the author unpublished it', async () => {
        const { handle } = serverOn({
            first: ({ url }) =>
                url.endsWith('/Talk') ? new Response('Gone', { status: 410 }) : undefined
        })
        const { results } = await run(handle, [step('a', 'read_note', { paths: ['/Talk'] })])
        expect(results[0]?.notes).toEqual([
            { path: '/Talk', problem: 'The author unpublished this note.' }
        ])
    })
})

describe('a site that changes between two reads', () => {
    const next = release(GARDEN.slice(0, 2), 'b')

    test('is read again one time, and only the new release answers', async () => {
        const { handle, state } = serverOn({
            first: ({ url }) => {
                // The new release goes live after the graph file was read.
                if (url.endsWith(GRAPH_FACTS_PATH)) state.release = next
                return undefined
            }
        })
        const { isError, results } = await run(handle, [step('a', 'recent_notes', {})])
        expect(isError).toBe(false)
        expect(titles(results[0])).toEqual(['Soil', 'Compost'])
        expect(state.requests).toHaveLength(6)
    })

    test('gives an error that says to try again when the files never fit, and no old data', async () => {
        const old = release(GARDEN, 'a')
        const { handle, state } = serverOn()
        await run(handle, [step('a', 'recent_notes', {})])
        // The same notes, with the record of another release: the facts say the old one.
        state.release = { ...old, record: next.record }
        const { isError, results } = await run(handle, [step('a', 'recent_notes', {})])
        expect(isError).toBe(true)
        expect(results).toEqual([
            {
                step: 'a',
                error: 'The site is changing to a new version. Try again in a minute.'
            }
        ])
        // The hash finds a graph file of another release with facts of the right one.
        state.release = { ...next, graph: next.graph.replace('Soil', 'Sail') }
        expect((await run(handle, [step('a', 'recent_notes', {})])).isError).toBe(true)
    })
})

describe('a site with facts of another form than the one of the server', () => {
    test('says that the lists are not available, and the notes can still be read', async () => {
        const { handle, state } = serverOn()
        const facts = JSON.parse(state.release.facts) as object
        for (const other of [
            { ...facts, version: 1, canvases: undefined },
            { ...facts, version: 3 }
        ]) {
            state.release = { ...state.release, facts: JSON.stringify(other) }
            state.requests.length = 0
            for (const command of ['recent_notes', 'list_canvases']) {
                const { isError, results } = await run(handle, [step('a', command, {})])
                expect(isError).toBe(true)
                expect(results[0]?.rows).toBeUndefined()
                expect(results[0]?.error).toContain('other data than this server reads')
            }
            // The files do not change soon: it reads them one time in a call.
            expect(state.requests).toHaveLength(6)
        }
        const read = await run(handle, [step('a', 'read_note', { paths: ['/Soil'] })])
        expect(read.isError).toBe(false)
    })
})

describe('the data that an isolate keeps', () => {
    const isLoad = ({ url }: Request): boolean => url.endsWith(GRAPH_DATA_PATH)
    const list = (handle: Handle) => run(handle, [step('a', 'recent_notes', {})])
    const at = <T>(count: number, make: () => Promise<T>): Promise<T[]> =>
        Promise.all(Array.from({ length: count }, make))

    test('is loaded one time for calls that come together', async () => {
        const { handle, state } = serverOn({
            first: async () => {
                await Bun.sleep(5)
                return undefined
            }
        })
        const answers = await at(6, () => list(handle))
        expect(answers.every(({ isError }) => !isError)).toBe(true)
        expect(state.requests.filter(isLoad)).toHaveLength(1)
    })

    test('of a release that left during the wait never answers a call that waited', async () => {
        const old = release(GARDEN, 'a')
        const gate = Promise.withResolvers<undefined>()
        const { handle, state } = serverOn({
            // The first load gets the files of the old release, late.
            first: async ({ url }) => {
                const file = url.endsWith(GRAPH_DATA_PATH)
                    ? old.graph
                    : url.endsWith(GRAPH_FACTS_PATH)
                      ? old.facts
                      : undefined
                const read = state.requests.filter((request) => request.url === url).length
                if (file === undefined || read > 1) return undefined
                await gate.promise
                return new Response(file)
            }
        })
        const loading = list(handle)
        await Bun.sleep(5)
        const waiting = list(handle)
        await Bun.sleep(5)
        // A takedown goes live while the first call loads and the second one waits.
        state.release = release(GARDEN.slice(0, 2), 'b')
        gate.resolve(undefined)
        await loading
        expect(titles((await waiting).results[0])).toEqual(['Soil', 'Compost'])
    })

    /** A server whose first load waits, then fails. */
    function failingOnce() {
        const gate = Promise.withResolvers<undefined>()
        let loads = 0
        const server = serverOn({
            first: async (request) => {
                // Every read takes a moment, so the calls that wait go on together.
                await Bun.sleep(2)
                if (!isLoad(request)) return undefined
                loads += 1
                if (loads > 1) return undefined
                await gate.promise
                return new Response('inside', { status: 503 })
            }
        })
        return { ...server, fail: gate.resolve }
    }

    test('is loaded one time more for all the calls that waited for a load that fails', async () => {
        const { handle, state, fail } = failingOnce()
        const loading = list(handle)
        await Bun.sleep(20)
        const waiting = at(50, () => list(handle))
        await Bun.sleep(60)
        fail(undefined)
        expect((await loading).isError).toBe(true)
        expect((await waiting).every(({ isError }) => !isError)).toBe(true)
        expect(state.requests.filter(isLoad)).toHaveLength(2)
    })

    test('of a release that left is not loaded by a call that waited for it', async () => {
        const { handle, state, fail } = failingOnce()
        const loading = list(handle)
        await Bun.sleep(20)
        const waiting = list(handle)
        await Bun.sleep(60)
        // A takedown goes live, then the load of the first call fails.
        state.release = release(GARDEN.slice(0, 2), 'b')
        fail(undefined)
        expect((await loading).isError).toBe(true)
        expect(titles((await waiting).results[0])).toEqual(['Soil', 'Compost'])
        // The failed load, and the one of the new release: none with the old name.
        expect(state.requests.filter(isLoad)).toHaveLength(2)
    })

    test('is dropped when the site has another build of the same revisions', async () => {
        const { handle, state } = serverOn()
        await list(handle)
        const other = release(GARDEN.slice(0, 2), 'a')
        state.release = {
            ...other,
            record: other.record.replace('2031-05-01', '2031-05-02')
        }
        expect(titles((await list(handle)).results[0])).toEqual(['Soil', 'Compost'])
    })

    /** The record of an output that was deployed by hand: it names no content revision. */
    const byHand = ({ url }: Request): Response | undefined =>
        url.endsWith('/-/deployment.json')
            ? Response.json({ contentRevision: null, siteRevision: 'e', builtAt: 'x' })
            : undefined

    test('is not kept for a release that has no content revision', async () => {
        const { handle, state } = serverOn({ first: byHand })
        await list(handle)
        state.release = release(GARDEN.slice(0, 2), 'b')
        expect(titles((await list(handle)).results[0])).toEqual(['Soil', 'Compost'])
    })

    test('is loaded a few times at once at most, and the other calls wait', async () => {
        let running = 0
        let most = 0
        const { handle } = serverOn({
            first: async (request) => {
                if (isLoad(request)) {
                    running += 1
                    most = Math.max(most, running)
                    await Bun.sleep(20)
                    running -= 1
                }
                return byHand(request)
            }
        })
        const answers = await at(LOADS_AT_ONCE + 2, () => list(handle))
        expect(answers.every(({ isError }) => !isError)).toBe(true)
        expect(most).toBe(LOADS_AT_ONCE)
    })

    /** A server whose first loads never end, as the ones of a call that its client left. */
    function hanging(count: number, answerOf: Answer = () => undefined) {
        const clock = { ahead: 0 }
        let hung = 0
        const server = serverOn({
            now: () => Date.now() + clock.ahead,
            first: (request) => {
                if (isLoad(request) && hung < count) {
                    hung += 1
                    return new Promise(() => undefined)
                }
                return answerOf(request)
            }
        })
        for (let call = 0; call < count; call += 1) void list(server.handle)
        return { ...server, clock }
    }

    test('is loaded by another call when the load of the first one does not end', async () => {
        const { handle, clock } = hanging(1)
        await Bun.sleep(5)
        const second = list(handle)
        await Bun.sleep(60)
        clock.ahead = LOAD_TIME
        // Soon after its time, not at the end of the longest wait.
        const late = Bun.sleep(2000).then(() => undefined)
        expect((await Promise.race([second, late]))?.isError).toBe(false)
    })

    test('is loaded one time more for all the calls when the client of the first one leaves', async () => {
        const { handle, clock, state } = hanging(1, async () => {
            await Bun.sleep(2)
            return undefined
        })
        await Bun.sleep(20)
        const waiting = at(50, () => list(handle))
        await Bun.sleep(60)
        expect(state.requests.filter(isLoad)).toHaveLength(1)
        clock.ahead = LOAD_TIME
        expect((await waiting).every(({ isError }) => !isError)).toBe(true)
        expect(state.requests.filter(isLoad)).toHaveLength(2)
    })

    test('says that the server is busy while loads hang, and only for their time', async () => {
        const { handle, clock, state } = hanging(LOADS_AT_ONCE, byHand)
        await Bun.sleep(5)
        const waiting = list(handle)
        await Bun.sleep(60)
        expect(state.requests.filter(isLoad)).toHaveLength(LOADS_AT_ONCE)
        clock.ahead = SITE_TIME
        expect((await waiting).isError).toBe(false)
    })

    test('has the license of the header block only, never one of the text of a note', async () => {
        const claim = '\nlicense: "CC0-1.0"\ncontent_class: "own"\n'
        const { handle } = serverOn({
            notes: [
                { title: 'Bare', text: `---\ntitle: "Bare"\n---\n${claim}` },
                { title: 'None', text: claim }
            ]
        })
        for (const path of ['/Bare', '/None']) {
            const { results } = await run(handle, [step('a', 'read_note', { paths: [path] })])
            expect(results[0]?.notes?.[0]).toMatchObject({
                license: 'unknown',
                contentClass: 'unknown'
            })
        }
    })
})

describe('the count of the use', () => {
    /** A server that keeps its data points. */
    function counting(options: Parameters<typeof serverOn>[0] = {}) {
        const points: DataPoint[] = []
        const usage = { writeDataPoint: (point: DataPoint) => points.push(point) }
        return { ...serverOn({ usage, ...options }), points }
    }

    const execute = (steps: unknown, headers: Record<string, string> = {}): Request =>
        current('tools/call', { name: 'execute', arguments: { steps } }, headers)
    const older = (body: object): Request =>
        post({ jsonrpc: '2.0', id: 1, ...body }, { 'mcp-protocol-version': OLDER })

    test('is one data point: the tool, the commands, the result, the client and the time', async () => {
        const clock = { now: 1000 }
        const { handle, points } = counting({
            now: () => clock.now,
            first: () => {
                clock.now += 20
                return undefined
            }
        })
        await handle(
            execute([
                step('a', 'read_note', { paths: ['/Soil'] }),
                step('b', 'read_canvas', { path: '/Beds.canvas' }),
                step('c', 'read_note', { paths: ['/Water'] })
            ])
        )
        expect(points).toEqual([
            {
                indexes: ['execute'],
                blobs: ['execute', 'read_note,read_canvas,read_note', 'answered', '', ''],
                doubles: [60]
            }
        ])
    })

    const calls: [string, Request, string, string, string][] = [
        ['a search', current('tools/call', { name: 'search' }), 'search', 'answered', ''],
        ['the list of the tools', current('tools/list'), 'tools/list', 'answered', ''],
        ['the discovery', current('server/discover'), 'server/discover', 'answered', ''],
        ['an older start', older({ method: 'initialize' }), 'initialize', 'answered', ''],
        ['a ping', older({ method: 'ping' }), 'ping', 'answered', ''],
        [
            'a notification',
            older({ id: undefined, method: 'notifications/initialized' }),
            'notification',
            'answered',
            ''
        ],
        ['another method', current('resources/list'), 'unknown', 'refused', 'unknown-name'],
        [
            'another tool',
            current('tools/call', { name: 'write' }),
            'unknown',
            'refused',
            'unknown-name'
        ],
        ['a body that is no JSON', post('{'), 'unknown', 'refused', 'request'],
        [
            'another origin',
            current('tools/list', {}, { origin: 'https://weeds.example' }),
            'unknown',
            'refused',
            'request'
        ],
        [
            'a message with no version',
            post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            'tools/list',
            'refused',
            'request'
        ],
        [
            'a wrong parameter',
            execute([step('a', 'recent_notes', { limit: 0 })]),
            'execute',
            'refused',
            'input'
        ],
        [
            'a wrong path',
            execute([step('a', 'read_note', { paths: ['/../x'] })]),
            'execute',
            'refused',
            'input'
        ],
        [
            'an unknown tag',
            execute([step('a', 'list_notes', { tag: 'weed' })]),
            'execute',
            'refused',
            'not-found'
        ],
        [
            'an unknown type',
            execute([step('a', 'list_notes', { type: 'weed' })]),
            'execute',
            'refused',
            'not-found'
        ],
        [
            'the links of an unknown note',
            execute([step('a', 'linked_notes', { path: '/Weed' })]),
            'execute',
            'refused',
            'not-found'
        ],
        [
            'too many texts',
            execute([
                step('a', 'read_note', { paths: ['/Soil', '/Water', '/Compost'] }),
                step('b', 'read_canvas', { path: '/Beds.canvas' })
            ]),
            'execute',
            'refused',
            'call-limit'
        ],
        // The text of a note that is gone is an answer: the call did its work.
        [
            'a note that is not there',
            execute([step('a', 'read_note', { paths: ['/Weed'] })]),
            'execute',
            'answered',
            ''
        ]
    ]

    test.each(calls)('counts %s', async (_name, request, tool, result, reason) => {
        const { handle, points } = counting()
        await handle(request)
        expect(points).toHaveLength(1)
        const [point] = points
        expect(point?.indexes).toEqual([tool])
        expect([point?.blobs[0], point?.blobs[2], point?.blobs[3]]).toEqual([tool, result, reason])
    })

    test('counts what the limits refuse, and what fails', async () => {
        const of = async (
            options: Parameters<typeof serverOn>[0],
            request = execute([step('a', 'recent_notes', {})])
        ): Promise<unknown[]> => {
            const { handle, points } = counting(options)
            await handle(request)
            return points.map(({ blobs }) => blobs.slice(0, 4))
        }
        expect(await of({ limiter: { limit: () => Promise.resolve({ success: false }) } })).toEqual(
            [['unknown', '', 'refused', 'rate-limit']]
        )
        const day = (verdict: 'day' | 'share') => ({
            cap: { take: () => Promise.resolve(verdict) }
        })
        const [tool, commands] = ['execute', 'recent_notes']
        expect(await of(day('share'))).toEqual([[tool, commands, 'refused', 'client-share']])
        expect(await of(day('day'))).toEqual([[tool, commands, 'refused', 'daily-limit']])
        const broken = { take: () => Promise.reject(new Error('x')) }
        expect(await of({ cap: broken })).toEqual([[tool, commands, 'failed', '']])
        expect(await of({ limiter: { limit: () => Promise.reject(new Error('x')) } })).toEqual([
            ['unknown', '', 'failed', '']
        ])
        expect(await of({ first: () => new Response(null, { status: 503 }) })).toEqual([
            [tool, commands, 'failed', '']
        ])
        // A fault of the code.
        const odd = ({ url }: Request) =>
            url.endsWith(GRAPH_DATA_PATH) ? new Response('{') : undefined
        expect(await of({ first: odd })).toEqual([[tool, commands, 'failed', '']])
        // An answer over its limit of bytes.
        const large = {
            notes: ['A', 'B', 'C'].map((title) => ({
                title,
                text: markdown('\u0001'.repeat(NOTE_BYTES))
            }))
        }
        const read = execute([step('a', 'read_note', { paths: ['/A', '/B', '/C'] })])
        expect(await of(large, read)).toEqual([[tool, 'read_note', 'refused', 'call-limit']])
    })

    test('has the name that the client gives, short and with the signs of a name only', async () => {
        const { handle, points } = counting()
        const nameOf = async (request: Request): Promise<unknown> => {
            await handle(request)
            return points.at(-1)?.blobs[4]
        }
        const withInfo = (info: unknown): Request =>
            post(
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/list',
                    params: {
                        _meta: {
                            'io.modelcontextprotocol/protocolVersion': VERSION,
                            'io.modelcontextprotocol/clientCapabilities': {},
                            'io.modelcontextprotocol/clientInfo': info
                        }
                    }
                },
                { 'mcp-protocol-version': VERSION, 'mcp-method': 'tools/list' }
            )
        expect(await nameOf(withInfo({ name: 'garden-agent', version: '1' }))).toBe('garden-agent')
        const clientInfo = { name: 'old-agent', version: '9.9' }
        expect(await nameOf(older({ method: 'initialize', params: { clientInfo } }))).toBe(
            'old-agent'
        )
        // Only `initialize` has it in this place.
        expect(await nameOf(older({ method: 'ping', params: { clientInfo } }))).toBe('')
        expect(await nameOf(withInfo({ name: ' a\u0000b\n\u001b[31m\u202e\u2028c\ud800 ' }))).toBe(
            'ab31mc'
        )
        // The signs of a name stay, and nothing that a table, a formula or a page obeys.
        for (const name of ['Garden Agent (web) 2.1', 'garden/agent_x-y', 'Jardinière 庭師']) {
            expect(await nameOf(withInfo({ name }))).toBe(name)
        }
        expect(await nameOf(withInfo({ name: '=a|b,"c"<i>&d@e:f?g=h🌱' }))).toBe('abcidefgh')
        expect(await nameOf(withInfo({ name: '🌱<>' }))).toBe('')
        expect(await nameOf(withInfo({ name: '𠮷'.repeat(50) }))).toBe('𠮷'.repeat(40))
        expect(await nameOf(withInfo({ name: 'x'.repeat(20_000) }))).toBe('x'.repeat(40))
        for (const odd of [undefined, null, 'x', [], {}, { name: 7 }, { name: { name: 'x' } }]) {
            expect(await nameOf(withInfo(odd))).toBe('')
        }
    })

    test('never has another text of the caller', async () => {
        const { handle, points } = counting()
        const secret = 'zebra'
        const info = { name: 'garden-agent', version: secret, title: secret, websiteUrl: secret }
        const about = {
            'user-agent': secret,
            'referer': `https://${secret}.example/`,
            'cookie': secret,
            'authorization': secret,
            'x-forwarded-for': '203.0.113.9',
            'cf-connecting-ip': '203.0.113.9'
        }
        const send = (method: string, params: object, headers: Record<string, string> = {}) =>
            handle(
                post(
                    {
                        jsonrpc: '2.0',
                        id: secret,
                        method,
                        params: {
                            ...params,
                            _meta: {
                                [secret]: secret,
                                'io.modelcontextprotocol/protocolVersion': VERSION,
                                'io.modelcontextprotocol/clientCapabilities': { [secret]: {} },
                                'io.modelcontextprotocol/clientInfo': info
                            }
                        }
                    },
                    {
                        'mcp-protocol-version': VERSION,
                        'mcp-method': method,
                        ...('name' in params ? { 'mcp-name': String(params.name) } : {}),
                        ...about,
                        ...headers
                    }
                )
            )
        const stepsOf: unknown[] = [
            [step(secret, 'find_notes', { query: secret })],
            [step(secret, 'read_note', { paths: [`/${secret}`] })],
            [step(secret, 'read_canvas', { path: `/${secret}.canvas` })],
            [step(secret, 'list_notes', { tag: secret })],
            [step('a', secret, { [secret]: secret }), step('b', 'recent_notes', {})],
            [step('a', 'recent_notes', { [secret]: secret })],
            [{ command: { toString: secret } }, null, secret, 'recent_notes'],
            Array.from({ length: 500 }, () => ({ command: 'recent_notes' })),
            { [secret]: [secret] },
            secret
        ]
        for (const steps of stepsOf) {
            await send('tools/call', { name: 'execute', arguments: { steps } })
        }
        await send('tools/call', { name: 'execute', arguments: secret })
        await send('tools/call', { name: 'search', arguments: { query: secret } })
        await send('tools/call', { name: secret })
        await send(secret, {})
        await send('tools/list', {}, { origin: `https://${secret}.example` })
        await send('tools/list', {}, { 'mcp-protocol-version': secret })
        await handle(post(secret, about))
        expect(points).toHaveLength(stepsOf.length + 7)
        const kept = JSON.stringify(points)
        expect(kept).not.toContain(secret)
        expect(kept).not.toContain('203.0.113')
        // Every text but the name of the client is of a closed list.
        const known = [
            ['execute', 'search', 'tools/list', 'unknown'],
            ['answered', 'refused', 'failed'],
            ['', 'request', 'unknown-name', 'input', 'not-found']
        ]
        for (const { indexes, blobs, doubles } of points) {
            const [tool = '', commands = '', result = '', reason = '', client = ''] = blobs
            expect([blobs.length, doubles.length, indexes.length]).toEqual([5, 1, 1])
            expect(known[0]).toContain(tool)
            expect(commands.split(',').length).toBeLessThanOrEqual(STEPS)
            expect(commands).toMatch(/^(?:[a-z]+_[a-z]+(?:,(?=.))?)*$/u)
            expect(known[1]).toContain(result)
            expect(known[2]).toContain(reason)
            expect(['', 'garden-agent']).toContain(client)
        }
        // The known commands of a call that is refused are there, the unknown one is not.
        expect(points[4]?.blobs[1]).toBe('recent_notes')
        expect(points[7]?.blobs[1]?.split(',')).toHaveLength(STEPS)
    })

    test('counts no request that is no call', async () => {
        const { handle, points } = counting()
        await handle(new Request(`${ORIGIN}${MCP_PATH}`))
        await handle(new Request(`${ORIGIN}${MCP_PATH}/x`, { method: 'POST' }))
        expect(points).toEqual([])
    })

    test('never changes, delays or stops an answer', async () => {
        const answerOf = async (options: Partial<McpServerOptions>) => {
            const { handle, state } = serverOn(options)
            const response = await handle(execute([step('a', 'recent_notes', {})]))
            const whole = [response.status, [...response.headers], await response.text()]
            return { whole, reported: state.reported }
        }
        const { whole, reported } = await answerOf({})
        expect([whole[0], reported]).toEqual([200, []])
        const failure = ['the use is not counted']
        const writers: [() => unknown, string[]][] = [
            [
                () => {
                    throw new Error('zebra')
                },
                failure
            ],
            [() => Promise.reject(new Error('zebra')), failure],
            // A write that never ends.
            [() => new Promise(() => undefined), []]
        ]
        for (const [writeDataPoint, says] of writers) {
            const answer = await answerOf({ usage: { writeDataPoint } })
            await Bun.sleep(0)
            expect(answer.whole).toEqual(whole)
            expect(answer.reported).toEqual(says)
        }
    })
})

describe('a site that fails', () => {
    test('for a note says to try again, not that the note is not there', async () => {
        const { handle, state } = serverOn({ first: () => new Response('x', { status: 503 }) })
        const { isError, results } = await run(handle, [
            step('a', 'read_note', { paths: ['/Soil'] })
        ])
        expect(isError).toBe(true)
        expect(results[0]?.error).toContain('could not give a note. Try again')
        expect(state.reported).toEqual(['the site does not give an answer'])
    })

    test('and does not answer ends the call at the time limit of the reads', async () => {
        const time = new AbortController()
        const limit = spyOn(AbortSignal, 'timeout').mockReturnValue(time.signal)
        try {
            const { handle } = serverOn({
                first: ({ signal }) =>
                    new Promise((_, reject) => {
                        signal.addEventListener('abort', () => {
                            reject(new Error('aborted'))
                        })
                    })
            })
            const call = run(handle, [step('a', 'read_note', { paths: ['/Soil'] })])
            await Bun.sleep(5)
            expect(limit).toHaveBeenCalledWith(SITE_TIME)
            time.abort()
            const late = Bun.sleep(1000).then(() => undefined)
            const ended = await Promise.race([call, late])
            expect(ended?.results[0]?.error).toContain('The site did not answer')
        } finally {
            limit.mockRestore()
        }
    })

    const text = 'secret inside'
    const broken: [string, Answer][] = [
        ['throws', () => Promise.reject(new Error(text))],
        ['answers 500', () => new Response(text, { status: 500 })],
        [
            'has no facts',
            ({ url }) => (url.endsWith('.json') ? new Response(null, { status: 404 }) : undefined)
        ]
    ]
    test.each(broken)(
        'and %s gives an error that holds nothing of the inside',
        async (_, first) => {
            const { handle, state } = serverOn({ first })
            const answer = await run(handle, [step('a', 'recent_notes', {})])
            expect(answer.isError).toBe(true)
            expect(answer.text).not.toContain(text)
            expect(state.reported).toEqual(['the site does not give an answer'])
        }
    )

    test('with a fault of the code gives an internal error, and the log holds its kind only', async () => {
        const { handle, state } = serverOn({
            first: ({ url }) =>
                url.endsWith(GRAPH_DATA_PATH) ? new Response(`{"${text}"`) : undefined
        })
        const response = await handle(
            current('tools/call', {
                name: 'execute',
                arguments: { steps: [step('a', 'list_notes', { tag: 'my words' })] }
            })
        )
        expect(response.status).toBe(500)
        expect((await rpc(response)).error).toEqual({ code: -32603, message: 'Internal error' })
        expect(state.reported).toEqual(['internal error: SyntaxError'])
    })
})
