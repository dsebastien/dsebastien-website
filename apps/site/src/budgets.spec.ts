import { afterEach, describe, expect, test } from 'bun:test'
import { readdir, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants } from 'node:zlib'
import { noindexFileOf, titleFilesOf } from './search/title-files.ts'
import { titleIndexOf } from './search/titles.ts'
import {
    ANALYTICS_SCRIPT_BROTLI,
    brotliSize,
    checkNotePage,
    FIRST_REQUEST_BUDGET,
    FIRST_SEARCH_BROTLI,
    firstSearchFailure,
    inventedSearchData,
    LIVE_SEARCH_SIZE,
    judgeFirstRequests,
    judgeTimes,
    oversizedPages,
    PAGE_BUDGET,
    PAGE_SIZE_BOUND,
    pageBudgetReport,
    pageBudgetWarning,
    TIME_BUDGET,
    type TimeRun
} from './budgets.ts'

// The budgets of the default note page (PERF-20, PERF-22, R57), checked on a
// built page. Each check has a page that passes it and a page that fails it.

/** Text that Brotli cannot make much smaller: the decimals of a random walk. */
function noise(bytes: number, seed = 1): string {
    let state = seed
    let text = ''
    while (text.length < bytes) {
        state = (state * 1103515245 + 12345) % 2147483648
        text += state.toString(36)
    }
    return text.slice(0, bytes)
}

const FONT = '/_astro/noto-sans-latin-wght-normal.abc123.woff2'
const STYLE = '/_astro/page.abc123.css'

/** A page as the build writes it, with the parts that a test changes. */
function page(parts: { head?: string; body?: string } = {}): string {
    const head =
        parts.head ??
        `<link rel="preload" href="${FONT}" as="font" type="font/woff2" crossorigin>` +
            `<link rel="stylesheet" href="${STYLE}">`
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>A note</title>' +
        `<script>document.documentElement.dataset.mode = 'dark'</script>${head}</head>` +
        `<body><main><h1>A note</h1><article data-note-body>${parts.body ?? '<p>Text.</p>'}</article></main></body></html>`
    )
}

/** The files of the site of a test, by their path. */
function files(extra: Record<string, Uint8Array> = {}): (path: string) => Promise<Uint8Array> {
    const all: Record<string, Uint8Array> = {
        [FONT]: new Uint8Array(35_820),
        [STYLE]: new TextEncoder().encode(`@font-face{src:url(${FONT})}body{color:red}`),
        ...extra
    }
    return (path) => {
        const bytes = all[path]
        return bytes === undefined
            ? Promise.reject(new Error(`no file ${path}`))
            : Promise.resolve(bytes)
    }
}

describe('the budget of the bytes of a note page', () => {
    test('a page in every budget passes', async () => {
        const result = await checkNotePage(page(), files())

        expect(result.failures).toEqual([])
        expect(result.measure.requests).toEqual(['the page', FONT, STYLE])
        expect(result.measure.fonts).toEqual([{ href: FONT, bytes: 35_820 }])
    })

    test('fails when the HTML is above its budget with Brotli', async () => {
        const body = `<p>${noise(PAGE_BUDGET.htmlBrotli * 2)}</p>`

        const result = await checkNotePage(page({ body }), files())

        expect(result.measure.html).toBeGreaterThan(PAGE_BUDGET.htmlBrotli)
        expect(result.failures).toEqual([
            `HTML: ${String(result.measure.html)} bytes with Brotli, the budget is 30000`
        ])
    })

    test('counts the HTML with Brotli, so a large page of repeated text passes', async () => {
        const body = `<p>${'The same sentence again. '.repeat(4_000)}</p>`

        expect((await checkNotePage(page({ body }), files())).failures).toEqual([])
    })

    test('fails with more than 50 backlinks in the HTML', async () => {
        const backlink = (index: number): string =>
            `<li data-backlink><a href="/n${String(index)}">Note ${String(index)}</a></li>`
        const fifty = Array.from({ length: 50 }, (_, index) => backlink(index)).join('')

        expect(
            (await checkNotePage(page({ body: `<ul>${fifty}</ul>` }), files())).failures
        ).toEqual([])
        expect(
            (await checkNotePage(page({ body: `<ul>${fifty}${backlink(50)}</ul>` }), files()))
                .failures
        ).toEqual(['backlinks: 51 in the HTML, the budget is 50'])
    })

    test('fails with a second style sheet, and with a style sheet above its budget', async () => {
        const second = '/_astro/more.css'
        const twoSheets = page({
            head:
                `<link rel="preload" href="${FONT}" as="font" type="font/woff2" crossorigin>` +
                `<link rel="stylesheet" href="${STYLE}"><link rel="stylesheet" href="${second}">`
        })

        const result = await checkNotePage(
            twoSheets,
            files({ [second]: new TextEncoder().encode('p{margin:0}') })
        )
        expect(result.failures).toContain('CSS: 2 files, the budget is 1')
        expect(result.failures).toContain(
            'requests before the page shows: 4 (the page, /_astro/noto-sans-latin-wght-normal.abc123.woff2, /_astro/page.abc123.css, /_astro/more.css), the budget is 3'
        )

        const large = await checkNotePage(
            page(),
            files({
                [STYLE]: new TextEncoder().encode(
                    `@font-face{src:url(${FONT})}/*${noise(PAGE_BUDGET.cssBrotli * 2)}*/`
                )
            })
        )
        expect(large.failures).toEqual([
            `CSS: ${String(large.measure.css)} bytes with Brotli, the budget is 20000`
        ])
    })

    test('counts a style element of the page in the CSS', async () => {
        const result = await checkNotePage(
            page({ body: `<style>/*${noise(PAGE_BUDGET.cssBrotli * 2)}*/</style>` }),
            files()
        )

        expect(result.failures).toContain(
            `CSS: ${String(result.measure.css)} bytes with Brotli, the budget is 20000`
        )
    })

    // R141 (issue 232): the inline scripts, the shared script file and the
    // other script files each have a budget of their own.
    test('fails when the inline scripts and the other script files are above their budgets', async () => {
        const script = '/_astro/palette.js'
        const body = `<script type="module" src="${script}"></script><script>var a = "${noise(6_000, 2)}"</script>`

        const result = await checkNotePage(
            page({ body }),
            files({ [script]: new TextEncoder().encode(`var b = "${noise(20_000, 3)}"`) })
        )

        expect(result.measure.inlineScript).toBeGreaterThan(PAGE_BUDGET.inlineScriptBrotli)
        expect(result.measure.script).toBeGreaterThan(PAGE_BUDGET.scriptBrotli)
        expect(result.failures).toEqual([
            `inline script: ${String(result.measure.inlineScript)} bytes with Brotli, the budget is 1500`,
            `script: ${String(result.measure.script)} bytes with Brotli, the budget is 10000`
        ])
    })

    test('counts the inline scripts together, apart from the script files', async () => {
        const script = '/_astro/palette.js'
        const body = `<script type="module" src="${script}"></script><script>var a = 1</script>`
        const bytes = new TextEncoder().encode(`var b = "${noise(2_000, 3)}"`)

        const result = await checkNotePage(page({ body }), files({ [script]: bytes }))

        expect(result.failures).toEqual([])
        expect(result.measure.inlineScript).toBe(
            brotliSize(
                new TextEncoder().encode(
                    "document.documentElement.dataset.mode = 'dark'\nvar a = 1"
                )
            )
        )
        expect(result.measure.script).toBe(brotliSize(bytes))
        expect(result.measure.sharedScript).toBe(0)
    })

    test('counts the shared script file (data-parts) once, in its own budget', async () => {
        const shared = '/_astro/page.abcdefgh.js'
        const module = '/_astro/palette.js'
        const small = new TextEncoder().encode(`var s = "${noise(4_000, 6)}"`)
        const body =
            `<script defer src="${shared}" data-parts="reader"></script>` +
            `<script type="module" src="${module}"></script>`
        const read = files({ [shared]: small, [module]: new TextEncoder().encode('var m = 1') })

        const result = await checkNotePage(page({ body }), read)

        expect(result.failures).toEqual([])
        expect(result.measure.sharedScript).toBe(brotliSize(small))
        expect(result.measure.sharedScriptFiles).toEqual([shared])
        expect(result.measure.scriptFiles).toEqual([module])
        expect(result.measure.script).toBe(brotliSize(new TextEncoder().encode('var m = 1')))
    })

    test('fails when the shared script file is above its budget', async () => {
        const shared = '/_astro/page.abcdefgh.js'
        const body = `<script defer src="${shared}" data-parts="reader"></script>`
        const big = new TextEncoder().encode(`var s = "${noise(12_000, 7)}"`)

        const result = await checkNotePage(page({ body }), files({ [shared]: big }))

        expect(result.measure.sharedScript).toBeGreaterThan(PAGE_BUDGET.sharedScriptBrotli)
        expect(result.failures).toEqual([
            `shared script: ${String(result.measure.sharedScript)} bytes with Brotli, the budget is 7000`
        ])
    })

    test('fails without a preloaded font, with two, and with one above its budget', async () => {
        const other = '/_astro/noto-sans-latin-ext.woff2'
        const preload = (href: string): string =>
            `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`
        const sheet = `<link rel="stylesheet" href="${STYLE}">`

        expect((await checkNotePage(page({ head: sheet }), files())).failures).toEqual([
            'fonts: 0 preloaded font files, the budget is exactly 1'
        ])
        expect(
            (
                await checkNotePage(
                    page({ head: preload(FONT) + preload(other) + sheet }),
                    files({ [other]: new Uint8Array(10) })
                )
            ).failures
        ).toContain('fonts: 2 preloaded font files, the budget is exactly 1')
        expect(
            (
                await checkNotePage(
                    page(),
                    files({ [FONT]: new Uint8Array(PAGE_BUDGET.fontBytes + 1) })
                )
            ).failures
        ).toEqual([`fonts: ${FONT} has 40001 bytes, the budget is 40000`])
    })

    test('fails with a script file that stops the page, and with a request to another host', async () => {
        const blocking = '/_astro/old.js'
        const result = await checkNotePage(
            page({
                head:
                    `<link rel="preload" href="https://fonts.example.org/a.woff2" as="font" type="font/woff2" crossorigin>` +
                    `<link rel="stylesheet" href="${STYLE}"><script src="${blocking}"></script>`
            }),
            files({
                'https://fonts.example.org/a.woff2': new Uint8Array(10),
                [blocking]: new TextEncoder().encode('var a = 1')
            })
        )

        expect(result.failures).toContain(
            'requests before the page shows: 4 (the page, https://fonts.example.org/a.woff2, /_astro/page.abc123.css, /_astro/old.js), the budget is 3'
        )
        expect(result.failures).toContain(
            'files: https://fonts.example.org/a.woff2 is not on the host of the notes'
        )
    })

    test('a script with async, defer or of type module does not stop the page', async () => {
        const body =
            '<script async src="/a.js"></script><script defer src="/b.js"></script><script type="module" src="/c.js"></script>'
        const small = new TextEncoder().encode('var a = 1')

        const result = await checkNotePage(
            page({ body }),
            files({ '/a.js': small, '/b.js': small, '/c.js': small })
        )

        expect(result.failures).toEqual([])
    })
})

describe('the font and the style sheet of a note page', () => {
    const sheet = `<link rel="stylesheet" href="${STYLE}">`
    const css = (text: string): Record<string, Uint8Array> => ({
        [STYLE]: new TextEncoder().encode(text)
    })

    test('pass when the style sheet uses the preloaded font', async () => {
        const result = await checkNotePage(
            page(),
            files(css(`@font-face{src:url(${FONT}) format("woff2")}`))
        )

        expect(result.failures).toEqual([])
    })

    // Without crossorigin, or with another file, the browser downloads the font twice.
    test('fail when the preload of the font has no crossorigin', async () => {
        const head = `<link rel="preload" href="${FONT}" as="font" type="font/woff2">${sheet}`

        expect((await checkNotePage(page({ head }), files())).failures).toEqual([
            `fonts: the preload of ${FONT} has no crossorigin`
        ])
    })

    test('fail when the style sheet does not use the preloaded font', async () => {
        const result = await checkNotePage(
            page(),
            files(css('@font-face{src:url(/_astro/other.woff2) format("woff2")}'))
        )

        expect(result.failures).toEqual([
            `fonts: the style sheet does not use the preloaded font ${FONT}`
        ])
    })

    test('pass when a style element of the page uses the preloaded font', async () => {
        const result = await checkNotePage(
            page({ body: `<style>@font-face{src:url(${FONT})}</style>` }),
            files(css('body{color:red}'))
        )

        expect(result.failures).toEqual([])
    })

    test('compare the font without the query of its address', async () => {
        const head =
            `<link rel="preload" href="${FONT}?v=1" as="font" type="font/woff2" crossorigin>` +
            `<link rel="stylesheet" href="${STYLE}">`

        expect((await checkNotePage(page({ head }), files())).failures).toEqual([])
    })

    test('fail when the preload of the font sends credentials', async () => {
        const head =
            `<link rel="preload" href="${FONT}" as="font" type="font/woff2" crossorigin="use-credentials">` +
            `<link rel="stylesheet" href="${STYLE}">`

        expect((await checkNotePage(page({ head }), files())).failures).toEqual([
            `fonts: the preload of ${FONT} has no crossorigin`
        ])
    })

    test('fail when a style element imports another file', async () => {
        const result = await checkNotePage(
            page({ body: '<style>@import url("/_astro/more.css");</style>' }),
            files()
        )

        expect(result.failures).toEqual([
            'CSS: a style element imports another file, a request before the page shows'
        ])
    })

    test('fail when the style sheet imports another one', async () => {
        const result = await checkNotePage(
            page(),
            files(css(`@import url("/_astro/more.css");@font-face{src:url(${FONT})}`))
        )

        expect(result.failures).toEqual([
            `CSS: ${STYLE} imports another file, a request before the page shows`
        ])
    })

    test('reads a file without the query and the fragment of its address', async () => {
        const result = await checkNotePage(
            page({
                head:
                    `<link rel="preload" href="${FONT}?v=1" as="font" type="font/woff2" crossorigin>` +
                    `<link rel="stylesheet" href="${STYLE}#top">`
            }),
            files(css(`@font-face{src:url(${FONT}?v=1)}`))
        )

        expect(result.failures).toEqual([])
    })

    test('reads no file of another host', async () => {
        const result = await checkNotePage(
            page({
                head:
                    `<link rel="preload" href="https://fonts.example.org/a.woff2" as="font" type="font/woff2" crossorigin>` +
                    sheet
            }),
            files()
        )

        expect(result.failures).toContain(
            'files: https://fonts.example.org/a.woff2 is not on the host of the notes'
        )
    })
})

describe('the files of another host', () => {
    test('fail also when they do not stop the page, and are not counted as nothing', async () => {
        const body =
            '<script type="module" src="https://cdn.example.org/app.js"></script>' +
            '<script async src="_astro/relative.js"></script>' +
            '<link rel="stylesheet" href="https://cdn.example.org/late.css" media="print">'

        const result = await checkNotePage(page({ body }), files())

        expect(result.failures).toContain(
            'files: https://cdn.example.org/app.js is not on the host of the notes'
        )
        expect(result.failures).toContain(
            'files: _astro/relative.js is not on the host of the notes'
        )
        expect(result.failures).toContain(
            'files: https://cdn.example.org/late.css is not on the host of the notes'
        )
    })

    // AN-01: the script of the analytics comes from the proxy of the author.
    // It is the one file of another host, deferred, counted with the size that
    // the proxy serves, so the budget of the script stays honest.
    const SCRIPT = 'https://proxy.example/content/script.manual.js'
    const analytics = {
        siteId: 'analytics-test.invalid',
        script: SCRIPT,
        event: 'https://proxy.example/api/v1/event'
    }

    test('accept the deferred script of the analytics of the target, and count its size', async () => {
        const html = page({ body: `<script defer src="${SCRIPT}"></script>` })

        const without = await checkNotePage(page(), files())
        const result = await checkNotePage(html, files(), { analytics })

        expect(result.failures).toEqual([])
        expect(result.measure.script - without.measure.script).toBe(ANALYTICS_SCRIPT_BROTLI)
        expect(result.measure.requests).toEqual(['the page', FONT, STYLE])
    })

    test('refuse the script of the analytics when it stops the page, or with no settings', async () => {
        const blocking = await checkNotePage(
            page({ body: `<script src="${SCRIPT}"></script>` }),
            files(),
            { analytics }
        )
        const unknown = await checkNotePage(
            page({ body: `<script defer src="${SCRIPT}"></script>` }),
            files()
        )

        expect(blocking.failures.join('\n')).toContain('requests before the page shows')
        expect(unknown.failures).toContain(`files: ${SCRIPT} is not on the host of the notes`)
    })
})

describe('the script of a note page', () => {
    test('counts a script of an older JavaScript type', async () => {
        const body = `<script type="text/ecmascript">var a = "${noise(30_000, 5)}"</script>`

        const result = await checkNotePage(page({ body }), files())

        expect(result.failures.filter((line) => line.startsWith('inline script'))).toHaveLength(1)
    })

    test('does not count data in a script element, such as structured data', async () => {
        const body = `<script type="application/ld+json">{"name":"${noise(30_000, 4)}"}</script>`

        const result = await checkNotePage(page({ body }), files())

        expect(result.failures.filter((line) => line.includes('script'))).toEqual([])
    })
})

describe('the images of a note page (PERF-25)', () => {
    const image = (attributes: string): string =>
        `<img src="/i.png" alt="" width="4" height="3" ${attributes}>`

    test('pass when the first image loads at once with a high priority and the others lazily', async () => {
        const body =
            image('fetchpriority="high"') + image('loading="lazy"') + image('loading="lazy"')

        expect((await checkNotePage(page({ body }), files())).failures).toEqual([])
    })

    test('are counted, with the address of the first', async () => {
        const body = image('fetchpriority="high"') + image('loading="lazy"')

        expect((await checkNotePage(page({ body }), files())).measure.images).toEqual({
            count: 2,
            first: '/i.png'
        })
        expect((await checkNotePage(page(), files())).measure.images).toEqual({ count: 0 })
    })

    test('fail when the first image is lazy or has no high priority', async () => {
        expect(
            (
                await checkNotePage(
                    page({ body: image('loading="lazy" fetchpriority="high"') }),
                    files()
                )
            ).failures
        ).toEqual(['images: the first image is lazy'])
        expect((await checkNotePage(page({ body: image('') }), files())).failures).toEqual([
            'images: the first image has no high priority'
        ])
    })

    test('fail when another image is not lazy', async () => {
        const body = image('fetchpriority="high"') + image('')

        expect((await checkNotePage(page({ body }), files())).failures).toEqual([
            'images: image 2 is not lazy'
        ])
    })

    test('fail when an image has no width and no height', async () => {
        const body = '<img src="/i.png" alt="" fetchpriority="high">'

        expect((await checkNotePage(page({ body }), files())).failures).toEqual([
            'images: image 1 has no width and height'
        ])
    })
})

// Issue 89, PERF-20: a module script loads its static imports with it, so the
// script budget counts them, and the files of the `modulepreload` links.
describe('the imports of a module script of a note page', () => {
    const js = (text: string): Uint8Array => new TextEncoder().encode(text)
    const large = (seed: number): Uint8Array =>
        js(`var big = "${noise(PAGE_BUDGET.scriptBrotli * 2, seed)}"`)

    test('fail when a small module script imports a file above the script budget', async () => {
        const body = '<script type="module" src="/_astro/page.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({
                '/_astro/page.js': js('import{a as b}from"./chunk.js";b()'),
                '/_astro/chunk.js': large(4)
            })
        )

        expect(result.measure.scriptFiles).toEqual(['/_astro/page.js', '/_astro/chunk.js'])
        expect(result.measure.script).toBeGreaterThan(PAGE_BUDGET.scriptBrotli)
        expect(result.failures).toEqual([
            `script: ${String(result.measure.script)} bytes with Brotli, the budget is 10000`
        ])
    })

    test('follow the imports of each file, count each file once, and leave a dynamic import', async () => {
        const body = '<script type="module" src="/_astro/page.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({
                '/_astro/page.js': js(
                    'import "./a.js";\nimport * as b from \'/_astro/b.js\'\nconst late = () => import("./late.js")'
                ),
                '/_astro/a.js': js('export{c}from"../_astro/b.js";import"./page.js"'),
                '/_astro/b.js': js('import"./a.js";export const c=1')
            })
        )

        expect(result.failures).toEqual([])
        expect(result.measure.scriptFiles).toEqual([
            '/_astro/page.js',
            '/_astro/a.js',
            '/_astro/b.js'
        ])
    })

    test('follow the imports of an inline module script', async () => {
        const body = '<script type="module">import{x}from"/_astro/chunk.js";x()</script>'

        const result = await checkNotePage(page({ body }), files({ '/_astro/chunk.js': large(5) }))

        expect(result.measure.scriptFiles).toEqual(['/_astro/chunk.js'])
        expect(result.failures).toEqual([
            `script: ${String(result.measure.script)} bytes with Brotli, the budget is 10000`
        ])
    })

    test('count the files of the modulepreload links and their imports', async () => {
        const head =
            `<link rel="preload" href="${FONT}" as="font" type="font/woff2" crossorigin>` +
            `<link rel="stylesheet" href="${STYLE}">` +
            '<link rel="modulepreload" href="/_astro/early.js">'

        const result = await checkNotePage(
            page({ head }),
            files({
                '/_astro/early.js': js('import"./chunk.js"'),
                '/_astro/chunk.js': large(6)
            })
        )

        expect(result.measure.scriptFiles).toEqual(['/_astro/early.js', '/_astro/chunk.js'])
        expect(result.measure.requests).toEqual(['the page', FONT, STYLE])
        expect(result.failures).toEqual([
            `script: ${String(result.measure.script)} bytes with Brotli, the budget is 10000`
        ])
    })

    test('fail when a module script imports a file of another host, and do not read it', async () => {
        const body = '<script type="module" src="/_astro/page.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({ '/_astro/page.js': js('import"https://cdn.example.org/lib.js"') })
        )

        expect(result.failures).toEqual([
            'files: https://cdn.example.org/lib.js is not on the host of the notes'
        ])
    })

    test('do not follow the imports of a classic script', async () => {
        const body = '<script defer src="/_astro/old.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({ '/_astro/old.js': js('var text = "import \\"./chunk.js\\""') })
        )

        expect(result.failures).toEqual([])
        expect(result.measure.scriptFiles).toEqual(['/_astro/old.js'])
    })

    // Review of issue 89: the imports come from a lexer of JavaScript, not from the raw text.
    test('do not count an import in a comment, a string or a template', async () => {
        const body = '<script type="module" src="/_astro/page.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({
                '/_astro/page.js': js(
                    '// see import "./old.js"\n/* import "./older.js" */\nconst a = \'import "./x.js"\'\nconst b = `import x from "/_astro/big.js"`\nexport { a, b }'
                ),
                '/_astro/big.js': large(7)
            })
        )

        expect(result.failures).toEqual([])
        expect(result.measure.scriptFiles).toEqual(['/_astro/page.js'])
    })

    test('count an import with a comment in it, and with names that are not ASCII', async () => {
        const body =
            '<script type="module" src="/_astro/one.js"></script><script type="module" src="/_astro/two.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({
                '/_astro/one.js': js('import/*x*/{a}from"./chunk.js";a()'),
                '/_astro/two.js': js('import{ünï as \\u0062}from"./other.js";b()'),
                '/_astro/chunk.js': large(8),
                '/_astro/other.js': js('export const ünï=1')
            })
        )

        expect(result.measure.scriptFiles).toEqual([
            '/_astro/one.js',
            '/_astro/chunk.js',
            '/_astro/two.js',
            '/_astro/other.js'
        ])
        expect(result.failures).toEqual([
            `script: ${String(result.measure.script)} bytes with Brotli, the budget is 10000`
        ])
    })

    test('count a file once without the fragment of its address', async () => {
        const body =
            '<script type="module" src="/_astro/page.js#top"></script><script type="module" src="/_astro/page.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({ '/_astro/page.js': js('import"./page.js"') })
        )

        expect(result.measure.scriptFiles).toEqual(['/_astro/page.js'])
    })

    test('follow the imports of a file that a classic script loads first and a module later', async () => {
        const body =
            '<script defer src="/_astro/both.js"></script><script type="module" src="/_astro/both.js"></script>'

        const result = await checkNotePage(
            page({ body }),
            files({ '/_astro/both.js': js('import"./chunk.js"'), '/_astro/chunk.js': js('1') })
        )

        expect(result.measure.scriptFiles).toEqual(['/_astro/both.js', '/_astro/chunk.js'])
    })

    test('fail on a relative import of an inline module script, as the check has no page address', async () => {
        const body = '<script type="module">import "./chunk.js"</script>'

        const result = await checkNotePage(page({ body }), files())

        expect(result.failures).toEqual([
            'script: an inline module script imports ./chunk.js by a relative address'
        ])
        expect(result.measure.scriptFiles).toEqual([])
    })
})

// Issue 89, R113: the text of a page can need a font file besides the
// preloaded one (a letter such as ł or ř is in the `latin-ext` subset). The
// check shows each such file in its measure; it is never a failure.
describe('the font files that the text of a note page needs', () => {
    const EXT = '/_astro/noto-sans-latin-ext-wght-normal.def456.woff2'
    const face = (src: string, range: string, family = 'Noto Sans Variable'): string =>
        `@font-face{font-family:'${family}';font-display:swap;src:url(${src}) format('woff2-variations');unicode-range:${range}}`
    const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+2000-206F'
    const sheet = (...faces: string[]): Record<string, Uint8Array> => ({
        [STYLE]: new TextEncoder().encode(
            `${faces.join('')}body{font-family:'Noto Sans Variable'}`
        ),
        [EXT]: new Uint8Array(22_400)
    })
    const twoSubsets = sheet(face(FONT, LATIN), face(EXT, 'U+0100-02BA, U+1E00-1E9F'))

    test('show only the preloaded file for a text in its range', async () => {
        const result = await checkNotePage(
            page({ body: '<p>A visit to Zofia Wróbel, a café.</p>' }),
            files(twoSubsets)
        )

        expect(result.failures).toEqual([])
        expect(result.measure.textFonts).toEqual([{ href: FONT, bytes: 35_820, preloaded: true }])
    })

    test('show a second file that the text needs, as a measure only', async () => {
        const result = await checkNotePage(
            page({ body: '<p>A visit to Łucja Dvořák.</p>' }),
            files(twoSubsets)
        )

        expect(result.failures).toEqual([])
        expect(result.measure.textFonts).toEqual([
            { href: FONT, bytes: 35_820, preloaded: true },
            { href: EXT, bytes: 22_400, preloaded: false }
        ])
    })

    test('read the characters of the text only, not of a script or a style element', async () => {
        const result = await checkNotePage(
            page({
                body: '<p>Text.</p><script>var name = "Łucja"</script><style>p::after{content:"ř"}</style>'
            }),
            files(twoSubsets)
        )

        expect(result.measure.textFonts.map((font) => font.href)).toEqual([FONT])
    })

    test('read a single code point, a wildcard and a range in any case', async () => {
        const css = sheet(face(FONT, LATIN), face(EXT, 'u+1e0?, U+0141'))

        const wildcard = await checkNotePage(page({ body: '<p>Ḃ</p>' }), files(css))
        const single = await checkNotePage(page({ body: '<p>Ł</p>' }), files(css))
        const outside = await checkNotePage(page({ body: '<p>ł</p>' }), files(css))

        expect(wildcard.measure.textFonts.map((font) => font.href)).toEqual([FONT, EXT])
        expect(single.measure.textFonts.map((font) => font.href)).toEqual([FONT, EXT])
        expect(outside.measure.textFonts.map((font) => font.href)).toEqual([FONT])
    })

    test('resolve the address of a file from the style sheet, and count a face with no range for every letter', async () => {
        const result = await checkNotePage(
            page({ body: '<p>Łucja</p>' }),
            files({
                [STYLE]: new TextEncoder().encode(
                    face(FONT, LATIN) +
                        '@font-face{font-family:\'Noto Sans Variable\';src:url("./noto-sans-latin-ext-wght-normal.def456.woff2")}'
                ),
                [EXT]: new Uint8Array(22_400)
            })
        )

        expect(result.measure.textFonts).toEqual([
            { href: FONT, bytes: 35_820, preloaded: true },
            { href: EXT, bytes: 22_400, preloaded: false }
        ])
    })

    test('count only the faces of the family of the preloaded font', async () => {
        const result = await checkNotePage(
            page({ body: '<p>Łucja</p>' }),
            files(sheet(face(FONT, LATIN), face('/_astro/music.woff2', 'U+0000-FFFF', 'Bravura')))
        )

        expect(result.measure.textFonts.map((font) => font.href)).toEqual([FONT])
    })

    test('compare the family names in any case', async () => {
        const result = await checkNotePage(
            page({ body: '<p>Łucja</p>' }),
            files(sheet(face(FONT, LATIN), face(EXT, 'U+0100-02BA', 'noto sans variable')))
        )

        expect(result.measure.textFonts.map((font) => font.href)).toEqual([FONT, EXT])
    })

    test('count a face with an empty or invalid range for every letter', async () => {
        const empty = await checkNotePage(
            page({ body: '<p>Łucja</p>' }),
            files(sheet(face(FONT, LATIN), face(EXT, ' ')))
        )
        const invalid = await checkNotePage(
            page({ body: '<p>Łucja</p>' }),
            files(sheet(face(FONT, LATIN), face(EXT, 'latin-ext')))
        )

        expect(empty.measure.textFonts.map((font) => font.href)).toEqual([FONT, EXT])
        expect(invalid.measure.textFonts.map((font) => font.href)).toEqual([FONT, EXT])
    })

    test('mark a missing font file that the text needs, and go on', async () => {
        const missing = '/_astro/missing.woff2'
        const result = await checkNotePage(
            page({ body: '<p>Łucja</p>' }),
            files(sheet(face(FONT, LATIN), face(missing, 'U+0100-02BA')))
        )

        expect(result.failures).toEqual([])
        expect(result.measure.textFonts).toEqual([
            { href: FONT, bytes: 35_820, preloaded: true },
            { href: missing, bytes: 0, preloaded: false, missing: true }
        ])
    })
})

// Issue 87: an image of a note comes in sizes that fit the screen, in WebP.
describe('the variants of the images of a note page (PERF-25)', () => {
    const KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
    const cover = (attributes: string): string =>
        `<img src="/-/attachments/${KEY}/cover.jpg" alt="" width="1000" height="1500" fetchpriority="high" ${attributes}>`
    const srcset = `srcset="/-/attachments/${KEY}/w480-1/cover.webp 480w, /-/attachments/${KEY}/w800-1/cover.webp 800w"`

    test('pass with their variants and the size that they take', async () => {
        const body = cover(`${srcset} sizes="(min-width: 688px) 656px, calc(100vw - 2rem)"`)

        expect((await checkNotePage(page({ body }), files())).failures).toEqual([])
    })

    test('fail when an image of a note has no variant, or no sizes', async () => {
        expect((await checkNotePage(page({ body: cover('') }), files())).failures).toEqual([
            'images: image 1 has no variants in srcset'
        ])
        expect((await checkNotePage(page({ body: cover(srcset) }), files())).failures).toEqual([
            'images: image 1 has a srcset and no sizes'
        ])
    })

    test('fail when a variant is not a WebP of the host of the notes', async () => {
        const body = cover(
            'srcset="https://cdn.example.com/cover.webp 480w, /-/attachments/a/cover.png 800w" sizes="100vw"'
        )

        expect((await checkNotePage(page({ body }), files())).failures).toEqual([
            'images: image 1 has a variant on another host: https://cdn.example.com/cover.webp',
            'images: image 1 has a variant that is not a WebP: /-/attachments/a/cover.png'
        ])
    })

    test('a small image, an SVG and an image of another place need no variant', async () => {
        const body =
            `<img src="/-/attachments/${KEY}/icon.png" alt="" width="480" height="480" fetchpriority="high">` +
            `<img src="/-/attachments/${KEY}/plan.svg" alt="" width="1000" height="800" loading="lazy">` +
            '<img src="/i.png" alt="" width="1000" height="800" loading="lazy">'

        expect((await checkNotePage(page({ body }), files())).failures).toEqual([])
    })
})

describe('the times of a note page in Lighthouse (R57)', () => {
    const run = (lcp: number, tbt = 0, cls = 0): TimeRun => ({ lcp, tbt, cls })
    const budget = TIME_BUDGET.mobile

    test('the median of five runs in the budget passes', () => {
        const runs = [run(900), run(1_500), run(1_000), run(1_300), run(800)]

        expect(judgeTimes(budget, runs)).toEqual({ verdict: 'pass', failures: [] })
    })

    test('a time above its budget gets a second median of five', () => {
        const runs = [run(1_300), run(1_250), run(1_000), run(1_400), run(800, 150)]

        expect(judgeTimes(budget, runs)).toEqual({
            verdict: 'again',
            failures: ['LCP: median 1250 ms, the budget is 1200 ms']
        })
    })

    test('a second median in the budget passes, and one above it fails', () => {
        const slow = [run(1_300), run(1_250), run(1_000), run(1_400), run(800)]
        const fast = [run(1_100), run(1_000), run(1_150), run(900), run(1_300)]
        const blocking = [
            run(1_000, 120),
            run(1_000, 130),
            run(1_000, 90),
            run(1_000, 200),
            run(1_000, 10)
        ]

        expect(judgeTimes(budget, slow, fast)).toEqual({ verdict: 'pass', failures: [] })
        expect(judgeTimes(budget, slow, blocking)).toEqual({
            verdict: 'fail',
            failures: ['TBT: median 120 ms, the budget is 100 ms']
        })
    })

    test('refuses a judgement with no run', () => {
        expect(() => judgeTimes(budget, [])).toThrow('no run')
        expect(() => judgeTimes(budget, [run(900, 0, 0.1)], [])).toThrow('no run')
    })

    test('a layout shift above its budget fails at once', () => {
        const runs = [
            run(900, 0, 0.18),
            run(900, 0, 0.18),
            run(900, 0, 0),
            run(900, 0, 0.1),
            run(900)
        ]

        expect(judgeTimes(budget, runs)).toEqual({
            verdict: 'fail',
            failures: ['CLS: median 0.1, the budget is 0.02']
        })
    })

    test('the budget of a media note and of the desktop', () => {
        // 2.2 s (R190): the LCP of this page takes about 1.95 s or 2.10 s by chance.
        expect(TIME_BUDGET.mobileMedia.lcp).toBe(2_200)
        expect(TIME_BUDGET.desktop).toEqual({ lcp: 800, tbt: 50, cls: 0.02 })
        expect(
            judgeTimes(TIME_BUDGET.mobileMedia, [run(2_103), run(2_150), run(1_954)]).verdict
        ).toBe('pass')
        expect(
            judgeTimes(TIME_BUDGET.mobileMedia, [run(2_250), run(2_300), run(1_950)]).verdict
        ).toBe('again')
    })
})

describe('Brotli size', () => {
    test('is the size with the quality of the host (11)', () => {
        expect(brotliSize(new TextEncoder().encode('a'.repeat(10_000)))).toBeLessThan(30)
    })
})

// A real note can be larger than the budget (29 published notes have more than
// 100 KB of Markdown): `bun run budgets:pages` names its page in a warning,
// and does not fail (R57, issue 202).
describe('note pages above the HTML budget, after a build', () => {
    const SITE = fileURLToPath(new URL('..', import.meta.url))
    let dist: string | undefined

    afterEach(async () => {
        // Remove only a folder that this test made.
        if (dist !== undefined) {
            await rm(dist, { recursive: true, force: true })
            dist = undefined
        }
    })

    async function build(pages: Record<string, string>): Promise<string> {
        const cache = join(SITE, '.cache')
        await mkdir(cache, { recursive: true })
        dist = await mkdtemp(join(cache, 'budgets-spec-'))
        await mkdir(join(dist, '-', 'note'), { recursive: true })
        for (const [name, html] of Object.entries(pages)) {
            await Bun.write(join(dist, '-', 'note', name), html)
        }
        await Bun.write(join(dist, 'index.html'), `<p>${noise(PAGE_BUDGET.htmlBrotli * 2)}</p>`)
        return dist
    }

    const withCanonical = (path: string, body: string): string =>
        `<html><head><link rel="canonical" href="https://notes.dsebastien.net${path}"></head><body>${body}</body></html>`

    test('are named by their canonical URL, with their size with Brotli', async () => {
        const folder = await build({
            'aaaaaaaaaaaaaaaa.html': withCanonical(
                '/Big+note',
                `<p>${noise(PAGE_BUDGET.htmlBrotli * 2)}</p>`
            ),
            'bbbbbbbbbbbbbbbb.html': withCanonical('/Small+note', '<p>Small.</p>'),
            'cccccccccccccccc.html': withCanonical(
                '/Repeated',
                `<p>${'Same text. '.repeat(10_000)}</p>`
            )
        })

        const pages = await oversizedPages(folder)

        expect(pages.map((page) => page.page)).toEqual(['https://notes.dsebastien.net/Big+note'])
        expect(pages[0]?.bytes).toBeGreaterThan(PAGE_BUDGET.htmlBrotli)
    })

    test('are none when every note page is in the budget, and when the build has no note page', async () => {
        expect(
            await oversizedPages(await build({ 'a.html': withCanonical('/A', '<p>A.</p>') }))
        ).toEqual([])
        await rm(join(dist ?? '', '-'), { recursive: true })
        expect(await oversizedPages(dist ?? '')).toEqual([])
    })

    // Issue 202: the cheap bound and the pages spread over the cores give the
    // list and the numbers of the plain rule: every page of more raw bytes
    // than the budget at quality 11, one after the other, in the order of the
    // file names.
    test('are the pages and the numbers of the plain rule at quality 11', async () => {
        const folder = await build({
            // Under the budget raw: never compressed.
            'a0000000000000000.html': withCanonical('/Small', '<p>Small.</p>'),
            // Far under the budget at quality 5: settled by the bound.
            'b0000000000000000.html': withCanonical(
                '/Repeated',
                `<p>${'Same text. '.repeat(10_000)}</p>`
            ),
            'c0000000000000000.html': withCanonical('/Prose', prose(45_000, 3)),
            // Above the bound at quality 5, under the budget at quality 11.
            'd0000000000000000.html': withCanonical('/Near', `<p>${noise(40_000, 4)}</p>`),
            // Above the budget: noise, hexadecimal text, a long page of prose.
            'e0000000000000000.html': withCanonical('/Noise', `<p>${noise(60_000, 5)}</p>`),
            'f0000000000000000.html': withCanonical('/Hashes', `<p>${hex(75_000, 6)}</p>`),
            'g0000000000000000.html': withCanonical('/Long', prose(150_000, 7)),
            // No canonical link: named by its file.
            'h0000000000000000.html': `<p>${noise(50_000, 8)}</p>`
        })

        const plain: { page: string; bytes: number }[] = []
        const notes = join(folder, '-', 'note')
        for (const name of (await readdir(notes)).sort()) {
            const bytes = new Uint8Array(await readFile(join(notes, name)))
            if (bytes.byteLength <= PAGE_BUDGET.htmlBrotli) continue
            const size = brotliSize(bytes)
            if (size <= PAGE_BUDGET.htmlBrotli) continue
            const canonical = /<link rel="canonical" href="([^"]+)"/u.exec(
                new TextDecoder().decode(bytes)
            )?.[1]
            plain.push({ page: canonical ?? name, bytes: size })
        }
        const report = await pageBudgetReport(folder)

        expect(report.oversized).toEqual(plain)
        expect(plain.map((page) => page.page)).toEqual([
            'https://notes.dsebastien.net/Noise',
            'https://notes.dsebastien.net/Hashes',
            'https://notes.dsebastien.net/Long',
            'h0000000000000000.html'
        ])
        expect(await oversizedPages(folder)).toEqual(plain)
        // The bound settled the two pages far under the budget, and only them.
        expect(report).toMatchObject({ notePages: 8, measured: 5 })
    }, 30_000)
})

/** Hexadecimal text, as hashes: the worst text for the cheap bound that the tests know. */
function hex(bytes: number, seed: number): string {
    let state = seed
    let text = ''
    while (text.length < bytes) {
        state = (state * 1103515245 + 12345) % 2147483648
        text += state.toString(16).padStart(8, '0')
    }
    return text.slice(0, bytes)
}

/** Paragraphs and links of invented words, as the HTML of a note page. */
function prose(bytes: number, seed: number): string {
    let state = seed
    const next = (): number => (state = (state * 1103515245 + 12345) % 2147483648)
    let text = ''
    while (text.length < bytes) {
        text += `<p class="c${String(next() % 7)}">`
        for (let word = 0; word < 30; word += 1) text += `${(next() % 4_000).toString(36)} `
        text += `<a href="/-/note/${next().toString(36)}">${String(next() % 3_000)}</a></p>`
    }
    return text.slice(0, bytes)
}

// Issue 202: the bound skips a page whose size at quality 5 is at most 80 %
// of the budget. Brotli does not promise that quality 11 is smaller, so the
// margin is checked on several kinds of text, at the sizes where it matters.
describe('the cheap bound of the HTML budget', () => {
    const quality = (bytes: Uint8Array, level: number): number =>
        brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: level } })
            .byteLength

    test('is quality 5, and skips a page at most at 80 % of the budget', () => {
        expect(PAGE_SIZE_BOUND).toEqual({ quality: 5, skipAtMost: 24_000 })
    })

    test.each([
        ['hexadecimal text', (seed: number) => hex(52_000, seed)],
        ['random letters and digits', (seed: number) => noise(36_000, seed)],
        ['base64', (seed: number) => Buffer.from(noise(26_000, seed)).toString('base64')],
        ['prose with links', (seed: number) => prose(60_000, seed)],
        ['digits', (seed: number) => noise(70_000, seed).replace(/[a-z]/gu, '7')]
    ])('a page of %s skipped by the bound is under the budget at quality 11', (_kind, make) => {
        for (const seed of [1, 2]) {
            const bytes = new TextEncoder().encode(make(seed))
            const fast = quality(bytes, PAGE_SIZE_BOUND.quality)
            const exact = brotliSize(bytes)
            // The samples are near the bound, where a wrong skip could happen.
            expect(fast).toBeGreaterThan(PAGE_SIZE_BOUND.skipAtMost * 0.7)
            expect(fast).toBeLessThan(PAGE_BUDGET.htmlBrotli)
            // Quality 11 stays within the margin of the bound: a page at the
            // bound is under the budget.
            expect(exact * PAGE_SIZE_BOUND.skipAtMost).toBeLessThanOrEqual(
                fast * PAGE_BUDGET.htmlBrotli
            )
        }
    })
})

describe('the warning of a note page above the HTML budget', () => {
    test('names the page, its size with Brotli and the budget', () => {
        expect(
            pageBudgetWarning({ page: 'https://notes.dsebastien.net/Big+note', bytes: 31_234 })
        ).toBe(
            'the note page https://notes.dsebastien.net/Big+note has 31234 bytes of HTML with Brotli, above the budget of 30000 (R57)'
        )
    })
})

describe('the first request of a new instance of the Worker (issue 121, PERF-29)', () => {
    const times = (count: number, value: number): number[] =>
        Array.from({ length: count }, () => value)

    test('the map adds at most 60 ms at the 95th percentile to the floor, with 20 requests of each at least', () => {
        expect(FIRST_REQUEST_BUDGET).toEqual({ percentile: 95, added: 60, requests: 20 })
    })

    test('passes when the 95th percentile of the host is at most 60 ms above the one of the floor', () => {
        // The 95th percentile (nearest rank) of 20 times is the 19th.
        const verdict = judgeFirstRequests([...times(19, 200), 900], [...times(19, 140), 700])
        expect(verdict).toEqual({
            verdict: 'pass',
            host: { count: 20, p50: 200, p95: 200, max: 900 },
            floor: { count: 20, p50: 140, p95: 140, max: 700 },
            added: 60,
            failures: []
        })
    })

    test('fails when the map adds more than 60 ms at the 95th percentile', () => {
        const verdict = judgeFirstRequests(times(20, 201), times(20, 140))
        expect(verdict.verdict).toBe('fail')
        expect(verdict.added).toBe(61)
        expect(verdict.failures).toEqual([
            'first request of an instance: the map adds 61 ms at p95 (201 ms against 140 ms with no map), the budget is 60 ms'
        ])
    })

    test('a host faster than the floor passes', () => {
        expect(judgeFirstRequests(times(20, 120), times(20, 140)).verdict).toBe('pass')
    })

    test.each([
        [19, 20, 'the host'],
        [20, 19, 'the floor']
    ])(
        'gives no verdict with %d first requests of the host and %d of the floor',
        (host, floor, which) => {
            const verdict = judgeFirstRequests(times(host, 90), times(floor, 90))
            expect(verdict.verdict).toBe('too few')
            expect(verdict.failures).toEqual([
                `19 first requests of an instance on ${which}, the budget needs 20`
            ])
        }
    )

    test('the order of the times does not count', () => {
        const sorted = [...times(18, 80), 120, 300]
        expect(judgeFirstRequests([300, ...sorted.slice(0, 19).reverse()], sorted)).toEqual(
            judgeFirstRequests(sorted, sorted)
        )
    })
})

// Issue 275: the check of the first search runs on invented data of the size
// of the live site, so a list that grows the keys file shows in its bytes.
describe('the search data of the real size', () => {
    const data = inventedSearchData(LIVE_SEARCH_SIZE)
    const index = titleIndexOf(data.titles)

    test('has the notes and the noindex paths of the live site, the same at each run', () => {
        expect(data.titles).toHaveLength(LIVE_SEARCH_SIZE.entries)
        expect(data.noindexPaths).toHaveLength(LIVE_SEARCH_SIZE.noindex)
        expect(new Set(data.noindexPaths).size).toBe(LIVE_SEARCH_SIZE.noindex)
        const described = data.titles.flatMap((title) => title.description ?? [])
        expect(described).toHaveLength(LIVE_SEARCH_SIZE.described)
        const length = described.reduce((sum, text) => sum + text.length, 0) / described.length
        expect(Math.abs(length - LIVE_SEARCH_SIZE.descriptionLength)).toBeLessThan(6)
        const average =
            data.noindexPaths.reduce((sum, path) => sum + path.length, 0) / data.noindexPaths.length
        expect(Math.abs(average - LIVE_SEARCH_SIZE.noindexPathLength)).toBeLessThan(2)
        expect(inventedSearchData(LIVE_SEARCH_SIZE)).toEqual(data)
        expect(inventedSearchData(LIVE_SEARCH_SIZE, 2)).not.toEqual(data)
    })

    test('has about the parts of the title index of the live site', () => {
        const keys = Object.keys(index.keys).length
        expect(keys).toBeGreaterThan(LIVE_SEARCH_SIZE.titleKeys * 0.85)
        expect(keys).toBeLessThan(LIVE_SEARCH_SIZE.titleKeys * 1.15)
    })

    test('keeps the noindex list out of the keys file, and the keys file small', () => {
        const keys = new TextEncoder().encode(titleFilesOf(index).keys)
        expect(brotliSize(keys)).toBeLessThan(30_000)
        const list = new TextEncoder().encode(noindexFileOf(data.noindexPaths))
        // The list has the size that made the keys file of the live site 850 KB.
        expect(list.byteLength).toBeGreaterThan(700_000)
        expect(brotliSize(list)).toBeGreaterThan(60_000)
    })

    test('fails a first search that is over the budget, and only that one', () => {
        expect(firstSearchFailure(FIRST_SEARCH_BROTLI)).toBeUndefined()
        expect(firstSearchFailure(FIRST_SEARCH_BROTLI + 1)).toBe(
            `a first search loads ${String(FIRST_SEARCH_BROTLI + 1)} bytes, the budget is ${String(FIRST_SEARCH_BROTLI)} (R57)`
        )
    })
})
