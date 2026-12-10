import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import { applyRedirectList, redirectListFrom } from './redirects.ts'
import { resolve, type Resolution } from './resolver.ts'
import { resolverMapOf, type SiteFiles } from './site.ts'
import { canonicalPath, pageMarkdownPath } from './url.ts'

// The URL table of the site (issue 43, section 10 of the spec), on the
// resolver as a pure function. The test of the plain local server runs the
// same table over HTTP (`apps/site/src/urls-page.spec.ts`).
const TABLE = fileURLToPath(new URL('../../../fixtures/urls.json', import.meta.url))

interface Case {
    name: string
    request: string
    status: number
    page?: string
    canonical?: string
    file?: string
    location?: string
    cacheControl?: string
    suggestions?: string[]
}

interface Table {
    notes: { path: string; aliases: string[]; formerPaths?: string[] }[]
    removed: { path: string; aliases: string[]; formerPaths?: string[] }[]
    /** The published canvases, by their vault paths (issue 172). */
    canvases?: string[]
    redirects: unknown
    cases: Case[]
}

// The file is test data of this repository. The cast is the boundary: a wrong
// shape fails the tests that read it.
const table = (await Bun.file(TABLE).json()) as Table

// The files of the build, named so that the test sees which page is served.
const FILES: SiteFiles = {
    home: 'index.html',
    notFound: '404.html',
    gone: '410.html',
    robots: 'robots.txt',
    icon: 'favicon.ico',
    // The files of the PWA (issue 109), as the build names them.
    generated: {
        '/-/sw.js': { file: '-/sw.js', type: 'worker' },
        '/-/manifest.webmanifest': { file: '-/manifest.webmanifest', type: 'manifest' }
    },
    page: (path) => `page:${path}`,
    markdown: (path) => `markdown:${path}`,
    folder: (path) => `folder:${path}`,
    folderMarkdown: (path) => `folder-md:${path}`,
    // The name only: the expected file comes from the canonical paths of the table.
    choice: (paths) => `choice:${paths.map(canonicalPath).join('|')}`
}

// The generated pages that a row of the redirect list of the table leads
// to, and the pages of a list that the table asks for as Markdown.
const GENERATED: Record<string, string> = {
    '/-/recent/added': '-/recent/added.html',
    '/-/library': '-/library.html',
    '/-/tags/type/note': '-/tags/type.note.html'
}

// The Markdown forms of the pages that are no note (issue 215).
const FORMS: Record<string, string> = {
    '/': 'form:home',
    ...Object.fromEntries(Object.keys(GENERATED).map((path) => [path, `form:${path}`]))
}

// A canvas is read as the note of its address, `<path>.canvas.md` (D21).
const map = applyRedirectList(
    resolverMapOf(
        table.notes,
        { ...FILES, forms: FORMS },
        {},
        GENERATED,
        table.removed,
        (table.canvases ?? []).map((path) => ({ path: `${path}.md`, aliases: [] }))
    ),
    redirectListFrom(table.redirects)
).map

/** The vault path that the resolver reads: a canvas with `.md`. */
function resolverPathOf(path: string): string {
    return path.endsWith('.canvas') ? `${path}.md` : path
}

/** The answer that a case states, as the resolver gives it. */
function expected(entry: Case): Resolution {
    if (entry.status === 410) {
        return { kind: 'gone', file: FILES.gone }
    }
    if (entry.status === 404) {
        const suggestions = entry.suggestions ?? []
        return {
            kind: 'not-found',
            suggestions,
            file: suggestions.length > 1 ? `choice:${suggestions.join('|')}` : FILES.notFound
        }
    }
    if (entry.location !== undefined) {
        return {
            kind: 'redirect',
            status: entry.status === 302 ? 302 : 301,
            location: entry.location,
            cacheControl: entry.cacheControl ?? ''
        }
    }
    if (entry.file !== undefined) {
        const [kind = '', path = ''] = entry.file.split(/:(.*)/su)
        // The Markdown form of a note at its canonical URL (URL-11): the page
        // of the note, which names its Markdown; the handler chooses the form.
        if (kind === 'markdown' && !entry.request.startsWith('/-/md/')) {
            return { kind: 'page', file: FILES.page(resolverPathOf(path)), note: true }
        }
        // The Markdown form of a page that is no note (issue 215): a folder
        // list, or a page that the map names with its form.
        if (kind === 'form') {
            const folder = FILES.folder(decodeURIComponent(path.slice(1).replaceAll('+', ' ')))
            const form = FORMS[path]
            if (entry.request.startsWith('/-/md/')) {
                return form === undefined
                    ? {
                          kind: 'file',
                          file: FILES.folderMarkdown(folder.slice('folder:'.length)),
                          type: 'markdown'
                      }
                    : { kind: 'file', file: form, type: 'markdown' }
            }
            if (form === undefined) {
                return { kind: 'page', file: folder, note: true }
            }
            return {
                kind: 'page',
                file: path === '/' ? FILES.home : (GENERATED[path] ?? ''),
                markdown: pageMarkdownPath(path)
            }
        }
        if (kind === 'icon') {
            return { kind: 'file', file: FILES.icon, type: 'icon' }
        }
        if (kind === 'worker' || kind === 'manifest') {
            return { kind: 'file', file: entry.request.slice(1), type: kind }
        }
        return kind === 'markdown'
            ? { kind: 'file', file: FILES.markdown(resolverPathOf(path)), type: 'markdown' }
            : { kind: 'file', file: FILES.robots, type: 'text' }
    }
    const [kind = '', path = ''] = (entry.page ?? '').split(/:(.*)/su)
    // A page at a path that a note can have: the page of a note or a folder list.
    if (kind === 'note' || kind === 'canvas') {
        return { kind: 'page', file: FILES.page(resolverPathOf(path)), note: true }
    }
    return kind === 'folder'
        ? { kind: 'page', file: FILES.folder(path), note: true }
        : { kind: 'page', file: FILES.home, markdown: pageMarkdownPath('/') }
}

describe('URL table of the site', () => {
    test.each(table.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const at = entry.request.indexOf('?')
        const path = at < 0 ? entry.request : entry.request.slice(0, at)
        const query = at < 0 ? '' : entry.request.slice(at)
        expect(resolve(path, map, query)).toEqual(expected(entry))
    })

    // URL-05: a redirect target never redirects. Every variant reaches a
    // page with status 200 in one hop, and an old Markdown path the Markdown
    // of its note.
    test.each(
        table.cases
            .filter((entry) => entry.location !== undefined)
            .map((entry) => [entry.name, entry] as const)
    )('the target of "%s" is a page', (_name, entry) => {
        const location = entry.location ?? ''
        // A target on another host of the author is not asked: the run counts it as ok.
        if (location.startsWith('https://')) {
            return
        }
        const at = location.indexOf('?')
        const resolution = resolve(at < 0 ? location : location.slice(0, at), map)
        expect(resolution.kind).toBe(location.startsWith('/-/md/') ? 'file' : 'page')
    })

    test('the table has a case of each kind', () => {
        const statuses = new Set(table.cases.map((entry) => entry.status))
        expect([...statuses].sort()).toEqual([200, 301, 302, 404, 410])
        expect(table.cases.length).toBeGreaterThan(50)
    })
})
