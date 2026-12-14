import { describe, expect, test } from 'bun:test'
import {
    CSP_REPORT_PATH,
    CSP_VIOLATION_EVENT,
    cspReport,
    REPORT_BODY_LIMIT,
    type CspReportSettings,
    type ViolationCap
} from './csp-report.ts'

// The endpoint of the reports of the Content Security Policy (issue 210): a
// browser posts what a page blocked; the endpoint answers 204 at once, keeps
// only the directive, the blocked address, the path of the page and the host,
// and sends each one to the analytics as the event `csp_violation`, after the
// answer and under a cap. These tests give it a fake fetch: no network.

const ORIGIN = 'https://notes.example'
const ANALYTICS = { siteId: 'notes.example', event: 'https://proxy.example/api/event' }

/** A cap that allows a count of events, then refuses. */
function cap(allowed: number): ViolationCap & { taken: number } {
    const state = {
        taken: 0,
        take: (): Promise<boolean> => {
            state.taken += 1
            return Promise.resolve(state.taken <= allowed)
        }
    }
    return state
}

interface Posted {
    readonly response: Response
    /** The requests to the analytics, once the work after the answer is done. */
    readonly events: Request[]
    readonly reported: unknown[]
}

async function post(
    body: string | undefined,
    headers: Record<string, string> = { 'content-type': 'application/reports+json' },
    overrides: Partial<CspReportSettings> & { method?: string } = {}
): Promise<Posted> {
    const events: Request[] = []
    const reported: unknown[] = []
    const kept: Promise<unknown>[] = []
    const { method = 'POST', ...rest } = overrides
    const settings: CspReportSettings = {
        host: 'production',
        analytics: ANALYTICS,
        cap: cap(100),
        fetch: (request) => {
            events.push(request)
            return Promise.resolve(new Response(null, { status: 202 }))
        },
        waitUntil: (promise) => {
            kept.push(promise)
        },
        report: (error) => reported.push(error),
        ...rest
    }
    const response = await cspReport(
        new Request(`${ORIGIN}${CSP_REPORT_PATH}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body })
        }),
        settings
    )
    await Promise.all(kept)
    return { response, events, reported }
}

/** A report of the Reporting API (`application/reports+json`). */
function reports(...bodies: Record<string, unknown>[]): string {
    return JSON.stringify(
        bodies.map((body) => ({
            type: 'csp-violation',
            age: 12,
            url: `${ORIGIN}/Garden/Compost?ref=mail#top`,
            user_agent: 'Mozilla/5.0 (Reader Browser 1.0)',
            body: {
                documentURL: `${ORIGIN}/Garden/Compost?ref=mail#top`,
                blockedURL: 'https://cdn.example/lib.js?token=abc#x',
                effectiveDirective: 'script-src-elem',
                disposition: 'enforce',
                statusCode: 200,
                ...body
            }
        }))
    )
}

/** A report of the older form (`application/csp-report`). */
function legacy(fields: Record<string, unknown> = {}): string {
    return JSON.stringify({
        'csp-report': {
            'document-uri': `${ORIGIN}/Garden/Compost?ref=mail`,
            'blocked-uri': 'https://cdn.example/lib.js?token=abc',
            'effective-directive': 'script-src-elem',
            'violated-directive': 'script-src-elem',
            ...fields
        }
    })
}

async function eventBody(request: Request | undefined): Promise<unknown> {
    return request === undefined ? undefined : await request.json()
}

describe('the endpoint of the reports', () => {
    test('answers a report of the Reporting API with 204 and sends one event', async () => {
        const { response, events } = await post(reports({}))
        expect(response.status).toBe(204)
        expect(await response.text()).toBe('')
        expect(events).toHaveLength(1)
        expect(await eventBody(events[0])).toEqual({
            name: CSP_VIOLATION_EVENT,
            url: `${ORIGIN}/Garden/Compost`,
            domain: 'notes.example',
            props: {
                directive: 'script-src-elem',
                blocked: 'https://cdn.example/lib.js',
                page: '/Garden/Compost',
                host: 'production'
            }
        })
    })

    test('answers a report of the older form with 204 and sends one event', async () => {
        const { response, events } = await post(legacy(), {
            'content-type': 'application/csp-report; charset=utf-8'
        })
        expect(response.status).toBe(204)
        expect(events).toHaveLength(1)
        expect(await eventBody(events[0])).toMatchObject({
            props: {
                directive: 'script-src-elem',
                blocked: 'https://cdn.example/lib.js',
                page: '/Garden/Compost',
                host: 'production'
            }
        })
    })

    test('sends to the events address of the analytics, with no header of the reader', async () => {
        const { events } = await post(reports({}), {
            'content-type': 'application/reports+json',
            'user-agent': 'Mozilla/5.0 (Reader Browser 1.0)',
            'cookie': 'session=reader',
            'cf-connecting-ip': '203.0.113.7',
            'x-forwarded-for': '203.0.113.7',
            'referer': `${ORIGIN}/Garden/Compost`,
            'accept-language': 'fr-BE'
        })
        const [event] = events
        expect(event?.method).toBe('POST')
        expect(event?.url).toBe(ANALYTICS.event)
        expect(event?.headers.get('content-type')).toBe('application/json')
        const names = [...(event?.headers.keys() ?? [])].sort()
        expect(names).toEqual(['content-type', 'user-agent'])
        expect(event?.headers.get('user-agent')).not.toContain('Reader')
    })

    test('names the preview host on a preview', async () => {
        const { events } = await post(reports({}), undefined, { host: 'preview' })
        expect(await eventBody(events[0])).toMatchObject({ props: { host: 'preview' } })
    })

    test('keeps a keyword of a blocked inline code, eval or a scheme alone', async () => {
        const { events } = await post(
            reports(
                { blockedURL: 'inline', effectiveDirective: 'style-src-attr' },
                { blockedURL: 'eval', effectiveDirective: 'script-src' },
                { blockedURL: 'data:image/png;base64,AAAA', effectiveDirective: 'img-src' },
                { blockedURL: 'blob:https://notes.example/1234', effectiveDirective: 'worker-src' }
            )
        )
        const props = await Promise.all(
            events.map(async (event) => ((await event.json()) as { props: unknown }).props)
        )
        expect(props).toEqual([
            {
                directive: 'style-src-attr',
                blocked: 'inline',
                page: '/Garden/Compost',
                host: 'production'
            },
            {
                directive: 'script-src',
                blocked: 'eval',
                page: '/Garden/Compost',
                host: 'production'
            },
            { directive: 'img-src', blocked: 'data', page: '/Garden/Compost', host: 'production' },
            {
                directive: 'worker-src',
                blocked: 'blob',
                page: '/Garden/Compost',
                host: 'production'
            }
        ])
    })

    test('keeps nothing of the reader: no query, no fragment, no credentials, no agent, no address', async () => {
        const { events } = await post(
            JSON.stringify([
                {
                    type: 'csp-violation',
                    age: 3,
                    url: `${ORIGIN}/Garden/Compost?email=reader@mail.example#me`,
                    user_agent: 'Mozilla/5.0 (Reader Browser 1.0)',
                    body: {
                        documentURL: `${ORIGIN}/Garden/Compost?email=reader@mail.example#me`,
                        referrer: 'https://search.example/?q=reader+name',
                        blockedURL: 'https://user:secret@cdn.example/a.js?session=xyz#frag',
                        effectiveDirective: 'script-src-elem',
                        sourceFile: `${ORIGIN}/_astro/page.js?v=reader`,
                        sample: 'reader text',
                        lineNumber: 3,
                        columnNumber: 7,
                        disposition: 'enforce',
                        statusCode: 200
                    }
                }
            ]),
            { 'content-type': 'application/reports+json', 'cookie': 'session=reader' }
        )
        expect(events).toHaveLength(1)
        const sent = await eventBody(events[0])
        const text = JSON.stringify(sent)
        for (const trace of ['reader', 'secret', 'session', 'xyz', 'frag', '?', '#', 'Mozilla']) {
            expect([trace, text.includes(trace)]).toEqual([trace, false])
        }
        expect(sent).toEqual({
            name: CSP_VIOLATION_EVENT,
            url: `${ORIGIN}/Garden/Compost`,
            domain: 'notes.example',
            props: {
                directive: 'script-src-elem',
                blocked: 'https://cdn.example/a.js',
                page: '/Garden/Compost',
                host: 'production'
            }
        })
    })

    test('refuses a request that is not a POST, with no event', async () => {
        for (const method of ['GET', 'HEAD', 'PUT']) {
            const { response, events } = await post(
                method === 'PUT' ? reports({}) : undefined,
                undefined,
                { method }
            )
            expect([method, response.status]).toEqual([method, 405])
            expect(response.headers.get('allow')).toBe('POST')
            expect(events).toEqual([])
        }
    })

    test('refuses a body of another type, with no event', async () => {
        for (const type of ['application/json', 'text/plain', 'multipart/form-data']) {
            const { response, events } = await post(reports({}), { 'content-type': type })
            expect([type, response.status]).toEqual([type, 415])
            expect(events).toEqual([])
        }
        const { response } = await post(reports({}), {})
        expect(response.status).toBe(415)
    })

    test('refuses a report that is too large, with no event', async () => {
        const large = reports({ sample: 'x'.repeat(REPORT_BODY_LIMIT) })
        const { response, events } = await post(large)
        expect(response.status).toBe(413)
        expect(events).toEqual([])
        // A length header that says too much is refused before the body is read.
        const said = await post(reports({}), {
            'content-type': 'application/reports+json',
            'content-length': String(REPORT_BODY_LIMIT + 1)
        })
        expect(said.response.status).toBe(413)
        expect(said.events).toEqual([])
    })

    test('refuses malformed JSON and a body that is no violation report, with no event', async () => {
        const bodies: [string, string, string][] = [
            ['malformed JSON', 'application/reports+json', '[{"type": "csp-violation",'],
            ['no body', 'application/reports+json', ''],
            ['an object, not a list', 'application/reports+json', '{"type":"csp-violation"}'],
            [
                'another type of report',
                'application/reports+json',
                JSON.stringify([{ type: 'deprecation', url: `${ORIGIN}/`, body: {} }])
            ],
            ['an empty list', 'application/reports+json', '[]'],
            [
                'no directive',
                'application/reports+json',
                reports({ effectiveDirective: undefined })
            ],
            [
                'a directive that is no name',
                'application/reports+json',
                reports({ effectiveDirective: 'script-src <b>' })
            ],
            ['no page', 'application/reports+json', reports({ documentURL: 'not an address' })],
            ['an old form with no report', 'application/csp-report', '{"other": {}}'],
            ['an old form as text', 'application/csp-report', '"csp-report"']
        ]
        for (const [name, type, body] of bodies) {
            const { response, events } = await post(body, { 'content-type': type })
            expect([name, response.status]).toEqual([name, 400])
            expect([name, events.length]).toEqual([name, 0])
        }
    })

    test('answers 204 and sends nothing over the cap', async () => {
        const limit = cap(1)
        const { response, events } = await post(reports({}, { blockedURL: 'eval' }), undefined, {
            cap: limit
        })
        expect(response.status).toBe(204)
        expect(events).toHaveLength(1)
        const over = await post(reports({}), undefined, { cap: limit })
        expect(over.response.status).toBe(204)
        expect(over.events).toEqual([])
    })

    test('sends nothing without a cap or without the analytics, and still answers 204', async () => {
        const noCap = await post(reports({}), undefined, { cap: undefined })
        expect(noCap.response.status).toBe(204)
        expect(noCap.events).toEqual([])
        const none = await post(reports({}), undefined, { analytics: undefined })
        expect(none.response.status).toBe(204)
        expect(none.events).toEqual([])
    })

    test('answers before the send, which never fails the answer', async () => {
        let release: () => void = () => undefined
        const kept: Promise<unknown>[] = []
        const reported: unknown[] = []
        const response = await cspReport(
            new Request(`${ORIGIN}${CSP_REPORT_PATH}`, {
                method: 'POST',
                headers: { 'content-type': 'application/reports+json' },
                body: reports({})
            }),
            {
                host: 'production',
                analytics: ANALYTICS,
                cap: cap(100),
                fetch: () =>
                    new Promise<Response>((_resolve, reject) => {
                        release = () => {
                            reject(new Error('the analytics are down'))
                        }
                    }),
                waitUntil: (promise) => {
                    kept.push(promise)
                },
                report: (error) => reported.push(error)
            }
        )
        expect(response.status).toBe(204)
        expect(kept).toHaveLength(1)
        release()
        await Promise.all(kept)
        expect(reported).toHaveLength(1)
    })

    test('sends at most ten events for one request', async () => {
        const many = reports(
            ...Array.from({ length: 12 }, (_, index) => ({
                blockedURL: `https://cdn${String(index)}.example/a.js`
            }))
        )
        const { response, events } = await post(many)
        expect(response.status).toBe(204)
        expect(events).toHaveLength(10)
    })
})
