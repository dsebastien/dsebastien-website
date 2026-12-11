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
            heading.startsWith('# Search results for: x \\[a\\]\\(https\\://evil.example\\)')
        ).toBe(true)
        expect(heading).not.toMatch(/(?<!\\)[[\]<>`*_|&]/u)
        expect(heading).not.toContain('\n')
        const note = (await (await ask('weird')).text())
            .split('\n')
            .find((line) => line.startsWith('- ['))
        expect(note).toBe(
            `- [Weird \\[link\\]\\(https\\://evil.example\\) \\*bold\\* \\<b\\>x\\</b\\>](${SITE_ORIGIN}/Weird%281%29)`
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

/** The first line of an answer, which holds the query. */
async function headingOf(query: string): Promise<string> {
    return (await (await ask(query)).text()).split('\n')[0] ?? ''
}

/** The line of the first note of an answer. */
async function firstNote(query: string, entries: readonly TitleEntry[]): Promise<string> {
    const text = await (await ask(query, { entries })).text()
    return text.split('\n').find((line) => line.startsWith('- [')) ?? ''
}

const AUTOLINKS = ['https://evil.com/x', 'http://evil.com', 'www.evil.com', 'a@b.co']

/** A link of GFM in the way that a reader sees it: the signs that start an autolink, unescaped. */
function hasAutolink(line: string): boolean {
    return (
        /(?<!\\)(?:https?|ftp):\/\//iu.test(line.replaceAll('\\:', '')) ||
        /(?<![\\\w])www\./iu.test(line) ||
        /[\w.+-]+(?<!\\)@[\w-]+\./u.test(line)
    )
}

describe('the autolinks of the escaped text (issue 218, review)', () => {
    test('are broken in the query', async () => {
        for (const query of AUTOLINKS) {
            const heading = await headingOf(query)
            const prefix = '# Search results for: '
            expect(heading.startsWith(prefix)).toBe(true)
            const shown = heading.slice(prefix.length)
            expect(hasAutolink(shown)).toBe(false)
            expect(shown).not.toContain('www.')
            expect(shown).not.toMatch(/(?<!\\)[:@]/u)
        }
    })

    test('are broken in a title and in an alias', async () => {
        const entries = AUTOLINKS.map((text, index) => ({
            path: `/Note${String(index)}`,
            title: `Probe ${text}`,
            aliases: [`Other ${text}`],
            type: ''
        }))
        const rows = [
            ...(await (await ask('probe', { entries })).text()).split('\n'),
            ...(await (await ask('other', { entries })).text()).split('\n')
        ].filter((line) => line.startsWith('- ['))
        expect(rows.length).toBe(AUTOLINKS.length * 2)
        for (const line of rows) {
            const label = line.slice(0, line.indexOf('](https://notes.dsebastien.net/'))
            expect(hasAutolink(label)).toBe(false)
            expect(label).not.toMatch(/(?<!\\)[:@]/u)
            expect(label).not.toContain('www.')
        }
    })
})

describe('the invisible characters of the escaped text (issue 218, review)', () => {
    const MARKS = '\u202e\u200b\u2066\u2067\u2068\u2069\ufeff'

    test('go from the query, but a joiner of an emoji stays', async () => {
        const heading = await headingOf(`a${MARKS}b \u{1F468}\u200d\u{1F469}`)
        expect(heading).toBe('# Search results for: ab \u{1F468}\u200d\u{1F469}')
    })

    test('go from a title and an alias', async () => {
        const entries: TitleEntry[] = [
            {
                path: '/Odd',
                title: `Odd${MARKS} title`,
                aliases: [`Strange${MARKS} alias`],
                type: `Ty${MARKS}pe`
            }
        ]
        expect(await firstNote('odd', entries)).toBe(`- [Odd title](${SITE_ORIGIN}/Odd) (Type)`)
        expect(await firstNote('strange', entries)).toBe(
            `- [Strange alias](${SITE_ORIGIN}/Odd): alias of Odd title (Type)`
        )
    })
})

describe('the key of the rate limit (issue 218, review)', () => {
    test('is the /64 prefix of an IPv6 address, in a form that does not depend on its writing', async () => {
        const fake = limiter(true)
        for (const ip of [
            '2001:db8:1:2:3:4:5:6',
            '2001:0DB8:0001:0002::ffff',
            '2001:db8:1:2::',
            '2001:db8:1:3::1'
        ]) {
            await ask('comp', { limiter: fake, ip })
        }
        expect(fake.keys).toEqual([
            '2001:db8:1:2::/64',
            '2001:db8:1:2::/64',
            '2001:db8:1:2::/64',
            '2001:db8:1:3::/64'
        ])
    })

    test('is the whole address for IPv4, and the IPv4 of a mapped address', async () => {
        const fake = limiter(true)
        await ask('comp', { limiter: fake, ip: '203.0.113.7' })
        await ask('comp', { limiter: fake, ip: '::ffff:203.0.113.7' })
        expect(fake.keys).toEqual(['203.0.113.7', '203.0.113.7'])
    })

    test('answers 400 without the address, and never shares a key', async () => {
        const fake = limiter(true)
        const files = release(ENTRIES)
        const response = await ask('comp', { limiter: fake, files })
        expect(response.status).toBe(400)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(await response.text()).toContain('client address')
        expect(fake.keys).toEqual([])
        expect(files.asked).toEqual([])
        expect((await ask('comp', { limiter: fake, ip: 'not an address' })).status).toBe(400)
    })

    test('counts a HEAD request too', async () => {
        const fake = limiter(true)
        await ask('comp', { limiter: fake, ip: '203.0.113.7', method: 'HEAD' })
        expect(fake.keys).toEqual(['203.0.113.7'])
    })
})

describe('the cache of the answers (issue 218, review)', () => {
    test('says no-store for every status', async () => {
        const down: StaticFiles = { fetch: () => Promise.reject(new Error('down')) }
        const answers = [
            await ask('comp'),
            await ask('zebra'),
            await ask(undefined),
            await ask('comp', { method: 'POST' }),
            await ask('comp', { limiter: limiter(false), ip: '203.0.113.7' }),
            await ask('comp', { files: down }),
            await ask('comp', { method: 'HEAD' })
        ]
        expect(answers.map((response) => response.status)).toEqual([
            200, 200, 400, 405, 429, 503, 200
        ])
        for (const response of answers) {
            expect(response.headers.get('cache-control')).toBe('no-store')
        }
    })
})

describe('the query of the request (issue 218, review)', () => {
    const at = (search: string): Promise<Response> =>
        agentSearch(
            new Request(`https://notes.example${AGENT_SEARCH_PATH}${search}`),
            { ASSETS: release(ENTRIES) },
            () => undefined
        )

    test('accepts 200 code points of astral characters and refuses 201', async () => {
        expect((await ask('\u{1F600}'.repeat(200))).status).toBe(200)
        expect((await ask('\u{1F600}'.repeat(201))).status).toBe(400)
    })

    test('reads a plus and a percent-encoding as a space and as the character', async () => {
        expect((await (await at('?q=brown+matter')).text()).split('\n')[0]).toBe(
            '# Search results for: brown matter'
        )
        const text = await (await at('?q=%42rown%20matter')).text()
        expect(text.split('\n')[0]).toBe('# Search results for: Brown matter')
        expect(text).toContain(`[Brown matter](${SITE_ORIGIN}/Compost)`)
    })

    test('uses the first of a repeated q', async () => {
        const text = await (await at('?q=tomato&q=compost')).text()
        expect(text.split('\n')[0]).toBe('# Search results for: tomato')
        expect(text).toContain('[Tomato]')
        expect(text).not.toContain('[Compost]')
    })

    test('answers 400 for a malformed percent-encoding of nothing: an empty q', async () => {
        expect((await at('?q=')).status).toBe(400)
        expect((await at('?q=%20%20')).status).toBe(400)
    })
})

describe('the escapes of a title (issue 218, review)', () => {
    test('keep a bracket, a link, a tag, a line break and an entity as text', async () => {
        const entries: TitleEntry[] = [
            {
                path: '/Mixed',
                title: 'Mixed [a](b) <img src=x onerror=y>\r\nsecond &amp; &#35; line',
                aliases: ['Mixed alias ![i](j)\n- [k](l)'],
                type: ''
            }
        ]
        const line = await firstNote('mixed', entries)
        expect(line).toBe(
            `- [Mixed \\[a\\]\\(b\\) \\<img src=x onerror=y\\> second \\&amp; \\&\\#35; line](${SITE_ORIGIN}/Mixed)`
        )
        const alias = (await (await ask('alias', { entries })).text()).split('\n')
        expect(alias.filter((row) => row.startsWith('- ['))).toEqual([
            `- [Mixed alias \\!\\[i\\]\\(j\\) - \\[k\\]\\(l\\)](${SITE_ORIGIN}/Mixed): alias of Mixed \\[a\\]\\(b\\) \\<img src=x onerror=y\\> second \\&amp; \\&\\#35; line`
        ])
    })
})
