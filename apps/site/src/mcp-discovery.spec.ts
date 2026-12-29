import { describe, expect, test } from 'bun:test'
import { MCP_SERVER_CARD_PATH } from '@dsebastien-website/resolver'
import { createMcpServer, MCP_PATH } from '../worker/mcp/server.ts'
import { CALLS_PER_CLIENT, CALLS_PER_DAY, CLIENT_RATE } from '../worker/mcp/limits.ts'
import { count } from './generated-pages.ts'
import { aiCatalog, mcpServerNotice, serverCard } from './mcp-discovery.ts'

// The files by which an agent finds the MCP server (issue 23), against the
// formats of their specifications and against the running server.

const ORIGIN = 'https://notes.example'

/** What the running server says to a client that asks with this message. */
async function serverSays(
    message: { method: string; params: object },
    version?: string
): Promise<Record<string, unknown>> {
    const server = createMcpServer({
        site: { fetch: () => Promise.reject(new Error('no read of the site')) },
        limiter: { limit: () => Promise.resolve({ success: true }) },
        cap: { take: () => Promise.reject(new Error('no count')) },
        report: () => undefined
    })
    const response = await server(
        new Request(`${ORIGIN}${MCP_PATH}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'cf-connecting-ip': '192.0.2.1',
                ...(version === undefined
                    ? {}
                    : { 'mcp-protocol-version': version, 'mcp-method': message.method })
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...message })
        })
    )
    return ((await response.json()) as { result: Record<string, unknown> }).result
}

describe('the server card (SEP-2127)', () => {
    const card = serverCard(ORIGIN)

    test('has the fields and the forms that the schema of the extension asks for', () => {
        expect(card.$schema).toBe(
            'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json'
        )
        expect(card.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u)
        for (const text of [card.title, card.description]) {
            expect(text.length).toBeGreaterThan(0)
            expect(text.length).toBeLessThanOrEqual(100)
        }
        expect(card.websiteUrl).toBe('https://notes.example/')
    })

    test('has the name and the version of the running server, under the host in reverse', async () => {
        const { serverInfo } = await serverSays({ method: 'initialize', params: {} })
        expect(serverInfo).toEqual({
            name: card.name.replace('example.notes/', ''),
            version: card.version
        })
    })

    test('gives the endpoint, its transport and the revisions that the server speaks', async () => {
        const version = '2026-07-28'
        const { supportedVersions } = await serverSays(
            {
                method: 'server/discover',
                params: {
                    _meta: {
                        'io.modelcontextprotocol/protocolVersion': version,
                        'io.modelcontextprotocol/clientCapabilities': {}
                    }
                }
            },
            version
        )
        expect(card.remotes).toEqual([
            {
                type: 'streamable-http',
                url: 'https://notes.example/-/mcp',
                supportedProtocolVersions: supportedVersions as string[]
            }
        ])
    })

    test('is at the place that the extension reserves: the address of the server and /server-card', () => {
        expect(MCP_SERVER_CARD_PATH).toBe(`${MCP_PATH}/server-card`)
    })
})

describe('the AI Catalog', () => {
    const catalog = aiCatalog(ORIGIN)

    test('names the site and its one server, by the server card', () => {
        expect(catalog.specVersion).toBe('0.9')
        expect(catalog.host).toEqual({
            displayName: 'Sébastien’s Notes',
            identifier: 'notes.example'
        })
        expect(catalog.entries).toHaveLength(1)
        expect(catalog.entries[0]).toMatchObject({
            identifier: 'urn:air:notes.example:dsebastien-notes:mcp',
            displayName: serverCard(ORIGIN).title,
            type: 'application/mcp-server-card+json',
            url: 'https://notes.example/-/mcp/server-card'
        })
    })

    test('gives 2 to 5 questions that the server can answer', () => {
        const queries = catalog.entries[0]?.representativeQueries ?? []
        expect(queries.length).toBeGreaterThanOrEqual(2)
        expect(queries.length).toBeLessThanOrEqual(5)
        expect(new Set(queries).size).toBe(queries.length)
    })
})

describe('what llms.txt says of the server', () => {
    const notice = mcpServerNotice(ORIGIN)

    test('the address, no key, the two tools and the server card', () => {
        expect(notice).toStartWith('`https://notes.example/-/mcp` is a public MCP server')
        expect(notice).toContain('only reads')
        expect(notice).toContain('no key and no account')
        expect(notice).toContain('`search`')
        expect(notice).toContain('`execute`')
        expect(notice).toContain('`https://notes.example/-/mcp/server-card`')
    })

    test('that the search is one of the titles and the aliases, not of the texts', () => {
        expect(notice).toContain('find notes by the words of their title or of an alias')
        expect(notice).toContain('No command searches the text of the notes.')
    })

    test('the limits that the server applies to one caller, and to all of them', () => {
        const { limit, period } = CLIENT_RATE
        expect(notice).toContain(`${count(limit)} requests in ${count(period)} seconds`)
        expect(notice).toContain(`${count(CALLS_PER_CLIENT)} calls of \`execute\` in a day (UTC)`)
        expect(notice).toContain(`all the callers together have ${count(CALLS_PER_DAY)}`)
    })
})

// `find_notes` reads the titles and the aliases: no text says more.
test('no text promises a search by topic or in the text of the notes', () => {
    const texts = [serverCard, aiCatalog, mcpServerNotice].map((make) =>
        JSON.stringify(make(ORIGIN))
    )
    for (const text of texts) {
        expect(text).not.toMatch(/topic|wrote about|notes? (?:about|on)\b|full.text search/iu)
        expect(text).not.toMatch(/\bsearch(?:es)? (?:and read )?the (?:public )?notes/iu)
    }
})

test('no text names another host than the one of the build', () => {
    const texts = [serverCard, aiCatalog, mcpServerNotice].map((make) =>
        JSON.stringify(make('https://preview.example'))
    )
    for (const text of texts) {
        expect(text).toContain('preview.example')
        expect(text).not.toContain('dsebastien.net')
    }
})
