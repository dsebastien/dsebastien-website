import { describe, expect, test } from 'bun:test'
import { variantKey } from '@dsebastien-website/resolver'
import { rejectionOf } from '@dsebastien-website/testing'
import { r2Claims, r2State, r2Storage, type Fetch } from './r2.ts'

// The object storage of the host through the REST API of Cloudflare
// (issue 32): the deployment lists, uploads and deletes the attachments of
// a release with the token of the deployment. These tests never reach the
// host: a fake `fetch` answers as the API does. The names are invented.

const ACCOUNT = 'ab'.repeat(16)
const BUCKET = 'notes-attachments'
const BASE = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects`
const KEY = 'cd'.repeat(32)
// Built at run time: a fake secret is never stored as text.
const TOKEN = ['fake', 'token', String(Date.now())].join('-')

interface Asked {
    readonly method: string
    readonly url: string
    readonly authorization: string | null
    readonly type: string | null
    readonly body: Uint8Array | undefined
}

/** A fake API: each request gets the next answer of the list. */
function api(answers: Response[]): { asked: Asked[]; fetch: Fetch } {
    const asked: Asked[] = []
    return {
        asked,
        fetch: async (url, init) => {
            const headers = new Headers(init.headers)
            asked.push({
                method: init.method ?? 'GET',
                url,
                authorization: headers.get('authorization'),
                type: headers.get('content-type'),
                body:
                    init.body === undefined || init.body === null
                        ? undefined
                        : new Uint8Array(await new Response(init.body).arrayBuffer())
            })
            const answer = answers.shift()
            if (answer === undefined) {
                throw new Error('the fake API has no more answers')
            }
            return answer
        }
    }
}

function json(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' }
    })
}

function page(keys: string[], cursor = '', truncated = false): Response {
    return json({
        success: true,
        errors: [],
        messages: [],
        result: keys.map((key) => ({ key, size: 3, etag: 'e' })),
        result_info: { cursor, is_truncated: truncated, per_page: 1000 }
    })
}

/** The pauses of a storage, in milliseconds: the tests never sleep. */
function pauses(): { waited: number[]; wait: (ms: number) => Promise<void> } {
    const waited: number[] = []
    return {
        waited,
        wait: (ms) => {
            waited.push(ms)
            return Promise.resolve()
        }
    }
}

function storage(
    fetch: Fetch,
    wait: (ms: number) => Promise<void> = pauses().wait
): ReturnType<typeof r2Storage> {
    return r2Storage({ accountId: ACCOUNT, bucket: BUCKET, token: TOKEN, fetch, wait })
}

/** An answer 429 of the host, with or without `Retry-After`. */
function tooMany(retryAfter?: string): Response {
    return new Response(
        JSON.stringify({ success: false, errors: [{ code: 971, message: 'Please wait' }] }),
        {
            status: 429,
            headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter }
        }
    )
}

const STORED = (): Response => json({ success: true, errors: [], messages: [], result: {} })

describe('the object storage through the API', () => {
    test('lists every name of the bucket, page after page, with the token', async () => {
        const fake = api([page(['a', 'b'], 'next', true), page(['c'])])
        expect(await storage(fake.fetch).list()).toEqual(['a', 'b', 'c'])
        expect(fake.asked.map((request) => request.url)).toEqual([
            `${BASE}?per_page=1000`,
            `${BASE}?per_page=1000&cursor=next`
        ])
        expect(fake.asked.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(
            true
        )
    })

    test('stops at a page that gives its own cursor again', async () => {
        const fake = api([page(['a'], 'same', true), page(['b'], 'same', true)])
        expect(await rejectionOf(storage(fake.fetch).list())).toContain('cursor')
    })

    // A full page that does not say whether the list ends could hide names.
    test('fails on a full page that does not say whether the list ends', async () => {
        const full = Array.from({ length: 1000 }, (_, index) => `name-${String(index)}`)
        const fake = api([
            json({ success: true, errors: [], messages: [], result: full.map((key) => ({ key })) })
        ])
        expect(await rejectionOf(storage(fake.fetch).list())).toContain('whether the list ends')
    })

    test('takes a short page with no paging as the whole list', async () => {
        const fake = api([
            json({ success: true, errors: [], messages: [], result: [{ key: 'a' }] })
        ])
        expect(await storage(fake.fetch).list()).toEqual(['a'])
    })

    test('uploads the bytes of a key as the body of one request', async () => {
        const fake = api([json({ success: true, errors: [], messages: [], result: {} })])
        await storage(fake.fetch).put(KEY, new Uint8Array([1, 2, 3]))
        expect(fake.asked).toEqual([
            {
                method: 'PUT',
                url: `${BASE}/${KEY}`,
                authorization: `Bearer ${TOKEN}`,
                type: 'application/octet-stream',
                body: new Uint8Array([1, 2, 3])
            }
        ])
    })

    // Issue 87: a variant of an image goes beside its image.
    test('uploads a variant of an image under its name', async () => {
        const fake = api([json({ success: true, errors: [], messages: [], result: {} })])
        await storage(fake.fetch).put(variantKey(KEY, 800), new Uint8Array([1]))
        expect(fake.asked.map((call) => call.url)).toEqual([`${BASE}/${variantKey(KEY, 800)}`])
    })

    test('uploads nothing under a name that is not a key', async () => {
        const fake = api([])
        expect(await rejectionOf(storage(fake.fetch).put('../x', new Uint8Array()))).toContain(
            'not a key'
        )
        expect(fake.asked).toEqual([])
    })

    test('deletes a file by its name, with the parts of the name encoded', async () => {
        const fake = api([json({ success: true, errors: [], messages: [], result: {} })])
        expect(await storage(fake.fetch).remove('notes/a b?.png')).toBe(true)
        expect(fake.asked.map((request) => `${request.method} ${request.url}`)).toEqual([
            `DELETE ${BASE}/notes/a%20b%3F.png`
        ])
    })

    test('says that a file it deletes was not there', async () => {
        const fake = api([
            json({ success: false, errors: [{ code: 10007, message: 'gone' }] }, 404)
        ])
        expect(await storage(fake.fetch).remove(KEY)).toBe(false)
    })

    // The API also answers 200 with the error 10007 for a key that is not there.
    test('says that a file it deletes was not there when the API answers 200 with the error 10007', async () => {
        const fake = api([
            json({
                success: false,
                errors: [{ code: 10007, message: 'The specified key does not exist.' }]
            })
        ])
        expect(await storage(fake.fetch).remove(KEY)).toBe(false)
    })

    test('fails with the status and the messages of the API, never with the token', async () => {
        const fake = api([
            json(
                { success: false, errors: [{ code: 10000, message: 'Authentication error' }] },
                403
            )
        ])
        const message = await rejectionOf(storage(fake.fetch).list())
        expect(message).toContain('403')
        expect(message).toContain('Authentication error')
        expect(message).not.toContain(TOKEN)
    })

    test('fails on an answer that is not the answer of a list', async () => {
        const fake = api([json({ success: true, result: [{ name: 'a' }] })])
        expect(await rejectionOf(storage(fake.fetch).list())).toContain('list')
    })

    test('fails on an upload that the API refuses', async () => {
        const fake = api([new Response('upstream', { status: 500 })])
        expect(await rejectionOf(storage(fake.fetch).put(KEY, new Uint8Array([1])))).toContain(
            '500'
        )
    })

    // Issue 60, R102: a first deployment of thousands of attachments meets the
    // rate limit of the host. A request that gets 429 is sent again after a pause.
    describe('on an answer 429', () => {
        test('waits for the seconds of Retry-After, then sends the same upload again', async () => {
            const fake = api([tooMany('7'), STORED()])
            const clock = pauses()
            await storage(fake.fetch, clock.wait).put(KEY, new Uint8Array([4, 5]))
            expect(clock.waited).toEqual([7000])
            expect(fake.asked.map((request) => [request.method, request.body])).toEqual([
                ['PUT', new Uint8Array([4, 5])],
                ['PUT', new Uint8Array([4, 5])]
            ])
        })

        test('waits a pause that doubles, up to two minutes, when there is no Retry-After', async () => {
            const fake = api([
                ...Array.from({ length: 9 }, (_, index) =>
                    tooMany(index === 4 ? 'soon' : undefined)
                ),
                page(['a'])
            ])
            const clock = pauses()
            expect(await storage(fake.fetch, clock.wait).list()).toEqual(['a'])
            expect(clock.waited).toEqual([
                1000, 2000, 4000, 8000, 16000, 32000, 64000, 120000, 120000
            ])
        })

        test('waits five minutes at most for a long Retry-After', async () => {
            const fake = api([tooMany('3600'), STORED()])
            const clock = pauses()
            await storage(fake.fetch, clock.wait).put(KEY, new Uint8Array([1]))
            expect(clock.waited).toEqual([300000])
        })

        test('also sends a delete again', async () => {
            const fake = api([tooMany('2'), json({ success: true, errors: [], result: {} })])
            const clock = pauses()
            expect(await storage(fake.fetch, clock.wait).remove('a/b c')).toBe(true)
            expect(clock.waited).toEqual([2000])
            expect(fake.asked).toHaveLength(2)
        })

        test('fails with a clear message after ten tries', async () => {
            const fake = api(Array.from({ length: 10 }, () => tooMany('1')))
            const clock = pauses()
            const message = await rejectionOf(
                storage(fake.fetch, clock.wait).put(KEY, new Uint8Array([1]))
            )
            expect(message).toBe(
                `the object storage refused to store ${KEY} (429): too many requests, still after 10 tries: Please wait`
            )
            expect(fake.asked).toHaveLength(10)
            expect(clock.waited).toHaveLength(9)
        })

        test('waits at least the pause that doubles for a Retry-After of 0', async () => {
            const fake = api([tooMany('0'), tooMany('0'), STORED()])
            const clock = pauses()
            await storage(fake.fetch, clock.wait).put(KEY, new Uint8Array([1]))
            expect(clock.waited).toEqual([1000, 2000])
        })

        test('sends the same page of a list again, with its cursor', async () => {
            const fake = api([page(['a'], 'next', true), tooMany('3'), page(['b'])])
            const clock = pauses()
            expect(await storage(fake.fetch, clock.wait).list()).toEqual(['a', 'b'])
            expect(fake.asked.map((request) => request.url)).toEqual([
                `${BASE}?per_page=1000`,
                `${BASE}?per_page=1000&cursor=next`,
                `${BASE}?per_page=1000&cursor=next`
            ])
            expect(clock.waited).toEqual([3000])
        })

        test('does not try again on another refusal: a 500 fails at the first try', async () => {
            const fake = api([new Response('upstream', { status: 500 }), STORED()])
            const clock = pauses()
            expect(
                await rejectionOf(storage(fake.fetch, clock.wait).put(KEY, new Uint8Array([1])))
            ).toContain('(500)')
            expect(fake.asked).toHaveLength(1)
            expect(clock.waited).toEqual([])
        })

        test('waits for nothing when the host answers at once', async () => {
            const fake = api([STORED()])
            const clock = pauses()
            await storage(fake.fetch, clock.wait).put(KEY, new Uint8Array([1]))
            expect(clock.waited).toEqual([])
        })
    })
})

describe('the claims of the shared lock through the API (issue 290)', () => {
    const claims = (fetch: Fetch): ReturnType<typeof r2Claims> =>
        r2Claims({ accountId: ACCOUNT, bucket: BUCKET, token: TOKEN, fetch, wait: pauses().wait })

    test('lists by prefix, so that the list does not read the whole bucket', async () => {
        const fake = api([page(['-/deploy-claims/1-2-machine-a'])])
        expect(await claims(fake.fetch).list('-/deploy-claims/')).toEqual([
            { name: '-/deploy-claims/1-2-machine-a' }
        ])
        expect(fake.asked.map((request) => request.url)).toEqual([
            `${BASE}?per_page=1000&prefix=-%2Fdeploy-claims%2F`
        ])
    })

    test('stores and deletes a claim, which is not the key of an attachment', async () => {
        const fake = api([STORED(), STORED()])
        const store = claims(fake.fetch)
        await store.put('-/deploy-claims/1-2-machine-a', new Uint8Array([1]))
        expect(await store.remove('-/deploy-claims/1-2-machine-a')).toBe(true)
        expect(fake.asked.map((request) => `${request.method} ${request.url}`)).toEqual([
            `PUT ${BASE}/-/deploy-claims/1-2-machine-a`,
            `DELETE ${BASE}/-/deploy-claims/1-2-machine-a`
        ])
    })

    test('the attachment storage still refuses a claim name', async () => {
        const fake = api([])
        expect(
            await rejectionOf(
                storage(fake.fetch).put('-/deploy-claims/1-2-machine-a', new Uint8Array())
            )
        ).toContain('not a key')
        expect(fake.asked).toEqual([])
    })

    test('gives the upload time of an object when the API gives last_modified', async () => {
        const fake = api([
            json({
                success: true,
                errors: [],
                messages: [],
                result: [{ key: 'a', last_modified: '2031-04-01T08:00:00.000Z' }, { key: 'b' }],
                result_info: { is_truncated: false, per_page: 1000 }
            })
        ])
        expect(await claims(fake.fetch).list('a')).toEqual([
            { name: 'a', uploadedAt: Date.parse('2031-04-01T08:00:00Z') },
            { name: 'b' }
        ])
    })

    test('a refusal carries the status of the answer', async () => {
        const fake = api([json({ success: false, errors: [{ code: 10000, message: 'x' }] }, 403)])
        const error = await claims(fake.fetch)
            .put('-/deploy-claims/1-2-machine-a', new Uint8Array([1]))
            .catch((caught: unknown) => caught)
        expect(error).toMatchObject({ name: 'R2Refusal', status: 403 })
    })

    test('a request with a budget does not wait for a pause that passes it', async () => {
        const fake = api([tooMany('120')])
        const waits = pauses()
        const short = r2Claims({
            accountId: ACCOUNT,
            bucket: BUCKET,
            token: TOKEN,
            fetch: fake.fetch,
            wait: waits.wait,
            budgetMs: 10_000
        })
        const message = await rejectionOf(short.remove('-/deploy-claims/1-2-machine-a'))
        expect(message).toContain('429')
        expect(waits.waited).toEqual([])
        expect(fake.asked).toHaveLength(1)
    })
})

describe('the state of the deployments through the API (issue 290, R195)', () => {
    const NAME = '-/deploy-state/list.json'
    const state = (fetch: Fetch, wait = pauses().wait): ReturnType<typeof r2State> =>
        r2State({ accountId: ACCOUNT, bucket: BUCKET, token: TOKEN, fetch, wait })

    test('reads the body of an object as it is, with the token', async () => {
        const fake = api([new Response('["é"]')])
        expect(await state(fake.fetch).read(NAME)).toBe('["é"]')
        expect(fake.asked[0]).toMatchObject({
            method: 'GET',
            url: `${BASE}/${NAME}`,
            authorization: `Bearer ${TOKEN}`
        })
    })

    test('stores an object that is not the key of an attachment', async () => {
        const fake = api([STORED()])
        await state(fake.fetch).put(NAME, new TextEncoder().encode('[]'))
        expect(fake.asked[0]).toMatchObject({ method: 'PUT', url: `${BASE}/${NAME}` })
        expect(new TextDecoder().decode(fake.asked[0]?.body)).toBe('[]')
    })

    test('says that an object is not there only for the error 10007', async () => {
        const missing = { success: false, errors: [{ code: 10007, message: 'gone' }] }
        for (const status of [404, 200]) {
            expect(await state(api([json(missing, status)]).fetch).read(NAME)).toBeUndefined()
        }
        // A bucket that does not exist, or a 404 of something else, is a failure.
        const bucket = { success: false, errors: [{ code: 10006, message: 'no bucket' }] }
        for (const answer of [json(bucket, 404), new Response('not found', { status: 404 })]) {
            expect(await rejectionOf(state(api([answer]).fetch).read(NAME))).toContain('(404)')
        }
    })

    test('fails with the status and the messages of the API, never with the token', async () => {
        const denied = {
            success: false,
            errors: [{ code: 10000, message: 'Authentication error' }]
        }
        const message = await rejectionOf(state(api([json(denied, 403)]).fetch).read(NAME))
        expect(message).toContain('(403)')
        expect(message).toContain('Authentication error')
        expect(message).not.toContain(TOKEN)
    })

    test('reads again after a 429', async () => {
        const clock = pauses()
        const fake = api([tooMany(), new Response('[]')])
        expect(await state(fake.fetch, clock.wait).read(NAME)).toBe('[]')
        expect(clock.waited).toEqual([1000])
    })
})
