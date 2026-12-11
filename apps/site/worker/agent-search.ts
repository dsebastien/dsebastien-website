import { FILE_POLICY, SECURITY_HEADERS, SITE_ORIGIN } from '@dsebastien-website/resolver'
import { createSearch, type Search } from '../src/search/engine.ts'
import { TITLES_FOLDER } from '../src/search/paths.ts'
import { titleSources } from '../src/search/site-sources.ts'
import type { TitleMatch } from '../src/search/titles.ts'

// The search endpoint for agents (issue 218, R144): `GET /.well-known/search?q=<query>`,
// answered as Markdown. It searches the display titles and the aliases of the
// published notes with the title index that the build already writes
// (SRCH-02): the keys file and the one part that the letters of the query
// need, from the static files of the Worker, with the engine and the ranking
// of the search page (`createSearch()`). It adds no file to the output of the
// build and reads no full text. Each request costs the keys file and one
// part; the rate limit per client address keeps that cost small.

/** The path of the endpoint (a reserved root name, URL-09). */
export const AGENT_SEARCH_PATH = '/.well-known/search'

/** The most notes of an answer. */
export const AGENT_SEARCH_RESULTS = 20

/** The most characters of a query (code points); a longer one answers 400. */
export const AGENT_SEARCH_QUERY_LENGTH = 200

/** The rate limit per client address: requests, in a period of seconds (10 or 60 for the binding). */
export const AGENT_SEARCH_RATE = { limit: 30, period: 60 } as const

/** The name of the Workers Rate Limiting binding. */
export const SEARCH_LIMITER_BINDING = 'SEARCH_LIMITER'

/** The seconds that a client waits after a 503. */
const RETRY_AFTER_FAILURE = 10

/** The binding of the Workers Rate Limiting API: what the endpoint uses of it. */
export interface RateLimiter {
    limit(options: { key: string }): Promise<{ success: boolean }>
}

/** What the endpoint takes of the bindings of the Worker. */
export interface AgentSearchEnvironment {
    /** The static files of the release: the files of the title index. */
    readonly ASSETS: { fetch(request: Request): Promise<Response> }
    /** The rate limit of the endpoint. Without it (a local server, a preview) the endpoint has none. */
    readonly SEARCH_LIMITER?: RateLimiter
}

/** True for a request of the endpoint: its path, with or without a final slash. */
export function isAgentSearchPath(pathname: string): boolean {
    return pathname === AGENT_SEARCH_PATH || pathname === `${AGENT_SEARCH_PATH}/`
}

/**
 * A text of the vault or of a query as one line of plain Markdown: the white
 * space is one space, the control characters go, and each sign that Markdown
 * can read (a link, an image, an autolink, a code span, emphasis, a table, an
 * entity, a heading) is escaped with a backslash.
 */
export function markdownLine(text: string): string {
    return text
        .replace(/[\p{Cc}\s]+/gu, ' ')
        .trim()
        .replace(/[\\`*_[\]()<>!#|~&{}]/gu, (sign) => `\\${sign}`)
}

/** The address of a note on the canonical host, or `undefined` for a path that is not one. */
function addressOf(path: string): string | undefined {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return undefined
    const url = new URL(path, SITE_ORIGIN)
    if (url.origin !== SITE_ORIGIN) return undefined
    // A parenthesis in an address would end a Markdown link early.
    return url.href.replaceAll('(', '%28').replaceAll(')', '%29')
}

/** The line of a note of the answer. */
function lineOf(match: TitleMatch): string | undefined {
    const address = addressOf(match.path)
    if (address === undefined) return undefined
    const alias = match.aliasOf === undefined ? '' : `: alias of ${markdownLine(match.aliasOf)}`
    const type = match.type === undefined ? '' : ` (${markdownLine(match.type)})`
    return `- [${markdownLine(match.text)}](${address})${alias}${type}`
}

/** Headers of every answer: the security headers, the policy of a file, and no index. */
function answerHeaders(extra: Record<string, string>): Headers {
    const headers = new Headers({
        'content-type': 'text/markdown; charset=utf-8',
        'content-security-policy': FILE_POLICY,
        'x-robots-tag': 'noindex',
        ...SECURITY_HEADERS,
        ...extra
    })
    return headers
}

function answer(
    request: Request,
    status: number,
    text: string,
    extra: Record<string, string> = {}
): Response {
    return new Response(request.method === 'HEAD' ? null : text, {
        status,
        headers: answerHeaders(extra)
    })
}

/** The use of the endpoint, for a request without a usable query. */
function usage(): string {
    return [
        '# Search for agents',
        '',
        `Send \`GET ${AGENT_SEARCH_PATH}?q=<query>\` with a query of 1 to ${String(AGENT_SEARCH_QUERY_LENGTH)} characters.`,
        `It searches the titles and the aliases of the published notes and answers Markdown: at most ${String(AGENT_SEARCH_RESULTS)} notes, as links.`,
        ''
    ].join('\n')
}

/** The search over the files of the title index of the release, for one request. */
function searchOf(env: AgentSearchEnvironment): Search {
    const get = (path: string): Promise<Response> =>
        env.ASSETS.fetch(new Request(`https://static.invalid${path}`))
    return createSearch({
        ...titleSources(TITLES_FOLDER, get),
        fullText: () => Promise.reject(new Error('the search for agents has no full text'))
    })
}

/**
 * The answer of the endpoint. 405 for a method but GET and HEAD, 429 over the
 * rate limit (before any file is read), 400 for a missing, blank or long
 * query, 200 for the notes (or for none), 503 when the title index cannot be
 * read. An answer that is not 200 is never cached.
 *
 * @param report takes the detail of a failure, which never goes into an answer
 */
export async function agentSearch(
    request: Request,
    env: AgentSearchEnvironment,
    report: (error: unknown) => void
): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        return answer(request, 405, usage(), { 'allow': 'GET, HEAD', 'cache-control': 'no-store' })
    }
    if (env.SEARCH_LIMITER !== undefined) {
        const client = request.headers.get('cf-connecting-ip') ?? 'unknown'
        const { success } = await env.SEARCH_LIMITER.limit({ key: client })
        if (!success) {
            return answer(
                request,
                429,
                `# Too many requests\n\nWait ${String(AGENT_SEARCH_RATE.period)} seconds, then ask again. The limit is ${String(AGENT_SEARCH_RATE.limit)} requests in ${String(AGENT_SEARCH_RATE.period)} seconds for each client address.\n`,
                { 'retry-after': String(AGENT_SEARCH_RATE.period), 'cache-control': 'no-store' }
            )
        }
    }
    const query = (new URL(request.url).searchParams.get('q') ?? '').trim()
    if (query === '' || Array.from(query).length > AGENT_SEARCH_QUERY_LENGTH) {
        return answer(request, 400, usage(), { 'cache-control': 'no-store' })
    }
    let matches: TitleMatch[]
    try {
        matches = await searchOf(env).titles(query, AGENT_SEARCH_RESULTS)
    } catch (error) {
        report(error)
        return answer(
            request,
            503,
            '# Search unavailable\n\nThe title index could not be read. Ask again in a few seconds.\n',
            { 'retry-after': String(RETRY_AFTER_FAILURE), 'cache-control': 'no-store' }
        )
    }
    const lines = matches.flatMap((match) => lineOf(match) ?? [])
    const head = `# Search results for: ${markdownLine(query)}\n\n`
    const body =
        lines.length === 0
            ? 'No note matches this query. The search reads the titles and the aliases of the notes: try fewer or shorter words.\n'
            : `${lines.join('\n')}\n`
    return answer(request, 200, head + body, { 'cache-control': 'public, max-age=60' })
}
