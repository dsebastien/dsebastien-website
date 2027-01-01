import { describe, expect, test } from 'bun:test'
import type { Page } from 'playwright-core'
import { BUDGET_SAMPLE } from '@dsebastien-website/testing'
import {
    BROWSER_TEST_LIMIT_MS,
    MEMBERS,
    HOME_FAMILY_NOTES,
    NOTES,
    TOPIC_MAP,
    ORIGIN,
    SIGNUP_SENT,
    barBecomes,
    barShows,
    contextOf,
    eventWhere,
    noTraffic,
    pathOf,
    scrollToEnd,
    scrollToShare,
    useBrowserSite
} from './browser-site.ts'
import { NEWSLETTER_KEY } from './newsletter/bar.ts'
import { MESSAGES, SIGNUP_EVENT } from './newsletter/signup.ts'

// The parts of a note page in the built fixture site in Chrome
// (`browser-site.ts`): the newsletter bar, the section links and the note
// header. The rest of the site is in `browser-page.spec.ts`. This file can be
// the one of the run that builds the site: a failed build is one failure here.
const site = useBrowserSite()

test('the site builds', () => {
    expect(site.exitCode).toBe(0)
    expect(site.paths.size).toBe([...NOTES, ...HOME_FAMILY_NOTES, TOPIC_MAP].length)
})

describe('the newsletter bar in a browser', () => {
    test(
        'shows after 30 percent of the note, leaves before the footer and stays closed after a dismissal',
        async () => {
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
            expect(
                await page.evaluate(() => document.activeElement?.matches('[data-note-body]'))
            ).toBe(true)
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
        },
        BROWSER_TEST_LIMIT_MS
    )

    test(
        'works with the keyboard, with a visible focus',
        async () => {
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
        },
        BROWSER_TEST_LIMIT_MS
    )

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
        // The signup sends its event once, with the place of the form (issue 200).
        expect(await eventWhere(traffic, (event) => event['n'] === SIGNUP_EVENT)).toMatchObject({
            p: { position: 'bar' }
        })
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

        expect(traffic.events.filter((event) => event['n'] === SIGNUP_EVENT)).toHaveLength(1)

        await page.reload()
        await scrollToShare(page, 0.5)
        await Bun.sleep(300)
        expect(await barShows(page)).toBe(false)
        await context.close()
    }, 20_000)

    test(
        'a failed signup sends no event',
        async () => {
            const traffic = noTraffic()
            const context = await contextOf(traffic, {
                members: () => ({ status: 503, body: 'down' })
            })
            const page = await context.newPage()
            await page.goto(`${ORIGIN}${pathOf(BUDGET_SAMPLE.long)}`)
            await scrollToShare(page, 0.5)
            await barBecomes(page, true)
            await page
                .getByRole('textbox', { name: 'Your email address' })
                .fill('reader@example.com')
            await page.getByRole('button', { name: 'Subscribe' }).click()
            await page.getByRole('status').getByText(MESSAGES.failed).waitFor({ timeout: 5_000 })
            await Bun.sleep(500)
            expect(traffic.events.filter((event) => event['n'] === SIGNUP_EVENT)).toEqual([])
            await context.close()
        },
        BROWSER_TEST_LIMIT_MS
    )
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
