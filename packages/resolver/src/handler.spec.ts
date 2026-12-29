import { describe, expect, test } from 'bun:test'
import {
    brotliCopyOf,
    failureResponse,
    siteHandler,
    type Release,
    type StoredFile
} from './handler.ts'
import { resolve } from './resolver.ts'
import { resolverMapOf, type SiteFiles } from './site.ts'
import { FILE_POLICY, WORKER_POLICY } from './security.ts'
import {
    AI_CATALOG_PATH,
    MANIFEST_PATH,
    MCP_SERVER_CARD_PATH,
    OFFLINE_PATH,
    SERVICE_WORKER_PATH,
    SITE_ORIGIN
} from './url.ts'
import { variantKey, variantPath } from './variants.ts'

// The answer of a request (HOST-02 of the spec, issue 21): one handler that
// knows no host, with the files of a release and of the attachment storage
// behind a port. The plain local server and the Worker are adapters of it.
// These tests give it a release in memory.

const ORIGIN = 'https://notes.example'

const FILES: SiteFiles = {
    home: 'index.html',
    notFound: '404.html',
    gone: '410.html',
    robots: 'robots.txt',
    icon: 'favicon.ico',
    page: (path) => `page/${path}.html`,
    markdown: (path) => `-/md/${path}`,
    folder: (path) => `folder/${path}.html`,
    choice: (paths) => `choice/${paths.join('+')}.html`
}

const KEY = 'ab'.repeat(32)
const PHOTO = `/-/attachments/${KEY}/photo.png`

const map = resolverMapOf(
    [
        { path: 'Welcome.md', aliases: [] },
        { path: '10 Garden/Compost basics.md', aliases: ['Compost'] }
    ],
    // The Markdown form of the home page (issue 215).
    {
        ...FILES,
        homeMarkdown: '-/home.md',
        // The files by which an agent finds the MCP server (issue 23).
        root: { [AI_CATALOG_PATH]: { file: '-/ai-catalog.json', type: 'ai-catalog' } },
        generated: {
            [MCP_SERVER_CARD_PATH]: { file: '-/mcp-server-card.json', type: 'server-card' }
        }
    },
    { [PHOTO]: KEY, [`/-/attachments/${KEY}/plan.pdf`]: KEY },
    { '/-/types/movies': 'types/movies.html', '/-/search': 'search.html' },
    [{ path: '10 Garden/Rain barrel.md', aliases: [] }]
)

/** A stored file with a text, and a tag from its text. */
function stored(text: string, tag = `"${text.length.toString(16)}"`): StoredFile {
    const bytes = new TextEncoder().encode(text)
    return {
        size: bytes.length,
        tag,
        read: (range) => (range === undefined ? bytes : bytes.slice(range.start, range.end + 1))
    }
}

/** A release in memory: every file of the map, with its name as its text. */
function release(overrides: Partial<Release> = {}): Release {
    return {
        map,
        file: (name) => Promise.resolve(stored(`file ${name}`)),
        asset: (path) =>
            Promise.resolve(path === '/_astro/site.css' ? stored('body{}') : undefined),
        attachment: (key) => Promise.resolve(key === KEY ? stored('0123456789') : undefined),
        serverErrorPage: '<h1>Server error</h1>',
        ...overrides
    }
}

function get(
    path: string,
    headers: Record<string, string> = {},
    overrides: Partial<Release> = {}
): Promise<Response> {
    return siteHandler(release(overrides))(new Request(`${ORIGIN}${path}`, { headers }))
}

describe('a page', () => {
    test('is the file that the resolver map names, as HTML that a client checks again', async () => {
        const response = await get('/Welcome')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        expect(response.headers.get('etag')).toBe('"19"')
        expect(await response.text()).toBe('file page/Welcome.md.html')
    })

    // URL-18: an unchanged page answers 304 to a conditional request.
    test('answers 304 with no body when the request names its tag', async () => {
        const response = await get('/Welcome', { 'if-none-match': 'W/"x", "19"' })
        expect(response.status).toBe(304)
        expect(response.headers.get('etag')).toBe('"19"')
        expect(await response.text()).toBe('')
        expect((await get('/Welcome', { 'if-none-match': '"another"' })).status).toBe(200)
    })

    // A host or a proxy that compresses a page makes its tag weak, and a
    // client can ask for any version (RFC 9110, section 13.1.2).
    test.each(['W/"19"', '*', '"a", W/"19"'])(
        'answers 304 for the weak form of its tag: %s',
        async (wanted) => {
            expect((await get('/Welcome', { 'if-none-match': wanted })).status).toBe(304)
        }
    )

    test('answers 304 when the host gives a weak tag and the request names its strong form', async () => {
        const weak = { file: () => Promise.resolve(stored('page', 'W/"abc"')) }
        expect((await get('/Welcome', { 'if-none-match': '"abc"' }, weak)).status).toBe(304)
        expect((await get('/Welcome', { 'if-none-match': '"abcd"' }, weak)).status).toBe(200)
    })

    // Issue 117: the header is read by its quoted tags, not cut at each comma.
    test.each(['"a,b"', '"x", "a,b"', 'W/"a,b"', '"x",W/"a,b" , "y"'])(
        'answers 304 for a tag that holds a comma: %s',
        async (wanted) => {
            const comma = { file: () => Promise.resolve(stored('page', '"a,b"')) }
            expect((await get('/Welcome', { 'if-none-match': wanted }, comma)).status).toBe(304)
        }
    )

    test.each(['"a"', '"b"', '"a", "b"', 'a,b'])(
        'does not answer 304 for a part of a tag that holds a comma: %s',
        async (wanted) => {
            const comma = { file: () => Promise.resolve(stored('page', '"a,b"')) }
            expect((await get('/Welcome', { 'if-none-match': wanted }, comma)).status).toBe(200)
        }
    )

    // A header that is not a list of quoted tags names no tag; `*` counts only as the whole header.
    test.each(['foo*bar', '"x"*', 'x"abc"', 'w/"abc"', '"x", *', '"abc" x'])(
        'does not answer 304 for a header that is not a list of tags: %s',
        async (wanted) => {
            const plain = { file: () => Promise.resolve(stored('page', '"abc"')) }
            expect((await get('/Welcome', { 'if-none-match': wanted }, plain)).status).toBe(200)
        }
    )

    test('has no tag and never answers 304 when the host gives none', async () => {
        const untagged = {
            file: () => {
                const { tag: _tag, ...rest } = stored('page')
                return Promise.resolve(rest)
            }
        }
        const response = await get('/Welcome', { 'if-none-match': '""' }, untagged)
        expect(response.status).toBe(200)
        expect(response.headers.get('etag')).toBeNull()
        expect((await get('/Welcome', { 'if-none-match': '*' }, untagged)).status).toBe(200)
    })

    test('lets go of a file that it does not read', async () => {
        let discarded = 0
        const counted = {
            file: () =>
                Promise.resolve({
                    ...stored('page', '"p"'),
                    discard: () => {
                        discarded += 1
                    }
                })
        }
        await get('/Welcome', { 'if-none-match': '"p"' }, counted)
        expect(discarded).toBe(1)
        await (await get('/Welcome', {}, counted)).text()
        expect(discarded).toBe(1)
    })

    test('reads no byte of a file for a request of the headers only', async () => {
        let read = 0
        let discarded = 0
        const counted: Partial<Release> = {
            file: () =>
                Promise.resolve({
                    size: 4,
                    tag: '"p"',
                    read: () => {
                        read += 1
                        return 'page'
                    },
                    discard: () => {
                        discarded += 1
                    }
                })
        }
        const response = await siteHandler(release(counted))(
            new Request(`${ORIGIN}/Welcome`, { method: 'HEAD' })
        )
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(response.headers.get('etag')).toBe('"p"')
        expect(response.headers.get('content-length')).toBe('4')
        expect(await response.text()).toBe('')
        expect([read, discarded]).toEqual([0, 1])
    })

    test('is the same page with a query', async () => {
        const response = await get('/Welcome?utm_source=letter')
        expect(response.status).toBe(200)
        expect(await response.text()).toBe('file page/Welcome.md.html')
    })
})

describe('a file of the site that is not a page', () => {
    test('is Markdown for the Markdown of a note', async () => {
        const response = await get('/-/md/Welcome.md')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        expect(await response.text()).toBe('file -/md/Welcome.md')
    })

    // IDX-16: the Markdown form stays out of the index and names its page.
    test('says noindex for the Markdown of a note, with a canonical link to its page', async () => {
        for (const path of ['/-/md/Welcome.md', '/-/md/10+Garden/Compost+basics.md']) {
            const response = await get(path)
            expect(response.headers.get('x-robots-tag')).toBe('noindex')
            expect(response.headers.get('link')).toBe(
                `<${new URL(path.slice('/-/md'.length, -'.md'.length), SITE_ORIGIN).href}>; rel="canonical"`
            )
        }
        const head = await siteHandler(release())(
            new Request(`${ORIGIN}/-/md/Welcome.md`, { method: 'HEAD' })
        )
        expect(head.headers.get('x-robots-tag')).toBe('noindex')
    })

    test('opens in the browser at its Markdown path, with no file name', async () => {
        for (const path of ['/-/md/Welcome.md', '/-/md/Welcome.md?ref=letter']) {
            const response = await get(path)
            expect(response.headers.get('content-disposition')).toBeNull()
            expect(response.headers.get('vary')).toBeNull()
        }
    })

    // Issue 137: the download form of the Markdown of a note.
    test('is a download with the asked file name, and the same bytes, in its download form', async () => {
        const plain = await get('/-/md/10+Garden/Compost+basics.md')
        const download = await get(
            '/-/md/10+Garden/Compost+basics.md?download=Compost%20%C3%A0%20faire%3F.md'
        )
        expect(download.status).toBe(200)
        expect(download.headers.get('content-disposition')).toBe(
            'attachment; filename="Compost _ faire-.md"; ' +
                "filename*=UTF-8''Compost%20%C3%A0%20faire-.md"
        )
        expect(await download.text()).toBe(await plain.text())
        for (const name of [
            'content-type',
            'etag',
            'x-robots-tag',
            'link',
            'content-security-policy'
        ]) {
            expect(download.headers.get(name)).toBe(plain.headers.get(name))
        }
        const bare = await get('/-/md/10+Garden/Compost+basics.md?download')
        expect(bare.headers.get('content-disposition')).toBe(
            'attachment; filename="Compost basics.md"; filename*=UTF-8\'\'Compost%20basics.md'
        )
    })

    // A cache that ignores the query (U12) never keeps the download form, so
    // the plain path never gives a file to save.
    test('is never kept in its download form', async () => {
        const response = await get('/-/md/Welcome.md?download=Welcome.md')
        expect(response.headers.get('cache-control')).toBe('no-store')
    })

    test('answers 304 in its download form, with its file name', async () => {
        const response = await get('/-/md/Welcome.md?download=Welcome.md', {
            'if-none-match': '"14"'
        })
        expect(response.status).toBe(304)
        expect(response.headers.get('content-disposition')).toBe(
            'attachment; filename="Welcome.md"; filename*=UTF-8\'\'Welcome.md'
        )
    })

    test('is no download for another file of the site', async () => {
        const response = await get('/robots.txt?download=x.md')
        expect(response.headers.get('content-disposition')).toBeNull()
    })

    test('keeps the download through a redirect of the Markdown of a moved note', async () => {
        const moved = resolverMapOf(
            [{ path: 'Garden/One.md', aliases: [], formerPaths: ['Shed/Old.md'] }],
            FILES
        )
        const response = await get('/-/md/Shed/Old.md?download=One.md', {}, { map: moved })
        expect(response.status).toBe(301)
        expect(response.headers.get('location')).toBe('/-/md/Garden/One.md?download=One.md')
    })

    test('is XML for a sitemap, and plain text for the IndexNow key file', async () => {
        const root = resolverMapOf([], {
            ...FILES,
            root: {
                '/sitemap.xml': { file: 'sitemap.xml', type: 'xml' },
                '/0123abcd.txt': { file: '0123abcd.txt', type: 'text' }
            }
        })
        const sitemap = await get('/sitemap.xml', {}, { map: root })
        expect(sitemap.status).toBe(200)
        expect(sitemap.headers.get('content-type')).toBe('application/xml; charset=utf-8')
        expect(sitemap.headers.get('x-robots-tag')).toBeNull()
        const key = await get('/0123abcd.txt', {}, { map: root })
        expect(key.status).toBe(200)
        expect(key.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    })

    test('says nothing of the index for robots.txt and the icon', async () => {
        for (const path of ['/robots.txt', '/favicon.ico']) {
            const response = await get(path)
            expect(response.headers.get('x-robots-tag')).toBeNull()
            expect(response.headers.get('link')).toBeNull()
        }
    })

    test('is plain text for robots.txt', async () => {
        const response = await get('/robots.txt')
        expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
        expect(await response.text()).toBe('file robots.txt')
    })

    // Issue 133: a client that asks for the icon without a link gets it, and
    // checks it again at each use, as every file of the release.
    test('is an icon for favicon.ico, with its tag', async () => {
        const response = await get('/favicon.ico')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('image/x-icon')
        expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        expect(response.headers.get('etag')).toBe('"10"')
        expect(await response.text()).toBe('file favicon.ico')
        expect((await get('/favicon.ico', { 'if-none-match': '"10"' })).status).toBe(304)
    })
})

// Issue 109 (R118): the site as a PWA. The service worker and the manifest are
// files of the release under `/-/`, which the handler gives with their kinds.
describe('the files of the PWA', () => {
    const pwaMap = resolverMapOf([{ path: 'Welcome.md', aliases: [] }], {
        ...FILES,
        generated: {
            [SERVICE_WORKER_PATH]: { file: '-/sw.js', type: 'worker' },
            [MANIFEST_PATH]: { file: '-/manifest.webmanifest', type: 'manifest' }
        }
    })
    const pwa = (path: string, headers: Record<string, string> = {}): Promise<Response> =>
        get(path, headers, { map: pwaMap })

    test('the service worker is a script for the whole site, checked at each use', async () => {
        const response = await pwa(SERVICE_WORKER_PATH)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        expect(response.headers.get('service-worker-allowed')).toBe('/')
        expect(await response.text()).toBe('file -/sw.js')
        expect((await pwa(SERVICE_WORKER_PATH, { 'if-none-match': '"c"' })).status).toBe(304)
    })

    // The policy of the worker is the policy of what it fetches: its own host only.
    test('the service worker fetches from the site only', async () => {
        const response = await pwa(SERVICE_WORKER_PATH)
        expect(response.headers.get('content-security-policy')).toBe(WORKER_POLICY)
        expect(WORKER_POLICY).toBe("default-src 'self'")
    })

    test('the manifest is a web app manifest that runs nothing', async () => {
        const response = await pwa(MANIFEST_PATH)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe(
            'application/manifest+json; charset=utf-8'
        )
        expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        expect(response.headers.get('content-security-policy')).toBe(FILE_POLICY)
        expect(response.headers.get('service-worker-allowed')).toBeNull()
    })

    test('the paths are generated paths', () => {
        expect(SERVICE_WORKER_PATH).toBe('/-/sw.js')
        expect(MANIFEST_PATH).toBe('/-/manifest.webmanifest')
        expect(OFFLINE_PATH).toBe('/-/offline')
    })
})

// STORE-08: the record of the deployment says what is live. The deployment
// writes it after the build, so the resolver map never names it.
// URL-11: the canonical URL of a note gives the form that the `Accept`
// header prefers, and says that its answer varies with that header.
describe('a note on request', () => {
    const MARKDOWN = { accept: 'text/markdown' }
    const BROWSER = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }

    test('is its cleaned note, as at its Markdown path, for an agent that asks for Markdown', async () => {
        const plain = await get('/-/md/10+Garden/Compost+basics.md')
        const response = await get('/10+Garden/Compost+basics', MARKDOWN)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('vary')).toBe('Accept')
        expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
        expect(response.headers.get('content-disposition')).toBeNull()
        for (const header of ['x-robots-tag', 'link', 'content-security-policy']) {
            expect(response.headers.get(header)).toBe(plain.headers.get(header))
        }
        expect(await response.text()).toBe(await plain.text())
    })

    test('follows the weights of the header, and the header only', async () => {
        const formOf = async (headers: Record<string, string>): Promise<string | null> =>
            (await get('/Welcome', headers)).headers.get('content-type')
        const markdown = 'text/markdown; charset=utf-8'
        const html = 'text/html; charset=utf-8'
        expect(await formOf({ accept: 'text/html;q=0.8, text/markdown;q=0.9' })).toBe(markdown)
        expect(await formOf({ accept: 'text/html, text/markdown' })).toBe(markdown)
        expect(await formOf({ accept: 'text/markdown;q=0.5, text/html' })).toBe(html)
        expect(await formOf({ accept: 'text/markdown;q=0, */*' })).toBe(html)
        expect(await formOf({ 'user-agent': 'GPTBot/1.0', 'accept': '*/*' })).toBe(html)
    })

    test('is the page of the note for a browser and with no header, which varies too', async () => {
        for (const headers of [BROWSER, {}]) {
            const response = await get('/Welcome', headers)
            expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
            expect(response.headers.get('vary')).toBe('Accept')
            expect(await response.text()).toBe('file page/Welcome.md.html')
        }
    })

    test('keeps the query of the request out of the canonical link of the Markdown form', async () => {
        const response = await get('/Welcome?ref=letter', MARKDOWN)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('link')).toBe(
            `<${new URL('/Welcome', SITE_ORIGIN).href}>; rel="canonical"`
        )
    })

    // URL-18: each form answers 304 to its own tag, never to the tag of the other form.
    test('answers 304 in each form, each with a tag of its own', async () => {
        const page = await get('/Welcome', BROWSER)
        const markdown = await get('/Welcome', MARKDOWN)
        const pageTag = page.headers.get('etag') ?? ''
        const markdownTag = markdown.headers.get('etag') ?? ''
        expect(pageTag).not.toBe('')
        expect(markdownTag).not.toBe('')
        expect(markdownTag).not.toBe(pageTag)
        for (const [headers, tag] of [
            [BROWSER, pageTag],
            [MARKDOWN, markdownTag]
        ] as const) {
            const again = await get('/Welcome', { ...headers, 'if-none-match': tag })
            expect(again.status).toBe(304)
            expect(again.headers.get('vary')).toBe('Accept')
            expect(again.headers.get('etag')).toBe(tag)
            expect(await again.text()).toBe('')
        }
        expect((await get('/Welcome', { ...MARKDOWN, 'if-none-match': pageTag })).status).toBe(200)
        expect((await get('/Welcome', { ...BROWSER, 'if-none-match': markdownTag })).status).toBe(
            200
        )
    })

    test('keeps a weak tag of the host weak in the Markdown form', async () => {
        const response = await get('/Welcome', MARKDOWN, {
            file: (name) => Promise.resolve(stored(`file ${name}`, 'W/"abc"'))
        })
        const tag = response.headers.get('etag') ?? ''
        expect(tag.startsWith('W/"')).toBe(true)
        expect(tag).not.toBe('W/"abc"')
        const again = await get(
            '/Welcome',
            { ...MARKDOWN, 'if-none-match': tag.slice(2) },
            { file: (name) => Promise.resolve(stored(`file ${name}`, 'W/"abc"')) }
        )
        expect(again.status).toBe(304)
    })

    test('has no Markdown form for a generated page that the map gives none', async () => {
        const response = await get('/-/search', MARKDOWN)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(response.headers.get('vary')).toBeNull()
    })

    // R94: the Markdown of a note is looked for only when a request asks for it.
    test('looks for the Markdown of the note only for a request that asks for Markdown', async () => {
        const asked: string[] = []
        const lookup = (path: string, query: string) => {
            asked.push(path)
            return Promise.resolve(resolve(path, map, query))
        }
        await get('/Welcome', BROWSER, { map: lookup })
        await get('/Welcome', {}, { map: lookup })
        expect(asked).toEqual(['/Welcome', '/Welcome'])
        await get('/Welcome', MARKDOWN, { map: lookup })
        expect(asked.slice(2)).toEqual(['/Welcome', '/-/md/Welcome.md'])
    })

    test('keeps a redirect of a variant: the client asks again at its target', async () => {
        const response = await get('/welcome', MARKDOWN)
        expect(response.status).toBe(301)
        expect(response.headers.get('location')).toBe('/Welcome')
    })

    test('has its size and no byte for a request of the headers only', async () => {
        const response = await siteHandler(release())(
            new Request(`${ORIGIN}/Welcome`, { method: 'HEAD', headers: MARKDOWN })
        )
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('content-length')).toBe(String('file -/md/Welcome.md'.length))
        expect(await response.text()).toBe('')
    })

    test('answers 500 when the release lacks the Markdown of the note', async () => {
        const response = await get('/Welcome', MARKDOWN, {
            file: (name) =>
                Promise.resolve(name.startsWith('-/md/') ? undefined : stored(`file ${name}`))
        })
        expect(response.status).toBe(500)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    })
})

// Issue 215: the home page answers Markdown when asked; the other generated
// pages and the folder lists stay HTML (decision of the author, 2026-12-10).
describe('the home page on request', () => {
    const MARKDOWN = { accept: 'text/markdown' }
    const BROWSER = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }

    test('is its Markdown form for an agent, as at its Markdown path', async () => {
        const plain = await get('/-/md/-/index.md')
        expect(plain.status).toBe(200)
        expect(await plain.text()).toBe('file -/home.md')
        const response = await get('/', MARKDOWN)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('vary')).toBe('Accept')
        expect(response.headers.get('x-robots-tag')).toBe('noindex')
        // The home page names the files for agents after it (issue 216).
        const canonical = `<${SITE_ORIGIN}/>; rel="canonical"`
        expect(response.headers.get('link')?.split(', <')[0]).toBe(canonical)
        expect(plain.headers.get('link')).toBe(canonical)
        expect(await response.text()).toBe('file -/home.md')
    })

    test('is HTML for a browser and with no header, which varies too', async () => {
        for (const headers of [BROWSER, {}]) {
            const response = await get('/', headers)
            expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
            expect(response.headers.get('vary')).toBe('Accept')
        }
    })

    test('answers 304 in each form, each with a tag of its own', async () => {
        const pageTag = (await get('/', BROWSER)).headers.get('etag') ?? ''
        const markdownTag = (await get('/', MARKDOWN)).headers.get('etag') ?? ''
        expect(markdownTag).not.toBe(pageTag)
        expect((await get('/', { ...MARKDOWN, 'if-none-match': markdownTag })).status).toBe(304)
        expect((await get('/', { ...MARKDOWN, 'if-none-match': pageTag })).status).toBe(200)
    })

    // R94: the form is in the part of the page; its file is read only when asked.
    test('looks for the Markdown form only for a request that asks for Markdown', async () => {
        const asked: string[] = []
        const lookup = (path: string, query: string) => {
            asked.push(path)
            return Promise.resolve(resolve(path, map, query))
        }
        await get('/', BROWSER, { map: lookup })
        expect(asked).toEqual(['/'])
        await get('/', MARKDOWN, { map: lookup })
        expect(asked.slice(1)).toEqual(['/', '/-/md/-/index.md'])
    })

    test.each(['/-/types/movies', '/-/search', '/10+Garden'])(
        'a list, another generated page or a folder list (%s) stays HTML, with no Vary',
        async (path) => {
            const asked: string[] = []
            const lookup = (requested: string, query: string) => {
                asked.push(requested)
                return Promise.resolve(resolve(requested, map, query))
            }
            const response = await get(path, MARKDOWN, { map: lookup })
            expect(response.status).toBe(200)
            expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
            expect(response.headers.get('vary')).toBeNull()
            // A folder list is told from a note in the part of its path (R94).
            expect(asked).toEqual([path])
            expect((await get(`/-/md${path}.md`)).status).toBe(404)
        }
    )
})

describe('the deployment record', () => {
    test('is the JSON file of the release, never kept', async () => {
        const response = await get('/-/deployment.json')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('etag')).toBeNull()
        expect(await response.text()).toBe('file -/deployment.json')
    })

    test('is never 304, also when the request names its tag', async () => {
        const response = await get('/-/deployment.json', { 'if-none-match': '*' })
        expect(response.status).toBe(200)
    })

    test('has its size and no byte for a request of the headers only', async () => {
        const response = await siteHandler(release())(
            new Request(`${ORIGIN}/-/deployment.json`, { method: 'HEAD' })
        )
        expect(response.status).toBe(200)
        expect(response.headers.get('content-length')).toBe('22')
        expect(await response.text()).toBe('')
    })

    test('answers "not found" when the release has none', async () => {
        const response = await get(
            '/-/deployment.json',
            {},
            {
                file: (name) =>
                    Promise.resolve(name === '-/deployment.json' ? undefined : stored(name))
            }
        )
        expect(response.status).toBe(404)
        expect(response.headers.get('cache-control')).toBe('no-store')
    })

    test('has no variant', async () => {
        expect((await get('/-/Deployment.json')).status).toBe(404)
        expect((await get('/-/deployment.json/')).status).toBe(404)
    })
})

describe('a variant of a path', () => {
    test('answers one redirect to the canonical path, with the cache time of the resolver', async () => {
        const response = await get('/welcome')
        expect(response.status).toBe(301)
        expect(response.headers.get('location')).toBe('/Welcome')
        expect(response.headers.get('cache-control')).toBe('public, max-age=3600')
        expect(await response.text()).toBe('')
    })
})

describe('a path that no note has', () => {
    test('answers 404 with the "not found" page, never kept', async () => {
        const response = await get('/Nothing+here')
        expect(response.status).toBe(404)
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('vary')).toBe('Accept')
        expect(response.headers.get('etag')).toBeNull()
        expect(await response.text()).toBe('file 404.html')
    })

    test('answers 404 also when the request names the tag of the "not found" page', async () => {
        const response = await get('/Nothing+here', { 'if-none-match': '"d"' })
        expect(response.status).toBe(404)
    })

    // NAV-21: an agent that asks for Markdown gets a short text.
    test('answers a short Markdown text to an agent', async () => {
        const response = await get('/Nothing+here', { accept: 'text/markdown' })
        expect(response.status).toBe(404)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('vary')).toBe('Accept')
        const text = await response.text()
        expect(text).toStartWith('# Not found\n\n')
        expect(text).toContain(`[${ORIGIN}/](<${ORIGIN}/>)`)
    })

    test('answers plain text when the release has no "not found" page', async () => {
        const { notFound: _notFound, ...rest } = map
        const response = await get('/Nothing+here', {}, { map: rest })
        expect(response.status).toBe(404)
        expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.text()).toBe('Not found\n')
    })
})

// Issue 217: `<address>.md` is the llms.txt habit. The Accept header decides:
// a browser keeps the redirect to the page (R47), a client that asks for Markdown gets the
// Markdown of the note, as at its canonical URL (URL-11).
describe('the address of a note with .md at its end', () => {
    const suffixMap = resolverMapOf(
        [
            { path: 'Welcome.md', aliases: [] },
            { path: '10 Garden/Compost basics.md', aliases: [] },
            // A note whose name ends with `.md` in its own right: its address ends with it.
            { path: '10 Garden/Format.md.md', aliases: [] },
            // A folder with notes, and no note.
            { path: 'Plans/One.md', aliases: [] }
        ],
        { ...FILES, canvasFile: (path) => `-/canvas-file/${path}` },
        {},
        {},
        [{ path: '10 Garden/Rain barrel.md', aliases: [] }],
        [{ path: '10 Garden/Garden plan.canvas.md', aliases: [] }]
    )
    const MARKDOWN = { accept: 'text/markdown' }
    const BROWSER = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }
    const ask = (path: string, headers: Record<string, string> = {}): Promise<Response> =>
        get(path, headers, { map: suffixMap })

    test('gives the Markdown of the note to a client that does not ask for HTML first', async () => {
        const plain = await (await ask('/-/md/10+Garden/Compost+basics.md')).text()
        for (const headers of [MARKDOWN, { accept: '*/*' }, {}, { accept: 'text/*' }]) {
            const response = await ask('/10+Garden/Compost+basics.md', headers)
            expect(response.status).toBe(200)
            expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
            expect(response.headers.get('x-robots-tag')).toBe('noindex')
            expect(response.headers.get('link')).toBe(
                `<${new URL('/10+Garden/Compost+basics', SITE_ORIGIN).href}>; rel="canonical"`
            )
            expect(response.headers.get('vary')).toBe('Accept')
            expect(response.headers.get('content-disposition')).toBeNull()
            expect(await response.text()).toBe(plain)
        }
    })

    test('stays a redirect to the page for a browser, which varies with the header too', async () => {
        const response = await ask('/10+Garden/Compost+basics.md?ref=letter', BROWSER)
        expect(response.status).toBe(301)
        expect(response.headers.get('location')).toBe('/10+Garden/Compost+basics?ref=letter')
        expect(response.headers.get('vary')).toBe('Accept')
    })

    test('follows the weights of the header, as the canonical URL does', async () => {
        const statusOf = async (accept: string): Promise<number> =>
            (await ask('/Welcome.md', { accept })).status
        expect(await statusOf('text/html;q=0.8, text/markdown;q=0.9')).toBe(200)
        expect(await statusOf('text/markdown;q=0.5, text/html')).toBe(301)
        expect(await statusOf('text/markdown;q=0, */*')).toBe(301)
        // Only HTML first keeps the redirect: a tie goes to HTML, `*/*` and no header do not.
        expect(await statusOf('text/html, text/markdown')).toBe(301)
        expect(await statusOf('*/*')).toBe(200)
        expect((await ask('/Welcome.md')).status).toBe(200)
    })

    test('gives the Markdown of a canvas', async () => {
        const response = await ask('/10+Garden/Garden+plan.canvas.md', MARKDOWN)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(response.headers.get('link')).toBe(
            `<${new URL('/10+Garden/Garden+plan.canvas', SITE_ORIGIN).href}>; rel="canonical"`
        )
        expect((await ask('/10+Garden/Garden+plan.canvas.md', BROWSER)).status).toBe(301)
    })

    test('reads a note whose address ends with .md as a note, and its own .md after it', async () => {
        // The address of the note itself: its page, and its Markdown on request (URL-11).
        const page = await ask('/10+Garden/Format.md', MARKDOWN)
        expect(page.status).toBe(200)
        expect(page.headers.get('link')).toBe(
            `<${new URL('/10+Garden/Format.md', SITE_ORIGIN).href}>; rel="canonical"`
        )
        const same = await ask('/10+Garden/Format.md.md', MARKDOWN)
        expect(same.status).toBe(200)
        expect(await same.text()).toBe(await page.text())
        expect((await ask('/10+Garden/Format.md.md', BROWSER)).status).toBe(301)
    })

    test('is no Markdown of a folder or of an address that is no note', async () => {
        // A folder list has one form: the redirect of the variant stays.
        const folder = await ask('/Plans.md', MARKDOWN)
        expect(folder.status).not.toBe(200)
        const missing = await ask('/Nothing+here.md', MARKDOWN)
        expect(missing.status).toBe(404)
        expect(missing.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect((await ask('/Nothing+here.md', BROWSER)).status).toBe(404)
        // A note that the author unpublished stays gone.
        expect((await ask('/10+Garden/Rain+barrel.md', MARKDOWN)).status).not.toBe(200)
    })

    test('keeps a redirect that the map holds for the address itself, whatever the header', async () => {
        // A manual redirect or a former path whose key is `/Welcome.md`: not the variant that the
        // resolver makes by removing `.md`, so no Markdown answer, though `/Welcome` is a note.
        const own: Release['map'] = (path, query) =>
            Promise.resolve(
                path === '/Welcome.md'
                    ? {
                          kind: 'redirect',
                          status: 301,
                          location: '/10+Garden/Compost+basics',
                          cacheControl: 'public, max-age=3600'
                      }
                    : resolve(path, suffixMap, query)
            )
        for (const headers of [MARKDOWN, { accept: '*/*' }, {}]) {
            const response = await get('/Welcome.md', headers, { map: own })
            expect(response.status).toBe(301)
            expect(response.headers.get('location')).toBe('/10+Garden/Compost+basics')
            expect(response.headers.get('vary')).toBeNull()
        }
    })

    test('keeps the redirect of a variant that is not the exact address of the note', async () => {
        // Another letter case is a variant: the Markdown is at the canonical address only.
        const response = await ask('/welcome.md', MARKDOWN)
        expect(response.status).toBe(301)
        expect(response.headers.get('location')).toBe('/Welcome')
    })
})

// Issue 189: the file of a published canvas (JSON Canvas 1.0), a file to save.
describe('the file of a canvas', () => {
    const boards = resolverMapOf(
        [{ path: 'Welcome.md', aliases: [] }],
        { ...FILES, canvasFile: (path) => `-/canvas-file/${path}` },
        {},
        {},
        [{ path: 'Plans/Old board.canvas.md', aliases: [] }],
        [{ path: '10 Garden/Garden plan.canvas.md', aliases: [] }]
    )
    const ask = (path: string, headers: Record<string, string> = {}): Promise<Response> =>
        get(path, headers, { map: boards })

    test('is JSON to save, with the file name of the query, never kept, out of the index', async () => {
        const response = await ask(
            '/-/canvas-file/10+Garden/Garden+plan.canvas?download=Garden%20plan%20(notes.example%202031-05-01).canvas'
        )
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
        expect(response.headers.get('content-disposition')).toBe(
            'attachment; filename="Garden plan (notes.example 2031-05-01).canvas"; ' +
                "filename*=UTF-8''Garden%20plan%20%28notes.example%202031-05-01%29.canvas"
        )
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('x-robots-tag')).toBe('noindex')
        expect(response.headers.get('link')).toBe(
            `<${SITE_ORIGIN}/10+Garden/Garden+plan.canvas>; rel="canonical"`
        )
        expect(response.headers.get('content-security-policy')).toBe(FILE_POLICY)
        expect(response.headers.get('vary')).toBeNull()
        expect(await response.text()).toBe('file -/canvas-file/10 Garden/Garden plan.canvas.md')
    })

    test('is a file to save also with no name in the query, or a name that is not safe', async () => {
        const bare = await ask('/-/canvas-file/10+Garden/Garden+plan.canvas')
        expect(bare.status).toBe(200)
        expect(bare.headers.get('content-disposition')).toBe(
            `attachment; filename="Garden plan.canvas"; filename*=UTF-8''Garden%20plan.canvas`
        )
        const unsafe = await ask('/-/canvas-file/10+Garden/Garden+plan.canvas?download=..%2Fa%3Fb')
        expect(unsafe.headers.get('content-disposition')).toBe(
            `attachment; filename="..-a-b.canvas"; filename*=UTF-8''..-a-b.canvas`
        )
    })

    test('answers 304 with its tag, still as a file to save', async () => {
        const first = await ask('/-/canvas-file/10+Garden/Garden+plan.canvas')
        const tag = first.headers.get('etag') ?? ''
        const again = await ask('/-/canvas-file/10+Garden/Garden+plan.canvas', {
            'if-none-match': tag
        })
        expect(again.status).toBe(304)
        expect(again.headers.get('content-disposition')).toStartWith('attachment; ')
    })

    test('of an unpublished canvas is gone, as its page; of a canvas that never existed, not found', async () => {
        expect((await ask('/-/canvas-file/Plans/Old+board.canvas')).status).toBe(410)
        expect((await ask('/Plans/Old+board.canvas')).status).toBe(410)
        for (const path of [
            '/-/canvas-file/Plans/Nothing+here.canvas',
            '/-/canvas-file/10+garden/garden+plan.canvas',
            '/-/canvas-file/Welcome',
            '/-/canvas-file/10+Garden/Garden+plan.canvas.md'
        ]) {
            const response = await ask(path)
            expect(response.status, path).toBe(404)
            expect(response.headers.get('content-disposition'), path).toBeNull()
        }
    })

    test('exists only when the build gives the file of a canvas', async () => {
        const without = resolverMapOf(
            [],
            FILES,
            {},
            {},
            [],
            [{ path: '10 Garden/Garden plan.canvas.md', aliases: [] }]
        )
        const response = await get(
            '/-/canvas-file/10+Garden/Garden+plan.canvas',
            {},
            { map: without }
        )
        expect(response.status).toBe(404)
    })
})

// URL-27: an unpublished note.
describe('the address of an unpublished note', () => {
    test('answers 410 with the gone page, never kept', async () => {
        const response = await get('/10+Garden/Rain+barrel')
        expect(response.status).toBe(410)
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('vary')).toBe('Accept')
        expect(await response.text()).toBe('file 410.html')
    })

    test('answers a short Markdown text to an agent', async () => {
        const response = await get('/10+Garden/Rain+barrel', { accept: 'text/markdown' })
        expect(response.status).toBe(410)
        expect(await response.text()).toStartWith('# Removed\n\n')
    })
})

// HOST-05, issue 35.
describe('an attachment', () => {
    test('is the whole file, kept for a year, and it runs no script', async () => {
        const response = await get(PHOTO)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('image/png')
        expect(response.headers.get('accept-ranges')).toBe('bytes')
        expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(response.headers.get('content-security-policy')).toBe(
            "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        )
        expect(await response.text()).toBe('0123456789')
    })

    test('has no sandbox when it is a PDF', async () => {
        const response = await get(`/-/attachments/${KEY}/plan.pdf`)
        expect(response.headers.get('content-type')).toBe('application/pdf')
        expect(response.headers.get('content-security-policy')).toBeNull()
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    })

    test.each([
        ['bytes=2-5', '2345', 'bytes 2-5/10'],
        ['bytes=7-', '789', 'bytes 7-9/10'],
        ['bytes=-3', '789', 'bytes 7-9/10'],
        ['bytes=8-99', '89', 'bytes 8-9/10']
    ])('answers 206 with the part of the range %s', async (range, body, contentRange) => {
        const response = await get(PHOTO, { range })
        expect(response.status).toBe(206)
        expect(response.headers.get('content-range')).toBe(contentRange)
        expect(response.headers.get('content-type')).toBe('image/png')
        expect(await response.text()).toBe(body)
    })

    test.each(['bytes=10-', 'bytes=-0'])(
        'answers 416 for the range %s, which is outside the file',
        async (range) => {
            const response = await get(PHOTO, { range })
            expect(response.status).toBe(416)
            expect(response.headers.get('content-range')).toBe('bytes */10')
            expect(await response.text()).toBe('')
        }
    )

    // RFC 9110, section 14.1.1: a range whose last byte comes before its
    // first is invalid, and a server ignores an invalid range (issue 79).
    test.each(['bytes=5-2', 'bytes=1-0'])(
        'is the whole file for the invalid range %s',
        async (range) => {
            const response = await get(PHOTO, { range })
            expect(response.status).toBe(200)
            expect(response.headers.get('content-range')).toBeNull()
            expect(await response.text()).toBe('0123456789')
        }
    )

    test('lets go of a file when the range is outside of it', async () => {
        let discarded = 0
        const response = await get(
            PHOTO,
            { range: 'bytes=10-' },
            {
                attachment: () =>
                    Promise.resolve({
                        ...stored('0123456789'),
                        discard: () => {
                            discarded += 1
                        }
                    })
            }
        )
        expect(response.status).toBe(416)
        expect(discarded).toBe(1)
    })

    test.each([
        [{}, 200, '10'],
        [{ range: 'bytes=2-5' }, 206, '4']
    ])(
        'says the size of what a request of the headers only asks for: %j',
        async (headers, status, length) => {
            const response = await siteHandler(release())(
                new Request(`${ORIGIN}${PHOTO}`, { method: 'HEAD', headers })
            )
            expect(response.status).toBe(status)
            expect(response.headers.get('content-length')).toBe(length)
            expect(await response.text()).toBe('')
        }
    )

    test('is the whole file for several ranges', async () => {
        const response = await get(PHOTO, { range: 'bytes=0-1, 4-5' })
        expect(response.status).toBe(200)
        expect(await response.text()).toBe('0123456789')
    })

    test('answers a plain 404 when the host has no attachment storage', async () => {
        const { attachment: _attachment, ...rest } = release()
        const response = await siteHandler(rest)(new Request(`${ORIGIN}${PHOTO}`))
        expect(response.status).toBe(404)
        expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('no-store')
    })
})

describe('a file that the pages load', () => {
    test('comes before the resolver, with the type of its name', async () => {
        const response = await get('/_astro/site.css')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('text/css; charset=utf-8')
        expect(await response.text()).toBe('body{}')
    })

    // Astro names a file of `/_astro/` with a hash of its bytes; the files of
    // the search keep their names. The host gives the same headers.
    test.each([
        ['/_astro/icon.abc.svg', 'image/svg+xml', 'public, max-age=31536000, immutable'],
        ['/_astro/touch.abc.png', 'image/png', 'public, max-age=31536000, immutable'],
        // The image of a link card is named by the hash of its bytes (CARD-06).
        [
            `/-/link-previews/${'a'.repeat(64)}.webp`,
            'image/webp',
            'public, max-age=31536000, immutable'
        ],
        [
            '/-/search/titles.json',
            'application/json; charset=utf-8',
            'public, max-age=0, must-revalidate'
        ],
        // The data of the graph (issue 52).
        [
            '/-/graph/data.json',
            'application/json; charset=utf-8',
            'public, max-age=0, must-revalidate'
        ],
        // The data of the folder tree (issue 205): the folder list and the
        // notes of a folder (issue 211).
        [
            '/-/folders/data.json',
            'application/json; charset=utf-8',
            'public, max-age=0, must-revalidate'
        ],
        [
            '/-/folders/12.json',
            'application/json; charset=utf-8',
            'public, max-age=0, must-revalidate'
        ]
    ])('%s has its type and its cache time', async (path, type, cache) => {
        const response = await get(path, {}, { asset: () => Promise.resolve(stored('x')) })
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe(type)
        expect(response.headers.get('cache-control')).toBe(cache)
    })
})

// Issue 228: the build and the Worker share the path of the Brotli copy.
describe('the Brotli copy of a file that the pages load', () => {
    test('has a path of its own for the data of the graph only', () => {
        expect(brotliCopyOf('/-/graph/data.json')).toBe('/-/br/-/graph/data.json.br')
        for (const path of ['/-/graph', '/_astro/a.css', '/-/search/titles.json', '/Welcome']) {
            expect(brotliCopyOf(path)).toBeUndefined()
        }
    })

    // Bun ignores `encodeBody`: without it, the host would encode the bytes a second time.
    test('goes to the host as it is: its body is never encoded again', async () => {
        const inits: unknown[] = []
        const original = globalThis.Response
        globalThis.Response = class extends original {
            constructor(body?: BodyInit | null, init?: ResponseInit) {
                super(body, init)
                inits.push(init)
            }
        }
        try {
            const copy: StoredFile = { ...stored('x'), encoding: 'br' }
            await get('/-/graph/data.json', {}, { asset: () => Promise.resolve(copy) })
            expect(inits).toEqual([expect.objectContaining({ encodeBody: 'manual' })])
        } finally {
            globalThis.Response = original
        }
    })
})

describe('a file that the pages load, by the end of its name', () => {
    // The names of the build are in small letters: another letter case is no known kind.
    test('is plain bytes when the end of its name is in capital letters', async () => {
        const response = await get(
            '/_astro/ODD.CSS',
            {},
            {
                asset: () => Promise.resolve(stored('body{}'))
            }
        )
        expect(response.headers.get('content-type')).toBe('application/octet-stream')
    })
})

describe('the answer of a failure outside of the handler', () => {
    test('is the server error page, or a short Markdown text for an agent', async () => {
        const page = failureResponse(new Request(`${ORIGIN}/Welcome`), '<h1>Server error</h1>')
        expect(page.status).toBe(500)
        expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(page.headers.get('cache-control')).toBe('no-store')
        expect(page.headers.get('vary')).toBe('Accept')
        expect(await page.text()).toBe('<h1>Server error</h1>')
        const agent = failureResponse(new Request(`${ORIGIN}/-/md/Welcome.md`), '<h1>x</h1>')
        expect(agent.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(await agent.text()).toStartWith('# Server error\n')
        const plain = failureResponse(new Request(`${ORIGIN}/Welcome`))
        expect(plain.headers.get('content-type')).toBe('text/plain; charset=utf-8')
        expect(await plain.text()).toStartWith('# Server error\n')
    })
})

// URL-33, NAV-20: a file that the map names and that the release lacks is a
// failure of the release, never "not found" that a cache keeps.
describe('a failure of the release', () => {
    const missing = { file: () => Promise.resolve(undefined) }

    test.each([
        ['a page', '/Welcome'],
        ['a text file', '/robots.txt'],
        ['the "not found" page', '/Nothing+here'],
        ['the gone page', '/10+Garden/Rain+barrel']
    ])('answers 500 with the server error page when %s is missing', async (_name, path) => {
        const response = await get(path, {}, missing)
        expect(response.status).toBe(500)
        expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('vary')).toBe('Accept')
        expect(await response.text()).toBe('<h1>Server error</h1>')
    })

    test('answers a short Markdown text to an agent that asks for a missing file', async () => {
        const response = await get('/-/md/Welcome.md', {}, missing)
        expect(response.status).toBe(500)
        expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
        expect(await response.text()).toStartWith('# Server error\n')
    })

    test('answers a short text when the release has no server error page', async () => {
        const { serverErrorPage: _page, ...rest } = release(missing)
        const response = await siteHandler(rest)(new Request(`${ORIGIN}/Welcome`))
        expect(response.status).toBe(500)
        expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
        expect(await response.text()).toStartWith('# Server error\n')
    })

    // Issue 87, R92: a variant never fails a page. The map does not say the
    // width of an image, and a variant that could not be made is missing:
    // the host gives the file of the image, kept one hour only.
    test('gives a variant of an image in WebP, and the image when the storage lacks the variant', async () => {
        const variants = {
            attachment: (key: string) =>
                Promise.resolve(
                    key === variantKey(KEY, 480)
                        ? stored('webp')
                        : key === KEY
                          ? stored('png')
                          : undefined
                )
        }
        const response = await get(variantPath(PHOTO, 480), {}, variants)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe('image/webp')
        expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
        expect(await response.text()).toBe('webp')

        const image = await get(variantPath(PHOTO, 1600), {}, variants)
        expect(image.status).toBe(200)
        expect(image.headers.get('content-type')).toBe('image/png')
        expect(image.headers.get('cache-control')).toBe('public, max-age=3600')
        expect(await image.text()).toBe('png')
    })

    test('answers 500 when the storage lacks a variant and its image', async () => {
        const response = await get(
            variantPath(PHOTO, 480),
            {},
            { attachment: () => Promise.resolve(undefined) }
        )
        expect(response.status).toBe(500)
    })

    test('answers 500 when the storage lacks an attachment of the map', async () => {
        const response = await get(PHOTO, {}, { attachment: () => Promise.resolve(undefined) })
        expect(response.status).toBe(500)
        expect(await response.text()).toBe('<h1>Server error</h1>')
    })

    test('answers 500 when a file that the pages load is missing', async () => {
        const response = await get(
            '/_astro/site.css',
            {},
            {
                asset: () => Promise.resolve('missing' as const)
            }
        )
        expect(response.status).toBe(500)
    })

    test('answers 500 with no detail when the host fails, and reports the failure', async () => {
        const reported: unknown[] = []
        const failure = new Error('disk /srv/secret is gone')
        const response = await get(
            '/Welcome',
            {},
            {
                file: () => Promise.reject(failure),
                report: (error) => reported.push(error)
            }
        )
        expect(response.status).toBe(500)
        expect(await response.text()).toBe('<h1>Server error</h1>')
        expect(reported).toEqual([failure])
    })
})

// Issue 102: the origin of the Markdown texts is the origin of the host,
// never a header of the request, and a request URL that does not parse is
// the fault of the client.
describe('the origin of the error texts', () => {
    const SITE = 'https://site.example'

    test('is the origin of the release when it has one', async () => {
        for (const path of ['/Nothing+here', '/10+Garden/Rain+barrel']) {
            const text = await (
                await get(path, { accept: 'text/markdown' }, { origin: SITE })
            ).text()
            expect(text).toContain(`[${SITE}/](<${SITE}/>)`)
            expect(text).not.toContain(ORIGIN)
        }
        const failure = await (
            await get(
                '/Welcome',
                { accept: 'text/markdown' },
                { origin: SITE, file: () => Promise.resolve(undefined) }
            )
        ).text()
        expect(failure).toContain(`[${SITE}/](<${SITE}/>)`)
    })

    test('is the origin of the release for a failure outside of the handler', async () => {
        const text = await failureResponse(
            new Request(`${ORIGIN}/-/md/Welcome.md`),
            undefined,
            SITE
        ).text()
        expect(text).toContain(`[${SITE}/](<${SITE}/>)`)
        expect(text).not.toContain(ORIGIN)
    })

    // A plain server builds the URL from the `Host` header: `[bad` gives a
    // URL that does not parse.
    test('answers 400 to a request URL that does not parse', async () => {
        const request = { url: 'http://[bad/Welcome', headers: new Headers() } as Request
        for (const response of [
            await siteHandler(release())(request),
            failureResponse(request, '<h1>Server error</h1>', SITE)
        ]) {
            expect(response.status).toBe(400)
            expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
            expect(response.headers.get('cache-control')).toBe('no-store')
            expect(await response.text()).toBe('Bad request\n')
        }
    })
})

// Issue 216: the `Link` header (RFC 8288) names the other forms of a page,
// and the home page names the files for agents and the sitemap.
describe('the Link header', () => {
    const MARKDOWN = { accept: 'text/markdown' }
    const alternate = (path: string): string => `<${path}>; rel="alternate"; type="text/markdown"`
    const SITE =
        '</llms.txt>; rel="describedby"; type="text/plain", ' +
        '</sitemap.xml>; rel="sitemap"; type="application/xml", ' +
        '</.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/json", ' +
        '</-/mcp/server-card>; rel="service-desc"; type="application/mcp-server-card+json"'

    test.each([
        ['/Welcome', '/-/md/Welcome.md'],
        ['/10+Garden/Compost+basics', '/-/md/10+Garden/Compost+basics.md']
    ])('of the page %s names its Markdown form', async (path, markdown) => {
        const response = await get(path)
        expect(response.headers.get('link')).toBe(alternate(markdown))
        // The header adds no byte to the page.
        expect(await response.text()).toBe(await (await get(path)).text())
    })

    test('of the home page names its Markdown form, the files for agents and the sitemap', async () => {
        expect((await get('/')).headers.get('link')).toBe(
            `${alternate('/-/md/-/index.md')}, ${SITE}`
        )
    })

    test('of the Markdown form of the home page names its page, the files for agents and the sitemap', async () => {
        expect((await get('/', MARKDOWN)).headers.get('link')).toBe(
            `<${SITE_ORIGIN}/>; rel="canonical", ${SITE}`
        )
    })

    test('is in a 304 and in an answer of the headers only', async () => {
        const tag = (await get('/Welcome')).headers.get('etag') ?? ''
        const again = await get('/Welcome', { 'if-none-match': tag })
        expect(again.status).toBe(304)
        expect(again.headers.get('link')).toBe(alternate('/-/md/Welcome.md'))
        const head = await siteHandler(release())(
            new Request(`${ORIGIN}/Welcome`, { method: 'HEAD' })
        )
        expect(head.headers.get('link')).toBe(alternate('/-/md/Welcome.md'))
    })

    test('is not in a page with no Markdown form (a list, a folder list), nor in an error answer', async () => {
        for (const path of ['/-/search', '/-/types/movies', '/10+Garden', '/no-such-note']) {
            expect((await get(path)).headers.get('link')).toBeNull()
        }
        expect((await get('/no-such-note', MARKDOWN)).headers.get('link')).toBeNull()
    })
})

// Issue 23: an agent in a browser reads these files from any origin, and their
// specifications name the media types.
describe('the files by which an agent finds the MCP server', () => {
    const files = [
        [AI_CATALOG_PATH, 'application/json'],
        [MCP_SERVER_CARD_PATH, 'application/mcp-server-card+json']
    ] as const

    test.each(files)('%s is %s for every origin, kept one hour', async (path, type) => {
        const { status, headers } = await get(path)
        expect(status).toBe(200)
        expect(headers.get('content-type')).toBe(type)
        expect(headers.get('access-control-allow-origin')).toBe('*')
        expect(headers.get('access-control-allow-methods')).toBe('GET')
        expect(headers.get('access-control-allow-headers')).toBe('Content-Type, If-None-Match')
        expect(headers.get('access-control-expose-headers')).toBe('ETag')
        expect(headers.get('cache-control')).toBe('public, max-age=3600')
    })

    test.each(files)('%s answers 304 to its tag, for every origin', async (path) => {
        const tag = (await get(path)).headers.get('etag') ?? ''
        const again = await get(path, { 'if-none-match': tag })
        expect(again.status).toBe(304)
        expect(again.headers.get('access-control-allow-origin')).toBe('*')
    })

    test('no other file is open to every origin', async () => {
        for (const path of ['/robots.txt', '/-/md/Welcome.md', '/', '/no-such-note']) {
            expect((await get(path)).headers.get('access-control-allow-origin')).toBeNull()
        }
    })
})

// SEC-01 (issue 79): every answer has the usual security headers, and a page
// has the Content Security Policy of its release.
describe('the security headers', () => {
    const POLICY = "default-src 'self'; script-src 'self' 'sha256-abc'; frame-ancestors 'none'"
    const withPolicy = { pagePolicy: POLICY }
    const missing = { file: () => Promise.resolve(undefined) }
    const failing = {
        file: () => Promise.reject(new Error('the disk is gone'))
    }
    const answers: [string, () => Promise<Response>][] = [
        ['a page', () => get('/Welcome', {}, withPolicy)],
        ['a page that did not change', () => get('/Welcome', { 'if-none-match': '"19"' })],
        ['the Markdown of a note', () => get('/-/md/Welcome.md')],
        ['robots.txt', () => get('/robots.txt')],
        ['a file that the pages load', () => get('/_astro/site.css')],
        ['an attachment', () => get(PHOTO)],
        ['a part of an attachment', () => get(PHOTO, { range: 'bytes=2-5' })],
        ['a range outside an attachment', () => get(PHOTO, { range: 'bytes=10-' })],
        ['a redirect', () => get('/welcome')],
        ['a 404 page', () => get('/No-such-note')],
        ['a 404 for an agent', () => get('/-/md/No-such-note.md')],
        ['a 410 page', () => get('/10+Garden/Rain+barrel')],
        ['a 500 page', () => get('/Welcome', {}, missing)],
        ['a 500 of a failure', () => get('/Welcome', {}, failing)],
        [
            'a 500 outside of the handler',
            () => Promise.resolve(failureResponse(new Request(`${ORIGIN}/Welcome`), '<h1>x</h1>'))
        ],
        [
            'a 400',
            () =>
                Promise.resolve(
                    failureResponse({ url: 'http://[bad/', headers: new Headers() } as Request)
                )
        ]
    ]

    test.each(answers)('are on %s', async (_name, answer) => {
        const response = await answer()
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
        // Other hosts of the zone exist: no `includeSubDomains`, no `preload`.
        expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000')
        expect(response.headers.get('x-frame-options')).toBe('DENY')
        expect(response.headers.get('permissions-policy')).toContain('camera=()')
    })

    test('give a page, a 404 page and a 410 page the policy of the release', async () => {
        for (const path of ['/Welcome', '/No-such-note', '/10+Garden/Rain+barrel']) {
            const response = await get(path, {}, withPolicy)
            expect(response.headers.get('content-security-policy')).toBe(
                `${POLICY}; report-uri /-/csp-report; report-to csp`
            )
        }
    })

    // Issue 210: the browser of a reader reports a block to the site itself.
    test('name the endpoint of the reports on every page, on every host', async () => {
        const pages: [string, () => Promise<Response>][] = [
            ['a page', () => get('/Welcome', {}, withPolicy)],
            ['a page of a release without a policy', () => get('/Welcome')],
            ['a 404 page', () => get('/No-such-note', {}, withPolicy)],
            ['a 410 page', () => get('/10+Garden/Rain+barrel', {}, withPolicy)],
            ['a 500 page', () => get('/Welcome', {}, { ...withPolicy, ...missing })],
            [
                'a 500 outside of the handler',
                () =>
                    Promise.resolve(failureResponse(new Request(`${ORIGIN}/Welcome`), '<h1>x</h1>'))
            ]
        ]
        for (const origin of ['https://notes.example', 'https://preview.notes.example']) {
            const page = await siteHandler(release(withPolicy))(new Request(`${origin}/Welcome`))
            expect(page.headers.get('reporting-endpoints')).toBe('csp="/-/csp-report"')
            expect(page.headers.get('content-security-policy')).toEndWith(
                '; report-uri /-/csp-report; report-to csp'
            )
        }
        for (const [name, answer] of pages) {
            const response = await answer()
            expect([name, response.headers.get('reporting-endpoints')]).toEqual([
                name,
                'csp="/-/csp-report"'
            ])
            const policy = response.headers.get('content-security-policy') ?? ''
            // Firefox reads `report-uri`, which a browser with `report-to` leaves aside.
            expect([name, policy.split('; ').slice(-2)]).toEqual([
                name,
                ['report-uri /-/csp-report', 'report-to csp']
            ])
        }
    })

    test('name no endpoint of the reports on a text, a file or an attachment', async () => {
        for (const path of ['/-/md/Welcome.md', '/robots.txt', '/_astro/site.css', PHOTO]) {
            const response = await get(path, {}, withPolicy)
            expect(response.headers.get('reporting-endpoints')).toBeNull()
            expect(response.headers.get('content-security-policy') ?? '').not.toContain('report')
        }
    })

    test('give a page of a release without a policy a policy that only refuses frames', async () => {
        const response = await get('/Welcome')
        const policy = response.headers.get('content-security-policy') ?? ''
        expect(policy).toContain("frame-ancestors 'none'")
        expect(policy).not.toContain('script-src')
    })

    test('give the server error page a policy with no script', async () => {
        for (const response of [
            await get('/Welcome', {}, { ...withPolicy, ...missing }),
            failureResponse(new Request(`${ORIGIN}/Welcome`), '<h1>x</h1>')
        ]) {
            const policy = response.headers.get('content-security-policy') ?? ''
            expect(policy).toContain("default-src 'none'")
            expect(policy).toContain("frame-ancestors 'none'")
            expect(policy).not.toContain('script-src')
        }
    })

    test('give a text of the site a policy that runs nothing', async () => {
        for (const path of ['/-/md/Welcome.md', '/robots.txt', '/-/md/No-such-note.md']) {
            const policy = (await get(path, {}, withPolicy)).headers.get('content-security-policy')
            expect(policy).toBe("default-src 'none'; frame-ancestors 'none'; sandbox")
        }
    })

    test('keep the sandbox of an attachment', async () => {
        const response = await get(PHOTO, {}, withPolicy)
        expect(response.headers.get('content-security-policy')).toBe(
            "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        )
    })
})

describe('a release with its map in parts (issue 121)', () => {
    test('answers through the lookup of the release, with the query of the request', async () => {
        const asked: string[] = []
        const response = await get(
            '/welcome?ref=site',
            {},
            {
                map: (path, query) => {
                    asked.push(`${path}${query}`)
                    return Promise.resolve({ kind: 'page', file: 'page/Welcome.md.html' })
                }
            }
        )
        expect(response.status).toBe(200)
        expect(await response.text()).toBe('file page/Welcome.md.html')
        expect(asked).toEqual(['/welcome?ref=site'])
    })

    test('a lookup that fails gives the server error page', async () => {
        const reported: unknown[] = []
        const response = await get(
            '/Welcome',
            {},
            {
                map: () => Promise.reject(new Error('a part of the map fails to load')),
                report: (error) => reported.push(error)
            }
        )
        expect(response.status).toBe(500)
        expect(await response.text()).toBe('<h1>Server error</h1>')
        expect(reported).toHaveLength(1)
    })
})

// AI-03, R179, issue 273: the Content Signals of the answers.
describe('the Content Signals', () => {
    const OWN = 'search=yes, ai-input=yes, ai-train=yes'
    const THIRD_PARTY = 'search=yes, ai-input=yes, ai-train=no'
    const MARKDOWN = { accept: 'text/markdown' }
    const signals = resolverMapOf(
        [
            { path: 'Mine.md', aliases: [] },
            { path: 'Verses/Ode.md', aliases: [], contentClass: 'third-party' },
            { path: 'Docs/Manual.md', aliases: [], contentClass: 'all-rights-reserved' }
        ],
        {
            ...FILES,
            homeMarkdown: '-/home.md',
            canvasFile: (path) => `-/canvas-file/${path}`
        },
        { [PHOTO]: KEY, [`/-/attachments/${KEY}/plan.pdf`]: KEY },
        { '/-/search': 'search.html' },
        [{ path: 'Gone/Old.md', aliases: [] }],
        [{ path: 'Board.canvas.md', aliases: [] }]
    )
    const through = (path: string, headers: Record<string, string> = {}): Promise<Response> =>
        get(path, headers, { map: signals })
    const signalOf = (response: Response): string | null => response.headers.get('content-signal')

    test('are a mark on the page and on the Markdown entry of a third-party note, and nowhere else', () => {
        // No new record, so no new key of the map head and no growth of its parts.
        expect(signals).not.toHaveProperty('thirdParty')
        expect(signals.pages['/Verses/Ode']).toBe('./page/Verses/Ode.md.html')
        expect(signals.pages['/Mine']).toBe('page/Mine.md.html')
        expect(signals.files?.['/-/md/Verses/Ode.md']).toEqual({
            file: '-/md/Verses/Ode.md',
            type: 'markdown',
            contentClass: 'third-party'
        })
        expect(signals.files?.['/-/md/Mine.md']).toEqual({ file: '-/md/Mine.md', type: 'markdown' })
        expect(resolve('/Verses/Ode', signals)).toEqual({
            kind: 'page',
            file: 'page/Verses/Ode.md.html',
            note: true,
            contentClass: 'third-party'
        })
        expect(resolve('/Mine', signals)).toEqual({
            kind: 'page',
            file: 'page/Mine.md.html',
            note: true
        })
    })

    test('say own text for a release whose map has no mark (a release of an older build)', async () => {
        const plain = resolverMapOf([{ path: 'Verses/Ode.md', aliases: [] }], FILES)
        expect(plain.pages['/Verses/Ode']).toBe('page/Verses/Ode.md.html')
        const response = await get('/Verses/Ode', {}, { map: plain })
        expect(signalOf(response)).toBe(OWN)
        expect(await response.text()).toBe('file page/Verses/Ode.md.html')
    })

    test('refuse to build a page whose file name starts with the mark', () => {
        expect(() =>
            resolverMapOf([{ path: 'A.md', aliases: [] }], { ...FILES, page: () => './x.html' })
        ).toThrow('starts with "./"')
    })

    test('give the reader of an older Worker a map it serves: the mark is a part of the path that a URL drops', () => {
        const old = (name: string): string =>
            `/${name.split('/').map(encodeURIComponent).join('/')}`
        const marked = signals.pages['/Verses/Ode'] ?? ''
        expect(new URL(old(marked), 'https://static.invalid').pathname).toBe(
            new URL(old('page/Verses/Ode.md.html'), 'https://static.invalid').pathname
        )
    })

    test('allow training on the page of a note of the author, on both forms', async () => {
        expect(signalOf(await through('/Mine'))).toBe(OWN)
        expect(signalOf(await through('/Mine', MARKDOWN))).toBe(OWN)
        expect(signalOf(await through('/-/md/Mine.md'))).toBe(OWN)
    })

    test('refuse training on the page of a third-party note, the same on both forms', async () => {
        expect(signalOf(await through('/Verses/Ode'))).toBe(THIRD_PARTY)
        expect(signalOf(await through('/Verses/Ode', MARKDOWN))).toBe(THIRD_PARTY)
        expect(signalOf(await through('/-/md/Verses/Ode.md'))).toBe(THIRD_PARTY)
        expect(signalOf(await through('/Verses/Ode.md', MARKDOWN))).toBe(THIRD_PARTY)
        // The 304 of a form says it too.
        const tagged = await through('/Verses/Ode', { 'if-none-match': '"1b"' })
        expect(signalOf(tagged)).toBe(THIRD_PARTY)
    })

    // R182, issue 274: the text of the author that he does not license.
    test('are a double mark on the page and a key on the Markdown entry of an all-rights-reserved note', () => {
        expect(signals.pages['/Docs/Manual']).toBe('././page/Docs/Manual.md.html')
        expect(signals.files?.['/-/md/Docs/Manual.md']).toEqual({
            file: '-/md/Docs/Manual.md',
            type: 'markdown',
            contentClass: 'all-rights-reserved'
        })
        expect(resolve('/Docs/Manual', signals)).toEqual({
            kind: 'page',
            file: 'page/Docs/Manual.md.html',
            note: true,
            contentClass: 'all-rights-reserved'
        })
        expect(resolve('/-/md/Docs/Manual.md', signals)).toMatchObject({
            kind: 'file',
            file: '-/md/Docs/Manual.md',
            contentClass: 'all-rights-reserved'
        })
    })

    test('refuse training on the page of an all-rights-reserved note, the same on both forms', async () => {
        const page = await through('/Docs/Manual')
        expect(await page.text()).toBe('file page/Docs/Manual.md.html')
        expect(signalOf(page)).toBe(THIRD_PARTY)
        expect(signalOf(await through('/Docs/Manual', MARKDOWN))).toBe(THIRD_PARTY)
        expect(signalOf(await through('/-/md/Docs/Manual.md'))).toBe(THIRD_PARTY)
    })

    test('give the reader of before this class the same file and the same signal', () => {
        // The reader of part A (main 6d87bf05), copied: one mark `./`.
        const oldFile = (value: string): string => (value.startsWith('./') ? value.slice(2) : value)
        const oldClass = (value: string): string => (value.startsWith('./') ? 'third-party' : 'own')
        const path = (name: string): string =>
            new URL(`/${name.split('/').map(encodeURIComponent).join('/')}`, 'https://x.invalid')
                .pathname
        const marked = signals.pages['/Docs/Manual'] ?? ''
        expect(path(oldFile(marked))).toBe('/page/Docs/Manual.md.html')
        // The content of other people has the signal of this class.
        expect(oldClass(marked)).toBe('third-party')
    })

    test('allow training on the file of a canvas', async () => {
        const response = await through('/-/canvas-file/Board.canvas')
        expect(response.status).toBe(200)
        expect(response.headers.get('content-disposition')).toContain('attachment')
        expect(signalOf(response)).toBe(OWN)
    })

    test('allow training on a generated page, the home page and a canvas', async () => {
        expect(signalOf(await through('/-/search'))).toBe(OWN)
        expect(signalOf(await through('/'))).toBe(OWN)
        expect(signalOf(await through('/', MARKDOWN))).toBe(OWN)
        expect(signalOf(await through('/Board.canvas'))).toBe(OWN)
    })

    test('refuse training on every attached file', async () => {
        expect(signalOf(await through(PHOTO))).toBe(THIRD_PARTY)
        expect(signalOf(await through(`/-/attachments/${KEY}/plan.pdf`))).toBe(THIRD_PARTY)
        expect(signalOf(await through(PHOTO, { range: 'bytes=0-3' }))).toBe(THIRD_PARTY)
        expect(signalOf(await through(PHOTO, { range: 'bytes=50-60' }))).toBe(THIRD_PARTY)
    })

    test('say nothing on a redirect, a "not found" and a "gone" answer', async () => {
        const variant = await through('/mine')
        expect(variant.status).toBe(301)
        expect(signalOf(variant)).toBeNull()
        const missing = await through('/Nothing/here')
        expect(missing.status).toBe(404)
        expect(signalOf(missing)).toBeNull()
        expect(signalOf(await through('/Nothing/here', MARKDOWN))).toBeNull()
        const gone = await through('/Gone/Old')
        expect(gone.status).toBe(410)
        expect(signalOf(gone)).toBeNull()
        expect(signalOf(await through('/Gone/Old', MARKDOWN))).toBeNull()
    })

    test('say nothing on a file that is no page or attachment', async () => {
        expect(signalOf(await through('/robots.txt'))).toBeNull()
        expect(signalOf(await through('/_astro/site.css'))).toBeNull()
    })
})
