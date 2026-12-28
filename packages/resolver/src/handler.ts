import { errorFormat, errorText, suffixFormat, type ErrorStatus } from './errors.ts'
import {
    CANVAS_EXTENSION,
    contentDisposition,
    DOWNLOAD_PARAMETER,
    downloadNameOf
} from './download.ts'
import {
    resolve,
    withoutMarkdownSuffix,
    type Resolution,
    type ResolverMap,
    type SiteFile
} from './resolver.ts'
import {
    contentSignal,
    type ContentClass,
    FILE_POLICY,
    FRAME_ONLY_POLICY,
    reportedPageHeaders,
    SCRIPTLESS_PAGE_POLICY,
    secured,
    WORKER_POLICY
} from './security.ts'
import {
    CANVAS_FILE_PREFIX,
    LLMS_PATH,
    pageMarkdownPath,
    pageOfMarkdownPath,
    SEARCH_PATH,
    SITE_ORIGIN,
    SITEMAP_INDEX_PATH
} from './url.ts'

// The answer of a request (MOD-09 and HOST-02 of the spec): the URL contract
// over HTTP, in plain TypeScript with the `Request` and `Response` of the web
// platform. It knows no host. The files of a release and of the attachment
// storage are behind a port (`Release`): the plain local server gives them
// from folders, the edge from the static files and the object storage of the
// host. So both give the same answers, and the tests of the URL contract run
// against both.

/** A part of a file: its first and its last byte. */
export interface ByteRange {
    readonly start: number
    readonly end: number
}

/** A file as a host stores it: a file of a release, or a file of the attachment storage. */
export interface StoredFile {
    /** The size of the whole file, in bytes. */
    readonly size: number
    /**
     * The entity tag of the file, with its quotes, in its strong or its weak
     * form. It changes when the file changes. A file without a tag never
     * answers 304.
     */
    readonly tag?: string
    /**
     * `br` when the bytes are the Brotli copy of the file (issue 228): the
     * answer says so, and its tag is never the one of the plain file.
     */
    readonly encoding?: 'br'
    /** The bytes of the file, or of a part of it. */
    readonly read: (range?: ByteRange) => BodyInit | Promise<BodyInit>
    /** Lets go of the file. The handler calls it when an answer needs no byte of the file. */
    readonly discard?: () => void | Promise<void>
}

/** The answer of a map in parts for a requested path and its query (`partedResolver()`). */
export type MapLookup = (path: string, query: string) => Promise<Resolution>

/** The files of one release of the site, as a host gives them. */
export interface Release {
    /**
     * The resolver map of the release: the whole map, or the lookup of a map
     * in parts (`partedResolver()`, issue 121), which reads the parts that a
     * request needs. A lookup that fails gives the server error page.
     */
    readonly map: ResolverMap | MapLookup
    /**
     * A file of the output of the build, by its name in the resolver map.
     * `undefined` when the release lacks it.
     */
    readonly file: (name: string) => Promise<StoredFile | undefined>
    /**
     * A file that the pages load (a style sheet, a script, a file of the
     * search), by the path of its URL. `undefined` when the path names no
     * such file, `'missing'` when the release names the file and lacks it.
     */
    readonly asset: (path: string) => Promise<StoredFile | 'missing' | undefined>
    /**
     * A file of the attachment storage, by its key. `undefined` when the
     * storage lacks it. A host without an attachment storage has no such
     * function: an attachment then answers 404.
     */
    readonly attachment?: (key: string) => Promise<StoredFile | undefined>
    /**
     * The server error page, read before any request: a failure never
     * depends on a file of the release, which can be the missing file
     * (NAV-20).
     */
    readonly serverErrorPage?: string
    /**
     * The origin of the absolute addresses of the Markdown texts of the
     * errors (`errorText()`), such as the listening address of the plain
     * server. Without it, the origin of the URL of the request, which a
     * host may give only when the host, not a header of the client, sets
     * it (see `errorText()`).
     */
    readonly origin?: string
    /**
     * The Content Security Policy of the pages of the release (SEC-01, the
     * file `PAGE_POLICY_FILE` of the build), read before any request. A
     * release without it gives its pages `FRAME_ONLY_POLICY`.
     */
    readonly pagePolicy?: string
    /** Takes the detail of a failure, which never goes into an answer. */
    readonly report?: (error: unknown) => void
}

/**
 * The folder of the images of the link cards in the output of the build
 * (CARD-06, issue 86): small WebP files named by the hash of their bytes.
 */
export const LINK_PREVIEW_FOLDER = '-/link-previews'

/**
 * The folders of the files that the pages load, in the output of the build:
 * the style sheets and the scripts, which Astro names with a hash, the
 * indexes of the search (decision R63), the data of the graph (issue 52) and
 * of the folder tree (issue 205), and the images of the link cards.
 * Each host gives a file of these folders by the path of its URL, and every
 * other file by the resolver map.
 */
export const ASSET_FOLDERS: readonly string[] = [
    '_astro',
    '-/search',
    '-/graph',
    '-/folders',
    LINK_PREVIEW_FOLDER
]

/**
 * THE SWITCH of the Brotli copies (issue 228, R204): the kinds of files that
 * have a copy at quality 11, by their folder. `true`: the build writes the
 * copies of its large text files, and the Worker runs for the folder and
 * gives them. `false`: no copy, and the host gives the folder without the
 * Worker. The author keeps `true` only for a kind that measures faster on the
 * preview host. The build, the Worker and its routes all read it here.
 */
export const BROTLI_FOLDERS: Readonly<Record<string, boolean>> = {
    // The style sheets and the scripts.
    '_astro': true,
    // The title index and the scripts of the full text.
    '-/search': true,
    // The data of the graph.
    '-/graph': true,
    // The data of the folder tree.
    '-/folders': true
}

/**
 * The folder of the Brotli copies in the output of the build. It is no folder
 * of `ASSET_FOLDERS` and the resolver map names none of its files, so a
 * request for a copy by its own path gets "not found".
 */
export const BROTLI_COPIES_FOLDER = '-/br'

/** The ends of the names of the text files that can have a Brotli copy. */
const TEXT_ASSET = /\.(?:css|js|json|svg)$/u

/**
 * The path of the Brotli copy of a file that the pages load, by the path of
 * the file. `undefined` for a file that never has one: its kind is off, or it
 * is no text. A path here does not say that the copy exists: the build writes
 * none for a small file.
 */
export function brotliCopyOf(
    path: string,
    folders: Readonly<Record<string, boolean>> = BROTLI_FOLDERS
): string | undefined {
    const on = Object.entries(folders).some(
        ([folder, copies]) => copies && path.startsWith(`/${folder}/`)
    )
    return on && TEXT_ASSET.test(path) ? `/${BROTLI_COPIES_FOLDER}${path}.br` : undefined
}

/**
 * The paths of the files that are kept for a year, because their names hold a
 * hash of their content: the files of the pages, the link previews, and the
 * search files that are named by their hash (the parts of the title index
 * under `titles/`, and the fragments, the index parts, the filters and the
 * meta file of Pagefind). A `*` stands for any characters, as in the
 * `_headers` file of the host. A search file with a fixed name (the keys file
 * `titles.json`, `pagefind-entry.json`, the scripts and the engines) is not
 * here: it keeps its check at each use.
 */
export const LONG_CACHE_PATHS: readonly string[] = [
    '/_astro/*',
    `/${LINK_PREVIEW_FOLDER}/*`,
    `${SEARCH_PATH}/titles/*`,
    `${SEARCH_PATH}/pagefind/fragment/*`,
    `${SEARCH_PATH}/pagefind/index/*`,
    `${SEARCH_PATH}/pagefind/filter/*`,
    `${SEARCH_PATH}/pagefind/pagefind.*.pf_meta`
]

/** The same paths, as one expression. */
const LONG_CACHE = new RegExp(
    `^(?:${LONG_CACHE_PATHS.map((path) => path.replaceAll('.', '\\.').replaceAll('*', '.*')).join(
        '|'
    )})$`,
    'u'
)

/**
 * The deployment record of a release (STORE-08), in the output of the build:
 * which revisions of the content store and of the code are live, and the
 * time of the build. The deployment writes it after the build, so the
 * resolver map never names it. Every host gives it at its path, never kept.
 */
export const DEPLOYMENT_RECORD_FILE = '-/deployment.json'

const HTML = 'text/html; charset=utf-8'
const TEXT = 'text/plain; charset=utf-8'

// The kinds of files are maps, not objects: the end of a name such as
// `constructor` is a key like any other.
const ASSET_TYPES = new Map(
    Object.entries({
        css: 'text/css; charset=utf-8',
        js: 'text/javascript; charset=utf-8',
        json: 'application/json; charset=utf-8',
        svg: 'image/svg+xml',
        png: 'image/png',
        webp: 'image/webp',
        woff2: 'font/woff2'
    })
)

/** The kinds of the attachments, by the end of their names. Every other file is plain bytes. */
const ATTACHMENT_TYPES = new Map(
    Object.entries({
        '3gp': 'video/3gpp',
        'avif': 'image/avif',
        'bmp': 'image/bmp',
        'flac': 'audio/flac',
        'gif': 'image/gif',
        'jpeg': 'image/jpeg',
        'jpg': 'image/jpeg',
        'm4a': 'audio/mp4',
        'mkv': 'video/x-matroska',
        'mov': 'video/quicktime',
        'mp3': 'audio/mpeg',
        'mp4': 'video/mp4',
        'ogg': 'audio/ogg',
        'ogv': 'video/ogg',
        'pdf': 'application/pdf',
        'png': 'image/png',
        'svg': 'image/svg+xml',
        'wav': 'audio/wav',
        'webm': 'video/webm',
        'webp': 'image/webp'
    })
)

/** The kinds of the files of the site that are not pages. */
const FILE_TYPES: Record<SiteFile['type'], string> = {
    markdown: 'text/markdown; charset=utf-8',
    text: TEXT,
    icon: 'image/x-icon',
    xml: 'application/xml; charset=utf-8',
    worker: 'text/javascript; charset=utf-8',
    manifest: 'application/manifest+json; charset=utf-8',
    // JSON Canvas 1.0 has no media type of its own: it is JSON (issue 189).
    canvas: 'application/json; charset=utf-8'
}

/**
 * How a client shows the Markdown form of a note: in the browser, or as a
 * file to save with its name (issue 137).
 */
export type MarkdownDisposition =
    { readonly kind: 'inline' } | { readonly kind: 'attachment'; readonly name: string }

/** What the answer of a Markdown form needs to know of the request. */
export interface MarkdownForm {
    /** The canonical path of its page. */
    readonly page: string
    readonly disposition: MarkdownDisposition
    /**
     * The `Vary` header, for an answer whose form follows a header of the
     * request (Markdown on request through `Accept`, URL-11). The Markdown
     * path has one form, so it has none. With it, the answer has a tag of its
     * own (`formTag()`), never the tag of the other form of its URL.
     */
    readonly vary?: string
    /** Other values of the `Link` header, after the canonical link (issue 216). */
    readonly links?: string
    /** The class of the note, for its Content Signals (R179). No key: own text. */
    readonly contentClass?: ContentClass | undefined
}

/**
 * The links of the home page to the files for agents and to the sitemap
 * index (issue 216), with registered relations where one fits (RFC 8288):
 * `describedby` for `llms.txt`; `sitemap` is the relation that crawlers
 * read, though no registry holds it.
 */
const HOME_LINKS =
    `<${LLMS_PATH}>; rel="describedby"; type="text/plain", ` +
    `<${SITEMAP_INDEX_PATH}>; rel="sitemap"; type="application/xml"`

/** The value of the `Link` header that names the Markdown form of a page (issue 216). */
function alternateLink(markdown: string): string {
    return `<${markdown}>; rel="alternate"; type="text/markdown"`
}

/**
 * The tag of the second form of a URL: the Markdown form of a note at its
 * canonical URL (URL-11, URL-18), or the Brotli copy of a file (issue 228). It
 * is the tag of the file with the name of the form at the end of its text, in
 * the same strong or weak form. The first form has the tag of its own file, so
 * the two forms of one URL never share a tag, also on a host whose tags are
 * the size and the time of a file. A cache that holds both forms and asks with
 * both tags gets 304 for the form that the server chose.
 */
function formTag(tag: string, form: 'md' | 'br'): string {
    return `${tag.slice(0, -1)}-${form}"`
}

/**
 * The answer of the Markdown form of a page: the bytes of the cleaned note of
 * a note (URL-10), or of the form that the build makes of a page that is no
 * note (issue 215), as Markdown, with the tag of the file for a 304 (URL-18). It
 * stays out of the index and names the page of its note as canonical, at the
 * canonical host on every host, as the canonical link of the page does
 * (IDX-16). A download says `Content-Disposition: attachment` with its file
 * name, and no cache keeps it. Every answer of a Markdown form goes through it: the Markdown
 * path, its download form (issue 137), and Markdown on request (URL-11).
 */
async function markdownFormResponse(
    request: Request,
    file: StoredFile,
    form: MarkdownForm
): Promise<Response> {
    const headers: Record<string, string> = {
        'x-robots-tag': 'noindex',
        'link': [
            `<${new URL(form.page, SITE_ORIGIN).href}>; rel="canonical"`,
            ...(form.links === undefined ? [] : [form.links])
        ].join(', '),
        'content-security-policy': FILE_POLICY,
        ...contentSignal(form.contentClass ?? 'own')
    }
    if (form.disposition.kind === 'attachment') {
        headers['content-disposition'] = contentDisposition(form.disposition.name)
        // A cache that ignores the query (U12) must never give the plain
        // Markdown path as a file to save: no cache keeps a download.
        headers['cache-control'] = 'no-store'
    }
    if (form.vary === undefined) {
        return await siteFileResponse(request, file, FILE_TYPES.markdown, 200, headers)
    }
    headers['vary'] = form.vary
    const tagged: StoredFile =
        file.tag === undefined ? file : { ...file, tag: formTag(file.tag, 'md') }
    return await siteFileResponse(request, tagged, FILE_TYPES.markdown, 200, headers)
}

/**
 * The answer of the file of a canvas (JSON Canvas 1.0, issue 189): always a
 * file to save, named by the query `download` (made safe again) or by the
 * file name of its path, which no cache keeps. It stays out of the index and
 * names the page of its canvas as canonical, as the Markdown form does.
 */
async function canvasFileResponse(
    request: Request,
    file: StoredFile,
    pathname: string,
    search: string
): Promise<Response> {
    const page = pathname.slice(CANVAS_FILE_PREFIX.length)
    const name =
        downloadNameOf(pathname, search, CANVAS_EXTENSION) ??
        downloadNameOf(pathname, `?${DOWNLOAD_PARAMETER}`, CANVAS_EXTENSION) ??
        `canvas${CANVAS_EXTENSION}`
    return await siteFileResponse(request, file, FILE_TYPES.canvas, 200, {
        'x-robots-tag': 'noindex',
        'link': `<${new URL(page, SITE_ORIGIN).href}>; rel="canonical"`,
        'content-security-policy': FILE_POLICY,
        'content-disposition': contentDisposition(name),
        'cache-control': 'no-store',
        // The file of a canvas is the text of the author.
        ...contentSignal('own')
    })
}

/**
 * How long a client keeps a file that the pages load: a year for a file that
 * is named with a hash of its bytes (`LONG_CACHE_PATHS`), and a check at each
 * use for a file whose name stays. The host gives the same headers to the
 * files that it serves without the Worker (the `_headers` file of
 * `apps/site/worker/deployment.ts`).
 */
function assetCacheControl(path: string): string {
    return LONG_CACHE.test(path)
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=0, must-revalidate'
}

/** The end of a name after its last dot, as written. */
function extensionOf(name: string): string {
    return name.slice(name.lastIndexOf('.') + 1)
}

/**
 * An answer with the bytes of a file, or of a part of it. A request of the
 * headers only (`HEAD`) gets no byte: the file is let go, and the answer
 * says the size that the bytes would have.
 */
async function fileResponse(
    request: Request,
    file: StoredFile,
    init: { status?: number; headers: Record<string, string>; encodeBody?: 'manual' },
    range?: ByteRange
): Promise<Response> {
    if (file.encoding !== undefined) {
        // The bytes are encoded already: without `encodeBody`, the Worker of
        // the host would encode them a second time.
        init = {
            ...init,
            headers: { ...init.headers, 'content-encoding': file.encoding },
            encodeBody: 'manual'
        }
    }
    if (request.method !== 'HEAD') {
        return new Response(await file.read(range), init)
    }
    await file.discard?.()
    const length = range === undefined ? file.size : range.end - range.start + 1
    return new Response(null, {
        ...init,
        // A host that does not know the size of a file gives 0 for it.
        headers: length > 0 ? { ...init.headers, 'content-length': String(length) } : init.headers
    })
}

/**
 * The part of a file that a range request asks for. `undefined` when the
 * request asks for the whole file: no range, a range in a form that the
 * handler does not take (several ranges), which HTTP lets a server answer
 * with the whole file, or an invalid range (its last byte before its first),
 * which a server ignores (RFC 9110, section 14.1.1). `null` when the range
 * is outside the file.
 */
function rangeOf(header: string | null, size: number): ByteRange | undefined | null {
    const match = header === null ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim())
    if (match === null) {
        return undefined
    }
    const [, first = '', last = ''] = match
    if (first === '' && last === '') {
        return undefined
    }
    if (first === '') {
        // The last bytes of the file.
        const length = Number(last)
        return length === 0 || size === 0
            ? null
            : { start: Math.max(size - length, 0), end: size - 1 }
    }
    const start = Number(first)
    if (last !== '' && Number(last) < start) {
        return undefined
    }
    const end = last === '' ? size - 1 : Math.min(Number(last), size - 1)
    return start >= size ? null : { start, end }
}

/**
 * The answer for an attachment: the whole file, or the part that a range
 * request asks for (HOST-05). The content of a hashed URL never changes, so
 * it can be kept for a year. An attachment is never a page: it runs no
 * script and loads nothing, also an SVG that is opened alone.
 */
async function attachmentResponse(
    request: Request,
    file: StoredFile,
    name: string,
    cacheControl = 'public, max-age=31536000, immutable'
): Promise<Response> {
    const type = ATTACHMENT_TYPES.get(extensionOf(name).toLowerCase()) ?? 'application/octet-stream'
    const headers: Record<string, string> = {
        'accept-ranges': 'bytes',
        'cache-control': cacheControl,
        'content-type': type,
        'x-content-type-options': 'nosniff',
        // The build cannot tell the images of the author from the images of
        // other people (R179): every attached file says that AI training is
        // not allowed.
        ...contentSignal('third-party')
    }
    // An SVG or any other file opened alone runs no script. The viewer of a
    // browser refuses a PDF in a sandbox, and it runs the PDF apart anyway.
    if (type !== 'application/pdf') {
        headers['content-security-policy'] =
            "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    }
    const range = rangeOf(request.headers.get('range'), file.size)
    if (range === null) {
        await file.discard?.()
        return new Response(null, {
            status: 416,
            headers: { ...headers, 'content-range': `bytes */${String(file.size)}` }
        })
    }
    if (range === undefined) {
        return await fileResponse(request, file, { headers })
    }
    return await fileResponse(
        request,
        file,
        {
            status: 206,
            headers: {
                ...headers,
                'content-range': `bytes ${String(range.start)}-${String(range.end)}/${String(file.size)}`
            }
        },
        range
    )
}

/**
 * The headers of every error answer: it is never kept, and its form follows
 * the `Accept` header (NAV-21, decision R64).
 */
const ERROR_HEADERS = { 'cache-control': 'no-store', 'vary': 'Accept' } as const

/**
 * The header of both forms of a note at its canonical URL: its page and its
 * Markdown (URL-11). A cache keeps one copy per value of `Accept`.
 */
const NOTE_VARY = { vary: 'Accept' } as const

/** The short Markdown text of an error answer, for an agent (NAV-21). */
function errorMarkdown(
    status: ErrorStatus,
    origin: string,
    suggestions: readonly string[] = []
): Response {
    return new Response(errorText(status, origin, suggestions), {
        status,
        headers: {
            'content-type': 'text/markdown; charset=utf-8',
            'content-security-policy': FILE_POLICY,
            ...ERROR_HEADERS
        }
    })
}

/** A short text with the status of an error, for a release without the page of that error. */
function errorPlain(status: ErrorStatus, text: string): Response {
    return new Response(text, {
        status,
        headers: { 'content-type': TEXT, 'content-security-policy': FILE_POLICY, ...ERROR_HEADERS }
    })
}

/**
 * The answer when the release lacks a file that the resolver map names, and
 * for every other failure: the server error page, or its short text, with no
 * detail of the failure (URL-33, NAV-20).
 */
function serverError(
    format: 'html' | 'markdown',
    page: string | undefined,
    origin: string
): Response {
    if (format === 'markdown') {
        return errorMarkdown(500, origin)
    }
    return page === undefined
        ? errorPlain(500, errorText(500, origin))
        : new Response(page, {
              status: 500,
              headers: {
                  'content-type': HTML,
                  ...reportedPageHeaders(SCRIPTLESS_PAGE_POLICY),
                  ...ERROR_HEADERS
              }
          })
}

/**
 * The answer of a failure for a request, with no detail of the failure: the
 * server error page, its short text when the host has no such page, or the
 * short Markdown text for an agent (NAV-20, NAV-21). The handler gives it
 * itself for a failure inside it. A host gives it for a failure outside of
 * the handler, such as a release that it cannot read.
 *
 * @param page the server error page, when the host has it
 * @param origin the origin of the addresses of the Markdown text (`Release.origin`)
 */
export function failureResponse(request: Request, page?: string, origin?: string): Response {
    const url = urlOf(request)
    if (url === undefined) {
        return badRequest()
    }
    return secured(
        serverError(
            errorFormat(url.pathname, request.headers.get('accept')),
            page,
            origin ?? url.origin
        )
    )
}

/**
 * The URL of a request. `undefined` when it does not parse: a plain server
 * builds it from the `Host` header of the client, which can be any text.
 */
function urlOf(request: Request): URL | undefined {
    try {
        return new URL(request.url)
    } catch {
        return undefined
    }
}

/** The answer to a request whose URL does not parse: the fault of the client, never kept. */
function badRequest(): Response {
    return secured(
        new Response('Bad request\n', {
            status: 400,
            headers: {
                'content-type': TEXT,
                'cache-control': 'no-store',
                'content-security-policy': FILE_POLICY
            }
        })
    )
}

/** A tag without the mark of its weak form: a 304 compares two tags weakly (RFC 9110, section 13.1.2). */
function strongForm(tag: string): string {
    return tag.startsWith('W/') ? tag.slice(2) : tag
}

/**
 * One step of the list of tags of an `If-None-Match` header: a tag in its
 * strong or its weak form, and the comma after it. A tag is read whole by its
 * quotes, so a tag that holds a comma is one tag (RFC 9110, section 8.8.3;
 * issue 117).
 */
const WANTED_TAG = /\s*(W\/"[^"]*"|"[^"]*")\s*(?:,|$)/uy

/**
 * True when an `If-None-Match` header names the tag, or any version of the
 * file (`*`, only as the whole header). A header that is not a list of
 * quoted tags names no tag.
 */
function namesTag(wanted: string, tag: string): boolean {
    if (wanted.trim() === '*') {
        return true
    }
    const strong = strongForm(tag)
    const step = new RegExp(WANTED_TAG)
    let named = false
    while (step.lastIndex < wanted.length) {
        const match = step.exec(wanted)
        if (match?.[1] === undefined) {
            return false
        }
        named ||= strongForm(match[1]) === strong
    }
    return named
}

/**
 * A file of the output of the build: a page or another file of the site. It
 * answers 304 when the request names its tag (URL-18). A client checks it
 * again at each use, so a new publication shows at once. With the status of
 * an error, it is the page of that error: never kept, and never 304.
 */
async function siteFileResponse(
    request: Request,
    file: StoredFile,
    type: string,
    status: 200 | 404 | 410 = 200,
    extra: Readonly<Record<string, string>> = {}
): Promise<Response> {
    if (status !== 200) {
        return await fileResponse(request, file, {
            status,
            headers: { 'content-type': type, ...extra, ...ERROR_HEADERS }
        })
    }
    const headers: Record<string, string> = {
        'content-type': type,
        'cache-control': 'public, max-age=0, must-revalidate',
        ...extra
    }
    if (file.tag !== undefined) {
        headers['etag'] = file.tag
        const wanted = request.headers.get('if-none-match')
        if (wanted !== null && namesTag(wanted, file.tag)) {
            await file.discard?.()
            return new Response(null, { status: 304, headers })
        }
    }
    return await fileResponse(request, file, { headers })
}

/**
 * The answer of a file that the pages load, by the path of its URL: with its
 * tag for a 304, and with the headers that the host gives to the files that it
 * serves without the Worker. A file that can have a Brotli copy has two forms
 * at its URL, so both say `Vary: Accept-Encoding` (issue 228).
 */
export async function assetResponse(
    request: Request,
    path: string,
    file: StoredFile,
    folders: Readonly<Record<string, boolean>> = BROTLI_FOLDERS
): Promise<Response> {
    const tagged: StoredFile =
        file.encoding === undefined || file.tag === undefined
            ? file
            : { ...file, tag: formTag(file.tag, file.encoding) }
    return secured(
        await siteFileResponse(
            request,
            tagged,
            ASSET_TYPES.get(extensionOf(path)) ?? 'application/octet-stream',
            200,
            {
                'cache-control': assetCacheControl(path),
                ...(brotliCopyOf(path, folders) === undefined ? {} : { vary: 'Accept-Encoding' })
            }
        )
    )
}

/**
 * The address of the note that a path with `.md` at its end names (issue
 * 217): the path without that suffix, by the rule of the resolver. `undefined`
 * for a path without the suffix, with nothing before it, or under the prefix
 * of the generated files.
 */
function noteAddressOf(pathname: string): string | undefined {
    const bare = pathname.startsWith('/-/') ? undefined : withoutMarkdownSuffix(pathname)
    return bare === undefined || bare === '/' || bare === '' ? undefined : bare
}

/**
 * The handler of a release: the answer of each request, through the
 * resolver. Each file comes from the resolver map or from the files that the
 * pages load, never from the request.
 */
export function siteHandler(release: Release): (request: Request) => Promise<Response> {
    /** The resolution of a path in the map of the release, whole or in parts. */
    async function lookup(path: string, query: string): Promise<Resolution> {
        return typeof release.map === 'function'
            ? await release.map(path, query)
            : resolve(path, release.map, query)
    }

    /** The answer of a request. `undefined` when the release lacks a file that it names. */
    async function answer(
        request: Request,
        pathname: string,
        search: string,
        origin: string,
        format: 'html' | 'markdown'
    ): Promise<Response | undefined> {
        // A file of the build comes first: an alias or a variant never hides it.
        const asset = await release.asset(pathname)
        if (asset === 'missing') {
            return undefined
        }
        if (asset !== undefined) {
            return await assetResponse(request, pathname, asset)
        }
        if (pathname === `/${DEPLOYMENT_RECORD_FILE}`) {
            const record = await release.file(DEPLOYMENT_RECORD_FILE)
            if (record !== undefined) {
                return await fileResponse(request, record, {
                    headers: {
                        'content-type': 'application/json; charset=utf-8',
                        'cache-control': 'no-store'
                    }
                })
            }
        }
        const resolution = await lookup(pathname, search)
        /** A file of the release as an answer. `undefined` when the release lacks it. */
        const fileOf = async (
            name: string,
            type: string,
            status: 200 | 404 | 410 = 200,
            extra: Readonly<Record<string, string>> = {}
        ): Promise<Response | undefined> => {
            const file = await release.file(name)
            // A page runs the scripts that its release allows, and names the
            // endpoint of its reports (issue 210); any other file of the site
            // runs nothing (SEC-01).
            const policy =
                type === HTML
                    ? reportedPageHeaders(release.pagePolicy ?? FRAME_ONLY_POLICY)
                    : { 'content-security-policy': FILE_POLICY }
            return file === undefined
                ? undefined
                : await siteFileResponse(request, file, type, status, { ...extra, ...policy })
        }
        switch (resolution.kind) {
            case 'not-found':
                if (format === 'markdown') {
                    return errorMarkdown(404, origin, resolution.suggestions)
                }
                return resolution.file === undefined
                    ? errorPlain(404, 'Not found\n')
                    : await fileOf(resolution.file, HTML, 404)
            case 'gone':
                // An unpublished note (URL-27, NAV-19).
                if (format === 'markdown') {
                    return errorMarkdown(410, origin)
                }
                return resolution.file === undefined
                    ? errorPlain(410, errorText(410, origin))
                    : await fileOf(resolution.file, HTML, 410)
            case 'attachment': {
                if (release.attachment === undefined) {
                    return errorPlain(404, 'Not found\n')
                }
                const file = await release.attachment(resolution.key)
                if (file !== undefined) {
                    return await attachmentResponse(request, file, resolution.name)
                }
                // A variant that the storage lacks (its width does not exist,
                // or the deploy could not make it, R92) gives the file of its
                // image, kept one hour: a later deploy can make the variant.
                const image =
                    resolution.image === undefined
                        ? undefined
                        : await release.attachment(resolution.image.key)
                // The map names the file, so the storage lacks it: a failure
                // of the release, never "not found" that a cache keeps (URL-33).
                return image === undefined || resolution.image === undefined
                    ? undefined
                    : await attachmentResponse(
                          request,
                          image,
                          resolution.image.name,
                          'public, max-age=3600'
                      )
            }
            case 'redirect': {
                // `<address>.md` of a note or a canvas (issue 217): the
                // Markdown of the note for a request that does not ask for
                // HTML first (`suffixFormat()`), else the redirect to its
                // page (R47), which varies with the header too (URL-11). Only
                // the variant that the resolver made by removing `.md` counts:
                // a redirect that the map holds for the address itself, which
                // leads elsewhere, stays as it is.
                const base = noteAddressOf(pathname)
                const note = base === undefined ? undefined : await lookup(base, '')
                const variant =
                    base !== undefined &&
                    note?.kind === 'page' &&
                    note.note === true &&
                    resolution.location.split('?')[0] === base
                if (variant && suffixFormat(request.headers.get('accept')) === 'markdown') {
                    return await answer(request, base, '', origin, 'markdown')
                }
                return new Response(null, {
                    status: resolution.status,
                    headers: {
                        'location': resolution.location,
                        'cache-control': resolution.cacheControl,
                        ...(variant ? NOTE_VARY : {})
                    }
                })
            }
            case 'file': {
                if (resolution.type === 'worker') {
                    // The service worker (issue 109) lives under `/-/` and
                    // serves the whole site; its policy is what it fetches.
                    const file = await release.file(resolution.file)
                    return file === undefined
                        ? undefined
                        : await siteFileResponse(request, file, FILE_TYPES.worker, 200, {
                              'service-worker-allowed': '/',
                              'content-security-policy': WORKER_POLICY
                          })
                }
                if (resolution.type === 'canvas') {
                    const file = await release.file(resolution.file)
                    return file === undefined
                        ? undefined
                        : await canvasFileResponse(request, file, pathname, search)
                }
                if (resolution.type !== 'markdown') {
                    return await fileOf(resolution.file, FILE_TYPES[resolution.type])
                }
                // The resolver gives the Markdown of a page only at its path
                // `/-/md/<path of the page>.md` (`pageMarkdownPath()`).
                const file = await release.file(resolution.file)
                const name = downloadNameOf(pathname, search)
                return file === undefined
                    ? undefined
                    : await markdownFormResponse(request, file, {
                          page: pageOfMarkdownPath(pathname),
                          disposition:
                              name === undefined
                                  ? { kind: 'inline' }
                                  : { kind: 'attachment', name },
                          contentClass: resolution.contentClass
                      })
            }
            case 'page': {
                // A note (or a canvas) has its Markdown form at its Markdown
                // path; the home page at the path that the map names (issue
                // 215). A folder list and the other generated pages have one
                // form.
                const form =
                    resolution.note === true ? pageMarkdownPath(pathname) : resolution.markdown
                if (form === undefined) {
                    // A generated page with one form, whatever the header
                    // asks: no `Vary`.
                    return await fileOf(resolution.file, HTML, 200, contentSignal('own'))
                }
                // Markdown on request (URL-11): only a request that asks for
                // Markdown looks for the Markdown form, so a page reads one
                // part of the map (R94). The entry of the map is the gate.
                const markdown = format === 'markdown' ? await lookup(form, '') : undefined
                // The `Link` header names the other form of the page, and the
                // home page names the files for agents too (issue 216): the
                // bytes of the page do not change.
                const home = pathname === '/' ? HOME_LINKS : undefined
                if (markdown?.kind !== 'file' || markdown.type !== 'markdown') {
                    const link = [alternateLink(form), ...(home === undefined ? [] : [home])]
                    return await fileOf(resolution.file, HTML, 200, {
                        ...NOTE_VARY,
                        link: link.join(', '),
                        ...contentSignal(resolution.contentClass ?? 'own')
                    })
                }
                const file = await release.file(markdown.file)
                return file === undefined
                    ? undefined
                    : await markdownFormResponse(request, file, {
                          page: pathname,
                          disposition: { kind: 'inline' },
                          vary: NOTE_VARY.vary,
                          ...(home === undefined ? {} : { links: home }),
                          contentClass: resolution.contentClass
                      })
            }
        }
    }

    return async (request) => {
        const url = urlOf(request)
        if (url === undefined) {
            return badRequest()
        }
        // The path is read as it is requested, with its percent-encoding.
        const { pathname, search } = url
        const origin = release.origin ?? url.origin
        const format = errorFormat(pathname, request.headers.get('accept'))
        try {
            return secured(
                (await answer(request, pathname, search, origin, format)) ??
                    serverError(format, release.serverErrorPage, origin)
            )
        } catch (error) {
            // The detail goes to the log of the host, never to the answer.
            release.report?.(error)
            return secured(serverError(format, release.serverErrorPage, origin))
        }
    }
}
