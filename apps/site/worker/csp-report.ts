// The endpoint of the reports of the Content Security Policy (issue 210,
// R150): `POST /-/csp-report`, which the policy of every page names
// (`report-to`, with the `Reporting-Endpoints` header). The browser of a
// reader posts what a page blocked. The endpoint takes only a report type and
// a small body, and answers 204 at once with no content. After the answer, it
// keeps of each violation the directive, the blocked address (no query, no
// fragment, or a keyword such as `inline`), the path of the page and the host,
// and sends it to the events API of Plausible as the event `csp_violation`,
// under a daily cap that one Durable Object counts (`CspReportCap`). Nothing
// of the reader goes out: no address, no user agent, no cookie, no header of
// the request.

/** The name of the event of a violation in the analytics. */
export const CSP_VIOLATION_EVENT = 'csp_violation'

/** The most bytes of the body of a report; a larger one answers 413. */
export const REPORT_BODY_LIMIT = 8 * 1024

/** The most events that one request sends: a browser sends a few reports at a time. */
const EVENTS_PER_REQUEST = 10

/** The most characters of a kept address, so that a long address stays a short property. */
const KEPT_LENGTH = 300

/**
 * The events API of Plausible. The Worker posts to it directly: the proxy of
 * the pages is a Worker of the same account, which a Worker cannot fetch.
 */
export const PLAUSIBLE_EVENTS_API = 'https://plausible.io/api/event'

/**
 * The user agent of the requests to the analytics: the events API needs one,
 * and it is never the one of the reader.
 */
const SENDER_AGENT = 'dsebastien-website-csp-report'

/**
 * The client address of every event: never the one of the reader. Without an
 * address, Plausible reads the one of the Worker, a data centre, and drops
 * the event as a bot; the loopback address of its documentation is in no
 * such range. All the events are then one visitor of the day, with no place.
 */
export const NEUTRAL_ADDRESS = '127.0.0.1'

/**
 * The violations that are known noise (issue 281, R203), as directive and
 * blocked keyword: they come from the browser of the reader or its extensions,
 * and they filled the daily cap. They send no event and count for nothing. The
 * site cannot cause them unseen:
 * - `inline`: the build allows the hash of every inline script and style of its
 *   pages, and stops on a `style` attribute (`apps/site/src/page-policy.ts`);
 * - `data` fonts and `eval`: the site has neither, and the browser tests fail
 *   on anything that the policy blocks on their pages.
 * A blocked address of a host is never noise: it is the signal.
 */
const NOISE: ReadonlySet<string> = new Set([
    'script-src-elem inline',
    'style-src-elem inline',
    'style-src-attr inline',
    'font-src data',
    'script-src eval'
])

/** The most events of a UTC day, for the production host and for the preview host each (two Workers). */
export const DAILY_EVENT_CAP = 100

/** The name of the one instance of the cap: one count for the whole Worker. */
export const CAP_INSTANCE = 'csp-report-cap'

/** A UTC day, `YYYY-MM-DD`. */
const DAY = /^\d{4}-\d{2}-\d{2}$/u

/** The types of a report: the Reporting API, and the older form of `report-uri`. */
const REPORTS_TYPE = 'application/reports+json'
const OLDER_TYPE = 'application/csp-report'

/** A directive or a keyword of a report: a short name in small letters. */
const NAME = /^[a-z][a-z-]{0,39}$/u

/** The host that a violation comes from. */
export type SiteHost = 'production' | 'preview'

/** What the endpoint keeps of a violation: the properties of its event. */
export interface Violation {
    /** The effective directive, such as `script-src-elem`. */
    readonly directive: string
    /** The blocked address without its query and fragment, or a keyword: `inline`, `eval`, `data`. */
    readonly blocked: string
    /** The path of the page, with no query. */
    readonly page: string
    readonly host: SiteHost
}

/**
 * The cap of the events (about 100 a day, so the quota of the analytics stays
 * safe): `take()` counts one event and says whether it may go.
 */
export interface ViolationCap {
    take(): Promise<boolean>
}

/** What the cap uses of the SQL storage of a Durable Object. */
export interface CapState {
    readonly storage: {
        readonly sql: {
            exec(
                query: string,
                ...bindings: (string | number)[]
            ): { toArray(): Record<string, unknown>[] }
        }
    }
}

/**
 * The Durable Object of the cap (SQLite storage): one instance for the whole
 * Worker, by a fixed name, that counts the events of each UTC day exactly.
 * The host runs one request of an instance at a time, and each request is one
 * SQL statement that counts, so two isolates never pass the cap together.
 * `POST /take?day=YYYY-MM-DD` answers 204 while the day is under the cap, 429
 * over it, 400 without a valid day. It keeps the count of the current day only.
 */
export class CspReportCap {
    private readonly sql: CapState['storage']['sql']

    constructor(state: CapState) {
        this.sql = state.storage.sql
        // Each statement is read to its end, so it has run when the call returns.
        this.sql
            .exec('CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, count INTEGER NOT NULL)')
            .toArray()
    }

    fetch(request: Request): Response {
        const day = new URL(request.url).searchParams.get('day') ?? ''
        if (!DAY.test(day)) {
            return new Response(null, { status: 400 })
        }
        this.sql.exec('DELETE FROM days WHERE day < ?', day).toArray()
        const [row] = this.sql
            .exec(
                'INSERT INTO days (day, count) VALUES (?, 1) ' +
                    'ON CONFLICT (day) DO UPDATE SET count = count + 1 RETURNING count',
                day
            )
            .toArray()
        const count = Number(row?.['count'])
        return new Response(null, { status: count <= DAILY_EVENT_CAP ? 204 : 429 })
    }
}

/** What the Worker uses of the binding of the Durable Object of the cap. */
export interface CapNamespace {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(request: Request): Promise<Response> }
}

/**
 * The cap of an isolate, through the one instance of the Durable Object. Once
 * the instance refused a day, the isolate asks it no more that day, so a
 * flood of reports costs no request of the instance.
 */
export function dailyCap(namespace: CapNamespace, now: () => number): ViolationCap {
    let closedDay: string | undefined
    return {
        take: async () => {
            const day = new Date(now()).toISOString().slice(0, 10)
            if (day === closedDay) {
                return false
            }
            const instance = namespace.get(namespace.idFromName(CAP_INSTANCE))
            const response = await instance.fetch(
                new Request(`https://cap.invalid/take?day=${day}`, { method: 'POST' })
            )
            await response.body?.cancel()
            if (response.status === 429) {
                closedDay = day
            }
            return response.status === 204
        }
    }
}

/** What the endpoint takes from the Worker. */
export interface CspReportSettings {
    readonly host: SiteHost
    /** The site id of production in the analytics. Without it, nothing is sent. */
    readonly siteId: string | undefined
    /** The cap of the events. Without one, nothing is sent: no send can pass the quota. */
    readonly cap: ViolationCap | undefined
    /** Sends a request to the analytics. */
    readonly fetch: (request: Request) => Promise<Response>
    /** Keeps the work after the answer alive. */
    readonly waitUntil: (promise: Promise<unknown>) => void
    /** Takes the detail of a failure of a send, which never reaches the answer. */
    readonly report: (error: unknown) => void
}

/** An answer with no content, never kept. */
function bare(status: number, headers: Record<string, string> = {}): Response {
    return new Response(null, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

/** The body of a request as text, or `undefined` when it has more bytes than the limit. */
async function boundedText(request: Request): Promise<string | undefined> {
    const said = Number(request.headers.get('content-length') ?? '0')
    if (said > REPORT_BODY_LIMIT) {
        return undefined
    }
    if (request.body === null) {
        return ''
    }
    const reader = request.body.getReader()
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) {
            break
        }
        size += value.byteLength
        if (size > REPORT_BODY_LIMIT) {
            await reader.cancel()
            return undefined
        }
        parts.push(value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
        bytes.set(part, offset)
        offset += part.byteLength
    }
    return new TextDecoder().decode(bytes)
}

/** The fields of an object, or `undefined`. */
function objectOf(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
}

/** A text of a field, or an empty text. */
function textOf(fields: Record<string, unknown>, key: string): string {
    const value = fields[key]
    return typeof value === 'string' ? value : ''
}

/**
 * The blocked address as a diagnosis needs it: the origin and the path of an
 * address of the web (no credentials, no query, no fragment), the scheme
 * alone of any other address (`data`, `blob`), or the keyword of the browser
 * (`inline`, `eval`).
 */
function blockedOf(value: string): string {
    if (NAME.test(value)) {
        return value
    }
    if (!URL.canParse(value)) {
        return 'other'
    }
    const url = new URL(value)
    const scheme = url.protocol.slice(0, -1)
    if (!['http', 'https', 'ws', 'wss'].includes(scheme)) {
        return NAME.test(scheme) ? scheme : 'other'
    }
    return `${url.origin}${url.pathname}`.slice(0, KEPT_LENGTH)
}

/** The host that answers a report: its origin and its kind. */
interface Site {
    readonly origin: string
    readonly host: SiteHost
}

/** What a diagnosis needs of one violation, or `undefined` when its fields are not usable. */
function violationOf(
    directive: string,
    blocked: string,
    page: string,
    site: Site
): Violation | undefined {
    // A page of another origin is no page of this host: a forged report.
    if (!NAME.test(directive) || !URL.canParse(page) || new URL(page).origin !== site.origin) {
        return undefined
    }
    return {
        directive,
        blocked: blockedOf(blocked),
        page: new URL(page).pathname.slice(0, KEPT_LENGTH),
        host: site.host
    }
}

/**
 * The violations of a report, trimmed. `undefined` when the body is no
 * violation report of its type.
 */
function violationsOf(type: string, body: unknown, site: Site): Violation[] | undefined {
    if (type === OLDER_TYPE) {
        const report = objectOf(objectOf(body)?.['csp-report'])
        if (report === undefined) {
            return undefined
        }
        // An older browser names the violated directive only.
        const directive =
            textOf(report, 'effective-directive') ||
            (textOf(report, 'violated-directive').split(' ')[0] ?? '')
        const violation = violationOf(
            directive,
            textOf(report, 'blocked-uri'),
            textOf(report, 'document-uri'),
            site
        )
        return violation === undefined ? undefined : [violation]
    }
    if (!Array.isArray(body)) {
        return undefined
    }
    const violations: Violation[] = []
    for (const item of body) {
        const report = objectOf(item)
        const fields = objectOf(report?.['body'])
        if (report?.['type'] !== 'csp-violation' || fields === undefined) {
            continue
        }
        const violation = violationOf(
            textOf(fields, 'effectiveDirective'),
            textOf(fields, 'blockedURL'),
            textOf(fields, 'documentURL') || textOf(report, 'url'),
            site
        )
        if (violation !== undefined) {
            violations.push(violation)
        }
    }
    return violations.length === 0 ? undefined : violations
}

/** The request of the event of a violation to the events API of the analytics. */
function eventRequest(violation: Violation, siteId: string, origin: string): Request {
    return new Request(PLAUSIBLE_EVENTS_API, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'user-agent': SENDER_AGENT,
            // Plausible reads `x-plausible-ip` first, before the headers that its CDN adds.
            'x-plausible-ip': NEUTRAL_ADDRESS,
            'x-forwarded-for': NEUTRAL_ADDRESS,
            'cf-connecting-ip': NEUTRAL_ADDRESS
        },
        body: JSON.stringify({
            name: CSP_VIOLATION_EVENT,
            url: `${origin}${violation.page}`,
            domain: siteId,
            props: { ...violation }
        })
    })
}

/** Sends the events of the violations that are no known noise, one by one, while the cap allows them. */
async function send(
    violations: readonly Violation[],
    settings: CspReportSettings,
    origin: string
): Promise<void> {
    const { siteId, cap } = settings
    if (siteId === undefined || cap === undefined) {
        return
    }
    try {
        const signals = violations.filter(
            ({ directive, blocked }) => !NOISE.has(`${directive} ${blocked}`)
        )
        for (const violation of signals.slice(0, EVENTS_PER_REQUEST)) {
            if (!(await cap.take())) {
                return
            }
            const response = await settings.fetch(eventRequest(violation, siteId, origin))
            await response.body?.cancel()
            if (!response.ok) {
                throw new Error(`the analytics answered ${String(response.status)} to an event`)
            }
            // Plausible answers 202 also when its bot filter drops the event.
            if (response.headers.get('x-plausible-dropped') === '1') {
                throw new Error('Plausible dropped an event of a report as a bot')
            }
        }
    } catch (error) {
        settings.report(error)
    }
}

/**
 * The answer of the endpoint: 405 for a method other than POST, 415 for a
 * body of another type, 413 for a body over `REPORT_BODY_LIMIT`, 400 for a
 * body that is no violation report, else 204 at once. The events go out
 * after the answer.
 */
export async function cspReport(request: Request, settings: CspReportSettings): Promise<Response> {
    if (request.method !== 'POST') {
        return bare(405, { allow: 'POST' })
    }
    const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
    if (type !== REPORTS_TYPE && type !== OLDER_TYPE) {
        return bare(415)
    }
    const text = await boundedText(request)
    if (text === undefined) {
        return bare(413)
    }
    let body: unknown
    try {
        body = JSON.parse(text)
    } catch {
        return bare(400)
    }
    const { origin } = new URL(request.url)
    const violations = violationsOf(type, body, { origin, host: settings.host })
    if (violations === undefined) {
        return bare(400)
    }
    settings.waitUntil(send(violations, settings, origin))
    return bare(204)
}
