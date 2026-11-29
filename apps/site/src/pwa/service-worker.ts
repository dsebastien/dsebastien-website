// The service worker of the site (issue 109, R118). The build writes it as
// `/-/sw.js`: the text of `serviceWorker()` and a call with the settings of
// the release (`serviceWorkerScript()`). So the function holds all its code:
// it names nothing outside of itself, and a test runs it with a fake of the
// browser.
//
// What it does:
// - a note page comes from the network first. The worker keeps a copy of
//   each note page that the reader opened (the last `pages`), and drops it
//   when the network answers 404 or 410 (a takedown, business rule 16; a
//   guard, rule 4) or a redirect. It keeps no other page (no list, no home
//   page). A kept page can still name a note that left the site after it
//   was kept (in its related notes or its backlinks): that link leads to the
//   offline page without a network, and to the answer of the site with one.
//   Without a network, the reader gets the kept copy, else the offline page
//   with the list of the kept pages, never an error page of the browser;
// - the images of a kept page come from the network first too, and are kept
//   with their page, under a size limit: each image, and all of them;
// - a file of `/_astro/` comes from its kept copy first: its name changes
//   with its bytes;
// - it never answers a redirect by itself (rule 1): a redirect of the
//   network goes to the browser as it is;
// - everything else (other hosts, the search, the graph, the Markdown, a
//   range, a request that is not GET) is the browser's.
//
// Each release with a new shell or new published pages has its own version
// (`worker-file.ts`): the new worker takes over at once (`skipWaiting`,
// `clients.claim`), moves the files of the old shell to the kept files (the
// kept pages of the old release name them) and drops the old offline page
// (BUILD-07), and marks a purge as due. The purge runs after `activate`, from
// the first navigation that gets an answer of the network: when the offline
// page answers 200 (no captive portal), it asks for each kept page without
// following a redirect and drops the ones that left (rules 4 and 16). A page
// whose check fails stays, and the mark stays until each kept page had its
// check. The kept pages that stay come from the network first, so a reader
// with a network never sees an old copy.

/** The bounds of what a device keeps. */
export interface KeptLimits {
    /** The note pages: the last ones that the reader opened. */
    readonly pages: number
    /** The files of `/_astro/`: the newest ones. */
    readonly files: number
    /** The largest file of `/_astro/` that is kept, in bytes. */
    readonly fileBytes: number
    /** The largest image that is kept, in bytes. */
    readonly imageBytes: number
    /** The bytes of all the kept images; the oldest leave first. */
    readonly imagesBytes: number
}

/**
 * The bounds of a device (R118): about the last 50 note pages, their images
 * up to 1 MB each and 25 MB in all, and the newest 60 files of `/_astro/`
 * (the style sheet, the scripts and the fonts of the pages) up to 2 MB each.
 */
export const KEPT_LIMITS: KeptLimits = {
    pages: 50,
    files: 60,
    fileBytes: 2_000_000,
    imageBytes: 1_000_000,
    imagesBytes: 25_000_000
}

/** The start of the name of each cache of the worker; it leaves the other caches alone. */
export const CACHE_PREFIX = 'notes-'

/** The settings of the worker of a release. */
export interface WorkerSettings {
    /** The version of the release: it names the cache of the offline page and its files. */
    readonly version: string
    /** The path of the offline page. */
    readonly offline: string
    /** The files that the offline page loads, by their paths. */
    readonly shell: readonly string[]
    readonly limits: KeptLimits
    /** The start of the names of the caches (`CACHE_PREFIX`). */
    readonly prefix?: string
    /** The time limit of one check of the purge, in milliseconds (5 s when absent). */
    readonly checkTimeout?: number
}

/** What the worker reads of a request. */
export interface WorkerRequest {
    readonly url: string
    readonly method: string
    readonly mode: RequestMode
    readonly destination: RequestDestination
    readonly referrer: string
    readonly headers: Headers
}

/** A cache of the browser, as the worker uses it: by the URL of a request. */
export interface WorkerCache {
    match(key: string, options?: { readonly ignoreVary?: boolean }): Promise<Response | undefined>
    put(key: string, response: Response): Promise<void>
    delete(key: string): Promise<boolean>
    keys(): Promise<readonly { readonly url: string }[]>
}

/** The caches of the browser. */
export interface WorkerCaches {
    open(name: string): Promise<WorkerCache>
    keys(): Promise<readonly string[]>
    delete(name: string): Promise<boolean>
}

/** An event that the worker can keep alive. */
export interface LifecycleEvent {
    waitUntil(promise: Promise<unknown>): void
}

/** A request of a page of the site. */
export interface WorkerFetchEvent extends LifecycleEvent {
    readonly request: WorkerRequest
    /** The answer of the network that the browser asked for while the worker started. */
    readonly preloadResponse?: Promise<Response | undefined>
    respondWith(response: Promise<Response>): void
}

interface WorkerEvents {
    install: LifecycleEvent
    activate: LifecycleEvent
    fetch: WorkerFetchEvent
}

/** What the worker uses of its global scope. */
export interface WorkerScope {
    readonly location: { readonly origin: string }
    readonly caches: WorkerCaches
    fetch(
        input: WorkerRequest | string,
        init?: { readonly redirect?: RequestRedirect; readonly signal?: AbortSignal }
    ): Promise<Response>
    skipWaiting(): Promise<void>
    readonly clients: { claim(): Promise<void> }
    readonly registration?: {
        readonly navigationPreload?: { enable(): Promise<void> }
    }
    addEventListener<K extends keyof WorkerEvents>(
        type: K,
        listener: (event: WorkerEvents[K]) => void
    ): void
}

/** The settings of the worker of a release, with the bounds of R118. */
export function workerSettings(
    version: string,
    offline: string,
    shell: readonly string[]
): WorkerSettings {
    return { version, offline, shell, limits: KEPT_LIMITS, prefix: CACHE_PREFIX }
}

/** The text of `/-/sw.js`: the worker and its settings. */
export function serviceWorkerScript(settings: WorkerSettings): string {
    return `'use strict';\n(${serviceWorker.toString()})(self, ${JSON.stringify(settings)});\n`
}

/** Starts the worker in its scope. Everything it uses is inside it (see the top of the file). */
export function serviceWorker(scope: WorkerScope, settings: WorkerSettings): void {
    const { origin } = scope.location
    const { limits } = settings
    const prefix = settings.prefix ?? 'notes-'
    const SHELL = `${prefix}shell-${settings.version}`
    const PAGES = `${prefix}pages`
    const IMAGES = `${prefix}images`
    const FILES = `${prefix}files`
    /** The state of the worker: the mark of a purge that is due. */
    const STATE = `${prefix}state`
    const CURRENT = [SHELL, PAGES, IMAGES, FILES, STATE]
    /** The mark of a due purge. Its body: the pages still to check, one per line, or empty for all. */
    const PURGE_KEY = `${origin}/-/purge-due`
    const checkTimeout = settings.checkTimeout ?? 5_000
    /** The checks of the purge that run at the same time. */
    const CHECKS_AT_ONCE = 4
    /** The headers of a kept image: the page that it is kept for, and its size. */
    const PAGE_HEADER = 'x-kept-for'
    const BYTES_HEADER = 'x-kept-bytes'
    /** The header of a kept page: its title, for the list of the offline page. */
    const TITLE_HEADER = 'x-kept-title'
    const offlineKey = `${origin}${settings.offline}`
    /** The pages that are on their way into the cache: their images can be kept. */
    const arriving = new Set<string>()

    /** The key of a page: its path, without the query and the fragment (URL-12). */
    const pageKey = (address: string): string | undefined => {
        try {
            const url = new URL(address)
            return url.origin === origin ? `${origin}${url.pathname}` : undefined
        } catch {
            return undefined
        }
    }
    const fileKey = (address: string): string => address.split('#')[0] ?? address

    const match = async (name: string, key: string): Promise<Response | undefined> =>
        await (await scope.caches.open(name)).match(key, { ignoreVary: true })

    /** The bytes of an answer when they are within a limit, else `undefined`. */
    const bodyWithin = async (response: Response, limit: number): Promise<Blob | undefined> => {
        const length = Number(response.headers.get('content-length') ?? '0')
        if (length > limit) return undefined
        const body = await response.blob()
        return body.size > limit ? undefined : body
    }

    /** A copy of an answer with its bytes and more headers. */
    const copyOf = (response: Response, body: Blob, extra: Record<string, string>): Response => {
        const headers = new Headers(response.headers)
        for (const [name, value] of Object.entries(extra)) headers.set(name, value)
        return new Response(body, {
            status: response.status,
            statusText: response.statusText,
            headers
        })
    }

    /** True when an answer is a note page that a device may keep. */
    const isNotePage = (response: Response): boolean => {
        const type = response.headers.get('content-type') ?? ''
        const vary = (response.headers.get('vary') ?? '').toLowerCase()
        const cacheControl = (response.headers.get('cache-control') ?? '').toLowerCase()
        // Only the page of a note varies with `Accept` (URL-11): a generated
        // page, a list or the home page has no `Vary`.
        return (
            response.status === 200 &&
            !response.redirected &&
            type.startsWith('text/html') &&
            vary.split(',').some((part) => part.trim() === 'accept') &&
            !/no-store|private/u.test(cacheControl)
        )
    }

    /** A status that ends a kept copy: a takedown, a guard, a move (0 is a redirect not followed). */
    const isGone = (status: number): boolean =>
        status === 404 || status === 410 || status === 0 || (status >= 300 && status < 400)

    let pruning: Promise<void> = Promise.resolve()
    let queued: Promise<void> | undefined

    /**
     * Brings the caches within their bounds: the oldest pages leave, then the
     * images whose page left, then the oldest images and files. One prune at
     * a time; a prune asked during another one runs after it.
     */
    const prune = (): Promise<void> => {
        if (queued !== undefined) return queued
        const run = pruning.then(async () => {
            queued = undefined
            const pages = await scope.caches.open(PAGES)
            const pageKeys = (await pages.keys()).map((request) => request.url)
            while (pageKeys.length > limits.pages) {
                const oldest = pageKeys.shift()
                if (oldest !== undefined) await pages.delete(oldest)
            }
            const kept = new Set(pageKeys)
            const images = await scope.caches.open(IMAGES)
            const sizes: { key: string; bytes: number }[] = []
            for (const { url } of await images.keys()) {
                const image = await images.match(url)
                const page = image?.headers.get(PAGE_HEADER) ?? ''
                if (!kept.has(page) && !arriving.has(page)) {
                    await images.delete(url)
                    continue
                }
                sizes.push({ key: url, bytes: Number(image?.headers.get(BYTES_HEADER) ?? '0') })
            }
            let total = sizes.reduce((sum, { bytes }) => sum + bytes, 0)
            while (total > limits.imagesBytes) {
                const oldest = sizes.shift()
                if (oldest === undefined) break
                total -= oldest.bytes
                await images.delete(oldest.key)
            }
            const files = await scope.caches.open(FILES)
            const fileKeys = (await files.keys()).map((request) => request.url)
            while (fileKeys.length > limits.files) {
                const oldest = fileKeys.shift()
                if (oldest !== undefined) await files.delete(oldest)
            }
        })
        queued = run
        pruning = run.catch(() => undefined)
        return run
    }

    /** The title of a page, as its card gives it (`og:title`), else its `title` element. */
    const titleOf = (html: string): string => {
        const card = /<meta property="og:title" content="([^"]*)"/u.exec(html)?.[1]
        const title = card ?? /<title>([^<]*)<\/title>/u.exec(html)?.[1] ?? ''
        // The text stays as the page writes it, with its entities, and never holds markup.
        return title.replace(/[<>]/gu, '').trim()
    }

    const keepPage = async (key: string, response: Response): Promise<void> => {
        arriving.add(key)
        try {
            const text = await response.text()
            const headers = new Headers(response.headers)
            headers.delete('content-length')
            headers.set(TITLE_HEADER, encodeURIComponent(titleOf(text)))
            const pages = await scope.caches.open(PAGES)
            // A page opened again becomes the newest.
            await pages.delete(key)
            await pages.put(key, new Response(text, { status: response.status, headers }))
        } finally {
            arriving.delete(key)
            // Also after a write that fails on a full quota: the bounds still hold.
            await prune()
        }
    }

    const dropPage = async (key: string): Promise<void> => {
        await (await scope.caches.open(PAGES)).delete(key)
        await prune()
    }

    /**
     * The offline page, with the list of the kept pages, the newest first: the
     * installed app starts at the home page, which is never kept, and the
     * reader reaches the kept pages from it. The list goes into the place that
     * the page holds for it (`data-kept-pages`, hidden while it is empty).
     */
    const offlineAnswer = async (): Promise<Response> => {
        const offline = await match(SHELL, offlineKey)
        if (offline !== undefined) {
            const pages = await scope.caches.open(PAGES)
            const items: string[] = []
            for (const { url } of [...(await pages.keys())].reverse()) {
                const kept = await pages.match(url)
                const title = decodeURIComponent(kept?.headers.get(TITLE_HEADER) ?? '')
                const path = url.slice(origin.length).replace(/"/gu, '%22')
                items.push(`<li><a href="${path}">${title === '' ? path : title}</a></li>`)
            }
            const html = await offline.text()
            const listed =
                items.length === 0
                    ? html
                    : html
                          .replace(/(<section[^>]* data-kept-pages) hidden>/u, '$1>')
                          .replace(
                              /(<ul[^>]* data-kept-list>)<\/ul>/u,
                              (_whole, start: string) => `${start}${items.join('')}</ul>`
                          )
            const headers = new Headers(offline.headers)
            headers.delete('content-length')
            return new Response(listed, { status: 200, headers })
        }
        return new Response(
            '<!doctype html><html lang="en"><meta charset="utf-8"><title>Offline</title>' +
                '<p>You are offline, and this page is not on this device. Try again with a network.</p>',
            { headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
    }

    const page = async (event: WorkerFetchEvent): Promise<Response> => {
        const key = pageKey(event.request.url)
        let response: Response
        try {
            response = (await event.preloadResponse) ?? (await scope.fetch(event.request))
        } catch {
            const kept = key === undefined ? undefined : await match(PAGES, key)
            return kept ?? (await offlineAnswer())
        }
        // An answer of the network: the time of a purge that is due.
        event.waitUntil(purgeIfDue())
        if (key !== undefined) {
            if (isNotePage(response)) {
                event.waitUntil(keepPage(key, response.clone()))
            } else if (isGone(response.status)) {
                // A takedown, a guard, a move: the copy must not outlive the page.
                event.waitUntil(dropPage(key))
            }
        }
        return response
    }

    const keepImage = async (key: string, page: string, response: Response): Promise<void> => {
        const body = await bodyWithin(response, limits.imageBytes)
        if (body === undefined) return
        await (
            await scope.caches.open(IMAGES)
        ).put(
            key,
            copyOf(response, body, { [PAGE_HEADER]: page, [BYTES_HEADER]: String(body.size) })
        )
        await prune()
    }

    const image = async (event: WorkerFetchEvent): Promise<Response> => {
        const key = fileKey(event.request.url)
        let response: Response
        try {
            response = await scope.fetch(event.request)
        } catch {
            return (await match(IMAGES, key)) ?? Response.error()
        }
        if (response.status === 404 || response.status === 410) {
            event.waitUntil(scope.caches.open(IMAGES).then((images) => images.delete(key)))
        } else if (response.status === 200) {
            const page = pageKey(event.request.referrer)
            if (page !== undefined) {
                const copy = response.clone()
                event.waitUntil(
                    (async () => {
                        if (arriving.has(page) || (await match(PAGES, page)) !== undefined) {
                            await keepImage(key, page, copy)
                        }
                    })()
                )
            }
        }
        return response
    }

    const file = async (event: WorkerFetchEvent): Promise<Response> => {
        const key = fileKey(event.request.url)
        const kept = (await match(SHELL, key)) ?? (await match(FILES, key))
        if (kept !== undefined) return kept
        const response = await scope.fetch(event.request)
        if (response.status === 200) {
            const copy = response.clone()
            event.waitUntil(
                (async () => {
                    const body = await bodyWithin(copy, limits.fileBytes)
                    if (body === undefined) return
                    await (await scope.caches.open(FILES)).put(key, copyOf(copy, body, {}))
                    await prune()
                })()
            )
        }
        return response
    }

    scope.addEventListener('install', (event) => {
        event.waitUntil(
            (async () => {
                const shell = await scope.caches.open(SHELL)
                for (const path of [settings.offline, ...settings.shell]) {
                    const response = await scope.fetch(`${origin}${path}`)
                    if (response.status !== 200) {
                        throw new Error(`${path} answered ${String(response.status)}`)
                    }
                    await shell.put(`${origin}${path}`, response)
                }
                await scope.skipWaiting()
            })()
        )
    })

    /** The status of a request without following a redirect, within the time limit of a check. */
    const statusOf = async (url: string): Promise<number> =>
        (await scope.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(checkTimeout) }))
            .status

    /**
     * Asks the network for each kept page that is still to check, a few at a
     * time, without following a redirect, and drops the ones that left the
     * site (business rules 4 and 16): a release that removes a note is a new
     * version, so a copy that the reader never opens again leaves too. A page
     * whose check fails (no network, the time limit) stays, and the mark keeps
     * it for the next purge. Behind a captive portal every page answers a
     * redirect: the purge starts only when the offline page answers 200.
     */
    const purge = async (): Promise<void> => {
        const state = await scope.caches.open(STATE)
        const mark = await state.match(PURGE_KEY)
        if (mark === undefined) return
        const listed = (await mark.text()).split('\n')
        const pages = await scope.caches.open(PAGES)
        const kept = (await pages.keys()).map((request) => request.url)
        const due = listed.join('') === '' ? kept : kept.filter((url) => listed.includes(url))
        if (due.length > 0) {
            try {
                if ((await statusOf(offlineKey)) !== 200) return
            } catch {
                return
            }
        }
        const failed: string[] = []
        let next = 0
        const checker = async (): Promise<void> => {
            for (let url = due[next++]; url !== undefined; url = due[next++]) {
                try {
                    if (isGone(await statusOf(url))) await pages.delete(url)
                } catch {
                    failed.push(url)
                }
            }
        }
        await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, checker))
        if (failed.length === 0) {
            await state.delete(PURGE_KEY)
        } else {
            await state.put(PURGE_KEY, new Response(failed.join('\n')))
        }
        await prune()
    }

    let purging: Promise<void> | undefined

    /** Runs the purge when it is due; one at a time. */
    const purgeIfDue = (): Promise<void> => {
        purging ??= purge()
            .catch(() => undefined)
            .finally(() => {
                purging = undefined
            })
        return purging
    }

    /** Runs a step of `activate`; a step that fails (a full quota) never stops the others. */
    const attempt = async (step: () => Promise<unknown>): Promise<void> => {
        try {
            await step()
        } catch {
            // The next step runs.
        }
    }

    scope.addEventListener('activate', (event) => {
        event.waitUntil(
            (async () => {
                await attempt(async () => {
                    await (await scope.caches.open(STATE)).put(PURGE_KEY, new Response(''))
                })
                await attempt(async () => {
                    const files = await scope.caches.open(FILES)
                    for (const name of await scope.caches.keys()) {
                        if (!name.startsWith(prefix) || CURRENT.includes(name)) continue
                        // The kept pages of the old release name its files: they stay, within the bounds.
                        if (name.startsWith(`${prefix}shell-`)) {
                            const old = await scope.caches.open(name)
                            for (const { url } of await old.keys()) {
                                await attempt(async () => {
                                    const kept = await old.match(url)
                                    if (
                                        kept !== undefined &&
                                        new URL(url).pathname.startsWith('/_astro/')
                                    ) {
                                        await files.put(url, kept)
                                    }
                                })
                            }
                        }
                        await attempt(() => scope.caches.delete(name))
                    }
                })
                await attempt(async () => {
                    await scope.registration?.navigationPreload?.enable()
                })
                // The purge runs later (`purgeIfDue`): the browser holds the fetches until here.
                await scope.clients.claim()
            })()
        )
    })

    scope.addEventListener('fetch', (event) => {
        const { request } = event
        if (request.method !== 'GET') return
        let url: URL
        try {
            url = new URL(request.url)
        } catch {
            return
        }
        if (url.origin !== origin) return
        if (request.mode === 'navigate') {
            event.respondWith(page(event))
        } else if (url.pathname.startsWith('/_astro/')) {
            event.respondWith(file(event))
        } else if (request.destination === 'image' && !request.headers.has('range')) {
            event.respondWith(image(event))
        }
    })
}
