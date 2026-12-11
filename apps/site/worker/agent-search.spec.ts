import { describe, expect, test } from 'bun:test'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { createSearch } from '../src/search/engine.ts'
import { titleFilesOf } from '../src/search/title-files.ts'
import { titleIndexOf, type TitleEntry } from '../src/search/titles.ts'
import {
    AGENT_SEARCH_PATH,
    AGENT_SEARCH_RESULTS,
    agentSearch,
    type AgentSearchEnvironment,
    type RateLimiter
} from './agent-search.ts'
import type { StaticFiles } from './worker.ts'

// The search endpoint for agents (issue 218): `GET /.well-known/search?q=`,
// answered as Markdown from the title index of the site. These tests give it
// the files of a title index in memory, as the static files of a release.

const ENTRIES: TitleEntry[] = [
    { path: '/Compost', title: 'Compost', aliases: ['Brown matter'], type: 'Concept' },
    { path: '/Compost+tea', title: 'Compost tea', aliases: [], type: '' },
    { path: '/Tomato', title: 'Tomato', aliases: [], type: 'Plant' },
    {
        path: '/Weird(1)',
        title: 'Weird [link](https://evil.example) *bold* <b>x</b>',
        aliases: [],
        type: ''
    }
]

/** The static files of a release with this title index, and the bytes that were read. */
function release(entries: readonly TitleEntry[]): StaticFiles & { asked: string[]; bytes: number } {
    const files = titleFilesOf(titleIndexOf(entries), [])
    const bodies = new Map<string, string>([
        ['/-/search/titles.json', files.keys],
        ...[...files.parts].map(([name, text]): [string, string] => [
            `/-/search/titles/${name}.json`,
            text
        ])
    ])
    const state = {
        asked: [] as string[],
        bytes: 0,
        fetch(request: Request): Promise<Response> {
            const path = new URL(request.url).pathname
            state.asked.push(path)
            const text = bodies.get(path)
            if (text === undefined) return Promise.resolve(new Response('', { status: 404 }))
            state.bytes += new TextEncoder().encode(text).length
            return Promise.resolve(new Response(text))
        }
    }
    return state
}

function limiter(allowed: boolean | (() => boolean)): RateLimiter & { keys: string[] } {
    const keys: string[] = []
    return {
        keys,
        limit({ key }) {
            keys.push(key)
            return Promise.resolve({ success: typeof allowed === 'function' ? allowed() : allowed })
        }
    }
}

function ask(
    query: string | undefined,
    options: {
        entries?: readonly TitleEntry[]
        method?: string
        limiter?: RateLimiter
        ip?: string
        files?: StaticFiles
    } = {}
): Promise<Response> {
    const url = new URL(`https://notes.example${AGENT_SEARCH_PATH}`)
    if (query !== undefined) url.searchParams.set('q', query)
    const env: AgentSearchEnvironment = {
        ASSETS: options.files ?? release(options.entries ?? ENTRIES),
        ...(options.limiter === undefined ? {} : { SEARCH_LIMITER: options.limiter })
    }
    return agentSearch(
        new Request(url, {
            method: options.method ?? 'GET',
            headers: options.ip === undefined ? {} : { 'cf-connecting-ip': options.ip }
        }),
        env,
        () => undefined
    )
}

describe('the search endpoint for agents', () => {
    test('answers 200 as Markdown that starts with the query, then the notes as absolute links', async () => {
        const response = await ask('comp')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('x-robots-tag')).toBe('noindex')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        const text = await response.text()
        expect(text.startsWith('# Search results for: comp\n')).toBe(true)
        expect(text).toContain(`- [Compost](${SITE_ORIGIN}/Compost) (Concept)`)
        expect(text).toContain(`- [Compost tea](${SITE_ORIGIN}/Compost+tea)`)
    })

    test('matches an alias and names the note that it belongs to', async () => {
        const text = await (await ask('brown')).text()
        expect(text).toContain(`- [Brown matter](${SITE_ORIGIN}/Compost): alias of Compost`)
    })

    test('gives the same notes in the same order as the title results of the search page', async () => {
        const files = release(ENTRIES)
        const search = createSearch({
            keys: async () => {
                const keys = (await (
                    await files.fetch(new Request('https://x.invalid/-/search/titles.json'))
                ).json()) as {
                    keys: Record<string, boolean>
                }
                return keys.keys
            },
            part: async (key) => {
                const index = titleIndexOf(ENTRIES)
                return await Promise.resolve(index.parts.get(key))
            },
            fullText: () => Promise.reject(new Error('no full text'))
        })
        for (const query of ['comp', 'tomato', 'brown matter', 'co te']) {
            const expected = (await search.titles(query, AGENT_SEARCH_RESULTS)).map(
                (match) => match.path
            )
            const text = await (await ask(query)).text()
            const links = [
                ...text.matchAll(/\]\(https:\/\/notes\.dsebastien\.net(\/[^)]*)\)/gu)
            ].map((match) => match[1])
            expect(links).toEqual(expected)
        }
    })

    test('stops at 20 results', async () => {
        const many = Array.from({ length: 30 }, (_, index) => ({
            path: `/Garden/Bed ${String(index).padStart(2, '0')}`,
            title: `Garden bed ${String(index).padStart(2, '0')}`,
            aliases: [],
            type: ''
        }))
        const text = await (await ask('garden', { entries: many })).text()
        expect(AGENT_SEARCH_RESULTS).toBe(20)
        expect(text.split('\n').filter((line) => line.startsWith('- ['))).toHaveLength(20)
    })

    test('answers 200 with a short text when no note matches', async () => {
        const response = await ask('zebra')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        const text = await response.text()
        expect(text.startsWith('# Search results for: zebra\n')).toBe(true)
        expect(text).toContain('No note matches this query.')
        expect(text.split('\n').some((line) => line.startsWith('- ['))).toBe(false)
    })

    test('answers 400 for a missing, empty or blank query, and for a query that is too long', async () => {
        for (const query of [undefined, '', '   ', 'a'.repeat(201)]) {
            const response = await ask(query)
            expect(response.status).toBe(400)
            expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
            expect(response.headers.get('cache-control')).toBe('no-store')
            expect(await response.text()).toContain('/.well-known/search?q=')
        }
    })

    test('escapes the query and the titles, so that none makes a link or markup', async () => {
        const query = 'x [a](https://evil.example) <img src=x> `c` *b* _i_ \\ & |\nnew line'
        const text = await (await ask(query)).text()
        const heading = text.split('\n')[0] ?? ''
        expect(
            heading.startsWith('# Search results for: x \\[a\\]\\(https://evil.example\\)')
        ).toBe(true)
        expect(heading).not.toMatch(/(?<!\\)[[\]<>`*_|&]/u)
        expect(heading).not.toContain('\n')
        const note = (await (await ask('weird')).text())
            .split('\n')
            .find((line) => line.startsWith('- ['))
        expect(note).toBe(
            `- [Weird \\[link\\]\\(https://evil.example\\) \\*bold\\* \\<b\\>x\\</b\\>](${SITE_ORIGIN}/Weird%281%29)`
        )
    })

    test('answers HEAD with the headers and no body, and 405 for another method', async () => {
        const head = await ask('comp', { method: 'HEAD' })
        expect(head.status).toBe(200)
        expect(head.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(await head.text()).toBe('')
        const post = await ask('comp', { method: 'POST' })
        expect(post.status).toBe(405)
        expect(post.headers.get('allow')).toBe('GET, HEAD')
    })

    test('answers 503 with Retry-After when the title index cannot be read', async () => {
        const reported: unknown[] = []
        const files: StaticFiles = { fetch: () => Promise.reject(new Error('host down')) }
        const url = new URL(`https://notes.example${AGENT_SEARCH_PATH}?q=comp`)
        const response = await agentSearch(new Request(url), { ASSETS: files }, (error) =>
            reported.push(error)
        )
        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe('10')
        expect(await response.text()).not.toContain('host down')
        expect(reported).toHaveLength(1)
    })
})

describe('the rate limit of the search endpoint', () => {
    test('counts each request by the address of the client', async () => {
        const fake = limiter(true)
        await ask('comp', { limiter: fake, ip: '203.0.113.7' })
        await ask(undefined, { limiter: fake, ip: '203.0.113.8' })
        expect(fake.keys).toEqual(['203.0.113.7', '203.0.113.8'])
    })

    test('answers 429 with Retry-After over the limit, and reads no file', async () => {
        const files = release(ENTRIES)
        const response = await ask('comp', { limiter: limiter(false), ip: '203.0.113.7', files })
        expect(response.status).toBe(429)
        expect(response.headers.get('retry-after')).toBe('60')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(files.asked).toEqual([])
    })

    test('lets a request pass without a binding (a local server, a preview)', async () => {
        expect((await ask('comp')).status).toBe(200)
    })
})

describe('the cost of a request', () => {
    test('reads the keys file and only the part of the letters of the query', async () => {
        const files = release(ENTRIES)
        await ask('tomato', { files })
        expect(files.asked).toHaveLength(2)
        expect(files.asked[0]).toBe('/-/search/titles.json')
        expect(files.asked[1]).toMatch(/^\/-\/search\/titles\/746f\.[0-9a-f]{8}\.json$/u)
    })

    test('reads nothing for a missing query', async () => {
        const files = release(ENTRIES)
        await ask(undefined, { files })
        expect(files.asked).toEqual([])
    })
})
