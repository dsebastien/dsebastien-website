import { askCap, isDay, utcDay, type CapNamespace, type CapState } from '../daily-cap.ts'
import { CALLS_PER_CLIENT, CALLS_PER_DAY, CLIENT_BUCKETS } from './limits.ts'

// The daily cap of `execute` (issue 23, MCP-02): one count for all the callers
// and a share for each client, in one Durable Object and one request of it. It
// keeps no address: a client is one of some thousand buckets, by a hash with a
// random salt of the day, and the salt goes with the day. Two clients of one
// bucket have one share.

/**
 * Whether a call may go: `open`, or what is used up: the `day` of all the
 * callers, or the `share` of the client.
 */
export type Verdict = 'open' | 'day' | 'share'

/** The daily cap as the server uses it: `take()` counts one call of a client. */
export interface CallCap {
    /** @param client the key of the client (`clientKey()`) */
    take(client: string): Promise<Verdict>
}

/** The header of the client in a request of the object: an address is never in a URL, which a log can hold. */
const CLIENT_HEADER = 'x-client'

/** The name of the one instance: one count for the whole Worker. */
const INSTANCE = 'mcp-call-cap'

/** The answers of the object. Any other status is a failure. */
const STATUS_OF: Readonly<Record<Verdict, number>> = { open: 204, day: 429, share: 403 }

/**
 * The client of a share: an IPv4 address, or the /56 of an IPv6 client. The
 * rate limit counts each /64, but one line of an internet provider has many.
 */
function shareClientOf(client: string): string {
    const [, front, last] = /^([^:]*:[^:]*:[^:]*):([\da-f]{1,4})::\/64$/u.exec(client) ?? []
    if (front === undefined || last === undefined) return client
    return `${front}:${(parseInt(last, 16) & 0xff00).toString(16)}::/56`
}

/** The bucket of a client: the first bytes of a hash with the salt of the day. */
async function bucketOf(salt: string, client: string): Promise<number> {
    const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(`${salt} ${client}`)
    )
    return new DataView(hash).getUint32(0) % CLIENT_BUCKETS
}

/**
 * The Durable Object of the cap (SQLite storage). `POST /take?day=YYYY-MM-DD`
 * with the header of the client counts one call, or says what is used up; a call
 * that is refused counts for nothing. It keeps the current day only.
 */
export class McpCallCap {
    readonly #sql: CapState['storage']['sql']

    constructor(state: CapState) {
        this.#sql = state.storage.sql
        for (const table of [
            'days (day TEXT PRIMARY KEY, count INTEGER NOT NULL)',
            'shares (day TEXT, bucket INTEGER, count INTEGER NOT NULL, PRIMARY KEY (day, bucket))',
            'salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL)'
        ]) {
            this.#run(`CREATE TABLE IF NOT EXISTS ${table}`)
        }
    }

    async fetch(request: Request): Promise<Response> {
        const day = new URL(request.url).searchParams.get('day') ?? ''
        const client = request.headers.get(CLIENT_HEADER) ?? ''
        if (!isDay(day) || client === '') {
            return new Response(null, { status: 400 })
        }
        const bucket = await bucketOf(this.#saltOf(day), client)
        // Nothing waits from here on, so no other request comes between the check and the count.
        const verdict = this.#verdictOf(day, bucket)
        if (verdict === 'open') {
            const add = 'DO UPDATE SET count = count + 1'
            this.#run(`INSERT INTO days VALUES (?, 1) ON CONFLICT (day) ${add}`, day)
            this.#run(
                `INSERT INTO shares VALUES (?, ?, 1) ON CONFLICT (day, bucket) ${add}`,
                day,
                bucket
            )
        }
        return new Response(null, { status: STATUS_OF[verdict] })
    }

    #verdictOf(day: string, bucket: number): Verdict {
        const [total] = this.#run('SELECT count FROM days WHERE day = ?', day)
        if (Number(total?.['count'] ?? 0) >= CALLS_PER_DAY) return 'day'
        const [share] = this.#run(
            'SELECT count FROM shares WHERE day = ? AND bucket = ?',
            day,
            bucket
        )
        return Number(share?.['count'] ?? 0) >= CALLS_PER_CLIENT ? 'share' : 'open'
    }

    /** The salt of a day, made at its first call. Everything of an earlier day goes. */
    #saltOf(day: string): string {
        for (const table of ['days', 'shares', 'salts']) {
            this.#run(`DELETE FROM ${table} WHERE day < ?`, day)
        }
        const fresh = [...crypto.getRandomValues(new Uint8Array(16))]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('')
        this.#run('INSERT INTO salts VALUES (?, ?) ON CONFLICT (day) DO NOTHING', day, fresh)
        return String(this.#run('SELECT salt FROM salts WHERE day = ?', day)[0]?.['salt'])
    }

    /** Runs a statement to its end. */
    #run(query: string, ...bindings: (string | number)[]): Record<string, unknown>[] {
        return this.#sql.exec(query, ...bindings).toArray()
    }
}

/**
 * The cap of an isolate, through the one instance of the object. Once the day
 * is used up, the isolate asks it no more that day.
 */
export function callCap(namespace: CapNamespace, now: () => number): CallCap {
    let closedDay: string | undefined
    return {
        take: async (client) => {
            const day = utcDay(now())
            if (day === closedDay) return 'day'
            const status = await askCap(namespace, INSTANCE, day, {
                [CLIENT_HEADER]: shareClientOf(client)
            })
            if (status === STATUS_OF.open) return 'open'
            if (status === STATUS_OF.share) return 'share'
            if (status !== STATUS_OF.day) {
                throw new Error(`the daily cap answered ${String(status)}`)
            }
            closedDay = day
            return 'day'
        }
    }
}
