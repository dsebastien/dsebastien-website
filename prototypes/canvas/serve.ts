// The server of the prototype of issue 82: the page of a canvas and a note
// that embeds one, from the invented vault of `vault.ts`. Bound to every
// address, so a phone on the same network opens it too.
//
//     bun prototypes/canvas/serve.ts
//
// Then open http://localhost:4182 (or http://<this machine>:4182 on a phone).
// The style sheet is the one of the site (tokens, themes, component classes)
// with `canvas.css`, compiled by Tailwind at each request, so a change of a
// source file shows after a reload. Query parameters, for the screenshots:
// `design` (`aurora` or `signal`), `mode` (`dark` or `light`), `script=off`
// (no script on the page), `view` (`board` or `list`: that choice made) and
// `embed=1` (a canvas as an embed in the text of a note).

import { stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inlineCodeOf } from '../../apps/site/src/page-policy.ts'
import { EXTRA_FOLDER, extraVault } from './extra.ts'
import { buildSite, type PrototypePage, type PrototypeSite } from './site.ts'

const HERE = import.meta.dirname
const SITE = join(HERE, '../../apps/site')
const PORT = 4182

const DESIGNS = ['aurora', 'signal'] as const
const MODES = ['dark', 'light'] as const

interface Look {
    readonly design: (typeof DESIGNS)[number]
    readonly mode: (typeof MODES)[number]
    readonly script: boolean
    readonly view: 'board' | 'list' | undefined
    /** A canvas as an embed in a note, not as its page. */
    readonly embed: boolean
}

function oneOf<T extends string>(
    value: string | null | undefined,
    allowed: readonly T[]
): T | undefined {
    return allowed.find((each) => each === value)
}

/** The look of a request: its query first, then the cookie of the switches. */
function lookOf(request: Request): Look {
    const url = new URL(request.url)
    const cookie = /(?:^|;\s*)look=([a-z]+)-([a-z]+)/u.exec(request.headers.get('cookie') ?? '')
    return {
        design:
            oneOf(url.searchParams.get('design'), DESIGNS) ??
            oneOf(cookie?.[1], DESIGNS) ??
            'aurora',
        mode: oneOf(url.searchParams.get('mode'), MODES) ?? oneOf(cookie?.[2], MODES) ?? 'dark',
        script: url.searchParams.get('script') !== 'off',
        view: oneOf(url.searchParams.get('view'), ['board', 'list'] as const),
        embed: url.searchParams.get('embed') === '1'
    }
}

function escaped(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
}

// The sites: the invented vault, built at each request, and the second vault
// of `extra.ts` when its folder exists, built one time for each state of it.

/** The pages of both vaults, with the pages of the second vault named. */
interface Sites extends PrototypeSite {
    /** The addresses of the pages of the second vault. */
    readonly extra: ReadonlySet<string>
}

let extraSite: { changed: number; site: PrototypeSite } | undefined

async function sites(): Promise<Sites> {
    const invented = await buildSite()
    let changed: number | undefined
    try {
        changed = (await stat(join(EXTRA_FOLDER, 'site.json'))).mtimeMs
    } catch {
        // No second vault.
    }
    if (changed === undefined) return { ...invented, extra: new Set() }
    if (extraSite?.changed !== changed) {
        const vault = await extraVault()
        if (vault === undefined) return { ...invented, extra: new Set() }
        extraSite = { changed, site: await buildSite(vault) }
    }
    const { site } = extraSite
    return {
        stored: new Map([...invented.stored, ...site.stored]),
        pages: [...invented.pages, ...site.pages],
        files: new Map([...invented.files, ...site.files]),
        extra: new Set(site.pages.map((page) => page.href))
    }
}

// The style sheet: Tailwind compiles the style sheet of the site and
// `canvas.css` for the classes that the pages use.

interface Stylesheet {
    path: string
    base: string
    content: string
}
interface Compiler {
    build(candidates: string[]): string
}
interface Tailwind {
    compile(
        css: string,
        options: {
            base: string
            loadStylesheet(id: string, base: string): Promise<Stylesheet>
        }
    ): Promise<Compiler>
}

const FONTS = dirname(Bun.resolveSync('@fontsource-variable/noto-sans/index.css', SITE))

async function loadStylesheet(id: string, base: string): Promise<Stylesheet> {
    const path =
        id === 'tailwindcss'
            ? join(dirname(Bun.resolveSync('tailwindcss/package.json', SITE)), 'index.css')
            : id.startsWith('.') || isAbsolute(id)
              ? resolve(base, id)
              : Bun.resolveSync(id.endsWith('.css') ? id : `${id}/index.css`, SITE)
    const content = await Bun.file(path).text()
    return {
        path,
        base: dirname(path),
        // The files of the font come from this server.
        content: path.startsWith(FONTS)
            ? content.replaceAll('url(./files/', 'url(/-/fonts/')
            : content
    }
}

async function styleSheet(site: Sites): Promise<string> {
    const tailwind = (await import(
        pathToFileURL(Bun.resolveSync('tailwindcss', SITE)).href
    )) as Tailwind
    const forward = (path: string): string => path.replaceAll('\\', '/')
    const compiler = await tailwind.compile(
        `@import '${forward(join(SITE, 'src/styles/global.css'))}';\n@import '${forward(join(HERE, 'canvas.css'))}';\n`,
        { base: HERE, loadStylesheet }
    )
    const look: Look = {
        design: 'aurora',
        mode: 'dark',
        script: true,
        view: undefined,
        embed: false
    }
    const html = [indexPage(site, look), ...site.pages.map((page) => pageOf(site, page, look))]
    const classes = new Set<string>()
    for (const text of html) {
        for (const [, value = ''] of text.matchAll(/class="([^"]*)"/gu)) {
            for (const name of value.split(/\s+/u)) classes.add(name)
        }
    }
    return compiler.build([...classes])
}

// The frame of a page: a small header with the pages and the switches.

function frame(site: Sites, look: Look, title: string, path: string, main: string): string {
    const pageLink = (page: PrototypePage): string =>
        `<a class="link" href="${page.href}">${escaped(page.title)}</a>`
    const choice = (label: string, design: string, mode: string): string => {
        const chosen = design === look.design && mode === look.mode
        return `<a class="rounded-pill px-3 py-1 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center ${
            chosen ? 'bg-surface-elevated text-primary' : 'text-muted'
        }" href="/-/look?design=${design}&amp;mode=${mode}&amp;back=${encodeURIComponent(path)}"${
            chosen ? ' aria-current="true"' : ''
        }>${label}</a>`
    }
    return `<!doctype html>
<html lang="en" data-theme="${look.mode}"${look.design === 'aurora' ? '' : ` data-design="${look.design}"`}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<meta name="robots" content="noindex">
<link rel="icon" href="data:,">
<title>${escaped(title)} (prototype of issue 82)</title>
<link rel="stylesheet" href="/-/prototype.css">
</head>
<body class="flex min-h-screen flex-col">
<header class="border-b border-border bg-surface">
<div class="mx-auto flex w-full max-w-[100rem] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm">
<a class="display text-lg text-primary" href="/">Canvas prototype</a>
<nav class="flex flex-wrap gap-x-4 gap-y-1" aria-label="Pages">${site.pages
        .filter(
            (page) =>
                !site.extra.has(page.href) &&
                (page.kind === 'canvas' || page.title === 'Garden journal')
        )
        .map(pageLink)
        .join('')}</nav>
<nav class="ml-auto flex flex-wrap gap-1" aria-label="Theme and mode">
${choice('Aurora dark', 'aurora', 'dark')}${choice('Aurora light', 'aurora', 'light')}${choice('Signal dark', 'signal', 'dark')}${choice('Signal light', 'signal', 'light')}
</nav>
${
    site.extra.size === 0
        ? ''
        : `<details class="w-full border-t border-border pt-2"><summary class="cursor-pointer text-muted any-pointer-coarse:flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center">Canvases of the vault (${String(site.extra.size)})</summary><nav class="flex flex-wrap gap-x-4 gap-y-1 pt-2" aria-label="Canvases of the vault">${site.pages
              .filter((page) => site.extra.has(page.href))
              .map(pageLink)
              .join('')}</nav></details>`
}
</div>
</header>
<main class="mx-auto w-full max-w-[100rem] flex-1 px-4 py-8">
${main}
</main>
${look.script ? '<script type="module" src="/-/canvas/loader.js"></script>' : ''}
</body>
</html>
`
}

/** Some invented lines around an embed, so that its page scrolls as a note does. */
const FILLER = Array.from(
    { length: 6 },
    (_, index) =>
        `<p>Line ${String(index + 1)} of an invented note: the beds, the compost and the water of a garden, to give this page a text that scrolls above and below the canvas.</p>`
).join('')

function pageOf(site: Sites, page: PrototypePage, look: Look): string {
    if (page.kind === 'canvas' && look.embed && page.embed !== undefined) {
        // Any canvas as an embed, in the text of an invented note.
        return frame(
            site,
            look,
            page.title,
            page.href,
            `<article class="mx-auto max-w-[72ch]">
<h1 class="display mb-6 text-3xl sm:text-4xl">A note that embeds “${escaped(page.title)}”</h1>
<div class="note-text">${FILLER}${page.embed}${FILLER}${FILLER}</div>
</article>`
        )
    }
    if (page.kind === 'canvas') {
        // A query of the screenshots makes the choice that a reader makes with the switch.
        const html =
            look.view === undefined
                ? page.html
                : page.html
                      .replace(' class="canvas-auto" checked', ' class="canvas-auto"')
                      .replace(
                          `class="canvas-choice canvas-as-${look.view}"`,
                          `class="canvas-choice canvas-as-${look.view}" checked`
                      )
        return frame(
            site,
            look,
            page.title,
            page.href,
            `<p class="mb-2 text-sm font-semibold tracking-wide text-eyebrow uppercase">Canvas</p>
<h1 class="display mb-6 text-3xl sm:text-4xl">${escaped(page.title)}</h1>
${html}`
        )
    }
    return frame(
        site,
        look,
        page.title,
        page.href,
        `<article class="mx-auto max-w-[72ch]">
<h1 class="display mb-6 text-3xl sm:text-4xl">${escaped(page.title)}</h1>
<div class="note-text">${page.html}</div>
</article>`
    )
}

function indexPage(site: Sites, look: Look): string {
    const items = site.pages
        .map(
            (page) =>
                `<li><a class="link" href="${page.href}">${escaped(page.title)}</a> <span class="text-muted">(${page.kind === 'canvas' ? 'a canvas' : 'a note'})</span></li>`
        )
        .join('')
    const stored = [...site.stored.keys()]
        .map(
            (path, index) =>
                `<li><a class="link" href="/-/store/${String(index)}">${escaped(path)}</a></li>`
        )
        .join('')
    return frame(
        site,
        look,
        'Canvas prototype',
        '/',
        `<article class="mx-auto max-w-[72ch]">
<h1 class="display mb-6 text-3xl sm:text-4xl">Canvas files on the site</h1>
<div class="note-text">
<p>The prototype of issue 82, on an invented vault. A canvas is a page, and the note “Garden journal” embeds one. Add <code>?script=off</code> to a page to see it with no script.</p>
<h2>Pages</h2>
<ul>${items}</ul>
<h2>What reaches the content store</h2>
<p>The cleaned canvas of each published canvas, after the filter of the tool:</p>
<ul>${stored}</ul>
</div>
</article>`
    )
}

// The scripts of the page: the first file comes with the page, the others load at their first use.

async function script(name: 'loader' | 'pan-zoom' | 'export'): Promise<string> {
    const result = await Bun.build({
        entrypoints: [join(HERE, 'client', `${name}.ts`)],
        target: 'browser',
        format: 'esm',
        minify: true
    })
    const [output] = result.outputs
    if (!result.success || output === undefined) {
        throw new Error(result.logs.map((log) => log.message).join('\n'))
    }
    return output.text()
}

const server = Bun.serve({
    port: PORT,
    hostname: '0.0.0.0',
    async fetch(request) {
        const url = new URL(request.url)
        const look = lookOf(request)
        const html = (text: string): Response => {
            // The rule of the site: a page with a `style` attribute stops the build.
            inlineCodeOf(text, url.pathname)
            return new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8' } })
        }
        if (url.pathname === '/-/look') {
            const design = oneOf(url.searchParams.get('design'), DESIGNS) ?? 'aurora'
            const mode = oneOf(url.searchParams.get('mode'), MODES) ?? 'dark'
            const back = url.searchParams.get('back') ?? '/'
            return new Response(null, {
                status: 303,
                headers: {
                    'location': back.startsWith('/') && !back.startsWith('//') ? back : '/',
                    'set-cookie': `look=${design}-${mode}; Path=/; SameSite=Lax`
                }
            })
        }
        if (url.pathname.startsWith('/-/fonts/')) {
            const name = url.pathname.slice('/-/fonts/'.length)
            if (!/^[a-z0-9-]+\.woff2$/u.test(name)) return new Response('no', { status: 400 })
            return new Response(Bun.file(join(FONTS, 'files', name)), {
                headers: { 'cache-control': 'max-age=3600' }
            })
        }
        const part = /^\/-\/canvas\/(loader|pan-zoom|export)\.js$/u.exec(url.pathname)?.[1]
        if (part === 'loader' || part === 'pan-zoom' || part === 'export') {
            return new Response(await script(part), {
                headers: { 'content-type': 'text/javascript; charset=utf-8' }
            })
        }
        const site = await sites()
        if (url.pathname === '/-/pages.json') {
            // The pages, for the script of the screenshots.
            return Response.json(
                site.pages.map(({ href, title, kind, html }) => ({
                    href,
                    title,
                    kind,
                    extra: site.extra.has(href),
                    // The width of the frame of a canvas, in its own pixels.
                    width: Number(/canvas-picture" viewBox="\S+ \S+ (\S+) /u.exec(html)?.[1] ?? 0)
                }))
            )
        }
        if (url.pathname === '/-/prototype.css') {
            return new Response(await styleSheet(site), {
                headers: { 'content-type': 'text/css; charset=utf-8' }
            })
        }
        if (url.pathname.startsWith('/-/store/')) {
            const text = [...site.stored.values()][Number(url.pathname.slice('/-/store/'.length))]
            if (text !== undefined) {
                return new Response(text, {
                    headers: { 'content-type': 'application/json; charset=utf-8' }
                })
            }
        }
        const file = site.files.get(url.pathname)
        if (file !== undefined) {
            return new Response(await file.bytes(), {
                headers: {
                    'content-type': file.contentType,
                    // An SVG of a vault can hold a script: it gets no right to run one.
                    'content-security-policy':
                        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                    'x-content-type-options': 'nosniff'
                }
            })
        }
        if (url.pathname === '/') return html(indexPage(site, look))
        const page = site.pages.find((each) => each.href === url.pathname)
        if (page !== undefined) return html(pageOf(site, page, look))
        return new Response('not found', { status: 404 })
    }
})

process.stdout.write(`The prototype: http://localhost:${String(server.port)}\n`)
