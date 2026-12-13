import { afterAll, beforeAll, expect } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, BrowserContext, Page, Route } from 'playwright-core'
import {
    BUDGET_SAMPLE,
    FIXTURE_NOTE_TYPES,
    FIXTURE_STORE_CATALOG,
    FOLDER_NOTE_CANVASES,
    PINNED_ANALYTICS_SCRIPT,
    TEST_ANALYTICS,
    copyFixtureVault,
    launchChrome,
    makeContentStoreCopy,
    makeTestStores,
    writeBudgetSample,
    type TestStores
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish } from '../../plugin/src/publishing/tool.ts'
import { canonicalPath } from '@dsebastien-website/resolver'
import { startServer, type Server } from '../server/serve.ts'
import { startSiteBuild } from './test-build.ts'

// The browser seam of the tests (issue 57): the built fixture site in the
// installed Chrome (`launchChrome()` of `packages/testing`). The site answers
// at an invented host through the plain local server: the analytics script
// ignores a local host. Every request is intercepted: the page views and the
// events never reach the network, the signup service is a stub, and any other
// host is refused and recorded. The script of the analytics is the pinned copy
// of `packages/testing` (`bun run analytics:script` compares it with the live
// one): no test reaches the proxy. Two spec files read it, each with its own
// build of the same site: `browser-page.spec.ts` (the analytics, the policy,
// the lists, the breadcrumb, the PWA and the search form) and
// `browser-note-page.spec.ts` (the newsletter bar, the section links and the
// note header of a note page).
const SITE = fileURLToPath(new URL('..', import.meta.url))
export const ORIGIN = 'https://notes.example'
export const MEMBERS = 'https://www.dsebastien.net/members/api/'
/** The longest wait for an event of a page: the 10 s that the polling loop had. */
const EVENT_LIMIT_MS = 10_000
/**
 * The limit of a test of a page in Chrome that has none of its own, as the
 * other browser tests of the site. The page view of a note (the first page
 * load of the file) and the view switch of the lists (six page loads) take
 * 1 s alone on Windows, 1.2 to 5.2 s next to busy workers, where the default
 * 5 s of a test stopped them, once in CI too; Bun then ends Chrome, and every
 * later test of the file fails.
 */
export const BROWSER_TEST_LIMIT_MS = 30_000
/** The longest end of a spec file: Chrome closes, the server stops and the folders go. */
const HOOK_END_LIMIT_MS = 60_000

/** A folder note, with a canvas of its folder that its page lists (issue 241). */
export const FOLDER_NOTE = FOLDER_NOTE_CANVASES.folderNote
export const NOTES = ['10 Garden/Drip irrigation.md', BUDGET_SAMPLE.long, FOLDER_NOTE]

let stores: TestStores | undefined
let outDir: string | undefined
let server: Server | undefined
let browser: Browser | undefined
let exitCode = -1
/** The path of the page of each note, by its vault path. */
const paths = new Map<string, string>()
/** The gone page of the build. */
let gonePage = ''

/** The built site in Chrome, for the tests of one spec file. */
export interface BrowserSite {
    /** The exit code of the build of the site: -1 before it ends. */
    readonly exitCode: number
    /** The path of the page of each note, by its vault path. */
    readonly paths: ReadonlyMap<string, string>
    /** The gone page of the build. */
    readonly gonePage: string
    /** The folder of the build: the site is in its folder `dist`. */
    readonly outDir: string | undefined
    readonly server: Server | undefined
    readonly browser: Browser | undefined
}

/**
 * The hooks of a spec file that reads the site in Chrome: before its tests,
 * the publication, the build, a server and Chrome; after them, Chrome and the
 * server stop and the folders go. Call it at the top of the file.
 */
export function useBrowserSite(): BrowserSite {
    beforeAll(async () => {
        stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        await writeBudgetSample(vault)
        const contentStore = await makeContentStoreCopy(stores)
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore,
            attachmentStorage: stores.attachmentStorage
        })
        // The canvas by its path: the queue lists no canvas (issue 164).
        const planned = await plan(device, { include: [...NOTES, FOLDER_NOTE_CANVASES.inFolder] })
        await publish(device, planned.id, {
            time: '2031-04-01T08:00:00Z',
            device: 'garden-shed',
            face: 'plugin'
        })
        const cache = join(SITE, '.cache')
        await mkdir(cache, { recursive: true })
        outDir = await mkdtemp(join(cache, 'browser-page-spec-'))
        const dist = join(outDir, 'dist')
        const child = startSiteBuild(dist, {
            env: {
                CONTENT_STORE: contentStore,
                STORE_CATALOG: FIXTURE_STORE_CATALOG,
                STORE_CATALOG_COPY: join(outDir, 'store-catalog.json'),
                SITE_ANALYTICS: JSON.stringify(TEST_ANALYTICS)
            },
            stdout: 'ignore',
            stderr: 'inherit'
        })
        exitCode = await child.exited
        if (exitCode !== 0) return
        for (const file of await readdir(join(dist, '-', 'note'))) {
            const html = await Bun.file(join(dist, '-', 'note', file)).text()
            const canonical = /<link rel="canonical" href="https:\/\/[^/]+([^"]+)"/u.exec(html)?.[1]
            const vaultPath = /data-cta-page="([^"]+)"/u.exec(html)?.[1]
            if (canonical === undefined) continue
            // A page with no ad names no vault path: the canonical path of a note of the list tells.
            paths.set(
                vaultPath ??
                    NOTES.find((note) => canonicalPath(note) === canonical) ??
                    BUDGET_SAMPLE.long,
                canonical
            )
        }
        gonePage = await Bun.file(join(dist, '410.html')).text()
        server = await startServer({ dist, port: 0 })
        browser = await launchChrome()
    }, 300_000)

    // Chrome closes, the server stops and the folders go. The ends of the
    // browser files of the site took 0.6 to 15 s next to busy workers on
    // Windows (Chrome alone up to 14 s to close): the default 5 s of a hook
    // stopped them in a whole run.
    afterAll(async () => {
        await browser?.close()
        await server?.stop()
        if (outDir !== undefined) {
            await rm(outDir, { recursive: true, force: true })
        }
        await stores?.remove()
    }, HOOK_END_LIMIT_MS)
    return {
        get exitCode() {
            return exitCode
        },
        paths,
        get gonePage() {
            return gonePage
        },
        get outDir() {
            return outDir
        },
        get server() {
            return server
        },
        get browser() {
            return browser
        }
    }
}

/** What a page sent while a test ran. */
export interface Traffic {
    /** The bodies of the events sent to the proxy. */
    events: Record<string, unknown>[]
    /** The calls of the signup service, with their bodies. */
    members: { url: string; method: string; body: unknown }[]
    /** Every request to another host, refused. */
    refused: string[]
    /** What the Content Security Policy of a page blocked (SEC-01). */
    violations: string[]
    /** Called after each event that reaches the proxy. */
    arrived: Set<() => void>
}

/** The answer of the stub of the signup service. */
export type MembersStub = (
    url: string
) => { status: number; body: string } | Promise<{ status: number; body: string }>

export const SIGNUP_SENT: MembersStub = (url) =>
    url.endsWith('/integrity-token/')
        ? { status: 200, body: 'a-test-token' }
        : { status: 201, body: '{}' }

/** A browser context whose every request is intercepted. */
export async function contextOf(
    traffic: Traffic,
    options: { mobile?: boolean; members?: MembersStub; scripts?: boolean } = {}
): Promise<BrowserContext> {
    if (browser === undefined) throw new Error('no browser')
    // No service worker (issue 109): its requests would pass the routes of
    // the test. The worker has its own test below, with no route.
    const context = await browser.newContext({
        serviceWorkers: 'block',
        javaScriptEnabled: options.scripts ?? true,
        ...(options.mobile === true
            ? { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true }
            : { viewport: { width: 1280, height: 800 } })
    })
    // The script of the analytics ignores a browser that a program drives,
    // unless the page says that it is a test of its own.
    await context.addInitScript('window.__plausible = true')
    // Every block of the Content Security Policy of a page (SEC-01, issue 79).
    await context.exposeFunction('__blocked', (violation: string) => {
        traffic.violations.push(violation)
    })
    await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
            const report = (window as unknown as { __blocked: (text: string) => void }).__blocked
            report(
                `${location.pathname}: ${event.effectiveDirective} ${event.blockedURI} ${event.sample}`
            )
        })
    })
    await context.route('**/*', async (route: Route) => {
        const request = route.request()
        const url = request.url()
        if (url.startsWith(`${ORIGIN}/`)) {
            const local = new URL(url)
            const answer = await fetch(`${server?.url ?? ''}${local.pathname}${local.search}`, {
                method: request.method(),
                redirect: 'manual'
            })
            const headers = Object.fromEntries(answer.headers.entries())
            const location = headers['location']
            if (location !== undefined && server !== undefined) {
                headers['location'] = location.replace(server.url, ORIGIN)
            }
            await route.fulfill({
                status: answer.status,
                headers,
                body: Buffer.from(await answer.arrayBuffer())
            })
        } else if (url === TEST_ANALYTICS.script) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: await Bun.file(PINNED_ANALYTICS_SCRIPT).text()
            })
        } else if (url === TEST_ANALYTICS.event) {
            traffic.events.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>)
            for (const arrived of traffic.arrived) arrived()
            await route.fulfill({ status: 202, body: 'ok' })
        } else if (url.startsWith(MEMBERS) && options.members !== undefined) {
            const body = request.postData()
            traffic.members.push({
                url,
                method: request.method(),
                body: body === null ? undefined : (JSON.parse(body) as unknown)
            })
            await route.fulfill({
                ...(await options.members(url)),
                headers: { 'access-control-allow-origin': '*' }
            })
        } else {
            traffic.refused.push(url)
            await route.abort()
        }
    })
    return context
}

export function noTraffic(): Traffic {
    return { events: [], members: [], refused: [], violations: [], arrived: new Set() }
}

export function pathOf(note: string): string {
    const path = paths.get(note)
    if (path === undefined) throw new Error(`no page for ${note}`)
    return path
}

/** Waits until a page sent an event that the check accepts: at most EVENT_LIMIT_MS. */
export async function eventWhere(
    traffic: Traffic,
    check: (event: Record<string, unknown>) => boolean
): Promise<Record<string, unknown>> {
    const found = traffic.events.find(check)
    if (found !== undefined) return found
    return await new Promise((resolve, reject) => {
        const arrived = (): void => {
            const event = traffic.events.find(check)
            if (event === undefined) return
            clearTimeout(timer)
            traffic.arrived.delete(arrived)
            resolve(event)
        }
        const timer = setTimeout(() => {
            traffic.arrived.delete(arrived)
            reject(new Error(`no such event, the page sent ${JSON.stringify(traffic.events)}`))
        }, EVENT_LIMIT_MS)
        traffic.arrived.add(arrived)
    })
}

/** Waits for the page view of a page load, then checks that no second one follows. */
export async function onePageView(traffic: Traffic): Promise<Record<string, unknown>> {
    const view = await eventWhere(traffic, (event) => event['n'] === 'pageview')
    await Bun.sleep(500)
    expect(traffic.events.filter((event) => event['n'] === 'pageview')).toHaveLength(1)
    return view
}

/** Puts the bottom of the screen at a share of the text of the note. */
export async function scrollToShare(page: Page, share: number): Promise<void> {
    await page.evaluate((part) => {
        const note = document.querySelector('[data-note-body]')
        if (note === null) throw new Error('no note body')
        const box = note.getBoundingClientRect()
        const top = box.top + window.scrollY + box.height * part - window.innerHeight
        window.scrollTo({ top, behavior: 'instant' })
    }, share)
}

export async function scrollToEnd(page: Page): Promise<void> {
    await page.evaluate(() => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
    })
}

/** True when the bar shows. */
export async function barShows(page: Page): Promise<boolean> {
    return await page.locator('[data-newsletter]').isVisible()
}

/** Waits for the bar to show or to hide; a few frames of the page. */
export async function barBecomes(page: Page, shown: boolean): Promise<void> {
    await page
        .locator('[data-newsletter]')
        .waitFor({ state: shown ? 'visible' : 'hidden', timeout: 5_000 })
}

/** The source of the hash of an inline text in a policy, computed here. */
export function hashOf(text: string): string {
    return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`
}
