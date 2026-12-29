import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import type { CapNamespace, CapState } from '../daily-cap.ts'
import { callCap, McpCallCap } from './call-cap.ts'
import { CALLS_PER_CLIENT, CALLS_PER_DAY, CLIENT_BUCKETS } from './limits.ts'

// The daily cap of the MCP server (issue 23): one count for all the callers and
// a share for each client, in one Durable Object that keeps no address.

const CLIENT = '192.0.2.7'
const OTHER = '2001:db8:1:2::/64'

/** The SQL storage of a Durable Object, on SQLite in memory. */
function storage(): {
    state: CapState
    all: (table: string) => Record<string, unknown>[]
    setTotal: (count: number) => void
} {
    const database = new Database(':memory:')
    const rows = (query: string, bindings: (string | number)[] = []) =>
        database.query(query).all(...bindings) as Record<string, unknown>[]
    return {
        state: {
            storage: {
                sql: {
                    exec: (query, ...bindings) => {
                        const found = rows(query, bindings)
                        return { toArray: () => found }
                    }
                }
            }
        },
        all: (table) => rows(`SELECT * FROM ${table}`),
        /** Sets the count of the day, as many calls of other clients do. */
        setTotal: (count: number) => rows('UPDATE days SET count = ?', [count])
    }
}

/** The cap of an isolate on one object, with the requests that the object got. */
function cap(day = '2031-05-01') {
    const { state, all, setTotal } = storage()
    const instance = new McpCallCap(state)
    const requests: Request[] = []
    const clock = { now: Date.parse(`${day}T10:00:00Z`) }
    const namespace: CapNamespace = {
        idFromName: (name) => name,
        get: () => ({
            fetch: (request) => {
                requests.push(request)
                return instance.fetch(request)
            }
        })
    }
    const limit = callCap(namespace, () => clock.now)
    return { all, setTotal, requests, clock, take: (client: string) => limit.take(client) }
}

type Cap = ReturnType<typeof cap>

async function takes({ take }: Cap, client: string, count: number): Promise<Set<string>> {
    const answers = new Set<string>()
    for (let index = 0; index < count; index += 1) answers.add(await take(client))
    return answers
}

const total = ({ all }: Cap): unknown => all('days')[0]?.['count']

describe('the daily cap of the MCP server', () => {
    test('gives each client its share, and a call over the share does not count', async () => {
        const day = cap()
        expect(CALLS_PER_CLIENT).toBe(2000)
        expect(await takes(day, CLIENT, CALLS_PER_CLIENT)).toEqual(new Set(['open']))
        expect(await takes(day, CLIENT, 3)).toEqual(new Set(['share']))
        expect(total(day)).toBe(CALLS_PER_CLIENT)
        expect(await day.take(OTHER)).toBe('open')
        expect(total(day)).toBe(CALLS_PER_CLIENT + 1)
        // The total and the share are one request of the object.
        expect(day.requests).toHaveLength(CALLS_PER_CLIENT + 4)
    })

    test('closes for everybody at the total of the day, and asks the object no more', async () => {
        const day = cap()
        expect(CALLS_PER_DAY).toBe(25_000)
        await day.take(CLIENT)
        day.setTotal(CALLS_PER_DAY - 1)
        expect(await day.take('198.51.100.7')).toBe('open')
        expect(await day.take(OTHER)).toBe('day')
        const asked = day.requests.length
        expect(await day.take(CLIENT)).toBe('day')
        expect(day.requests).toHaveLength(asked)
        expect(total(day)).toBe(CALLS_PER_DAY)
        day.clock.now += 86_400_000
        expect(await day.take(OTHER)).toBe('open')
    })

    test('keeps no address: only a bucket with its count, and the salt of the day', async () => {
        const day = cap()
        await takes(day, CLIENT, 2)
        const [share, ...others] = day.all('shares')
        expect(others).toEqual([])
        expect(share).toEqual({ day: '2031-05-01', bucket: expect.any(Number) as number, count: 2 })
        expect(Number(share?.['bucket'])).toBeWithin(0, CLIENT_BUCKETS)
        expect(day.all('salts')).toEqual([
            { day: '2031-05-01', salt: expect.stringMatching(/^[0-9a-f]{32}$/u) as string }
        ])
        const kept = JSON.stringify(['days', 'shares', 'salts'].map(day.all))
        expect(kept).not.toContain(CLIENT)
        // An address in the URL of a request can be written in a log.
        expect(day.requests.every(({ url }) => !url.includes('192'))).toBe(true)
    })

    test('has another salt each day, and deletes the salt and the buckets of the day before', async () => {
        const day = cap()
        await takes(day, CLIENT, CALLS_PER_CLIENT + 1)
        const [before] = day.all('salts')
        day.clock.now += 86_400_000
        expect(await day.take(CLIENT)).toBe('open')
        const [after, ...others] = day.all('salts')
        expect(others).toEqual([])
        expect(after?.['day']).toBe('2031-05-02')
        expect(after?.['salt']).not.toBe(before?.['salt'])
        expect(day.all('shares')).toEqual([
            { day: '2031-05-02', bucket: expect.any(Number) as number, count: 1 }
        ])
        expect(day.all('days')).toEqual([{ day: '2031-05-02', count: 1 }])
    })

    // A line of an internet provider has a /56 or a /48: with its /64 networks
    // as clients, one caller would have 256 shares and more.
    test('gives the networks of one IPv6 /56 one share, and another /56 its own', async () => {
        const day = cap()
        for (let network = 0; network < CALLS_PER_CLIENT; network += 1) {
            const last = (0x0100 + (network % 256)).toString(16)
            expect(await day.take(`2001:db8:1:${last}::/64`)).toBe('open')
        }
        expect(day.all('shares')).toHaveLength(1)
        expect(await day.take('2001:db8:1:1ff::/64')).toBe('share')
        expect(await day.take('2001:db8:1:200::/64')).toBe('open')
        expect(await day.take('2001:db8:1:0::/64')).toBe('open')
        expect(await day.take(CLIENT)).toBe('open')
    })

    test('spreads the clients, and two objects give one client two buckets', async () => {
        const day = cap()
        for (let client = 0; client < 200; client += 1)
            await day.take(`198.51.100.${String(client)}`)
        expect(day.all('shares').length).toBeGreaterThan(150)
        const buckets = new Set<unknown>()
        for (let object = 0; object < 5; object += 1) {
            const other = cap()
            await other.take(CLIENT)
            buckets.add(other.all('shares')[0]?.['bucket'])
        }
        expect(buckets.size).toBeGreaterThan(1)
    })

    test('keeps a bounded number of rows, however many clients a day has', async () => {
        const day = cap()
        const clients = CLIENT_BUCKETS * 2
        expect(clients).toBeLessThan(CALLS_PER_DAY)
        for (let client = 0; client < clients; client += 1) {
            await day.take(`198.51.${String(client >> 8)}.${String(client & 255)}`)
        }
        expect(total(day)).toBe(clients)
        const shares = day.all('shares').length
        expect(shares).toBeWithin(CLIENT_BUCKETS / 2, CLIENT_BUCKETS + 1)
        expect([day.all('days').length, day.all('salts').length]).toEqual([1, 1])
    })

    test('refuses a request with no valid day or no client, and any other answer is a failure', async () => {
        const instance = new McpCallCap(storage().state)
        const status = async (path: string, headers = {}): Promise<number> =>
            (await instance.fetch(new Request(`https://cap.invalid${path}`, { headers }))).status
        expect(await status('/take?day=today', { 'x-client': CLIENT })).toBe(400)
        expect(await status('/take?day=2031-05-01')).toBe(400)
        const odd: CapNamespace = {
            idFromName: (name) => name,
            get: () => ({ fetch: () => Promise.resolve(new Response(null, { status: 500 })) })
        }
        const failure = await callCap(odd, () => 0)
            .take(CLIENT)
            .catch((error: unknown) => error)
        expect(String(failure)).toContain('500')
    })
})
