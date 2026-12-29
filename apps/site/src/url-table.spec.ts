import { describe, expect, test } from 'bun:test'
import {
    checkNotModified,
    checkUrlCase,
    checkUrlTable,
    isRealHost,
    readUrlTable,
    type Ask,
    type UrlCase,
    type UrlTableSite
} from './url-table.ts'

// The check of a case of the URL table, with hosts in memory: a right answer
// gives no finding, and each wrong part of an answer gives one. The table
// itself runs on a built site in `urls-page.spec.ts`.

const site: UrlTableSite = {
    table: {
        notes: [{ path: 'Welcome.md', aliases: [] }],
        removed: [{ path: '10 Garden/Rain barrel.md', aliases: ['Water butt'] }],
        cases: []
    },
    markdownOf: () => Promise.resolve('# Welcome\n')
}

/** A host that gives one answer per path. */
function host(answers: Record<string, () => Response>): Ask {
    return (path) => Promise.resolve(answers[path]?.() ?? new Response(null, { status: 599 }))
}

const html = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
    new Response(body, {
        status,
        headers: { 'content-type': 'text/html; charset=utf-8', ...headers }
    })

const page = (path: string): Response =>
    html(`<link rel="canonical" href="https://notes.dsebastien.net${path}">`)

const NEVER_KEPT = { 'cache-control': 'no-store', 'vary': 'Accept' }

describe('the check of a page', () => {
    const entry: UrlCase = {
        name: 'a page',
        request: '/Welcome',
        status: 200,
        canonical: '/Welcome'
    }

    test('has no finding for the page with its canonical link', async () => {
        expect(
            await checkUrlCase(entry, host({ '/Welcome': () => page('/Welcome') }), site)
        ).toEqual([])
    })

    test('names a wrong status, a wrong type and a wrong canonical link', async () => {
        const wrong = host({
            '/Welcome': () =>
                new Response('<link rel="canonical" href="https://other.example/Welcome">', {
                    status: 404,
                    headers: { 'content-type': 'text/plain' }
                })
        })
        expect(await checkUrlCase(entry, wrong, site)).toEqual([
            'status: expected 200, got 404',
            'content-type: expected "text/html; charset=utf-8", got "text/plain"',
            'canonical link: expected "https://notes.dsebastien.net/Welcome", got "https://other.example/Welcome"'
        ])
    })
})

describe('the check of a redirect', () => {
    const entry: UrlCase = {
        name: 'small letters',
        request: '/welcome',
        status: 301,
        location: '/Welcome',
        cacheControl: 'public, max-age=3600'
    }
    const redirect = (location: string, cacheControl: string): Response =>
        new Response(null, { status: 301, headers: { location, 'cache-control': cacheControl } })

    test('has no finding for one hop to a page', async () => {
        const right = host({
            '/welcome': () => redirect('/Welcome', 'public, max-age=3600'),
            '/Welcome': () => page('/Welcome')
        })
        expect(await checkUrlCase(entry, right, site)).toEqual([])
    })

    test('names a wrong target, a wrong cache time and a second hop', async () => {
        const wrong = host({
            '/welcome': () => redirect('/Welcome/', 'no-store'),
            '/Welcome': () => redirect('/welcome', 'no-store')
        })
        expect(await checkUrlCase(entry, wrong, site)).toEqual([
            'location: expected "/Welcome", got "/Welcome/"',
            'cache-control: expected "public, max-age=3600", got "no-store"',
            'status of the target: expected 200, got 301',
            'canonical link of the target: expected "https://notes.dsebastien.net/Welcome", got undefined'
        ])
    })
})

describe('the check of an error answer', () => {
    const gone: UrlCase = { name: 'gone', request: '/10+Garden/Rain+barrel', status: 410 }

    test('has no finding for the gone page, never kept', async () => {
        const right = host({
            '/10+Garden/Rain+barrel': () => html('<h1>This note was removed</h1>', 410, NEVER_KEPT)
        })
        expect(await checkUrlCase(gone, right, site)).toEqual([])
    })

    test('names an answer that a cache keeps and a page that shows the removed note', async () => {
        const wrong = host({
            '/10+Garden/Rain+barrel': () => html('<h1>This note was removed</h1> Water butt', 410)
        })
        expect(await checkUrlCase(gone, wrong, site)).toEqual([
            'cache-control: expected "no-store", got null',
            'vary: expected "Accept", got null',
            'body: it names the removed note "Water butt"'
        ])
    })

    test('checks the short Markdown text of an agent with its suggestions', async () => {
        const entry: UrlCase = {
            name: 'a name of two notes',
            request: '/Mint',
            status: 404,
            format: 'markdown',
            accept: 'text/markdown',
            suggestions: ['/10+Garden/Mint', '/20+Kitchen/Mint']
        }
        const answer = (body: string) => (): Response =>
            new Response(body, {
                status: 404,
                headers: { 'content-type': 'text/markdown; charset=utf-8', ...NEVER_KEPT }
            })
        const right = host({
            '/Mint': answer('# Not found\n\n- /10+Garden/Mint\n- /20+Kitchen/Mint\n')
        })
        expect(await checkUrlCase(entry, right, site)).toEqual([])
        const wrong = host({ '/Mint': answer('Not found\n- /10+Garden/Mint\n') })
        expect(await checkUrlCase(entry, wrong, site)).toEqual([
            'body: it does not start with "# Not found\\n\\n"',
            'body: "- /20+Kitchen/Mint\\n" is missing'
        ])
    })
})

describe('the check of a file', () => {
    const entry: UrlCase = {
        name: 'the Markdown of a note',
        request: '/-/md/Welcome.md',
        status: 200,
        file: 'markdown:Welcome.md'
    }
    const KEPT = 'public, max-age=0, must-revalidate'
    const markdown = (body: string) => (): Response =>
        new Response(body, {
            headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': KEPT }
        })

    test('has no finding for the cleaned note of the content store', async () => {
        const right = host({ '/-/md/Welcome.md': markdown('# Welcome\n') })
        expect(await checkUrlCase(entry, right, site)).toEqual([])
    })

    test('names a body that is not the cleaned note', async () => {
        const wrong = host({ '/-/md/Welcome.md': markdown('# Other\n') })
        expect(await checkUrlCase(entry, wrong, site)).toEqual([
            'body: expected "# Welcome\\n", got "# Other\\n"'
        ])
    })

    // Issue 137: the plain Markdown path opens in the browser, its download form saves a file.
    test('names a file name on the plain Markdown path', async () => {
        const named = host({
            '/-/md/Welcome.md': () =>
                new Response('# Welcome\n', {
                    headers: {
                        'content-type': 'text/markdown; charset=utf-8',
                        'cache-control': KEPT,
                        'content-disposition': "attachment; filename*=UTF-8''Welcome.md"
                    }
                })
        })
        expect(await checkUrlCase(entry, named, site)).toEqual([
            `content-disposition: expected null, got "attachment; filename*=UTF-8''Welcome.md"`
        ])
    })

    test('names a download form without its file name, or kept by a cache', async () => {
        const download: UrlCase = {
            ...entry,
            request: '/-/md/Welcome.md?download=Welcome.md',
            disposition: "attachment; filename*=UTF-8''Welcome.md"
        }
        const unnamed = host({ '/-/md/Welcome.md?download=Welcome.md': markdown('# Welcome\n') })
        expect(await checkUrlCase(download, unnamed, site)).toEqual([
            `content-disposition: expected "attachment; filename*=UTF-8''Welcome.md", got null`,
            `cache-control: expected "no-store", got "${KEPT}"`
        ])
    })
})

// Issue 189: the file of a canvas, JSON Canvas 1.0, is always a file to save.
describe('the check of the file of a canvas', () => {
    const NAME = 'attachment; filename="Beds.canvas"; filename*=UTF-8\'\'Beds.canvas'
    const entry: UrlCase = {
        name: 'the file of a canvas',
        request: '/-/canvas-file/Beds.canvas',
        status: 200,
        file: 'canvas-file:Beds.canvas',
        disposition: NAME
    }
    const file =
        (body: string, headers: Record<string, string> = {}) =>
        (): Response =>
            new Response(body, {
                headers: {
                    'content-type': 'application/json; charset=utf-8',
                    'cache-control': 'no-store',
                    'content-disposition': NAME,
                    ...headers
                }
            })

    test('has no finding for a canvas to save', async () => {
        const right = host({ '/-/canvas-file/Beds.canvas': file('{"nodes":[],"edges":[]}') })
        expect(await checkUrlCase(entry, right, site)).toEqual([])
    })

    test('names a body that is no canvas, a file that opens in the browser, and a file that a cache keeps', async () => {
        const wrong = host({
            '/-/canvas-file/Beds.canvas': file('<h1>Beds</h1>', {
                'content-disposition': 'inline',
                'cache-control': 'public, max-age=0, must-revalidate'
            })
        })
        expect(await checkUrlCase(entry, wrong, site)).toEqual([
            `content-disposition: expected ${JSON.stringify(NAME)}, got "inline"`,
            'cache-control: expected "no-store", got "public, max-age=0, must-revalidate"',
            'body: it is not a canvas with a list of nodes and a list of edges'
        ])
    })
})

// URL-11: a note has two forms at its canonical URL, which the `Accept`
// header chooses; both say `Vary: Accept`, and each has a tag of its own.
describe('the check of the two forms of a note', () => {
    const KEPT = 'public, max-age=0, must-revalidate'
    const markdownForm: UrlCase = {
        name: 'a note asked as Markdown',
        request: '/Welcome',
        accept: 'text/markdown',
        status: 200,
        file: 'markdown:Welcome.md'
    }
    const pageForm: UrlCase = {
        name: 'a note asked by a browser',
        request: '/Welcome',
        status: 200,
        page: 'note:Welcome.md',
        canonical: '/Welcome'
    }
    const markdown = (headers: Record<string, string>, status = 200): Response =>
        new Response(status === 304 ? null : '# Welcome\n', {
            status,
            headers: {
                'content-type': 'text/markdown; charset=utf-8',
                'cache-control': KEPT,
                ...headers
            }
        })
    const notePage = (headers: Record<string, string>, status = 200): Response =>
        new Response(
            status === 304
                ? null
                : '<link rel="canonical" href="https://notes.dsebastien.net/Welcome">',
            {
                status,
                headers: {
                    'content-type': 'text/html; charset=utf-8',
                    'link': '</-/md/Welcome.md>; rel="alternate"; type="text/markdown"',
                    ...headers
                }
            }
        )
    // The links of the home page (issue 216).
    const HOME_LINKS =
        '</llms.txt>; rel="describedby"; type="text/plain", ' +
        '</sitemap.xml>; rel="sitemap"; type="application/xml", ' +
        '</.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/json", ' +
        '</-/mcp/server-card>; rel="service-desc"; type="application/mcp-server-card+json"'

    /**
     * A host that gives the form of the note that the `Accept` header asks
     * for, with the tag of each form, and 304 for the tag of the asked form.
     */
    const twoForms =
        (
            tags: { markdown: string; html: string },
            vary: Record<string, string> = { vary: 'Accept' }
        ): Ask =>
        (_path, headers = {}) => {
            const wantsMarkdown = headers['accept'] === 'text/markdown'
            const tag = wantsMarkdown ? tags.markdown : tags.html
            const status = headers['if-none-match'] === tag ? 304 : 200
            const answer = wantsMarkdown ? markdown : notePage
            return Promise.resolve(answer({ ...vary, etag: tag }, status))
        }

    test('has no finding for each form, with Vary', async () => {
        const ask = twoForms({ markdown: '"m"', html: '"h"' })
        expect(await checkUrlCase(markdownForm, ask, site)).toEqual([])
        expect(await checkUrlCase(pageForm, ask, site)).toEqual([])
    })

    test('names a form without Vary', async () => {
        const ask = twoForms({ markdown: '"m"', html: '"h"' }, {})
        expect(await checkUrlCase(markdownForm, ask, site)).toEqual([
            'vary: expected "Accept", got null'
        ])
        expect(await checkUrlCase(pageForm, ask, site)).toEqual([
            'vary: expected "Accept", got null'
        ])
    })

    test('names Vary on the Markdown path, and its lack on the home page (issue 215)', async () => {
        const path: UrlCase = { ...markdownForm, request: '/-/md/Welcome.md' }
        const home: UrlCase = {
            name: 'home',
            request: '/',
            status: 200,
            page: 'home',
            canonical: '/'
        }
        const ask: Ask = (asked) =>
            Promise.resolve(
                asked === '/'
                    ? html('<link rel="canonical" href="https://notes.dsebastien.net/">', 200, {
                          link: `</-/md/-/index.md>; rel="alternate"; type="text/markdown", ${HOME_LINKS}`
                      })
                    : markdown({ vary: 'Accept' })
            )
        expect(await checkUrlCase(path, ask, site)).toEqual(['vary: expected null, got "Accept"'])
        expect(await checkUrlCase(home, ask, site)).toEqual(['vary: expected "Accept", got null'])
    })

    // Issue 216: a page names its Markdown form in its Link header.
    test('names a page without the Link header of its Markdown form', async () => {
        const ask = twoForms({ markdown: '"m"', html: '"h"' }, { vary: 'Accept', link: '' })
        expect(await checkUrlCase(pageForm, ask, site)).toEqual([
            'link: expected "</-/md/Welcome.md>; rel=\\"alternate\\"; type=\\"text/markdown\\"", got ""'
        ])
    })

    // Issue 215: the Markdown form of a page that is no note.
    test('checks the Markdown form of a page that is no note: its headers and its parts', async () => {
        const form: UrlCase = {
            name: 'the home page asked as Markdown',
            request: '/',
            accept: 'text/markdown',
            status: 200,
            file: 'form:/',
            contains: ['# Home\n', '/llms.txt)']
        }
        const good = (): Response =>
            markdown({
                'vary': 'Accept',
                'x-robots-tag': 'noindex',
                'link': `<https://notes.dsebastien.net/>; rel="canonical", ${HOME_LINKS}`
            })
        expect(await checkUrlCase(form, () => Promise.resolve(good()), site)).toEqual([
            'body: "# Home\\n" is missing',
            'body: "/llms.txt)" is missing'
        ])
        expect(
            await checkUrlCase(
                { ...form, contains: ['# Welcome'] },
                () => Promise.resolve(good()),
                site
            )
        ).toEqual([])
        const bare = markdown({})
        expect(
            await checkUrlCase({ ...form, contains: [] }, () => Promise.resolve(bare), site)
        ).toEqual([
            'x-robots-tag: expected "noindex", got null',
            `link: expected ${JSON.stringify(`<https://notes.dsebastien.net/>; rel="canonical", ${HOME_LINKS}`)}, got null`,
            'vary: expected "Accept", got null'
        ])
    })

    // URL-18: each form answers 304 to its own tag.
    test('has no finding for a 304 of each form, with its own tag', async () => {
        const ask = twoForms({ markdown: 'W/"m"', html: '"h"' })
        for (const entry of [markdownForm, pageForm]) {
            expect(await checkUrlCase({ ...entry, notModified: true }, ask, site)).toEqual([])
        }
    })

    test('names two forms with one tag, and a form that never answers 304', async () => {
        const shared = twoForms({ markdown: '"t"', html: '"t"' })
        expect(await checkUrlCase({ ...markdownForm, notModified: true }, shared, site)).toEqual([
            'etag: the other form has the same tag "\\"t\\""',
            'asked with the tag of the other form: expected 200, got 304'
        ])
        const always: Ask = (path, headers = {}) => {
            const { 'if-none-match': _, ...rest } = headers
            return twoForms({ markdown: '"m"', html: '"h"' })(path, rest)
        }
        expect(await checkUrlCase({ ...pageForm, notModified: true }, always, site)).toEqual([
            'asked with its tag: expected 304 with no body, got 200 with a body'
        ])
    })
})

describe('the check of the whole table', () => {
    const cases: UrlCase[] = [
        { name: 'a page', request: '/Welcome', status: 200, canonical: '/Welcome' },
        { name: 'another page', request: '/Mint', status: 200, canonical: '/Mint' },
        { name: 'a third page', request: '/Sage', status: 200, canonical: '/Sage' }
    ]
    const whole: UrlTableSite = { ...site, table: { ...site.table, cases } }

    test('gives only the cases with a finding, also for a host that gives no answer', async () => {
        const ask: Ask = (path) => {
            if (path === '/Sage') {
                return Promise.reject(new Error('connection refused'))
            }
            return Promise.resolve(path === '/Welcome' ? page('/Welcome') : html('', 404))
        }
        expect(await checkUrlTable(ask, whole)).toEqual([
            {
                name: 'another page',
                request: '/Mint',
                findings: [
                    'status: expected 200, got 404',
                    'canonical link: expected "https://notes.dsebastien.net/Mint", got undefined'
                ]
            },
            { name: 'a third page', request: '/Sage', findings: ['no answer: connection refused'] }
        ])
    })
})

describe('the check of a file that did not change', () => {
    /** A host that knows conditional requests, or not. */
    const hostOf =
        (conditional: boolean, tag: string | null = 'W/"v1"'): Ask =>
        (_path, headers = {}) =>
            Promise.resolve(
                conditional && headers['if-none-match'] === tag
                    ? new Response(null, { status: 304 })
                    : new Response('page', tag === null ? {} : { headers: { etag: tag } })
            )

    test('has no finding for a host that answers 304 for the tag, also a weak one', async () => {
        expect(await checkNotModified('/Welcome', hostOf(true))).toEqual([])
    })

    test('names a host that gives the whole file again', async () => {
        expect(await checkNotModified('/Welcome', hostOf(false))).toEqual([
            '/Welcome asked with its tag: expected 304 with no body, got 200 with 4 characters'
        ])
    })

    test('names a file with no tag', async () => {
        expect(await checkNotModified('/Welcome', hostOf(true, null))).toEqual([
            '/Welcome: expected 200 with a tag, got 200 and the tag null'
        ])
    })
})

describe('the check of an answer of the edge of a real host (R87)', () => {
    const entry: UrlCase = {
        name: 'a percent sign that is not encoded',
        request: '/100%+rye+bread',
        status: 404,
        suggestions: [],
        realHost: { status: 400 }
    }
    const edge = host({
        '/100%+rye+bread': () =>
            new Response('<center><h1>400 Bad Request</h1></center>', {
                status: 400,
                headers: { 'content-type': 'text/html' }
            })
    })
    const notFound = host({
        '/100%+rye+bread': () => html('<h1>Not found</h1>', 404, NEVER_KEPT)
    })

    test('accepts the answer of the edge on a real host only', async () => {
        expect(await checkUrlCase(entry, edge, site, { realHost: true })).toEqual([])
        expect(await checkUrlCase(entry, edge, site)).toContain('status: expected 404, got 400')
    })

    test('keeps the not found page of the site on the local server and the Worker', async () => {
        expect(await checkUrlCase(entry, notFound, site)).toEqual([])
    })

    test('names the page of the site on a real host: the edge did not answer', async () => {
        expect(await checkUrlCase(entry, notFound, site, { realHost: true })).toEqual([
            'status: expected 400, got 404',
            'body: it is the not found page of the site, not the answer of the edge'
        ])
    })

    test('is the one case of the table with an answer of the edge', async () => {
        const table = await readUrlTable()
        expect(
            table.cases
                .filter((each) => each.realHost !== undefined)
                .map((each) => [each.request, each.status, each.realHost?.status])
        ).toEqual([['/100%+rye+bread', 404, 400]])
    })
})

describe('a real host by its address', () => {
    test('is any host that is not on this machine', () => {
        expect(isRealHost('https://notes-preview.dsebastien.net')).toBe(true)
        expect(isRealHost('http://192.0.2.10:8080/')).toBe(true)
        expect(isRealHost('https://127.0.0.1.nip.io/')).toBe(true)
        expect(isRealHost('https://127.example.com/')).toBe(true)
    })

    test('is not the plain server or a local runtime of the host', () => {
        for (const base of [
            'http://127.0.0.1:4321/',
            'http://127.8.0.1:9',
            'http://localhost:8787',
            'http://LOCALHOST.:8787',
            'http://site.localhost:8787',
            'http://0.0.0.0:4321',
            'http://[::1]:8787'
        ]) {
            expect(isRealHost(base)).toBe(false)
        }
    })
})
