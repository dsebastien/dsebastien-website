import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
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
import { canonicalPath, recentPath, TYPES_PATH } from '@dsebastien-website/resolver'
import { startServer, type Server } from '../server/serve.ts'
import { pageViewScript } from './analytics/analytics.ts'
import { LIST_VIEW_KEY } from './list-view.ts'
import { NEWSLETTER_KEY } from './newsletter/bar.ts'
import { MESSAGES } from './newsletter/newsletter-bar.ts'

// The browser seam of the tests (issue 57): the built fixture site in the
// installed Chrome (`launchChrome()` of `packages/testing`). The site answers
// at an invented host through the plain local server: the analytics script
// ignores a local host. Every request is intercepted: the page views and the
// events never reach the network, the signup service is a stub, and any other
// host is refused and recorded. The script of the analytics is the pinned copy
// of `packages/testing` (`bun run analytics:script` compares it with the live
// one): no test reaches the proxy. The search form of the home page opens the
// palette (R101), with the keyboard and with a tap on a phone.
const SITE = fileURLToPath(new URL('..', import.meta.url))
const ORIGIN = 'https://notes.example'
const MEMBERS = 'https://www.dsebastien.net/members/api/'

/** A folder note, with a canvas of its folder that its page lists (issue 241). */
const FOLDER_NOTE = FOLDER_NOTE_CANVASES.folderNote
const NOTES = ['10 Garden/Drip irrigation.md', BUDGET_SAMPLE.long, FOLDER_NOTE]

let stores: TestStores | undefined
let outDir: string | undefined
let server: Server | undefined
let browser: Browser | undefined
let exitCode = -1
/** The path of the page of each note, by its vault path. */
const paths = new Map<string, string>()
/** The gone page of the build. */
let gonePage = ''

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
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', dist], {
        cwd: SITE,
        env: {
            ...process.env,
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

afterAll(async () => {
    await browser?.close()
    await server?.stop()
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    await stores?.remove()
})

/** What a page sent while a test ran. */
interface Traffic {
    /** The bodies of the events sent to the proxy. */
    events: Record<string, unknown>[]
    /** The calls of the signup service, with their bodies. */
    members: { url: string; method: string; body: unknown }[]
    /** Every request to another host, refused. */
    refused: string[]
    /** What the Content Security Policy of a page blocked (SEC-01). */
    violations: string[]
}

/** The answer of the stub of the signup service. */
type MembersStub = (
    url: string
) => { status: number; body: string } | Promise<{ status: number; body: string }>

const SIGNUP_SENT: MembersStub = (url) =>
    url.endsWith('/integrity-token/')
        ? { status: 200, body: 'a-test-token' }
        : { status: 201, body: '{}' }

/** A browser context whose every request is intercepted. */
async function contextOf(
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

function noTraffic(): Traffic {
    return { events: [], members: [], refused: [], violations: [] }
}

function pathOf(note: string): string {
    const path = paths.get(note)
    if (path === undefined) throw new Error(`no page for ${note}`)
    return path
}

/** Waits until a page sent an event that the check accepts. */
async function eventWhere(
    traffic: Traffic,
    check: (event: Record<string, unknown>) => boolean
): Promise<Record<string, unknown>> {
    for (let wait = 0; wait < 100; wait += 1) {
        const found = traffic.events.find(check)
        if (found !== undefined) return found
        await Bun.sleep(100)
    }
    throw new Error(`no such event, the page sent ${JSON.stringify(traffic.events)}`)
}

/** Waits for the page view of a page load, then checks that no second one follows. */
async function onePageView(traffic: Traffic): Promise<Record<string, unknown>> {
    const view = await eventWhere(traffic, (event) => event['n'] === 'pageview')
    await Bun.sleep(500)
    expect(traffic.events.filter((event) => event['n'] === 'pageview')).toHaveLength(1)
    return view
}

/** Puts the bottom of the screen at a share of the text of the note. */
async function scrollToShare(page: Page, share: number): Promise<void> {
    await page.evaluate((part) => {
        const note = document.querySelector('[data-note-body]')
        if (note === null) throw new Error('no note body')
        const box = note.getBoundingClientRect()
        const top = box.top + window.scrollY + box.height * part - window.innerHeight
        window.scrollTo({ top, behavior: 'instant' })
    }, share)
}

async function scrollToEnd(page: Page): Promise<void> {
    await page.evaluate(() => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
    })
}

/** True when the bar shows. */
async function barShows(page: Page): Promise<boolean> {
    return await page.locator('[data-newsletter]').isVisible()
}

/** Waits for the bar to show or to hide; a few frames of the page. */
async function barBecomes(page: Page, shown: boolean): Promise<void> {
    await page
        .locator('[data-newsletter]')
        .waitFor({ state: shown ? 'visible' : 'hidden', timeout: 5_000 })
}

/** The source of the hash of an inline text in a policy, computed here. */
function hashOf(text: string): string {
    return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`
}

describe('the built site in a browser', () => {
    test('builds', () => {
        expect(exitCode).toBe(0)
        expect(paths.size).toBe(NOTES.length)
    })

    test('a note page sends its page view to the proxy with the site id of the target, and nothing else', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        const path = pathOf(BUDGET_SAMPLE.long)
        await page.goto(`${ORIGIN}${path}`)

        const view = await onePageView(traffic)
        expect(view).toMatchObject({ d: TEST_ANALYTICS.siteId, u: `${ORIGIN}${path}` })
        // No cookie, nothing in the storage, no other host, no call of the signup service.
        expect(await context.cookies()).toEqual([])
        expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([])
        expect(traffic.refused).toEqual([])
        expect(traffic.members).toEqual([])
        expect(await page.content()).not.toContain('/members/api')
        await context.close()
    })

    // Issue 140, R112: under the pointer, the type badge of a note page takes
    // the darker fill of its family and the edge of the text color.
    test('the type badge takes the hover fill of its family under the pointer', async () => {
        const context = await contextOf(noTraffic())
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf('10 Garden/Drip irrigation.md')}`)
        const badge = page.locator('[data-type-badge] .badge')
        expect(await badge.getAttribute('data-type-family')).toBe('knowledge')
        const colors = (): Promise<{
            fill: string
            edge: string
            hover: string
            primary: string
        }> =>
            badge.evaluate((element) => {
                const probe = (variable: string): string => {
                    const span = document.createElement('span')
                    span.style.color = `var(${variable})`
                    document.body.append(span)
                    const color = getComputedStyle(span).color
                    span.remove()
                    return color
                }
                const style = getComputedStyle(element)
                return {
                    fill: style.backgroundColor,
                    edge: style.borderTopColor,
                    hover: probe('--color-badge-knowledge-hover'),
                    primary: probe('--color-primary')
                }
            })
        const before = await colors()
        expect(before.fill).not.toBe(before.hover)
        await page.locator('[data-type-badge]').hover()
        await page.waitForTimeout(400)
        const after = await colors()
        expect(after.fill).toBe(after.hover)
        expect(after.edge).toBe(after.primary)
        await context.close()
    })

    // SEC-01 (issue 79): the pages work under their Content Security Policy.
    test('no page needs a script, a style or a connection that its policy blocks', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { members: SIGNUP_SENT })
        const page = await context.newPage()
        const pages = [
            '/',
            ...NOTES.map(pathOf),
            recentPath('added', 1),
            '/No-such-note',
            '/-/search'
        ]
        for (const path of pages) {
            const answer = await page.goto(`${ORIGIN}${path}`)
            const policy = (await answer?.allHeaders())?.['content-security-policy'] ?? ''
            expect(policy).toContain("default-src 'self'")
            expect(policy).toContain("frame-ancestors 'none'")
            // Each inline script and style of the page has its hash in the policy.
            // A data block (`application/ld+json`) never runs: the policy has no
            // hash of it, and the browser reads it with no violation.
            const inline = await page.evaluate(() => [
                ...[
                    ...document.querySelectorAll(
                        'script:not([src]):not([type="application/ld+json"])'
                    )
                ].map((s) => s.textContent),
                ...[...document.querySelectorAll('style')].map((s) => s.textContent)
            ])
            expect(inline.length).toBeGreaterThan(0)
            for (const text of inline) {
                expect(policy).toContain(hashOf(text))
            }
        }
        // The scripts of the pages run: the bar, the palette and both searches.
        traffic.events.length = 0
        await page.goto(`${ORIGIN}${pathOf(BUDGET_SAMPLE.long)}`)
        await onePageView(traffic)
        await scrollToShare(page, 0.4)
        await barBecomes(page, true)
        await page.keyboard.press('Control+k')
        await page.locator('dialog[open] input').first().waitFor()
        await page.keyboard.type('drip')
        await Bun.sleep(1_000)
        await page.goto(`${ORIGIN}/-/search`)
        await page.locator('[data-search-input]').fill('drip')
        await page.locator('[data-search-titles]').waitFor({ state: 'visible' })
        // The full text comes from Pagefind, which runs WebAssembly in a worker.
        await page
            .locator('[data-search-status]')
            .filter({ hasText: 'with these words in the text' })
            .waitFor()
        expect(traffic.violations).toEqual([])
        expect(traffic.refused).toEqual([])
        await context.close()
    }, 60_000)

    test('the "not found" page sends its view as /404, with the missing path', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        const answer = await page.goto(`${ORIGIN}/No-such-note`)
        expect(answer?.status()).toBe(404)

        const view = await onePageView(traffic)
        expect(view).toMatchObject({
            d: TEST_ANALYTICS.siteId,
            u: `${ORIGIN}/404`,
            p: { path: '/No-such-note' }
        })
        expect(traffic.refused).toEqual([])
        await context.close()
    })

    // The gone page sends /410 with the path, like the "not found" page: the
    // part of the shared script (issue 232) that the page names.
    test('the gone page sends its view as /410', async () => {
        const shared = /<script defer src="([^"]+)" data-parts="([^"]*)">/u.exec(gonePage)
        expect(shared?.[2]).toBe('gone-view mode-switch')
        const file = join(outDir ?? '', 'dist', ...(shared?.[1] ?? '-').split('/'))
        expect(await Bun.file(file).text()).toContain(pageViewScript('gone'))
    })

    test('a click on an ad sends cta_clicked with its five properties', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf('10 Garden/Drip irrigation.md')}`)
        const link = page.locator('a[data-cta-position]').first()
        const href = await link.getAttribute('href')
        const product = await link.getAttribute('data-cta-product')
        expect(product).not.toBeNull()
        await link.click()

        const click = await eventWhere(traffic, (event) => event['n'] === 'cta_clicked')
        expect(click).toMatchObject({
            d: TEST_ANALYTICS.siteId,
            p: {
                product,
                position: 'end',
                slot: '0',
                page: '10 Garden/Drip irrigation.md',
                href
            }
        })
        // The store opens in a new tab, which the test refuses.
        expect(traffic.refused.every((url) => url.startsWith('https://store.example/'))).toBe(true)
        await context.close()
    })
})

// Issue 227: the view of a list page, Cards or List. The head shows the
// stored view before the first paint, so nothing moves at the load; the
// choice holds on every list page, on the type index (issue 236) and on the
// canvases of a folder note (issue 241); a page with no script shows the
// cards and no switch.
describe('the view of a list page in a browser (issue 227)', () => {
    const RECENT = recentPath('added', 1)
    /** The pages with the switch: a list page, and the type index (issue 236). */
    const PAGES = [RECENT, TYPES_PATH]
    /**
     * The pages with the switch and the view of a list, and the page of a
     * folder note, whose canvases have them too (issue 241): their rows have
     * no meta line.
     */
    const VIEWS = [...PAGES, canonicalPath(FOLDER_NOTE)]

    /** The path of the type hub of a note: another list page. */
    async function hubOf(page: Page): Promise<string> {
        await page.goto(`${ORIGIN}${pathOf('10 Garden/Drip irrigation.md')}`)
        const href = await page.locator('[data-type-badge]').getAttribute('href')
        if (href === null) throw new Error('no type badge')
        return href
    }

    /** What a list page shows: the view of its root, the pressed button, and the layout of its list. */
    async function shown(page: Page): Promise<{
        view: string | undefined
        pressed: (string | null)[]
        display: string
        switchShows: boolean
    }> {
        return await page.evaluate(() => {
            const list = document.querySelector('[data-list]')
            const switcher = document.querySelector('[data-list-view-switch]')
            if (list === null || switcher === null) throw new Error('no list or no switch')
            return {
                view: document.documentElement.dataset['listView'],
                pressed: [...switcher.querySelectorAll('button')].map((button) =>
                    button.getAttribute('aria-pressed')
                ),
                display: getComputedStyle(list).display,
                switchShows: getComputedStyle(switcher).display !== 'none'
            }
        })
    }

    test('the switch shows the list, and the choice holds on another list page', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        const hub = await hubOf(page)
        await page.goto(`${ORIGIN}${RECENT}`)
        expect(await shown(page)).toEqual({
            view: 'cards',
            pressed: ['true', 'false'],
            display: 'grid',
            switchShows: true
        })
        const list = page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'List' })
        await list.click()
        expect(await shown(page)).toEqual({
            view: 'list',
            pressed: ['false', 'true'],
            display: 'block',
            switchShows: true
        })
        expect(await page.evaluate((key) => localStorage.getItem(key), LIST_VIEW_KEY)).toBe('list')
        // Another list page shows the list from its first paint, and so does the
        // page of the back button.
        await page.goto(`${ORIGIN}${hub}`)
        expect(await shown(page)).toEqual({
            view: 'list',
            pressed: ['false', 'true'],
            display: 'block',
            switchShows: true
        })
        // The type index too (issue 236).
        await page.goto(`${ORIGIN}${TYPES_PATH}`)
        expect(await shown(page)).toEqual({
            view: 'list',
            pressed: ['false', 'true'],
            display: 'block',
            switchShows: true
        })
        // The canvases of a folder note (issue 241).
        await page.goto(`${ORIGIN}${canonicalPath(FOLDER_NOTE)}`)
        expect(await shown(page)).toEqual({
            view: 'list',
            pressed: ['false', 'true'],
            display: 'block',
            switchShows: true
        })
        await page.goBack()
        await page.getByRole('button', { name: 'Cards' }).click()
        await page.goBack()
        expect(await shown(page)).toMatchObject({ view: 'cards', display: 'grid' })
        expect(traffic.violations).toEqual([])
        expect(traffic.refused).toEqual([])
        await context.close()
    })

    // On the type index (issue 236), the count of a type is the meta line of its row.
    for (const path of PAGES) {
        test(`the meta line of each row of the list sits in the same place, whatever the length of the title, on ${path}`, async () => {
            const context = await contextOf(noTraffic())
            await context.addInitScript((key) => {
                localStorage.setItem(key, 'list')
            }, LIST_VIEW_KEY)
            const page = await context.newPage()
            await page.goto(`${ORIGIN}${path}`)
            // The first title takes several lines, as a long real title does. The
            // type index of this site has one type: its row is copied once, so
            // that a short row is next to the long one.
            const rows = await page.evaluate(() => {
                const list = document.querySelector('[data-list]')
                const first = list?.firstElementChild
                if (list?.children.length === 1 && first) list.append(first.cloneNode(true))
                const title = document.querySelector('[data-listed-note] > :first-child')
                if (title !== null) title.textContent = `${title.textContent} `.repeat(30).trim()
                return [...document.querySelectorAll('[data-listed-note]')].map((row) => {
                    const box = row.getBoundingClientRect()
                    const first = row.firstElementChild?.getBoundingClientRect()
                    const meta = row.lastElementChild?.getBoundingClientRect()
                    return {
                        titleHeight: first?.height ?? 0,
                        metaTop: (meta?.top ?? 0) - box.top,
                        metaRight: box.right - (meta?.right ?? 0),
                        width: box.width
                    }
                })
            })
            expect(rows.length).toBeGreaterThan(1)
            const heights = rows.map((row) => row.titleHeight)
            expect(Math.max(...heights)).toBeGreaterThan(2 * Math.min(...heights))
            for (const row of rows) {
                expect(Math.abs(row.metaTop - (rows[0]?.metaTop ?? -1))).toBeLessThanOrEqual(1)
                expect(Math.abs(row.metaRight - (rows[0]?.metaRight ?? -1))).toBeLessThanOrEqual(1)
                // One note per line: each row is the full width of the list.
                expect(row.width).toBe(rows[0]?.width ?? 0)
            }
            await context.close()
        })
    }

    // CLS (R57): with either stored view, on a desktop and on a phone, the
    // load moves nothing.
    for (const path of VIEWS) {
        for (const view of ['cards', 'list'] as const) {
            for (const mobile of [false, true]) {
                test(`the load of ${path} with the stored ${view} moves nothing${mobile ? ' on a phone' : ''}`, async () => {
                    const context = await contextOf(noTraffic(), { mobile })
                    await context.addInitScript(
                        ([key, value]) => {
                            localStorage.setItem(key, value)
                            const page = window as unknown as { shifts: string[] }
                            page.shifts = []
                            // Each shift with what moved, from where to where.
                            new PerformanceObserver((entries) => {
                                for (const entry of entries.getEntries()) {
                                    const shift = entry as unknown as {
                                        value: number
                                        sources: {
                                            node: Element | null
                                            previousRect: DOMRectReadOnly
                                            currentRect: DOMRectReadOnly
                                        }[]
                                    }
                                    const moved = shift.sources.map(
                                        (source) =>
                                            `${source.node?.outerHTML.slice(0, 80) ?? '?'} ${JSON.stringify(source.previousRect)} -> ${JSON.stringify(source.currentRect)}`
                                    )
                                    page.shifts.push(`${String(shift.value)}: ${moved.join(', ')}`)
                                }
                            }).observe({ type: 'layout-shift', buffered: true })
                        },
                        [LIST_VIEW_KEY, view] as const
                    )
                    const page = await context.newPage()
                    await page.goto(`${ORIGIN}${path}`, { waitUntil: 'load' })
                    await Bun.sleep(1_000)
                    expect(await shown(page)).toMatchObject({
                        view,
                        display: view === 'list' ? 'block' : 'grid',
                        switchShows: true
                    })
                    expect(
                        await page.evaluate(
                            () => (window as unknown as { shifts: string[] }).shifts
                        )
                    ).toEqual([])
                    await context.close()
                })
            }
        }
    }

    for (const path of VIEWS) {
        test(`a page with no script shows the cards and no switch: ${path}`, async () => {
            const context = await contextOf(noTraffic(), { scripts: false })
            const page = await context.newPage()
            await page.goto(`${ORIGIN}${path}`)
            expect(await shown(page)).toEqual({
                view: undefined,
                pressed: ['true', 'false'],
                display: 'grid',
                switchShows: false
            })
            expect(await page.locator('[data-listed-note]').count()).toBeGreaterThan(0)
            // The switches of the header take no place with no script (NAV-20): with one, they
            // keep it from the first paint, invisible until it runs, so nothing moves (R57).
            for (const control of ['[data-design-switch]', '[data-mode-switch]']) {
                expect(await page.locator(control).boundingBox(), control).toBeNull()
            }
            await context.close()
        })
    }
})

// Issue 236: the "/" of the breadcrumb sits at the same distance after every
// crumb, a short one ("Home") as a long one, and each link stays a target of
// 44 px wide, and 44 px high on a touch screen (R95): a tap 21 px from the
// middle of its text, on each side, lands on it.
describe('the breadcrumb in a browser (issue 236)', () => {
    for (const mobile of [false, true]) {
        test(`the "/" sits at the same distance after a short and a long crumb, each a target of 44 px${mobile ? ' on a phone' : ''}`, async () => {
            const context = await contextOf(noTraffic(), { mobile })
            const page = await context.newPage()
            await page.goto(`${ORIGIN}${pathOf('10 Garden/Drip irrigation.md')}`)
            const crumbs = await page.evaluate((tall) => {
                const boxOf = (node: Node): DOMRect => {
                    const range = document.createRange()
                    range.selectNodeContents(node)
                    return range.getBoundingClientRect()
                }
                const items = document.querySelectorAll(
                    'nav[aria-label="Breadcrumb"] li:not([aria-current])'
                )
                return [...items].map((item) => {
                    const link = item.querySelector('a')
                    const slash = item.querySelector('[aria-hidden="true"]')
                    if (link === null || slash === null) throw new Error('no link or no "/"')
                    const text = boxOf(link)
                    const x = text.left + text.width / 2
                    const y = text.top + text.height / 2
                    const taps = [
                        [-21, 0],
                        [21, 0],
                        ...(tall
                            ? [
                                  [0, -21],
                                  [0, 21]
                              ]
                            : [])
                    ]
                    return {
                        name: link.textContent.trim(),
                        width: text.width,
                        gap: boxOf(slash).left - text.right,
                        taps: taps.map(
                            ([dx = 0, dy = 0]) =>
                                document.elementFromPoint(x + dx, y + dy)?.closest('a') === link
                        )
                    }
                })
            }, mobile)
            // A crumb narrower than 44 px and one wider: the case to check.
            const widths = crumbs.map((crumb) => crumb.width)
            expect(Math.min(...widths)).toBeLessThan(44)
            expect(Math.max(...widths)).toBeGreaterThan(44)
            for (const crumb of crumbs) {
                expect(
                    Math.abs(crumb.gap - (crumbs[0]?.gap ?? -1)),
                    crumb.name
                ).toBeLessThanOrEqual(0.5)
                expect(crumb.taps.every(Boolean), crumb.name).toBe(true)
            }
            await context.close()
        })
    }
})

// Issue 109 (R118): the service worker in the browser, on the plain local
// server (a local address is a secure context), with no route: the reader
// opens a note, then loses the network.
describe('the PWA in a browser', () => {
    test('without a network, a note that the reader opened opens, and another page is the offline page', async () => {
        if (browser === undefined || server === undefined) throw new Error('no browser')
        const context = await browser.newContext({ viewport: { width: 390, height: 800 } })
        try {
            const page = await context.newPage()
            const note = `${server.url}${pathOf(NOTES[0] ?? '')}`
            await page.goto(note)
            // The worker is registered after the page shows and a wait
            // (`REGISTER_DELAY`), then takes over.
            await page.evaluate(async () => {
                await navigator.serviceWorker.ready
                if (navigator.serviceWorker.controller === null) {
                    await new Promise((done) => {
                        navigator.serviceWorker.addEventListener('controllerchange', done, {
                            once: true
                        })
                    })
                }
            })
            // The visit through the worker keeps the page.
            await page.goto(note)
            await page.waitForFunction(async () => {
                const kept = await caches.open('notes-pages')
                return (await kept.keys()).length === 1
            })
            await context.setOffline(true)
            const again = await page.goto(note)
            expect(again?.status()).toBe(200)
            expect(await page.locator('[data-note-body]').count()).toBe(1)
            const other = await page.goto(`${server.url}${pathOf(BUDGET_SAMPLE.long)}`)
            expect(other?.status()).toBe(200)
            expect(await page.locator('h1').first().textContent()).toBe('You are offline')
            // The installed app starts at the home page, which is never kept:
            // the offline page leads to the kept note.
            await page.goto(`${server.url}/`)
            const kept = page.locator('[data-kept-list] a')
            expect(await kept.count()).toBe(1)
            await kept.click()
            await page.waitForURL(note)
            expect(await page.locator('[data-note-body]').count()).toBe(1)
            await page.goto(`${server.url}/-/offline`)
            // Its style sheet comes from the worker too.
            expect(
                await page.evaluate(() =>
                    [...document.styleSheets].some(
                        (sheet) =>
                            sheet.href?.includes('/_astro/') === true && sheet.cssRules.length > 0
                    )
                )
            ).toBe(true)
        } finally {
            await context.close()
        }
    }, 20_000)
})

describe('the search form of the home page in a browser (R101)', () => {
    /** The value of the field of the open palette, once it is open with the focus in it. */
    async function paletteField(page: Page): Promise<string> {
        const field = page.locator('dialog[open] input').first()
        await field.waitFor()
        await page.waitForFunction(() => document.activeElement?.closest('dialog[open]') != null)
        return field.inputValue()
    }

    test('with the keyboard, the keys typed in the field open the palette with them', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        await page.locator('#home-search').focus()
        await page.keyboard.type('drip')
        await page.waitForFunction(
            () => document.querySelector<HTMLInputElement>('dialog[open] input')?.value === 'drip'
        )
        expect(await paletteField(page)).toBe('drip')
        expect(await page.inputValue('#home-search')).toBe('')
        // Escape clears the query, then closes: the focus comes back to the field.
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        await page.locator('dialog[open]').waitFor({ state: 'detached' })
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('home-search')
        // Enter submits the form: the palette opens on the same page.
        await page.keyboard.press('Enter')
        expect(await paletteField(page)).toBe('')
        expect(new URL(page.url()).pathname).toBe('/')
        expect(traffic.violations).toEqual([])
        expect(traffic.refused).toEqual([])
        await context.close()
    }, 30_000)

    test('on a phone of 360 px, a tap into the field opens the palette, and so does the button', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        await page.locator('#home-search').tap()
        expect(await paletteField(page)).toBe('')
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
        await page.locator('[data-palette-close]').tap()
        await page.locator('dialog[open]').waitFor({ state: 'detached' })
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('home-search')
        await page.locator('main form[role="search"] button[type="submit"]').tap()
        expect(await paletteField(page)).toBe('')
        expect(new URL(page.url()).pathname).toBe('/')
        expect(traffic.refused).toEqual([])
        await context.close()
    }, 30_000)
})

describe('the newsletter bar in a browser', () => {
    test('shows after 30 percent of the note, leaves before the footer and stays closed after a dismissal', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        const address = `${ORIGIN}${pathOf(BUDGET_SAMPLE.long)}`
        await page.goto(address)

        expect(await barShows(page)).toBe(false)
        await scrollToShare(page, 0.2)
        await Bun.sleep(200)
        expect(await barShows(page)).toBe(false)
        await scrollToShare(page, 0.35)
        await barBecomes(page, true)

        // On a phone of 360 px, a small part of the screen and no side scroll.
        const box = await page.locator('[data-newsletter]').boundingBox()
        expect(box?.height ?? 640).toBeLessThanOrEqual(640 * 0.2)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
        // A focused element and the target of a link stay above the bar (WCAG 2.4.11).
        expect(
            await page.evaluate(
                () => getComputedStyle(document.documentElement).scrollPaddingBottom
            )
        ).toBe(`${String(box?.height ?? 0)}px`)

        await scrollToEnd(page)
        await barBecomes(page, false)
        await scrollToShare(page, 0.5)
        await barBecomes(page, true)

        await page.getByRole('button', { name: "Don't show this again" }).click()
        await barBecomes(page, false)
        // The focus goes back to the text of the note, and the padding leaves.
        expect(await page.evaluate(() => document.activeElement?.matches('[data-note-body]'))).toBe(
            true
        )
        expect(
            await page.evaluate(
                () => getComputedStyle(document.documentElement).scrollPaddingBottom
            )
        ).not.toBe(`${String(box?.height ?? 0)}px`)
        expect(await page.evaluate((key) => localStorage.getItem(key), NEWSLETTER_KEY)).toBe(
            'dismissed'
        )
        await page.reload()
        await scrollToShare(page, 0.5)
        await Bun.sleep(300)
        expect(await barShows(page)).toBe(false)
        expect(traffic.members).toEqual([])
        await context.close()
    })

    test('works with the keyboard, with a visible focus', async () => {
        const context = await contextOf(noTraffic())
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(BUDGET_SAMPLE.long)}`)
        await scrollToShare(page, 0.5)
        await barBecomes(page, true)

        await page.getByRole('textbox', { name: 'Your email address' }).focus()
        await page.keyboard.press('Tab')
        const submit = await page.evaluate(() => {
            const active = document.activeElement
            return {
                text: active?.textContent.trim(),
                visible: active?.matches(':focus-visible'),
                outline: active === null ? 'none' : getComputedStyle(active).outlineStyle
            }
        })
        expect(submit).toEqual({ text: 'Subscribe', visible: true, outline: 'solid' })
        await page.keyboard.press('Tab')
        expect(await page.evaluate(() => document.activeElement?.textContent.trim())).toBe(
            "Don't show this again"
        )
        await context.close()
    })

    test('signs up through the stub of the service, then stays closed', async () => {
        const traffic = noTraffic()
        // The service answers when the test lets it, so the bar is seen while the signup runs.
        let answer = (): void => undefined
        const answered = new Promise<void>((resolve) => {
            answer = resolve
        })
        const context = await contextOf(traffic, {
            members: async (url) => {
                if (!url.endsWith('/integrity-token/')) await answered
                return SIGNUP_SENT(url)
            }
        })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(BUDGET_SAMPLE.long)}`)
        await scrollToShare(page, 0.5)
        await barBecomes(page, true)

        await page.getByRole('textbox', { name: 'Your email address' }).fill('reader@example.com')
        await page.getByRole('button', { name: 'Subscribe' }).click()
        // While the signup runs, the bar stays, also at the footer.
        await scrollToEnd(page)
        await Bun.sleep(300)
        expect(await barShows(page)).toBe(true)
        answer()
        await page.getByRole('status').getByText(MESSAGES.sent).waitFor({ timeout: 5_000 })
        expect(await page.evaluate(() => document.activeElement?.matches('[data-note-body]'))).toBe(
            true
        )
        expect(traffic.members).toEqual([
            { url: `${MEMBERS}integrity-token/`, method: 'GET', body: undefined },
            {
                url: `${MEMBERS}send-magic-link`,
                method: 'POST',
                body: {
                    email: 'reader@example.com',
                    emailType: 'subscribe',
                    integrityToken: 'a-test-token'
                }
            }
        ])
        expect(await page.evaluate((key) => localStorage.getItem(key), NEWSLETTER_KEY)).toBe(
            'signed-up'
        )
        // The message stays a moment, then the bar closes.
        await page.locator('[data-newsletter]').waitFor({ state: 'hidden', timeout: 8_000 })

        await page.reload()
        await scrollToShare(page, 0.5)
        await Bun.sleep(300)
        expect(await barShows(page)).toBe(false)
        await context.close()
    }, 20_000)
})

// Issue 221: each heading of a note ends with a plain link to its section; a
// click also copies the address of the section, with no query, and says so.
describe('the section links of a note page in a browser', () => {
    test('a click goes to the section and copies its address with no query', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN })
        const page = await context.newPage()
        const path = pathOf(BUDGET_SAMPLE.long)
        await page.goto(`${ORIGIN}${path}?from=a-list`)
        const heading = page.locator('[data-note-body] > h2[id]').nth(2)
        const id = await heading.getAttribute('id')
        const link = heading.locator('a.section-link')
        expect(await link.getAttribute('href')).toBe(`#${encodeURIComponent(id ?? '')}`)
        // An icon, with no line or fill of a link of the text.
        expect(
            await link.evaluate((element) => {
                const style = getComputedStyle(element)
                return [style.backgroundImage, style.textDecorationLine]
            })
        ).toEqual(['none', 'none'])
        // With a mouse, the icon shows under the pointer only.
        expect(await link.evaluate((element) => getComputedStyle(element).opacity)).toBe('0')
        await heading.hover()
        expect(await link.evaluate((element) => getComputedStyle(element).opacity)).toBe('1')
        await link.click()
        await page.locator('[data-copied]').getByText('Link copied').waitFor({ timeout: 5_000 })
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
            `${ORIGIN}${path}#${id ?? ''}`
        )
        expect(new URL(page.url()).hash).toBe(`#${id ?? ''}`)
        // The heading comes under the header (a smooth scroll for a reader who accepts motion).
        await page.waitForFunction(
            (target) => {
                const top = document.getElementById(target)?.getBoundingClientRect().top ?? -1
                return top >= 0 && top < 200
            },
            id ?? '',
            { timeout: 5_000 }
        )
        // The line empties after two seconds.
        await page.waitForFunction(
            () => document.querySelector('[data-copied]')?.textContent === '',
            undefined,
            { timeout: 5_000 }
        )
        expect(traffic.violations).toEqual([])
        expect(traffic.refused).toEqual([])
        await context.close()
    }, 30_000)

    test('with no script, on a phone, each heading of the note has its link, which leads to it', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true, scripts: false })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(BUDGET_SAMPLE.long)}`)
        const headings = await page.evaluate(() =>
            [
                ...document.querySelectorAll('[data-note-body] > :is(h1, h2, h3, h4, h5, h6)[id]')
            ].map((heading) => {
                const link = heading.querySelector('a.section-link')
                const box = link?.getBoundingClientRect()
                return {
                    id: heading.id,
                    href: link?.getAttribute('href'),
                    last: [
                        heading.lastElementChild,
                        heading.lastElementChild?.lastElementChild
                    ].includes(link),
                    opacity: link === null ? '' : getComputedStyle(link).opacity,
                    size: box === undefined ? 0 : Math.min(box.width, box.height)
                }
            })
        )

        expect(headings.length).toBeGreaterThan(20)
        for (const heading of headings) {
            expect(heading.href).toBe(`#${encodeURIComponent(heading.id)}`)
            expect(heading.last).toBe(true)
            expect(heading.opacity).toBe('1')
            expect(heading.size).toBeGreaterThanOrEqual(44)
        }
        const last = headings.at(-1)
        await page.locator(`[id="${last?.id ?? ''}"] a.section-link`).tap()
        expect(new URL(page.url()).hash).toBe(`#${last?.id ?? ''}`)
        await context.close()
    }, 30_000)
})

// Issue 187: the note header. A phone shows only Share and More on the line of
// the breadcrumb, and More opens a sheet with every action; a desktop shows
// the dates after the breadcrumb and the actions at the right of the title.
// Share is one button with a menu, or the share sheet of the system.
describe('the note header of a note page in a browser', () => {
    /** The short note of the build, with no outline. */
    const SHORT = NOTES[0] ?? ''
    /** The long note of the build: an outline and a properties panel. */
    const LONG = BUDGET_SAMPLE.long

    /** A script that gives the page a share sheet that records what it gets, or takes it away. */
    const sheet = (present: boolean): string =>
        present
            ? 'Navigator.prototype.share = function (data) { window.__shared = data; return Promise.resolve() }'
            : 'delete Navigator.prototype.share'

    /** The name of each control of the row of the actions that shows. */
    async function shown(page: Page): Promise<string[]> {
        return await page.evaluate(() =>
            [...document.querySelectorAll('[data-note-actions] > :is(a, button)')]
                .filter((control) => control.getClientRects().length > 0)
                .filter((control) => getComputedStyle(control).visibility !== 'hidden')
                .map((control) => control.getAttribute('aria-label') ?? '')
        )
    }

    /** What the focus is on. */
    async function focused(page: Page): Promise<string> {
        return await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')
    }

    test('on a desktop, the dates follow the breadcrumb and the icons are at the right of the title', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        await context.addInitScript(sheet(false))
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(LONG)}`)
        const boxes = await page.evaluate(() => {
            const box = (selector: string): DOMRect | undefined =>
                document.querySelector(selector)?.getBoundingClientRect()
            const crumbs = box('.nh-crumbs nav')
            const dates = box('[data-note-dates]')
            const title = box('[data-note-title]')
            const actions = box('[data-note-actions]')
            return { crumbs, dates, title, actions }
        })

        expect(await shown(page)).toEqual(['Reader mode', 'Download as Markdown', 'Share'])
        const { crumbs, dates, title, actions } = boxes
        // The dates are on the line of the breadcrumb, after it.
        expect(dates?.left ?? 0).toBeGreaterThan(crumbs?.right ?? 0)
        expect(Math.abs((dates?.top ?? 0) - (crumbs?.top ?? 1000))).toBeLessThan(
            crumbs?.height ?? 0
        )
        // The icons are on the line of the title, at its right.
        expect(actions?.left ?? 0).toBeGreaterThan(title?.left ?? 0)
        expect(actions?.top ?? 0).toBeLessThan(title?.bottom ?? 0)
        expect(actions?.top ?? 0).toBeGreaterThan(crumbs?.bottom ?? 0)
        // Plain icons: no frame, and no share row anywhere.
        expect(
            await page.locator('[data-note-actions] > a').evaluate((link) => {
                const style = getComputedStyle(link)
                return [style.borderTopWidth, style.borderTopColor]
            })
        ).toEqual(['1px', 'rgba(0, 0, 0, 0)'])
        expect(await page.locator('[data-share]').count()).toBe(1)
        expect(
            await page.locator('[data-note-body] ~ * [data-share], footer [data-share]').count()
        ).toBe(0)
        expect(traffic.violations).toEqual([])
        await context.close()
    }, 30_000)

    test('the Share menu lists the networks and Copy link, and Escape gives the focus back', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN })
        await context.addInitScript(sheet(false))
        const page = await context.newPage()
        const path = pathOf(SHORT)
        await page.goto(`${ORIGIN}${path}`)
        const button = page.getByRole('button', { name: 'Share', exact: true })
        const menu = page.locator('#share-menu')

        await button.focus()
        expect(await button.getAttribute('aria-expanded')).toBe('false')
        await page.keyboard.press('Enter')
        await menu.waitFor({ state: 'visible' })
        expect(await button.getAttribute('aria-expanded')).toBe('true')
        const links = await menu
            .locator('a')
            .evaluateAll((all) =>
                all.map((link) => [
                    link.textContent.trim(),
                    new URL((link as HTMLAnchorElement).href).host
                ])
            )
        expect(links).toEqual([
            ['X', 'x.com'],
            ['LinkedIn', 'www.linkedin.com'],
            ['Bluesky', 'bsky.app'],
            ['Facebook', 'www.facebook.com']
        ])
        const first = menu.locator('a').first()
        expect(await first.getAttribute('target')).toBe('_blank')
        expect(await first.getAttribute('rel')).toBe('noopener noreferrer')
        // The address of the page at the canonical host, with no query.
        const href = (await first.getAttribute('href')) ?? ''
        expect(new URL(href).searchParams.get('url')).toBe(`https://notes.dsebastien.net${path}`)
        // The menu sits under its button, at its right edge.
        const place = await page.evaluate(() => {
            const open = document.querySelector('#share-menu')?.getBoundingClientRect()
            const owner = document.querySelector('[data-share]')?.getBoundingClientRect()
            return {
                menuTop: open?.top ?? 0,
                bottom: owner?.bottom ?? 0,
                right: open?.right ?? 0,
                edge: owner?.right ?? 0
            }
        })
        expect(place.menuTop).toBeGreaterThanOrEqual(place.bottom)
        expect(Math.abs(place.right - place.edge)).toBeLessThan(12)

        await page.keyboard.press('Escape')
        await menu.waitFor({ state: 'hidden' })
        expect(await button.getAttribute('aria-expanded')).toBe('false')
        expect(await focused(page)).toBe('Share')

        // Copy link: the address of the page, said in the live label.
        await button.click()
        await menu.getByRole('button', { name: /Copy link/u }).click()
        await menu.getByText('Link copied').waitFor()
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
            `https://notes.dsebastien.net${path}`
        )
        await menu.waitFor({ state: 'hidden' })
        expect(traffic.violations).toEqual([])
        expect(traffic.refused).toEqual([])
        await context.close()
    }, 30_000)

    test('with a share sheet, Share opens the sheet of the system and no menu', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        await context.addInitScript(sheet(true))
        const page = await context.newPage()
        const path = pathOf(SHORT)
        await page.goto(`${ORIGIN}${path}`)
        await page.getByRole('button', { name: 'Share', exact: true }).click()
        await page.waitForFunction(() => '__shared' in window)

        expect(
            await page.evaluate(() => (window as unknown as { __shared: unknown }).__shared)
        ).toEqual({
            title: await page.locator('[data-note-title]').innerText(),
            url: `https://notes.dsebastien.net${path}`
        })
        expect(await page.locator('#share-menu').isVisible()).toBe(false)
        await context.close()
    }, 30_000)

    test('on a phone, the line of the breadcrumb holds Share and More, and the dates are under the title', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        await context.addInitScript(sheet(false))
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(LONG)}`)
        const boxes = await page.evaluate(() => {
            const box = (selector: string): DOMRect | undefined =>
                document.querySelector(selector)?.getBoundingClientRect()
            return {
                crumbs: box('.nh-crumbs nav'),
                title: box('[data-note-title]'),
                dates: box('[data-note-dates]'),
                share: box('[data-share]'),
                more: box('[data-more]')
            }
        })

        expect(await shown(page)).toEqual(['Share', 'More actions'])
        const { crumbs, title, dates, share, more } = boxes
        expect(share?.top ?? 0).toBeLessThan(title?.top ?? 0)
        expect(Math.abs((more?.top ?? 0) - (share?.top ?? 100))).toBeLessThan(2)
        expect((crumbs?.top ?? 0) < (title?.top ?? 0)).toBe(true)
        expect(dates?.top ?? 0).toBeGreaterThan(title?.bottom ?? 1000)
        // A target of 44 px on a touch screen.
        for (const box of [share, more]) {
            expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
            expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
        }
        await context.close()
    }, 30_000)

    test('on a phone, More opens a sheet at the bottom with every action, and Escape closes it', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        await context.addInitScript(sheet(false))
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(LONG)}`)
        const more = page.getByRole('button', { name: 'More actions' })
        const sheetBox = page.locator('#more-sheet')

        await more.tap()
        await sheetBox.waitFor({ state: 'visible' })
        const box = await sheetBox.boundingBox()
        const viewport = page.viewportSize()
        expect(box?.x).toBe(0)
        expect(box?.width).toBe(viewport?.width)
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBe(viewport?.height ?? -1)
        const items = await sheetBox
            .locator(':scope > :is(a, button):visible')
            .evaluateAll((all) => all.map((item) => item.textContent.trim()))
        expect(items).toEqual([
            'On this page',
            'Properties',
            'Folders',
            'Reader mode',
            'Download as Markdown'
        ])
        expect(await more.getAttribute('aria-expanded')).toBe('true')
        for (const item of await sheetBox.locator(':scope > :is(a, button):visible').all()) {
            expect((await item.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
        }
        await page.keyboard.press('Escape')
        await sheetBox.waitFor({ state: 'hidden' })
        expect(await more.getAttribute('aria-expanded')).toBe('false')
        expect(await focused(page)).toBe('More actions')
        await context.close()
    }, 30_000)

    test('on a phone, an item of the sheet opens its sheet of the page and the focus comes back to More', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(LONG)}`)

        await page.getByRole('button', { name: 'More actions' }).tap()
        await page.locator('#more-sheet').getByRole('button', { name: 'Properties' }).tap()
        await page.locator('#more-sheet').waitFor({ state: 'hidden' })
        await page.locator('#properties-sheet[data-sheet-open]').waitFor()
        await page.keyboard.press('Escape')
        await page.locator('#properties-sheet[data-sheet-open]').waitFor({ state: 'detached' })
        expect(await focused(page)).toBe('More actions')
        await context.close()
    }, 30_000)

    test('on a phone, the reader mode item turns the mode on, and Download is a link of the note', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(LONG)}`)
        await page.getByRole('button', { name: 'More actions' }).tap()
        const link = page.locator('#more-sheet a[download]')
        expect(await link.getAttribute('href')).toContain('/-/md/')
        await page.locator('#more-sheet').getByRole('button', { name: 'Reader mode' }).tap()
        await page.waitForFunction(() => document.documentElement.dataset['reader'] !== undefined)
        await page.getByRole('button', { name: 'More actions' }).tap()

        // In the reader mode the sheet has the settings of the reader too.
        expect(
            await page
                .locator('#more-sheet > :is(a, button):visible')
                .evaluateAll((all) => all.map((item) => item.textContent.trim()))
        ).toEqual([
            'On this page',
            'Folders',
            'Reader mode',
            'Reader settings',
            'Download as Markdown'
        ])
        await context.close()
    }, 30_000)

    test('on a phone in the reader mode, closing the reader settings gives the focus to More', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(LONG)}`)
        const more = page.getByRole('button', { name: 'More actions' })
        await more.tap()
        await page.locator('#more-sheet').getByRole('button', { name: 'Reader mode' }).tap()
        await page.waitForFunction(() => document.documentElement.dataset['reader'] !== undefined)
        await more.tap()
        await page.locator('#more-sheet').getByRole('button', { name: 'Reader settings' }).tap()
        await page.locator('[data-reader-panel]').waitFor({ state: 'visible' })

        await page.keyboard.press('Escape')
        await page.locator('[data-reader-panel]').waitFor({ state: 'hidden' })
        expect(await focused(page)).toBe('More actions')
        await context.close()
    }, 30_000)

    test('on a desktop, the reader mode works from the row, and its settings button shows', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        await page.goto(`${ORIGIN}${pathOf(LONG)}`)

        await page.locator('[data-note-actions] [data-reader-toggle]').click()
        await page.waitForFunction(() => document.documentElement.dataset['reader'] !== undefined)
        expect(await shown(page)).toEqual([
            'Reader settings',
            'Reader mode',
            'Download as Markdown',
            'Share'
        ])
        await page.locator('[data-note-actions] [data-reader-settings]').click()
        expect(await page.locator('[data-reader-panel]').isVisible()).toBe(true)
        await context.close()
    }, 30_000)

    test('moves nothing when its script runs, on a phone and on a desktop', async () => {
        for (const mobile of [false, true]) {
            const traffic = noTraffic()
            const frames: unknown[] = []
            for (const scripts of [false, true]) {
                const context = await contextOf(traffic, { mobile, scripts })
                const page = await context.newPage()
                await page.goto(`${ORIGIN}${pathOf(LONG)}`)
                await page.waitForLoadState('load')
                await Bun.sleep(300)
                frames.push(
                    await page.evaluate(() =>
                        [
                            '.title-band',
                            '[data-note-title]',
                            '[data-note-dates]',
                            '[data-share]'
                        ].map((selector) => {
                            const box = document.querySelector(selector)?.getBoundingClientRect()
                            return [selector, box?.x, box?.y, box?.width, box?.height]
                        })
                    )
                )
                await context.close()
            }
            expect(frames[1], mobile ? 'phone' : 'desktop').toEqual(frames[0])
        }
    }, 60_000)
})
