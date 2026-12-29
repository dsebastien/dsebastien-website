// A daily cap that one Durable Object counts for a whole Worker (issue 210):
// the reports of the Content Security Policy use it as it is, and the MCP server
// of the site (issue 23, `mcp/call-cap.ts`) has a class of its own that also
// counts a share for each client.

/** Whether a text is a UTC day, `YYYY-MM-DD`. */
export function isDay(text: string): boolean {
    return /^\d{4}-\d{2}-\d{2}$/u.test(text)
}

/** A daily limit: `take()` counts one use and says whether it may go. */
export interface DailyLimit {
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
 * The Durable Object of a cap (SQLite storage) that counts the uses of each
 * UTC day exactly. The host runs one request of an instance at a time, and
 * each request is one SQL statement that counts, so two isolates never pass
 * the cap together. `POST /take?day=YYYY-MM-DD` answers 204 while the day is
 * under the cap, 429 over it, 400 without a valid day. It keeps the count of
 * the current day only. A Worker exports a class of its own over it, with its limit.
 */
export class DailyCap {
    private readonly sql: CapState['storage']['sql']

    constructor(
        state: CapState,
        private readonly limit: number
    ) {
        this.sql = state.storage.sql
        // Each statement is read to its end, so it has run when the call returns.
        this.sql
            .exec('CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, count INTEGER NOT NULL)')
            .toArray()
    }

    fetch(request: Request): Response {
        const day = new URL(request.url).searchParams.get('day') ?? ''
        if (!isDay(day)) {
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
        return new Response(null, { status: count <= this.limit ? 204 : 429 })
    }
}

/** What the Worker uses of the binding of the Durable Object of a cap. */
export interface CapNamespace {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(request: Request): Promise<Response> }
}

/** The UTC day of a time, `YYYY-MM-DD`. */
export function utcDay(time: number): string {
    return new Date(time).toISOString().slice(0, 10)
}

/** The status that the one instance with this name gives to one use of a day. */
export async function askCap(
    namespace: CapNamespace,
    name: string,
    day: string,
    headers: Readonly<Record<string, string>> = {}
): Promise<number> {
    const instance = namespace.get(namespace.idFromName(name))
    const response = await instance.fetch(
        new Request(`https://cap.invalid/take?day=${day}`, { method: 'POST', headers })
    )
    await response.body?.cancel()
    return response.status
}

/**
 * The cap of an isolate, through the one instance of the Durable Object with
 * this name. Once the instance refused a day, the isolate asks it no more that
 * day, so a flood costs no request of the instance. An answer that is no count
 * throws: it does not say that the day is used up.
 */
export function dailyLimit(namespace: CapNamespace, name: string, now: () => number): DailyLimit {
    let closedDay: string | undefined
    return {
        take: async () => {
            const day = utcDay(now())
            if (day === closedDay) {
                return false
            }
            const status = await askCap(namespace, name, day)
            if (status !== 204 && status !== 429) {
                throw new Error(`the daily cap answered ${String(status)}`)
            }
            if (status === 429) {
                closedDay = day
            }
            return status === 204
        }
    }
}
