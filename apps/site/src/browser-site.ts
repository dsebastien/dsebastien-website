import { afterAll, beforeAll, expect } from 'bun:test'
import { readdir, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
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
    writeBudgetSample
} from '@dsebastien-website/testing'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { edit, plan, publish } from '../../plugin/src/publishing/tool.ts'
import { canonicalPath } from '@dsebastien-website/resolver'
import { startServer, type Server } from '../server/serve.ts'
import { useSharedSite, type SampleSite } from './sample-site.ts'
import { startSiteBuild } from './test-build.ts'

// The browser seam of the tests (issue 57): the built fixture site in the
// installed Chrome (`launchChrome()` of `packages/testing`). The site answers
// at an invented host through the plain local server: the analytics script
// ignores a local host. Every request is intercepted: the page views and the
// events never reach the network, the signup service is a stub, and any other
// host is refused and recorded. The script of the analytics is the pinned copy
// of `packages/testing` (`bun run analytics:script` compares it with the live
// one): no test reaches the proxy. Two spec files read one build of the site
// per run: `browser-page.spec.ts` (the analytics, the policy, the lists, the
// breadcrumb, the PWA and the search form) and `browser-note-page.spec.ts`
// (the newsletter bar, the section links and the note header of a note page).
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
/**
 * The longest end of a spec file that drives Chrome: Chrome closes, the
 * server stops and the built site goes. The ends of the browser files of the
 * site took 0.6 to 15 s next to busy workers on Windows (Chrome alone up to
 * 14 s to close): the default 5 s of a hook stopped them in whole runs.
 */
export const HOOK_END_LIMIT_MS = 60_000

/** A folder note, with a canvas of its folder that its page lists (issue 241). */
export const FOLDER_NOTE = FOLDER_NOTE_CANVASES.folderNote
export const NOTES = ['10 Garden/Drip irrigation.md', BUDGET_SAMPLE.long, FOLDER_NOTE]
/**
 * Notes of four more families of note types, for the section of the note
 * types of the home page (issue 199): my own work, reading, screen and games,
 * music. No person: the family "People" has no type hub.
 */
export const HOME_FAMILY_NOTES = [
    '40 Writing/Letters/Garden letter 1 (Newsletter).md',
    '20 Library/20.04 Books/The Patient Gardener (Book).md',
    '20 Library/20.01 Films/The Lantern Keeper (2019).md',
    '20 Library/20.03 Music/Campfire song.md'
]

/**
 * The topics of the home page that the author chose in the settings of the
 * publication center (R153), in their order: a tag with its nested tags, a
 * tag written in another letter case than its notes, a tag with no
 * published note, which the home page leaves out, a tag whose words are the
 * name of a map of content (`TOPIC_MAP`), and a tag whose words are the name
 * of a note that is no map (the first of `NOTES`).
 */
export const HOME_TOPICS = [
    'type/book',
    'Topic/Water',
    'garden/nowhere',
    'topic',
    'reading_list',
    'drip_irrigation'
]

/**
 * A map of content with the name of a topic (R219): the copy of the vault
 * gives it the tag, and the suffix that the maps have in this site, so its
 * tile says "Reading list".
 */
const READING_LIST = '40 Writing/Reading list.md'
const MAP_SUFFIX = ' (Map)'
export const TOPIC_MAP = `40 Writing/Reading list${MAP_SUFFIX}.md`

/** Gives two notes of the vault the tags of `HOME_TOPICS`, and its maps the suffix. Returns the file of the note types. */
async function prepareTopics(vault: string, folder: string): Promise<string> {
    const tagged = async (from: string, to: string, tag: string): Promise<void> => {
        const text = await Bun.file(join(vault, from)).text()
        await rm(join(vault, from))
        await Bun.write(join(vault, to), text.replace('tags:\n', `tags:\n  - ${tag}\n`))
    }
    await tagged(READING_LIST, TOPIC_MAP, 'reading_list')
    await tagged(NOTES[0] ?? '', NOTES[0] ?? '', 'drip_irrigation')
    const types = (await Bun.file(FIXTURE_NOTE_TYPES).json()) as {
        noteTypes: { name: string }[]
        notes: Record<string, string>
    }
    const file = join(folder, 'note-types.json')
    await Bun.write(
        file,
        JSON.stringify({
            noteTypes: types.noteTypes.map((type) =>
                type.name === 'maps-of-content' ? { ...type, suffix: MAP_SUFFIX } : type
            ),
            notes: { ...types.notes, [TOPIC_MAP]: 'maps-of-content' }
        })
    )
    return file
}

/** The built site in Chrome, for the tests of one spec file. */
export interface BrowserSite {
    /** The exit code of the build of the site: -1 before it ends. */
    readonly exitCode: number
    /** The path of the page of each note, by its vault path. */
    readonly paths: ReadonlyMap<string, string>
    /** The gone page of the build. */
    readonly gonePage: string
    /** The built site, once it is there. */
    readonly dist: string | undefined
    readonly server: Server | undefined
    readonly browser: Browser | undefined
}

/** The state of this spec file: set by the hooks of `useBrowserSite()`, read by the tests and the helpers below. */
const site: {
    exitCode: number
    paths: Map<string, string>
    gonePage: string
    dist: string | undefined
    server: Server | undefined
    browser: Browser | undefined
} = {
    exitCode: -1,
    paths: new Map(),
    gonePage: '',
    dist: undefined,
    server: undefined,
    browser: undefined
}

/** Publishes the notes of the browser tests from a copy of the fixture vault, and builds their site into `folder`. */
async function buildBrowserSite(folder: string): Promise<number> {
    const stores = await makeTestStores()
    try {
        const vault = await copyFixtureVault(stores)
        await writeBudgetSample(vault)
        const noteTypes = await prepareTopics(vault, stores.root)
        const contentStore = await makeContentStoreCopy(stores)
        const device = nodeDevice({
            noteTypes: fileNoteTypes(noteTypes),
            vault,
            contentStore,
            attachmentStorage: stores.attachmentStorage
        })
        // The canvas by its path: the queue lists no canvas (issue 164).
        const planned = await plan(device, {
            include: [...NOTES, ...HOME_FAMILY_NOTES, TOPIC_MAP, FOLDER_NOTE_CANVASES.inFolder]
        })
        await publish(device, planned.id, {
            time: '2031-04-01T08:00:00Z',
            device: 'garden-shed',
            face: 'plugin'
        })
        // The topics of the home page, as the settings of the center save them (R153).
        for (const [at, tag] of HOME_TOPICS.entries()) {
            await edit(
                device,
                { action: 'topic', path: tag },
                { time: `2031-04-01T09:0${String(at)}:00Z`, device: 'garden-shed', face: 'plugin' }
            )
        }
        const child = startSiteBuild(join(folder, 'dist'), {
            env: {
                CONTENT_STORE: contentStore,
                STORE_CATALOG: FIXTURE_STORE_CATALOG,
                STORE_CATALOG_COPY: join(folder, 'store-catalog.json'),
                SITE_ANALYTICS: JSON.stringify(TEST_ANALYTICS)
            },
            stdout: 'ignore',
            stderr: 'inherit'
        })
        return await child.exited
    } finally {
        await stores.remove()
    }
}

/**
 * The hooks of a spec file that reads the site in Chrome: before its tests,
 * the site (built by the first file of the run that needs it, `useSharedSite()`
 * of `sample-site.ts`), a server of it and Chrome, which starts meanwhile;
 * after them, Chrome and the server stop and the file ends its use of the
 * site. Call it at the top of the file.
 */
export function useBrowserSite(): BrowserSite {
    let shared: SampleSite | undefined
    beforeAll(async () => {
        const [built, chrome] = await Promise.allSettled([
            useSharedSite('browser-site', buildBrowserSite),
            launchChrome()
        ])
        if (built.status === 'fulfilled') shared = built.value
        if (chrome.status === 'fulfilled') site.browser = chrome.value
        if (built.status === 'rejected') throw built.reason
        if (chrome.status === 'rejected') throw chrome.reason
        site.exitCode = shared?.exitCode ?? -1
        if (shared?.exitCode !== 0) return
        const dist = shared.dist
        for (const file of await readdir(join(dist, '-', 'note'))) {
            const html = await Bun.file(join(dist, '-', 'note', file)).text()
            const canonical = /<link rel="canonical" href="https:\/\/[^/]+([^"]+)"/u.exec(html)?.[1]
            const vaultPath = /data-cta-page="([^"]+)"/u.exec(html)?.[1]
            if (canonical === undefined) continue
            // A page with no ad names no vault path: the canonical path of a note of the list tells.
            site.paths.set(
                vaultPath ??
                    [...NOTES, ...HOME_FAMILY_NOTES, TOPIC_MAP].find(
                        (note) => canonicalPath(note) === canonical
                    ) ??
                    BUDGET_SAMPLE.long,
                canonical
            )
        }
        site.gonePage = await Bun.file(join(dist, '410.html')).text()
        site.dist = dist
        site.server = await startServer({ dist, port: 0 })
    }, 300_000)
    afterAll(async () => {
        await site.browser?.close()
        await site.server?.stop()
        await shared?.release()
    }, HOOK_END_LIMIT_MS)
    return site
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
}

/** What waits for the next event of each record of the traffic (`eventWhere()`). */
const listeners = new WeakMap<Traffic, Set<() => void>>()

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
    const browser = site.browser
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
            const answer = await fetch(
                `${site.server?.url ?? ''}${local.pathname}${local.search}`,
                {
                    method: request.method(),
                    redirect: 'manual'
                }
            )
            const headers = Object.fromEntries(answer.headers.entries())
            const location = headers['location']
            if (location !== undefined && site.server !== undefined) {
                headers['location'] = location.replace(site.server.url, ORIGIN)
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
            for (const arrived of listeners.get(traffic) ?? []) arrived()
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
    return { events: [], members: [], refused: [], violations: [] }
}

export function pathOf(note: string): string {
    const path = site.paths.get(note)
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
    let waiting = listeners.get(traffic)
    if (waiting === undefined) {
        waiting = new Set()
        listeners.set(traffic, waiting)
    }
    const set = waiting
    return await new Promise((resolve, reject) => {
        const arrived = (): void => {
            const event = traffic.events.find(check)
            if (event === undefined) return
            clearTimeout(timer)
            set.delete(arrived)
            resolve(event)
        }
        const timer = setTimeout(() => {
            set.delete(arrived)
            reject(new Error(`no such event, the page sent ${JSON.stringify(traffic.events)}`))
        }, EVENT_LIMIT_MS)
        set.add(arrived)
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
