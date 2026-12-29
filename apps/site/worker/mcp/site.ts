import { AGENT_SEARCH_RESULTS, DEPLOYMENT_RECORD_FILE } from '@dsebastien-website/resolver'
import { createSearch } from '../../src/search/engine.ts'
import { TITLES_FOLDER } from '../../src/search/paths.ts'
import { titleSources } from '../../src/search/site-sources.ts'
import type { TitleMatch } from '../../src/search/titles.ts'
import { textStart } from '../bounded-text.ts'
import { FaultOfCaller, FaultOfSite } from './faults.ts'
import { NOTE_BYTES, PATH_LENGTH, REDIRECTS, SITE_READS, SITE_TIME } from './limits.ts'

// The one way of the MCP server to the site (issue 23): the public answers of
// the Worker of the site, through a service binding. The guards, the takedowns,
// the 410 of an unpublished note and the content signals of the site hold with
// no code here. One `Site` serves one call, so its limits count one call.

/** The Worker of the site: the service binding. */
export interface SiteBinding {
    fetch(request: Request): Promise<Response>
}

/** The Markdown form of a note, as the site gives it. */
export interface NoteText {
    /** The path that the site gave it at, after its redirects. */
    readonly path: string
    readonly text: string
    /** True when the note is longer than `NOTE_BYTES`: the text is its start. */
    readonly cut: boolean
    /** The `license` of the header block of the note. */
    readonly license: string
    /** The content class of the header block, or `unknown` when the note has no block. */
    readonly contentClass: string
    /** The `Content-Signal` header of the site, when it gives one. */
    readonly contentSignal?: string
}

/** Why the site gives no text for a path. */
export interface NoText {
    readonly path: string
    readonly problem: string
}

const BUSY = 'Try again in some seconds.'

/**
 * Whether a text can be the path of a page of a note. It refuses every text
 * that is not a plain path of the site: a full address, a path that a reader of
 * URLs changes (`..`, a backslash, `//host`), a query, and the pages that are
 * no note (`/`, `/-/`, `/.well-known/`).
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
                'This call needs too many reads of the site. Use fewer steps, or make two calls.'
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
    async note(path: string): Promise<NoteText | NoText> {
        let at = notePath(path)
        for (let redirects = 0; ; redirects += 1) {
            const answer = await this.read(at, 'text/markdown')
            const type = answer.headers.get('content-type') ?? ''
            if (answer.status === 200 && type.startsWith('text/markdown')) {
                const { text, cut } = await textStart(answer.body, NOTE_BYTES).catch(() => {
                    throw new FaultOfSite(`The text of a note broke off. ${BUSY}`)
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
                const target = URL.parse(location, new URL(at, this.#origin))
                if (
                    redirects < REDIRECTS &&
                    target?.origin === this.#origin &&
                    isNotePath(target.pathname)
                ) {
                    at = target.pathname
                    continue
                }
                return { path: at, problem: 'This path leads to no note.' }
            }
            if (answer.status === 410) {
                return { path: at, problem: 'The author unpublished this note.' }
            }
            if (answer.status >= 500) {
                throw new FaultOfSite(`The site could not give a note. ${BUSY}`)
            }
            return {
                path: at,
                problem: 'No published note has this path. Use find_notes to find one.'
            }
        }
    }
}
