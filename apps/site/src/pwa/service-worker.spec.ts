import { beforeEach, describe, expect, test } from 'bun:test'
import {
    CACHE_PREFIX,
    KEPT_LIMITS,
    serviceWorker,
    type WorkerCache,
    type WorkerCaches,
    type WorkerRequest,
    type WorkerScope,
    type WorkerSettings
} from './service-worker.ts'

// The service worker of the site (issue 109, R118), run with a small fake of
// the browser: the caches, the network and the events. Each test is a reader
// with a device: what the worker answers, and what it keeps.

const ORIGIN = 'https://notes.example'
const OFFLINE = '/-/offline'
const SHELL = ['/_astro/site.abc.css', '/_astro/font.abc.woff2']

/** A cache in memory: the order of its keys is the order of their last write. */
class FakeCache implements WorkerCache {
    readonly entries = new Map<string, Response>()
    /** True when the device has no room left: each write fails, as the browser does. */
    full = false

    match(key: string): Promise<Response | undefined> {
        return Promise.resolve(this.entries.get(key)?.clone())
    }

    async put(key: string, response: Response): Promise<void> {
        if (this.full) throw new DOMException('The quota is exceeded.', 'QuotaExceededError')
        // A cache reads the whole body, as the browser does.
        const bytes = await response.arrayBuffer()
        this.entries.delete(key)
        this.entries.set(key, new Response(bytes, response))
    }

    delete(key: string): Promise<boolean> {
        return Promise.resolve(this.entries.delete(key))
    }

    keys(): Promise<readonly { readonly url: string }[]> {
        return Promise.resolve([...this.entries.keys()].map((url) => ({ url })))
    }
}

class FakeCaches implements WorkerCaches {
    readonly stores = new Map<string, FakeCache>()

    open(name: string): Promise<FakeCache> {
        let cache = this.stores.get(name)
        if (cache === undefined) {
            cache = new FakeCache()
            this.stores.set(name, cache)
        }
        return Promise.resolve(cache)
    }

    keys(): Promise<string[]> {
        return Promise.resolve([...this.stores.keys()])
    }

    delete(name: string): Promise<boolean> {
        return Promise.resolve(this.stores.delete(name))
    }

    /** The paths that a cache of the worker holds, by the end of its name. */
    paths(kind: string): string[] {
        const cache = [...this.stores].find(([name]) => name.endsWith(kind))?.[1]
        return [...(cache?.entries.keys() ?? [])].map((url) => url.slice(ORIGIN.length))
    }
}

/** An answer of the network: a response, no network, or no answer at all (until the time limit). */
type Answer = Response | 'offline' | 'hang'

/** The network of the test: an answer by path, or none (offline). */
class FakeNetwork {
    online = true
    readonly answers = new Map<string, () => Answer>()
    readonly asked: string[] = []

    set(path: string, answer: () => Answer): void {
        this.answers.set(path, answer)
    }

    /** The requests that asked not to follow a redirect. */
    readonly manual: string[] = []
    /** The requests on their way, and the most of them at one time. */
    private waiting = 0
    mostAtOnce = 0

    fetch(
        input: WorkerRequest | string,
        init?: { redirect?: RequestRedirect; signal?: AbortSignal }
    ): Promise<Response> {
        const url = typeof input === 'string' ? input : input.url
        const path = url.startsWith(ORIGIN) ? url.slice(ORIGIN.length) : url
        this.asked.push(path)
        if (init?.redirect === 'manual') this.manual.push(path)
        const answer = this.online ? (this.answers.get(path)?.() ?? notFound()) : 'offline'
        this.waiting += 1
        this.mostAtOnce = Math.max(this.mostAtOnce, this.waiting)
        const response =
            answer === 'offline'
                ? Promise.reject(new TypeError('Failed to fetch'))
                : answer === 'hang'
                  ? new Promise<Response>((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () => {
                            reject(new DOMException('The time limit passed.', 'TimeoutError'))
                        })
                    })
                  : Promise.resolve(answer)
        return response.finally(() => {
            this.waiting -= 1
        })
    }
}

function notFound(): Response {
    return new Response('<h1>Not found</h1>', {
        status: 404,
        headers: { 'content-type': 'text/html' }
    })
}

/** The offline page of the build, with the place of the list of the kept pages. */
function offlinePage(text: string): Response {
    return new Response(
        `<h1>${text}</h1><section data-kept-pages hidden><ul data-kept-list></ul></section>`,
        { headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '99' } }
    )
}

/** A note page as the handler gives it: HTML that varies with `Accept` (URL-11). */
function notePage(text: string): Response {
    return new Response(
        `<title>${text} – Notes</title><meta property="og:title" content="${text}"><h1>${text}</h1>`,
        {
            headers: { 'content-type': 'text/html; charset=utf-8', 'vary': 'Accept' }
        }
    )
}

/** A generated page: HTML with no `Vary`. */
function generatedPage(text: string): Response {
    return new Response(`<h1>${text}</h1>`, {
        headers: { 'content-type': 'text/html; charset=utf-8' }
    })
}

function image(bytes: number, status = 200): Response {
    return new Response(new Uint8Array(bytes), {
        status,
        headers: { 'content-type': 'image/webp', 'content-length': String(bytes) }
    })
}

interface Listeners {
    install?: (event: never) => void
    activate?: (event: never) => void
    fetch?: (event: never) => void
}

/** A device of a reader: the worker of one version, with its caches and the network. */
class Device {
    readonly caches = new FakeCaches()
    readonly network = new FakeNetwork()
    skipped = 0
    claimed = 0
    preloads = 0
    private listeners: Listeners = {}

    constructor() {
        this.network.set(OFFLINE, () => offlinePage('Offline'))
        for (const path of SHELL) {
            this.network.set(path, () => new Response(`file ${path}`))
        }
    }

    /** Loads a version of the worker, as the browser does after a release. */
    load(settings: Partial<WorkerSettings> = {}): this {
        const listeners: Listeners = {}
        const scope: WorkerScope = {
            location: { origin: ORIGIN },
            caches: this.caches,
            fetch: (input, init) => this.network.fetch(input, init),
            skipWaiting: () => {
                this.skipped += 1
                return Promise.resolve()
            },
            clients: {
                claim: () => {
                    this.claimed += 1
                    return Promise.resolve()
                }
            },
            registration: {
                navigationPreload: {
                    enable: () => {
                        this.preloads += 1
                        return Promise.resolve()
                    }
                }
            },
            addEventListener: (type, listener) => {
                listeners[type] = listener
            }
        }
        serviceWorker(scope, {
            version: 'v1',
            offline: OFFLINE,
            shell: SHELL,
            limits: KEPT_LIMITS,
            ...settings
        })
        this.listeners = listeners
        return this
    }

    /** Installs and activates the loaded worker. */
    async start(): Promise<void> {
        await this.install()
        await this.activate()
    }

    install(): Promise<void> {
        return this.lifecycle('install')
    }

    activate(): Promise<void> {
        return this.lifecycle('activate')
    }

    private async lifecycle(type: 'install' | 'activate'): Promise<void> {
        const waits: Promise<unknown>[] = []
        this.listeners[type]?.({
            waitUntil: (promise: Promise<unknown>) => waits.push(promise)
        } as never)
        await Promise.all(waits)
    }

    /**
     * A request through the worker. `undefined` when the worker leaves it to
     * the browser. It waits for the work that the worker keeps doing after
     * its answer.
     */
    async request(
        path: string,
        facts: Partial<Omit<WorkerRequest, 'url'>> = {}
    ): Promise<Response | undefined> {
        const request: WorkerRequest = {
            url: path.startsWith('http') ? path : `${ORIGIN}${path}`,
            method: 'GET',
            mode: 'no-cors',
            destination: '',
            referrer: '',
            headers: new Headers(),
            ...facts
        }
        let answer: Promise<Response> | undefined
        const waits: Promise<unknown>[] = []
        this.listeners.fetch?.({
            request,
            preloadResponse: Promise.resolve(undefined),
            respondWith: (response: Promise<Response>) => {
                answer = response
            },
            waitUntil: (promise: Promise<unknown>) => waits.push(promise)
        } as never)
        const response = await answer
        // The work after the answer can add more work (a prune after a write).
        for (let done = 0; done < waits.length; done += 1) {
            await waits[done]
        }
        return response
    }

    /** A navigation to a page: a click on a link, or an address typed. */
    visit(path: string): Promise<Response | undefined> {
        return this.request(path, { mode: 'navigate', destination: 'document' })
    }

    /** An image that a page loads. */
    image(path: string, page: string): Promise<Response | undefined> {
        return this.request(path, { destination: 'image', referrer: `${ORIGIN}${page}` })
    }
}

let device: Device

beforeEach(async () => {
    device = new Device().load()
    await device.start()
})

describe('the start of a version', () => {
    test('keeps the offline page and its files, and takes over at once', () => {
        expect(device.caches.paths('shell-v1').sort()).toEqual([OFFLINE, ...SHELL].sort())
        expect(device.skipped).toBe(1)
        expect(device.claimed).toBe(1)
        expect(device.preloads).toBe(1)
    })

    // BUILD-07: a new release replaces the old files at once.
    test('a new version drops the files of the old one and keeps what the reader opened', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        await device.visit('/Compost')
        device.network.set(OFFLINE, () => offlinePage('Offline, new'))
        device.caches.stores.set('someone-else', new FakeCache())
        device.load({ version: 'v2' })
        await device.start()
        const names = [...device.caches.stores.keys()]
        expect(names.filter((name) => name.includes('shell'))).toEqual([`${CACHE_PREFIX}shell-v2`])
        expect(names).toContain('someone-else')
        expect(device.caches.paths('pages')).toEqual(['/Compost'])
        device.network.online = false
        expect(await (await device.visit('/Unknown'))?.text()).toContain('<h1>Offline, new</h1>')
        expect(device.skipped).toBe(2)
        expect(device.claimed).toBe(2)
    })
})

// Business rules 4 and 16 (review of issue 109): a release that removes a
// note is a new version, and its worker asks the network for each kept page.
describe('the kept pages at a new version', () => {
    test('a page that a release removed leaves the device, also one the reader never opens again', async () => {
        device.network.set('/Gone', () => notePage('Gone'))
        device.network.set('/Other', () => notePage('Other'))
        device.network.set('/-/attachments/a/gone.webp', () => image(100))
        await device.visit('/Gone')
        await device.image('/-/attachments/a/gone.webp', '/Gone')
        await device.visit('/Other')
        device.network.set(
            '/Gone',
            () =>
                new Response('<h1>Gone</h1>', {
                    status: 410,
                    headers: { 'content-type': 'text/html' }
                })
        )
        device.load({ version: 'v2' })
        await device.start()
        await device.visit('/')
        expect(device.network.manual).toEqual([OFFLINE, '/Gone', '/Other'])
        await device.visit('/Other')
        device.network.online = false
        expect(await (await device.visit('/Gone'))?.text()).toContain('<h1>Offline</h1>')
        expect(device.caches.paths('pages')).toEqual(['/Other'])
        expect(device.caches.paths('images')).toEqual([])
    })

    test.each([
        ['404', () => notFound()],
        ['a redirect', () => new Response(null, { status: 301, headers: { location: '/New' } })]
    ])('a kept page that answers %s leaves', async (_name, answer) => {
        device.network.set('/Moved', () => notePage('Moved'))
        await device.visit('/Moved')
        device.network.set('/Moved', answer)
        device.load({ version: 'v2' })
        await device.start()
        await device.visit('/')
        expect(device.caches.paths('pages')).toEqual([])
    })

    test('nothing leaves without a network, nor when the server fails', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        device.network.set('/Mint', () => notePage('Mint'))
        await device.visit('/Compost')
        await device.visit('/Mint')
        device.network.set('/Mint', () => new Response('error', { status: 500 }))
        // The new worker installs with a network, then activates without one.
        device.load({ version: 'v2' })
        await device.install()
        device.network.online = false
        await device.activate()
        await device.visit('/')
        expect(device.caches.paths('pages')).toEqual(['/Compost', '/Mint'])
        device.network.online = true
        device.load({ version: 'v3' })
        await device.start()
        await device.visit('/')
        expect(device.caches.paths('pages')).toEqual(['/Compost', '/Mint'])
    })

    // The kept pages name the files of the shell of their release.
    test('the files of the old shell stay with the kept pages', async () => {
        const next = ['/_astro/site.def.css']
        device.network.set(next[0] ?? '', () => new Response('new style'))
        device.load({ version: 'v2', shell: next })
        await device.start()
        expect(device.caches.paths('shell-v2').sort()).toEqual([OFFLINE, ...next].sort())
        expect(device.caches.paths('files').sort()).toEqual([...SHELL].sort())
        device.network.online = false
        expect(await (await device.request(SHELL[0] ?? ''))?.text()).toBe(`file ${SHELL[0] ?? ''}`)
    })
})

// Review of issue 109: the purge never holds `activate`, never gets lost, and
// never drops a page that it could not check.
describe('the purge of a new version', () => {
    const gone = (): Response => new Response('<h1>Gone</h1>', { status: 410 })

    async function keep(...paths: string[]): Promise<void> {
        for (const path of paths) {
            device.network.set(path, () => notePage(path.slice(1)))
            await device.visit(path)
        }
    }

    test('runs after activate, from the first navigation with an answer of the network', async () => {
        await keep('/Compost')
        // A purge inside activate would wait for this page until the time limit of the test.
        device.network.set('/Compost', () => 'hang')
        device.load({ version: 'v2' })
        await device.start()
        expect(device.claimed).toBe(2)
        expect(device.network.manual).toEqual([])
        device.network.online = false
        await device.visit('/Compost')
        expect(device.network.manual).toEqual([])
        device.network.online = true
        device.network.set('/Compost', gone)
        await device.visit('/Other')
        expect(device.network.manual).toEqual([OFFLINE, '/Compost'])
        expect(device.caches.paths('pages')).toEqual([])
    })

    test('runs a few checks at the same time', async () => {
        const paths = ['/A', '/B', '/C', '/D', '/E', '/F']
        await keep(...paths)
        device.load({ version: 'v2' })
        await device.start()
        device.network.mostAtOnce = 0
        await device.visit('/')
        expect(device.network.manual).toEqual([OFFLINE, ...paths])
        expect(device.network.mostAtOnce).toBe(4)
    })

    test('keeps a page whose check fails or passes its time limit, and checks it at the next purge', async () => {
        await keep('/Fails', '/Slow', '/Gone')
        device.network.set('/Fails', () => 'offline')
        device.network.set('/Slow', () => 'hang')
        device.network.set('/Gone', gone)
        device.load({ version: 'v2', checkTimeout: 20 })
        await device.start()
        await device.visit('/')
        expect(device.caches.paths('pages')).toEqual(['/Fails', '/Slow'])
        device.network.set('/Fails', gone)
        device.network.set('/Slow', () => notePage('Slow'))
        device.network.manual.length = 0
        await device.visit('/')
        expect(device.network.manual).toEqual([OFFLINE, '/Fails', '/Slow'])
        expect(device.caches.paths('pages')).toEqual(['/Slow'])
        // The purge ended: the next navigation checks nothing.
        device.network.manual.length = 0
        await device.visit('/')
        expect(device.network.manual).toEqual([])
    })

    test('a full quota at the move of the old files stops neither the start nor the purge', async () => {
        await keep('/Compost')
        device.network.set('/Compost', gone)
        ;(await device.caches.open(`${CACHE_PREFIX}files`)).full = true
        device.load({ version: 'v2', shell: ['/_astro/site.def.css'] })
        device.network.set('/_astro/site.def.css', () => new Response('new style'))
        await device.start()
        expect(device.claimed).toBe(2)
        expect(device.caches.paths('shell-v1')).toEqual([])
        await device.visit('/')
        expect(device.caches.paths('pages')).toEqual([])
    })

    // Behind a captive portal, every page answers a redirect.
    test('waits while the offline page does not answer 200', async () => {
        await keep('/Compost')
        const portal = (): Response =>
            new Response(null, { status: 302, headers: { location: 'https://portal.example/' } })
        device.load({ version: 'v2' })
        await device.start()
        device.network.set(OFFLINE, portal)
        device.network.set('/Compost', portal)
        await device.visit('/')
        expect(device.network.manual).toEqual([OFFLINE])
        expect(device.caches.paths('pages')).toEqual(['/Compost'])
        device.network.set(OFFLINE, () => offlinePage('Offline'))
        device.network.set('/Compost', () => notePage('Compost'))
        await device.visit('/')
        expect(device.network.manual).toEqual([OFFLINE, OFFLINE, '/Compost'])
        expect(device.caches.paths('pages')).toEqual(['/Compost'])
    })
})

describe('the offline page', () => {
    test('lists the kept pages, the newest first, with their titles', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        device.network.set('/Mint+%26+sage', () => notePage('Mint &amp; sage'))
        await device.visit('/Compost')
        await device.visit('/Mint+%26+sage')
        device.network.online = false
        const response = await device.visit('/')
        const text = (await response?.text()) ?? ''
        expect(text).toContain('<section data-kept-pages>')
        expect(text).toContain(
            '<ul data-kept-list><li><a href="/Mint+%26+sage">Mint &amp; sage</a></li>' +
                '<li><a href="/Compost">Compost</a></li></ul>'
        )
        expect(response?.headers.get('content-length')).toBeNull()
    })

    test('hides the list when the device keeps no page', async () => {
        device.network.online = false
        const text = (await (await device.visit('/'))?.text()) ?? ''
        expect(text).toContain('<section data-kept-pages hidden><ul data-kept-list></ul>')
    })
})

describe('a note page', () => {
    test('comes from the network first, and is kept for later', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        const response = await device.visit('/Compost')
        expect(await response?.text()).toContain('<h1>Compost</h1>')
        expect(device.network.asked).toContain('/Compost')
        expect(device.caches.paths('pages')).toEqual(['/Compost'])
    })

    test('without a network, is the kept copy', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        await device.visit('/Compost')
        device.network.online = false
        const response = await device.visit('/Compost')
        expect(response?.status).toBe(200)
        expect(await response?.text()).toContain('<h1>Compost</h1>')
    })

    // A URL with a query shows the same page (URL-12): one copy per path.
    test('is kept once per path, whatever the query', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        device.network.set('/Compost?ref=letter', () => notePage('Compost'))
        await device.visit('/Compost?ref=letter')
        expect(device.caches.paths('pages')).toEqual(['/Compost'])
        device.network.online = false
        expect(await (await device.visit('/Compost#part'))?.text()).toContain('<h1>Compost</h1>')
    })

    test('without a network and no copy, is the offline page, never an error of the browser', async () => {
        device.network.online = false
        const response = await device.visit('/Never+opened')
        expect(response?.status).toBe(200)
        expect(await response?.text()).toContain('<h1>Offline</h1>')
    })

    test('without the offline page either, is a short page of the worker', async () => {
        await device.caches.delete(`${CACHE_PREFIX}shell-v1`)
        device.network.online = false
        const response = await device.visit('/Never+opened')
        expect(response?.status).toBe(200)
        expect(response?.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(await response?.text()).toContain('offline')
    })

    // Business rules 4 and 16: a takedown or a guard removes the page; the
    // copy of a device goes at the next visit with a network.
    test.each([404, 410])(
        'is dropped with its images when the network answers %i',
        async (status) => {
            device.network.set('/Compost', () => notePage('Compost'))
            device.network.set('/-/attachments/a/heap.webp', () => image(100))
            await device.visit('/Compost')
            await device.image('/-/attachments/a/heap.webp', '/Compost')
            expect(device.caches.paths('images')).toEqual(['/-/attachments/a/heap.webp'])
            device.network.set(
                '/Compost',
                () =>
                    new Response('<h1>Gone</h1>', {
                        status,
                        headers: { 'content-type': 'text/html' }
                    })
            )
            const response = await device.visit('/Compost')
            expect(response?.status).toBe(status)
            expect(await response?.text()).toContain('<h1>Gone</h1>')
            expect(device.caches.paths('pages')).toEqual([])
            expect(device.caches.paths('images')).toEqual([])
            device.network.online = false
            expect(await (await device.visit('/Compost'))?.text()).toContain('<h1>Offline</h1>')
        }
    )

    // Business rule 1: the redirects of the resolver are the browser's to follow.
    test('passes a redirect through as it is, keeps nothing of it, and drops an old copy', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        await device.visit('/Compost')
        const redirect = new Response(null, {
            status: 301,
            headers: { location: '/Garden/Compost' }
        })
        device.network.set('/Compost', () => redirect)
        expect(await device.visit('/Compost')).toBe(redirect)
        expect(device.caches.paths('pages')).toEqual([])
    })

    test('keeps no page that the network gives after a redirect it followed', async () => {
        device.network.set('/Compost', () => {
            const response = notePage('Compost')
            Object.defineProperty(response, 'redirected', { value: true })
            return response
        })
        await device.visit('/Compost')
        expect(device.caches.paths('pages')).toEqual([])
    })

    test('keeps the copy when the server fails, and gives its error page', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        await device.visit('/Compost')
        device.network.set('/Compost', () => new Response('<h1>Error</h1>', { status: 500 }))
        expect((await device.visit('/Compost'))?.status).toBe(500)
        expect(device.caches.paths('pages')).toEqual(['/Compost'])
    })

    // Only the note pages that the reader opened: no list, no home page, no
    // page that says not to keep it.
    test('keeps no generated page, no Markdown and no page that must not be stored', async () => {
        device.network.set('/', () => generatedPage('Home'))
        device.network.set(
            '/-/md/Compost.md',
            () =>
                new Response('# Compost', {
                    headers: { 'content-type': 'text/markdown', 'vary': 'Accept' }
                })
        )
        device.network.set('/Secret', () => {
            const response = notePage('Secret')
            response.headers.set('cache-control', 'no-store')
            return response
        })
        for (const path of ['/', '/-/md/Compost.md', '/Secret']) {
            expect((await device.visit(path))?.status).toBe(200)
        }
        expect(device.caches.paths('pages')).toEqual([])
    })

    test('a page that a full quota cannot keep takes its images with it', async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        device.network.set('/-/attachments/a/compost.webp', () => image(100))
        await device.visit('/Compost')
        await device.image('/-/attachments/a/compost.webp', '/Compost')
        expect(device.caches.paths('images')).toEqual(['/-/attachments/a/compost.webp'])
        ;(await device.caches.open(`${CACHE_PREFIX}pages`)).full = true
        const failure = await device.visit('/Compost').then(
            () => undefined,
            (error: unknown) => error
        )
        expect(String(failure)).toContain('quota')
        expect(device.caches.paths('pages')).toEqual([])
        expect(device.caches.paths('images')).toEqual([])
    })

    test('keeps the last pages that the reader opened, up to the bound', async () => {
        const limits = { ...KEPT_LIMITS, pages: 3 }
        device = new Device().load({ limits })
        await device.start()
        for (const name of ['One', 'Two', 'Three', 'Four']) {
            device.network.set(`/${name}`, () => notePage(name))
            await device.visit(`/${name}`)
        }
        // A page opened again is the newest.
        await device.visit('/Two')
        device.network.set('/Five', () => notePage('Five'))
        await device.visit('/Five')
        expect(device.caches.paths('pages')).toEqual(['/Four', '/Two', '/Five'])
    })

    test('uses the answer that the browser asked for while the worker started', async () => {
        device.network.set('/Compost', () => notePage('Network'))
        let answer: Promise<Response> | undefined
        const waits: Promise<unknown>[] = []
        const listener = (device as unknown as { listeners: Listeners }).listeners.fetch
        listener?.({
            request: {
                url: `${ORIGIN}/Compost`,
                method: 'GET',
                mode: 'navigate',
                destination: 'document',
                referrer: '',
                headers: new Headers()
            },
            preloadResponse: Promise.resolve(notePage('Preloaded')),
            respondWith: (response: Promise<Response>) => {
                answer = response
            },
            waitUntil: (promise: Promise<unknown>) => waits.push(promise)
        } as never)
        expect(await (await answer)?.text()).toContain('<h1>Preloaded</h1>')
        await Promise.all(waits)
        expect(device.network.asked).not.toContain('/Compost')
    })
})

describe('an image of a page', () => {
    beforeEach(async () => {
        device.network.set('/Compost', () => notePage('Compost'))
        await device.visit('/Compost')
    })

    test('comes from the network first, and is kept with its page', async () => {
        device.network.set('/-/attachments/a/heap.webp', () => image(100))
        expect((await device.image('/-/attachments/a/heap.webp', '/Compost'))?.status).toBe(200)
        expect(device.caches.paths('images')).toEqual(['/-/attachments/a/heap.webp'])
        device.network.online = false
        const response = await device.image('/-/attachments/a/heap.webp', '/Compost')
        expect((await response?.arrayBuffer())?.byteLength).toBe(100)
    })

    test('of a page that is not kept, is not kept', async () => {
        device.network.set('/', () => generatedPage('Home'))
        await device.visit('/')
        device.network.set('/-/attachments/a/logo.webp', () => image(100))
        await device.image('/-/attachments/a/logo.webp', '/')
        expect(device.caches.paths('images')).toEqual([])
    })

    test('is dropped when the network answers 404 or 410', async () => {
        device.network.set('/-/attachments/a/heap.webp', () => image(100))
        await device.image('/-/attachments/a/heap.webp', '/Compost')
        device.network.set('/-/attachments/a/heap.webp', () => image(0, 410))
        expect((await device.image('/-/attachments/a/heap.webp', '/Compost'))?.status).toBe(410)
        expect(device.caches.paths('images')).toEqual([])
    })

    test('without a network and no copy, is an error of the image, not of a page', async () => {
        device.network.online = false
        const response = await device.image('/-/attachments/a/none.webp', '/Compost')
        expect(response?.type).toBe('error')
    })

    test('above the size of one image, is not kept', async () => {
        device.network.set('/-/attachments/a/big.webp', () => image(KEPT_LIMITS.imageBytes + 1))
        await device.image('/-/attachments/a/big.webp', '/Compost')
        device.network.set('/-/attachments/a/chunked.webp', () => {
            const response = new Response(new Uint8Array(KEPT_LIMITS.imageBytes + 1))
            response.headers.delete('content-length')
            return response
        })
        await device.image('/-/attachments/a/chunked.webp', '/Compost')
        expect(device.caches.paths('images')).toEqual([])
    })

    test('leaves the oldest images when all are above the bound', async () => {
        const limits = { ...KEPT_LIMITS, imagesBytes: 250 }
        device = new Device().load({ limits })
        await device.start()
        device.network.set('/Compost', () => notePage('Compost'))
        await device.visit('/Compost')
        for (const name of ['one', 'two', 'three']) {
            device.network.set(`/-/attachments/a/${name}.webp`, () => image(100))
            await device.image(`/-/attachments/a/${name}.webp`, '/Compost')
        }
        expect(device.caches.paths('images')).toEqual([
            '/-/attachments/a/two.webp',
            '/-/attachments/a/three.webp'
        ])
    })

    test('leaves with its page when the page leaves the bound', async () => {
        const limits = { ...KEPT_LIMITS, pages: 1 }
        device = new Device().load({ limits })
        await device.start()
        device.network.set('/Compost', () => notePage('Compost'))
        device.network.set('/Mint', () => notePage('Mint'))
        device.network.set('/-/attachments/a/heap.webp', () => image(100))
        await device.visit('/Compost')
        await device.image('/-/attachments/a/heap.webp', '/Compost')
        await device.visit('/Mint')
        expect(device.caches.paths('pages')).toEqual(['/Mint'])
        expect(device.caches.paths('images')).toEqual([])
    })

    test('that asks for a part of its file is left to the browser', async () => {
        const headers = new Headers({ range: 'bytes=0-9' })
        expect(
            await device.request('/-/attachments/a/clip.webm', { destination: 'video', headers })
        ).toBeUndefined()
        expect(
            await device.request('/-/attachments/a/heap.webp', {
                destination: 'image',
                referrer: `${ORIGIN}/Compost`,
                headers
            })
        ).toBeUndefined()
    })
})

describe('a file that the pages load', () => {
    test('of /_astro/ comes from the kept copy first, as its name changes with its bytes', async () => {
        device.network.set('/_astro/note.abc.js', () => new Response('code'))
        await device.request('/_astro/note.abc.js', { destination: 'script' })
        device.network.online = false
        expect(await (await device.request('/_astro/note.abc.js'))?.text()).toBe('code')
        expect(await (await device.request(SHELL[0] ?? ''))?.text()).toBe(`file ${SHELL[0] ?? ''}`)
    })

    test('of /_astro/ keeps the newest files, up to the bound', async () => {
        const limits = { ...KEPT_LIMITS, files: 2 }
        device = new Device().load({ limits })
        await device.start()
        for (const name of ['a', 'b', 'c']) {
            device.network.set(`/_astro/${name}.js`, () => new Response(name))
            await device.request(`/_astro/${name}.js`)
        }
        expect(device.caches.paths('files')).toEqual(['/_astro/b.js', '/_astro/c.js'])
    })

    test('of /_astro/ that fails is not kept', async () => {
        await device.request('/_astro/missing.js')
        expect(device.caches.paths('files')).toEqual([])
    })
})

describe('what the worker leaves to the browser', () => {
    test.each([
        ['a request that is not GET', '/Compost', { method: 'POST', mode: 'navigate' as const }],
        ['another host', 'https://plausible.example/api/event', {}],
        [
            'an image of another host',
            'https://images.example/a.png',
            { destination: 'image' as const }
        ],
        ['a file of the search', '/-/search/titles/ab.json', {}],
        ['the data of the graph', '/-/graph/data.json', {}],
        ['the Markdown of a note', '/-/md/Compost.md', {}]
    ])('%s', async (_name, path, facts) => {
        expect(await device.request(path, facts)).toBeUndefined()
    })
})
