import {
    AGENT_SEARCH_RESULTS,
    CANVAS_FILE_PREFIX,
    DEPLOYMENT_RECORD_FILE,
    pageMarkdownPath,
    pageOfMarkdownPath,
    SITE_ORIGIN
} from '@dsebastien-website/resolver'
import { createSearch } from '../../src/search/engine.ts'
import { TITLES_FOLDER } from '../../src/search/paths.ts'
import { titleSources } from '../../src/search/site-sources.ts'
import type { TitleMatch } from '../../src/search/titles.ts'
import { textStart } from '../bounded-text.ts'
import { FaultOfCaller, FaultOfSite } from './faults.ts'
import {
    CANVAS_JSON_BYTES,
    NOTE_BYTES,
    PATH_LENGTH,
    REDIRECTS,
    SITE_READS,
    SITE_TIME
} from './limits.ts'
import { fieldsOf } from './schema.ts'

// The one way of the MCP server to the site (issue 23): the public answers of
// the Worker of the site, through a service binding. The guards, the takedowns,
// the 410 of an unpublished note and the content signals of the site hold with
// no code here. One `Site` serves one call, so its limits count one call.

/** The Worker of the site: the service binding. */
export interface SiteBinding {
    fetch(request: Request): Promise<Response>
}

/** The Markdown form of a note or of a canvas, as the site gives it. */
export interface NoteText {
    /** The path that the site gave it at, after its redirects. */
    readonly path: string
    readonly text: string
    /** True when the form is longer than `NOTE_BYTES`: the text is its start. */
    readonly cut: boolean
    /** The `license` of the header block. */
    readonly license: string
    /** The content class of the header block, or `unknown` when there is no block. */
    readonly contentClass: string
    /** The `Content-Signal` header of the site, when it gives one. */
    readonly contentSignal?: string
}

/** Why the site gives no text for a path. */
export interface NoText {
    readonly path: string
    readonly problem: string
}

/** The file of a canvas, as the site gives it: nothing of a withheld card is in it. */
export interface CanvasFile {
    readonly path: string
    readonly file: Readonly<Record<string, unknown>>
}

const BUSY = 'Try again in some seconds.'

/**
 * Whether a text can be the path of a page of a note or of a canvas. It refuses every text
 * that is not a plain path of the site: a full address, a path that a reader of
 * URLs changes (`..`, a backslash, `//host`), a query, and the pages that are
 * neither (`/`, `/-/`, `/.well-known/`).
 */
function isNotePath(text: string): boolean {
    // The control characters are refused on purpose.
    // eslint-disable-next-line no-control-regex
    if (!text.startsWith('/') || text.length > PATH_LENGTH || /[\u0000-\u0020\\?#]/u.test(text)) {
        return false
    }
    let segments: string[]
    try {
        segments = text.slice(1).split('/').map(decodeURIComponent)
    } catch {
        return false
    }
    return !(
        segments.some((segment) => /^\.{0,2}$|[/\\]/u.test(segment)) ||
        segments[0] === '-' ||
        segments[0]?.startsWith('.') === true
    )
}

/** The path of a note, from the text of a caller. */
export function notePath(text: string): string {
    if (!isNotePath(text)) {
        throw new FaultOfCaller(
            'A path must be the path of a note, as the other commands give it: it starts with one "/", and it has no host, no query and no "..".'
        )
    }
    return text
}

/** Whether a path of the site is the one of a canvas: the page of each canvas ends so (D21). */
export const isCanvasPath = (path: string): boolean => decodeURIComponent(path).endsWith('.canvas')

/** Whether a path that is no path of a canvas is nearly one: other letters, or the end of its Markdown form. */
const isNearlyCanvasPath = (path: string): boolean =>
    !isCanvasPath(path) && /\.canvas(?:\.md)?$/iu.test(decodeURIComponent(path))

/** The path of a canvas, from the text of a caller. Another path of the site passes: `canvas()` says what is wrong with it. */
function canvasPath(text: string): string {
    if (!isNotePath(text)) {
        throw new FaultOfCaller(
            'A path must be the path of a canvas, as list_canvases gives it: it starts with one "/", and it has no host, no query and no "..".'
        )
    }
    return text
}

/** The address of a path on the site, for a reader. */
export const siteUrl = (path: string): string => new URL(path, SITE_ORIGIN).href

/** What differs between the Markdown form of a note and the one of a canvas. */
interface Kind {
    readonly name: 'note' | 'canvas'
    /** The command that reads it, and the one that finds it. */
    readonly command: string
    readonly finder: string
    /** The address of the form of a path, and the path of an address. */
    addressOf(path: string): string
    pathOf(address: string): string | undefined
}

/** A note is read at the address of its page, which knows its aliases and its old names. */
const NOTE: Kind = {
    name: 'note',
    command: 'read_note',
    finder: 'find_notes',
    addressOf: (path) => path,
    pathOf: (address) => address
}

/** A canvas is read at its Markdown path (`/-/md/<path>.canvas.md`). */
const CANVAS: Kind = {
    name: 'canvas',
    command: 'read_canvas',
    finder: 'list_canvases',
    addressOf: pageMarkdownPath,
    pathOf: (address) =>
        /^\/-\/md\/.+\.canvas\.md$/u.test(address) ? pageOfMarkdownPath(address) : undefined
}

/** Why a status of the site gives no text. A failure of the site is no reason: it can work later. */
function noText(status: number, path: string, { name, finder }: Kind): NoText {
    if (status >= 500) throw new FaultOfSite(`The site could not give a ${name}. ${BUSY}`)
    return {
        path,
        problem:
            status === 410
                ? `The author unpublished this ${name}.`
                : `No published ${name} has this path. Use ${finder} to find one.`
    }
}

/** The license and the class of the header block, in the block form and in the flow form of YAML. */
const LICENSE_LINES = [
    /\n[ \t]*license: "([\w.-]+)"\n(?:[ \t]*license_url: "[^"\n]*"\n)?[ \t]*content_class: "([a-z-]+)"\n/u,
    /"license":"([\w.-]+)",(?:"license_url":"[^"\n]*",)?"content_class":"([a-z-]+)"\}/u
]

function licenseOf(markdown: string): Pick<NoteText, 'license' | 'contentClass'> {
    const block = /^---\n[^]*?\n---\n/u.exec(markdown)?.[0] ?? ''
    for (const lines of LICENSE_LINES) {
        const [, license, contentClass] = lines.exec(block) ?? []
        if (license !== undefined && contentClass !== undefined) return { license, contentClass }
    }
    return { license: 'unknown', contentClass: 'unknown' }
}

/** The site, for one call. */
export class Site {
    readonly #binding: SiteBinding
    readonly #origin: string
    readonly #signal: AbortSignal
    readonly #search
    #reads = 0

    /** @param origin the origin of the request of the caller: the host of the site */
    constructor(binding: SiteBinding, origin: string) {
        this.#binding = binding
        this.#origin = origin
        this.#signal = AbortSignal.timeout(SITE_TIME)
        // The titles and the aliases, with the engine and the ranking of the search page (R63).
        this.#search = createSearch({
            ...titleSources(TITLES_FOLDER, (path) => this.read(path)),
            fullText: () => Promise.reject(new Error('the MCP server has no full text'))
        })
    }

    /** One public answer of the site. The request holds nothing of the caller but the path. */
    async read(path: string, accept = '*/*'): Promise<Response> {
        this.#reads += 1
        if (this.#reads > SITE_READS) {
            throw new FaultOfCaller(
                'This call needs too many reads of the site. Use fewer steps, or make two calls.',
                'call-limit'
            )
        }
        try {
            return await this.#binding.fetch(
                new Request(new URL(path, this.#origin), {
                    headers: { accept },
                    redirect: 'manual',
                    signal: this.#signal
                })
            )
        } catch {
            throw new FaultOfSite(`The site did not answer. ${BUSY}`)
        }
    }

    /** The bytes of a file of the site. `undefined` when the release has no such file. */
    async file(path: string): Promise<ArrayBuffer | undefined> {
        const answer = await this.read(path)
        if (answer.status === 404) {
            await answer.body?.cancel()
            return undefined
        }
        if (answer.status !== 200) {
            await answer.body?.cancel()
            throw new FaultOfSite(`The site could not give its data. ${BUSY}`)
        }
        try {
            return await answer.arrayBuffer()
        } catch {
            throw new FaultOfSite(`The site could not give its data. ${BUSY}`)
        }
    }

    /** The deployment record of the live release (STORE-08). */
    async record(): Promise<unknown> {
        const bytes = await this.file(`/${DEPLOYMENT_RECORD_FILE}`)
        return bytes === undefined ? undefined : JSON.parse(new TextDecoder().decode(bytes))
    }

    /** The notes whose title or alias matches a query, the best first. */
    async titles(query: string, limit: number): Promise<TitleMatch[]> {
        try {
            return await this.#search.titles(query, Math.min(limit, AGENT_SEARCH_RESULTS))
        } catch (error) {
            if (error instanceof FaultOfCaller || error instanceof FaultOfSite) throw error
            throw new FaultOfSite(`The titles of the site could not be read. ${BUSY}`)
        }
    }

    /** The text of a note, or why there is none. */
    note(path: string): Promise<NoteText | NoText> {
        return this.#markdown(notePath(path), NOTE)
    }

    /** The Markdown form of a canvas, or why there is none. */
    async canvas(path: string): Promise<NoteText | NoText> {
        const at = canvasPath(path)
        if (isNearlyCanvasPath(at)) {
            return {
                path: at,
                problem:
                    'The path of a canvas ends with ".canvas", in small letters and with nothing after it. Use list_canvases to find it.'
            }
        }
        return await this.#markdown(at, CANVAS)
    }

    /**
     * The file of a canvas (JSON Canvas 1.0), from the path that `canvas()`
     * gave. It is whole or refused: a part of it would be no JSON.
     */
    async canvasFile(path: string): Promise<CanvasFile | NoText> {
        const address = `${CANVAS_FILE_PREFIX}${canvasPath(path)}`
        const answer = await this.read(address, 'application/json')
        if (answer.status !== 200) {
            await answer.body?.cancel()
            return noText(answer.status, path, CANVAS)
        }
        const { text, cut } = await textStart(answer.body, CANVAS_JSON_BYTES).catch(() => {
            throw new FaultOfSite(`The file of a canvas broke off. ${BUSY}`)
        })
        if (cut) {
            throw new FaultOfCaller(
                `The file of this canvas has more than ${String(CANVAS_JSON_BYTES)} bytes, the limit, and a part of it is no JSON. Read the canvas with the format "markdown", or get the file at ${siteUrl(address)} . Its page is ${siteUrl(path)} .`,
                'call-limit'
            )
        }
        let file: ReturnType<typeof fieldsOf>
        try {
            file = fieldsOf(JSON.parse(text))
        } catch {
            file = undefined
        }
        if (file === undefined) throw new FaultOfSite(`The site could not give a canvas. ${BUSY}`)
        return { path, file }
    }

    /** The Markdown form of a note or of a canvas, after the redirects of the site. */
    async #markdown(path: string, kind: Kind): Promise<NoteText | NoText> {
        let at = path
        for (let redirects = 0; ; redirects += 1) {
            if (isCanvasPath(at) !== (kind === CANVAS)) {
                const { name, command } = kind === CANVAS ? NOTE : CANVAS
                return {
                    path: at,
                    problem: `This is the path of a ${name}. Read it with ${command}.`
                }
            }
            const answer = await this.read(kind.addressOf(at), 'text/markdown')
            const type = answer.headers.get('content-type') ?? ''
            if (answer.status === 200 && type.startsWith('text/markdown')) {
                const { text, cut } = await textStart(answer.body, NOTE_BYTES).catch(() => {
                    throw new FaultOfSite(`The text of a ${kind.name} broke off. ${BUSY}`)
                })
                const signal = answer.headers.get('content-signal')
                return {
                    path: at,
                    text,
                    cut,
                    ...licenseOf(text),
                    ...(signal === null ? {} : { contentSignal: signal })
                }
            }
            await answer.body?.cancel()
            const location = answer.headers.get('location')
            if ([301, 302, 307, 308].includes(answer.status) && location !== null) {
                const target = URL.parse(location, new URL(kind.addressOf(at), this.#origin))
                const next =
                    target?.origin === this.#origin ? kind.pathOf(target.pathname) : undefined
                if (redirects < REDIRECTS && next !== undefined && isNotePath(next)) {
                    at = next
                    continue
                }
                return { path: at, problem: `This path leads to no ${kind.name}.` }
            }
            return noText(answer.status, at, kind)
        }
    }
}
