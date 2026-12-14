import { CSP_REPORT_PATH } from '@dsebastien-website/resolver'
import type { AnalyticsSettings } from '../src/analytics/analytics.ts'

// The endpoint of the reports of the Content Security Policy (issue 210,
// R150): `POST /-/csp-report`, which the policy of every page names
// (`report-to`, with the `Reporting-Endpoints` header). The browser of a
// reader posts what a page blocked. The endpoint takes only a report type and
// a small body, and answers 204 at once with no content. After the answer, it
// keeps of each violation the directive, the blocked address (no query, no
// fragment, or a keyword such as `inline`), the path of the page and the host,
// and sends it to the analytics as the event `csp_violation`, under a daily
// cap. Nothing of the reader goes out: no address, no user agent, no cookie,
// no header of the request.

export { CSP_REPORT_PATH }

/** The name of the event of a violation in the analytics. */
export const CSP_VIOLATION_EVENT = 'csp_violation'

/** The most bytes of the body of a report; a larger one answers 413. */
export const REPORT_BODY_LIMIT = 8 * 1024

/** The most events that one request sends: a browser sends a few reports at a time. */
const EVENTS_PER_REQUEST = 10

/** The most characters of a kept address, so that a long address stays a short property. */
const KEPT_LENGTH = 300

/**
 * The user agent of the requests to the analytics: the events API needs one,
 * and it is never the one of the reader.
 */
const SENDER_AGENT = 'dsebastien-website-csp-report'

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

/** What the endpoint takes from the Worker. */
export interface CspReportSettings {
    readonly host: SiteHost
    /** The site and the events address of the analytics. Without them, nothing is sent. */
    readonly analytics: Pick<AnalyticsSettings, 'siteId' | 'event'> | undefined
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

/** What a diagnosis needs of one violation, or `undefined` when its fields are not usable. */
function violationOf(
    directive: string,
    blocked: string,
    page: string,
    host: SiteHost
): Violation | undefined {
    if (!NAME.test(directive) || !URL.canParse(page)) {
        return undefined
    }
    return {
        directive,
        blocked: blockedOf(blocked),
        page: new URL(page).pathname.slice(0, KEPT_LENGTH),
        host
    }
}

/**
 * The violations of a report, trimmed. `undefined` when the body is no
 * violation report of its type.
 */
function violationsOf(type: string, body: unknown, host: SiteHost): Violation[] | undefined {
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
            host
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
            host
        )
        if (violation !== undefined) {
            violations.push(violation)
        }
    }
    return violations.length === 0 ? undefined : violations
}

/** The request of the event of a violation to the events API of the analytics. */
function eventRequest(
    violation: Violation,
    analytics: Pick<AnalyticsSettings, 'siteId' | 'event'>,
    origin: string
): Request {
    return new Request(analytics.event, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': SENDER_AGENT },
        body: JSON.stringify({
            name: CSP_VIOLATION_EVENT,
            url: `${origin}${violation.page}`,
            domain: analytics.siteId,
            props: { ...violation }
        })
    })
}

/** Sends the events of the violations, one by one, while the cap allows them. */
async function send(
    violations: readonly Violation[],
    settings: CspReportSettings,
    origin: string
): Promise<void> {
    const { analytics, cap } = settings
    if (analytics === undefined || cap === undefined) {
        return
    }
    try {
        for (const violation of violations.slice(0, EVENTS_PER_REQUEST)) {
            if (!(await cap.take())) {
                return
            }
            const response = await settings.fetch(eventRequest(violation, analytics, origin))
            await response.body?.cancel()
            if (!response.ok) {
                throw new Error(`the analytics answered ${String(response.status)} to an event`)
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
    const violations = violationsOf(type, body, settings.host)
    if (violations === undefined) {
        return bare(400)
    }
    settings.waitUntil(send(violations, settings, new URL(request.url).origin))
    return bare(204)
}
