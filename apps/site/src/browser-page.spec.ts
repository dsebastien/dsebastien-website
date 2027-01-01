import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { BUDGET_SAMPLE, TEST_ANALYTICS } from '@dsebastien-website/testing'
import {
    canonicalPath,
    recentPath,
    TAGS_PATH,
    tagPagePath,
    TYPES_PATH
} from '@dsebastien-website/resolver'
import { pageViewScript } from './analytics/analytics.ts'
import {
    BROWSER_TEST_LIMIT_MS,
    FOLDER_NOTE,
    HOME_FAMILY_NOTES,
    NOTES,
    TOPIC_MAP,
    ORIGIN,
    SIGNUP_SENT,
    barBecomes,
    contextOf,
    eventWhere,
    hashOf,
    noTraffic,
    onePageView,
    pathOf,
    scrollToShare,
    useBrowserSite
} from './browser-site.ts'
import { LIST_VIEW_KEY } from './list-view.ts'
import { HOME_POSITION, MESSAGES, SIGNUP_EVENT } from './newsletter/signup.ts'

// The built fixture site in Chrome (`browser-site.ts`): the page views and
// the events of the analytics, the Content Security Policy of the pages, the
// lists, the breadcrumb, the PWA and the search form of the home page, which
// opens the palette (R101), with the keyboard and with a tap on a phone. The
// parts of a note page are in `browser-note-page.spec.ts`.
const site = useBrowserSite()

describe('the built site in a browser', () => {
    test('builds', () => {
        expect(site.exitCode).toBe(0)
        expect(site.paths.size).toBe([...NOTES, ...HOME_FAMILY_NOTES, TOPIC_MAP].length)
    })

    test(
        'a note page sends its page view to the proxy with the site id of the target, and nothing else',
        async () => {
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
        },
        BROWSER_TEST_LIMIT_MS
    )

    // Issue 140, R112: under the pointer, the type badge of a note page takes
    // the darker fill of its family and the edge of the text color.
    test(
        'the type badge takes the hover fill of its family under the pointer',
        async () => {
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
        },
        BROWSER_TEST_LIMIT_MS
    )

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
        await page.locator('[data-search-input]').press('Enter')
        // The full text comes from Pagefind, which runs WebAssembly in a worker.
        await page
            .locator('[data-search-status]')
            .filter({ hasText: 'with these words in the text' })
            .waitFor()
        expect(traffic.violations).toEqual([])
        expect(traffic.refused).toEqual([])
        await context.close()
    }, 60_000)

    test(
        'the "not found" page sends its view as /404, with the missing path',
        async () => {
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
        },
        BROWSER_TEST_LIMIT_MS
    )

    // The gone page sends /410 with the path, like the "not found" page: the
    // part of the shared script (issue 232) that the page names.
    test('the gone page sends its view as /410', async () => {
        const shared = /<script defer src="([^"]+)" data-parts="([^"]*)">/u.exec(site.gonePage)
        expect(shared?.[2]).toBe('gone-view cta random mode-switch')
        const file = join(site.dist ?? '', ...(shared?.[1] ?? '-').split('/'))
        expect(await Bun.file(file).text()).toContain(pageViewScript('gone'))
    })

    test(
        'a click on an ad sends cta_clicked with its five properties',
        async () => {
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
            expect(traffic.refused.every((url) => url.startsWith('https://store.example/'))).toBe(
                true
            )
            await context.close()
        },
        BROWSER_TEST_LIMIT_MS
    )

    // Issue 201 (business rule 9): a link of the footer to the store sends the
    // event of today with the position `footer`, on a page with no ad too; the
    // `page` of a page that is no note is its path.
    test(
        'a click on a store link of the footer sends cta_clicked with the position footer',
        async () => {
            const traffic = noTraffic()
            const context = await contextOf(traffic)
            const page = await context.newPage()
            const path = recentPath('added', 1)
            await page.goto(`${ORIGIN}${path}`)
            expect(await page.locator('[data-ad]').count()).toBe(0)
            const link = page.locator('footer a[data-cta-position]').first()
            const href = await link.getAttribute('href')
            expect(href).toBe('https://www.store.dsebastien.net/product/knowii-community/')
            await link.click()

            const click = await eventWhere(traffic, (event) => event['n'] === 'cta_clicked')
            expect(click).toMatchObject({
                d: TEST_ANALYTICS.siteId,
                p: { product: 'knowii-community', position: 'footer', slot: '0', page: path, href }
            })
            await context.close()
        },
        BROWSER_TEST_LIMIT_MS
    )

    // Issue 200: the subscribe block of the home page signs up through the
    // stub and then sends newsletter_signup with the position home, once; its
    // Knowii link sends cta_clicked with the position home. Nothing goes to
    // another host before the submit (PERF-27).
    test(
        'the subscribe block of the home page sends its events, and nothing leaves before a submit',
        async () => {
            const traffic = noTraffic()
            const context = await contextOf(traffic, { members: SIGNUP_SENT })
            const page = await context.newPage()
            await page.goto(`${ORIGIN}/`)
            await onePageView(traffic)
            await page.evaluate(() => {
                window.scrollTo(0, document.documentElement.scrollHeight)
            })
            await Bun.sleep(500)
            expect(traffic.members).toEqual([])
            expect(traffic.refused).toEqual([])

            const block = page.locator(`[data-subscribe="${HOME_POSITION}"]`)
            await block
                .getByRole('textbox', { name: 'Your email address' })
                .fill('reader@example.com')
            await block.getByRole('button', { name: 'Subscribe' }).click()
            await block.getByRole('status').getByText(MESSAGES.sent).waitFor({ timeout: 5_000 })
            expect(await eventWhere(traffic, (event) => event['n'] === SIGNUP_EVENT)).toMatchObject(
                { d: TEST_ANALYTICS.siteId, p: { position: 'home' } }
            )
            expect(traffic.members.map((call) => call.url)).toEqual([
                'https://www.dsebastien.net/members/api/integrity-token/',
                'https://www.dsebastien.net/members/api/send-magic-link'
            ])

            const link = block.getByRole('link', { name: 'Or go deeper with Knowii' })
            const href = await link.getAttribute('href')
            expect(href).toBe('https://www.store.dsebastien.net/product/knowii-community/')
            await link.click()
            const click = await eventWhere(traffic, (event) => event['n'] === 'cta_clicked')
            expect(click).toMatchObject({
                p: { product: 'knowii-community', position: 'home', slot: '0', page: '/', href }
            })
            expect(traffic.events.filter((event) => event['n'] === SIGNUP_EVENT)).toHaveLength(1)
            expect(traffic.violations).toEqual([])
            await context.close()
        },
        BROWSER_TEST_LIMIT_MS
    )

    test(
        'on a note page, the footer names the vault path of the note in its event, as the ad',
        async () => {
            const context = await contextOf(noTraffic())
            const page = await context.newPage()
            await page.goto(`${ORIGIN}${pathOf(BUDGET_SAMPLE.long)}`)
            const pages = await page
                .locator('footer a[data-cta-position]')
                .evaluateAll((links) => links.map((link) => link.getAttribute('data-cta-page')))
            expect(pages.length).toBeGreaterThan(0)
            expect(new Set(pages)).toEqual(new Set([BUDGET_SAMPLE.long]))
            await context.close()
        },
        BROWSER_TEST_LIMIT_MS
    )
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

    test(
        'the switch shows the list, and the choice holds on another list page',
        async () => {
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
            const list = page
                .getByRole('group', { name: 'View' })
                .getByRole('button', { name: 'List' })
            await list.click()
            expect(await shown(page)).toEqual({
                view: 'list',
                pressed: ['false', 'true'],
                display: 'block',
                switchShows: true
            })
            expect(await page.evaluate((key) => localStorage.getItem(key), LIST_VIEW_KEY)).toBe(
                'list'
            )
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
        },
        BROWSER_TEST_LIMIT_MS
    )

    // On the type index (issue 236), the count of a type is the meta line of its row.
    for (const path of PAGES) {
        test(
            `the meta line of each row of the list sits in the same place, whatever the length of the title, on ${path}`,
            async () => {
                const context = await contextOf(noTraffic())
                await context.addInitScript((key) => {
                    localStorage.setItem(key, 'list')
                }, LIST_VIEW_KEY)
                const page = await context.newPage()
                await page.goto(`${ORIGIN}${path}`)
                // The first title takes several lines, as a long real title does: about
                // 500 letters, whatever its own length. A list of one row has its row
                // copied once, so that a short row is next to the long one.
                const rows = await page.evaluate(() => {
                    const list = document.querySelector('[data-list]')
                    const first = list?.firstElementChild
                    if (list?.children.length === 1 && first) list.append(first.cloneNode(true))
                    const title = document.querySelector('[data-listed-note] > :first-child')
                    if (title !== null) {
                        const text = `${title.textContent} `
                        title.textContent = text.repeat(Math.ceil(500 / text.length)).trim()
                    }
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
                    expect(
                        Math.abs(row.metaRight - (rows[0]?.metaRight ?? -1))
                    ).toBeLessThanOrEqual(1)
                    // One note per line: each row is the full width of the list.
                    expect(row.width).toBe(rows[0]?.width ?? 0)
                }
                await context.close()
            },
            BROWSER_TEST_LIMIT_MS
        )
    }

    // CLS (R57): with either stored view, on a desktop and on a phone, the
    // load moves nothing.
    for (const path of VIEWS) {
        for (const view of ['cards', 'list'] as const) {
            for (const mobile of [false, true]) {
                test(
                    `the load of ${path} with the stored ${view} moves nothing${mobile ? ' on a phone' : ''}`,
                    async () => {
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
                                        page.shifts.push(
                                            `${String(shift.value)}: ${moved.join(', ')}`
                                        )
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
                    },
                    BROWSER_TEST_LIMIT_MS
                )
            }
        }
    }

    for (const path of VIEWS) {
        test(
            `a page with no script shows the cards and no switch: ${path}`,
            async () => {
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
                // The Appearance button takes no place with no script (NAV-20): with one, it
                // keeps it from the first paint, invisible until it runs, so nothing moves (R57).
                expect(await page.locator('[data-appearance]').boundingBox()).toBeNull()
                await context.close()
            },
            BROWSER_TEST_LIMIT_MS
        )
    }
})

// Issue 236: the "/" of the breadcrumb sits at the same distance after every
// crumb, a short one ("Home") as a long one, and each link stays a target of
// 44 px wide, and 44 px high on a touch screen (R95): a tap 21 px from the
// middle of its text, on each side, lands on it.
describe('the breadcrumb in a browser (issue 236)', () => {
    for (const mobile of [false, true]) {
        test(
            `the "/" sits at the same distance after a short and a long crumb, each a target of 44 px${mobile ? ' on a phone' : ''}`,
            async () => {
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
            },
            BROWSER_TEST_LIMIT_MS
        )
    }
})

// Issue 109 (R118): the service worker in the browser, on the plain local
// server (a local address is a secure context), with no route: the reader
// opens a note, then loses the network.
describe('the PWA in a browser', () => {
    test('without a network, a note that the reader opened opens, and another page is the offline page', async () => {
        if (site.browser === undefined || site.server === undefined) throw new Error('no browser')
        const context = await site.browser.newContext({ viewport: { width: 390, height: 800 } })
        try {
            const page = await context.newPage()
            const note = `${site.server.url}${pathOf(NOTES[0] ?? '')}`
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
            const other = await page.goto(`${site.server.url}${pathOf(BUDGET_SAMPLE.long)}`)
            expect(other?.status()).toBe(200)
            expect(await page.locator('h1').first().textContent()).toBe('You are offline')
            // The installed app starts at the home page, which is never kept:
            // the offline page leads to the kept note.
            await page.goto(`${site.server.url}/`)
            const kept = page.locator('[data-kept-list] a')
            expect(await kept.count()).toBe(1)
            await kept.click()
            await page.waitForURL(note)
            expect(await page.locator('[data-note-body]').count()).toBe(1)
            await page.goto(`${site.server.url}/-/offline`)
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

// R219: one tap to a random note, never the page that the reader is on.
describe('the random note in a browser (issue 301)', () => {
    test('opens from the home page, then from the end of each note, always another note', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        let here = '/'
        for (let pick = 0; pick < 6; pick += 1) {
            await page.locator('main [data-random-note]').click()
            await page.waitForURL((url) => url.pathname !== here)
            here = new URL(page.url()).pathname
            expect(await page.locator('main h1[data-note-title]').count(), here).toBe(1)
        }
        expect(traffic.violations).toEqual([])
        expect(traffic.refused).toEqual([])
        await context.close()
    })

    test('opens from the palette by the same files, and loads no part of the title index', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        const asked: string[] = []
        page.on('request', (request) => asked.push(new URL(request.url()).pathname))
        await page.goto(`${ORIGIN}/`)
        await page.keyboard.press('Control+k')
        await page.locator('dialog[open] input').fill('> random')
        await page.keyboard.press('Enter')
        await page.waitForURL((url) => url.pathname !== '/')
        expect(await page.locator('main h1[data-note-title]').count()).toBe(1)
        const files = asked.filter((path) => path.startsWith('/-/search/'))
        expect(files).toHaveLength(1)
        expect(files[0]).toMatch(/^\/-\/search\/random\/\d+\.json$/u)
        await context.close()
    })

    // The file holds the open page and one other note, and the pick always takes the first one.
    test('opens from the palette another note than the open page', async () => {
        const context = await contextOf(noTraffic())
        const page = await context.newPage()
        await page.addInitScript(() => {
            Math.random = () => 0
        })
        const [here, other] = [pathOf(NOTES[0] ?? ''), pathOf(NOTES[2] ?? '')]
        await page.goto(`${ORIGIN}${here}`)
        await page.route('**/-/search/random/*', (route) => route.fulfill({ json: [here, other] }))
        await page.keyboard.press('Control+k')
        await page.locator('dialog[open] input').fill('> random')
        await page.keyboard.press('Enter')
        await page.waitForURL((url) => url.pathname === other, { timeout: 10_000 })
        await context.close()
    })

    test('says so when no note can be picked, and stays on the page', async () => {
        const context = await contextOf(noTraffic())
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        await page.route('**/-/search/random/*', (route) => route.abort())
        await page.locator('main [data-random-note]').click()
        expect(await page.getByRole('alert').innerText()).toBe(
            'No note could be picked. Try again.'
        )
        expect(new URL(page.url()).pathname).toBe('/')
        await context.close()
    })

    // The shared script can fail alone, or come late: a button that does nothing would show.
    test('shows no button while its script is missing, and each one once it runs', async () => {
        const context = await contextOf(noTraffic())
        const page = await context.newPage()
        const shown = (): Promise<boolean[]> =>
            page
                .locator('main [data-random-note]')
                .evaluateAll((buttons) =>
                    buttons.map((button) => getComputedStyle(button).visibility === 'visible')
                )
        for (const path of ['/', pathOf(NOTES[0] ?? '')]) {
            await page.route(/\/_astro\/page\.[^/]+\.js$/u, (route) => route.abort())
            await page.goto(`${ORIGIN}${path}`)
            expect(await shown(), path).toEqual([false])
            await page.unroute(/\/_astro\/page\.[^/]+\.js$/u)
            await page.reload()
            await page.locator('main [data-random-note]:not(.invisible)').waitFor()
            expect(await shown(), path).toEqual([true])
        }
        await context.close()
    })

    test('shows no button with no script', async () => {
        const context = await contextOf(noTraffic(), { scripts: false })
        const page = await context.newPage()
        for (const path of ['/', pathOf(NOTES[0] ?? '')]) {
            await page.goto(`${ORIGIN}${path}`)
            const buttons = page.locator('[data-random-note]')
            expect(await buttons.count(), path).toBe(2)
            for (const button of await buttons.all()) expect(await button.isVisible()).toBe(false)
        }
        await context.close()
    })
})

// Issue 199 (R152): the note types of the home page by family, one family per
// column on a desktop (three at the large size), stacked on a phone.
describe('the note types of the home page in a browser (issue 199)', () => {
    /** The box of each family of the section, in the order of the page. */
    function familyBoxes(page: Page): Promise<{ left: number; top: number; bottom: number }[]> {
        return page.$$eval('[data-type-hubs] > li', (families) =>
            families.map((family) => {
                const box = family.getBoundingClientRect()
                return { left: box.left, top: box.top, bottom: box.bottom }
            })
        )
    }

    test('on a desktop the families stand side by side, and the keyboard reaches every chip in order', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        // The families of the published notes, my own work first: no person, so no "People".
        expect(
            await page.$$eval('[data-type-hubs] > li', (families) =>
                families.map((family) => family.getAttribute('data-home-family'))
            )
        ).toEqual(['work', 'knowledge', 'reading', 'screen', 'music', 'others'])
        const boxes = await familyBoxes(page)
        // Three columns: the first row holds three families from left to right,
        // and the fourth starts the second row, under the first.
        const row = boxes.slice(0, 3)
        expect(row.every((box) => box.top === row[0]?.top)).toBe(true)
        expect(
            row.every((box, index) => index === 0 || box.left > (row[index - 1]?.left ?? 0))
        ).toBe(true)
        expect(boxes[3]?.left).toBe(boxes[0]?.left)
        expect(boxes[3]?.top ?? 0).toBeGreaterThanOrEqual(Math.max(...row.map((box) => box.bottom)))
        // From the link before the section, Tab goes through every chip in the order of the page.
        const chips = await page.$$eval('[data-type-hubs] a.chip', (links) =>
            links.map((link) => link.getAttribute('href'))
        )
        expect(chips.length).toBeGreaterThanOrEqual(2)
        await page.evaluate(() => {
            const all = [...document.querySelectorAll<HTMLElement>('a[href], button, input')]
            const first = document.querySelector('[data-type-hubs] a.chip')
            all[all.findIndex((element) => element === first) - 1]?.focus()
        })
        const reached: (string | null)[] = []
        for (const _chip of chips) {
            await page.keyboard.press('Tab')
            reached.push(
                await page.evaluate(() =>
                    document.activeElement?.closest('[data-type-hubs]') == null
                        ? null
                        : document.activeElement.getAttribute('href')
                )
            )
        }
        expect(reached).toEqual(chips)
        expect(traffic.violations).toEqual([])
        await context.close()
    }, 30_000)

    test('on a phone of 360 px the families stack, each chip leads to its hub', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        const boxes = await familyBoxes(page)
        expect(boxes.length).toBeGreaterThanOrEqual(2)
        expect(
            boxes.every(
                (box, index) =>
                    index === 0 ||
                    (box.left === boxes[0]?.left && box.top >= (boxes[index - 1]?.bottom ?? 0))
            )
        ).toBe(true)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
        const chip = page.locator('[data-type-hubs] a.chip').first()
        const href = await chip.getAttribute('href')
        await chip.tap()
        await page.waitForURL((url) => url.pathname === href)
        expect(await page.locator('[data-list-title]').count()).toBe(1)
        await context.close()
    }, 30_000)
})

// R153: the topics that the author chose in the settings of the publication
// center (`HOME_TOPICS` of `browser-site.ts`): the tags in their order, each
// with the count of its tag page, a tag with no published note left out, and a
// link to the tag index under the section.
describe('the topics of the home page that the author chose, in a browser (R153)', () => {
    /** The cards of the topics, in the order of the page, with their box. */
    function topicCards(page: Page): Promise<
        {
            title: string
            count: string
            href: string | null
            kind: string | null
            left: number
            top: number
            bottom: number
        }[]
    > {
        return page.$$eval('[data-topics] a', (links) =>
            links.map((link) => {
                const box = link.getBoundingClientRect()
                const [title, count] = [...link.querySelectorAll('span')].map((span) =>
                    span.textContent.trim()
                )
                return {
                    title: title ?? '',
                    count: count ?? '',
                    href: link.getAttribute('href'),
                    kind: link.getAttribute('data-topic'),
                    left: box.left,
                    top: box.top,
                    bottom: box.bottom
                }
            })
        )
    }

    test('on a desktop the tags stand in the order of the list, each with the count of its tag page and a link to it', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic)
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        const cards = await topicCards(page)
        // The tag with no published note is left out; a tag counts its nested tags.
        // A topic that has a map of content with its name says it in words, without the affixes of
        // the type of the map. A note of another type with the name of a tag gives no words (R219).
        expect(cards.map((card) => card.title)).toEqual([
            '#type/book',
            '#topic/water',
            '#topic',
            'Reading list',
            '#drip_irrigation'
        ])
        // A tag in its own form can break after its `_`, and nowhere else.
        expect(
            await page.$$eval('[data-topics] a', (links) =>
                links.map((link) => link.querySelectorAll('wbr').length)
            )
        ).toEqual([0, 0, 0, 0, 1])
        expect(cards.every((card) => card.kind === 'tag')).toBe(true)
        expect(cards.map((card) => card.href)).toEqual([
            tagPagePath('type/book', 1),
            tagPagePath('topic/water', 1),
            tagPagePath('topic', 1),
            tagPagePath('reading_list', 1),
            tagPagePath('drip_irrigation', 1)
        ])
        // Rows of four on a desktop, the look of the cards of the section.
        const row = cards.slice(0, 4)
        expect(row.every((card) => card.top === cards[0]?.top)).toBe(true)
        expect(
            row.every((card, index) => index === 0 || card.left > (cards[index - 1]?.left ?? 0))
        ).toBe(true)
        // The count of a card is the count of the tag page that it leads to.
        for (const card of cards) {
            const tagPage = await context.newPage()
            await tagPage.goto(`${ORIGIN}${card.href ?? ''}`)
            const count = (await tagPage.locator('[data-list-count]').textContent()) ?? ''
            expect(count, card.title).toStartWith(card.count)
            await tagPage.close()
        }
        expect(cards.every((card) => card.count === '1 note')).toBe(true)
        // Under the section, a link to every topic: the tag index.
        const all = page.locator('section[aria-labelledby="topics"] [data-all-topics]')
        expect(await all.textContent()).toContain('All topics')
        const box = await all.boundingBox()
        expect(box?.y ?? 0).toBeGreaterThan(Math.max(...cards.map((card) => card.bottom)))
        await all.click()
        await page.waitForURL((url) => url.pathname === TAGS_PATH)
        expect(traffic.violations).toEqual([])
        await context.close()
    }, 30_000)

    test('on a phone of 360 px the cards stand two by two, and a tap leads to the tag page', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        await page.goto(`${ORIGIN}/`)
        const cards = await topicCards(page)
        expect(cards).toHaveLength(5)
        const [first, second, third] = cards
        expect(second?.top).toBe(first?.top)
        expect(second?.left ?? 0).toBeGreaterThan(first?.left ?? 0)
        expect(third?.left).toBe(first?.left)
        expect(third?.top ?? 0).toBeGreaterThanOrEqual(first?.bottom ?? 0)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
        const card = page.locator('[data-topics] a').nth(1)
        const href = await card.getAttribute('href')
        await card.tap()
        await page.waitForURL((url) => url.pathname === href)
        expect(await page.locator('[data-list-title]').count()).toBe(1)
        await context.close()
    }, 30_000)

    // R219: no name of a topic breaks inside a word, from 320 px up, in both
    // themes. The test puts long names in the built tiles and counts the lines
    // of each word.
    test('no name of a topic breaks inside a word on a phone', async () => {
        const traffic = noTraffic()
        const context = await contextOf(traffic, { mobile: true })
        const page = await context.newPage()
        const broken: string[] = []
        for (const design of ['aurora', 'signal']) {
            await page.goto(`${ORIGIN}/?design=${design}`)
            await page.evaluate(() => document.fonts.ready)
            for (const width of [320, 360, 375, 390, 430]) {
                await page.setViewportSize({ width, height: 740 })
                const words = await page.$$eval('[data-topics] a > span:first-child', (names) => {
                    const long = [
                        'Entrepreneurship',
                        'Knowledge Management',
                        'Software Development'
                    ]
                    return names.slice(0, long.length).flatMap((name, index) => {
                        name.textContent = long[index] ?? ''
                        const text = name.firstChild
                        if (text === null) return ['a name with no text']
                        return [...(text.textContent ?? '').matchAll(/\S+/gu)].flatMap((word) => {
                            const range = document.createRange()
                            range.setStart(text, word.index)
                            range.setEnd(text, word.index + word[0].length)
                            return range.getClientRects().length === 1 ? [] : [word[0]]
                        })
                    })
                })
                broken.push(...words.map((word) => `${design}, ${String(width)} px: ${word}`))
                expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
            }
        }
        expect(broken).toEqual([])
        await context.close()
    }, 60_000)
})
