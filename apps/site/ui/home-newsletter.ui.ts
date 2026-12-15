import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { unexpectedViolations } from './known-violations.ts'
import { FIXED_TIME, PAGES, settle } from './pages.ts'

// The newsletter of the home page in real engines (issue 200, decisions 2 to
// 5 of the author): the subscribe block under the search of the hero below
// 1024 px, and in a right column of the hero from 1024 px (issue 258), with
// an envelope icon before its title, its form and its Knowii link, and a link to the subscribe page of the main
// site with no script; the exit popup of a desktop with a mouse, after half
// the page or 25 s, once in 7 days, never after a signup or a dismissal, an
// accessible dialog; the signup service is a stub, no other host is reached
// before a submit, and `newsletter_signup` follows a successful signup only.
// The clock of the page is the clock of Playwright: no test waits 25 s.

const BASE = process.env['UI_BASE_URL'] ?? ''
const MEMBERS = 'https://www.dsebastien.net/members/api/'
const SIGNUP_PAGE = 'https://www.dsebastien.net/#/portal/signup'
const DESKTOP_MEDIA = '(hover: hover) and (pointer: fine)'
const TITLE = 'Turn Information Overload into Clear Thinking'
const TEXT =
    'Every week, I share practical systems, tools, and frameworks to help you organize your knowledge, leverage AI, and create consistently. No fluff. No spam.'
const SENT = 'Success! Please check your email to confirm your subscription.'
const FAILED = 'Network error. Please check your connection and try again.'
const DAY = 24 * 60 * 60 * 1000
const POPUP = 'dialog[data-subscribe="exit"]'

/** What the page asked of other hosts: the calls of the signup service, and every other request, refused. */
interface Outside {
    readonly members: string[]
    readonly refused: string[]
    /** The answer of the stub of the service. */
    answer: 'sent' | 'down'
}

/**
 * Stubs the signup service and refuses every other host, and records the
 * calls of `window.plausible` (the fixture site has no analytics script: the
 * queue of the shared script stays the call).
 */
async function guard(page: Page): Promise<Outside> {
    const outside: Outside = { members: [], refused: [], answer: 'sent' }
    const origin = new URL(BASE).origin
    await page.route(
        (url) => url.origin !== origin,
        async (route) => {
            const url = route.request().url()
            if (!url.startsWith(MEMBERS)) {
                outside.refused.push(url)
                await route.abort()
                return
            }
            outside.members.push(url)
            const token = url.endsWith('/integrity-token/')
            await route.fulfill(
                outside.answer === 'down'
                    ? { status: 503, body: 'down' }
                    : { status: token ? 200 : 201, body: token ? 'a-test-token' : '{}' }
            )
        }
    )
    await page.addInitScript(() => {
        const calls: unknown[][] = []
        Object.assign(window, {
            testEvents: calls,
            plausible: (...args: unknown[]) => {
                calls.push(args)
            }
        })
    })
    return outside
}

/** The calls of `window.plausible` of the page. */
async function eventsOf(page: Page): Promise<unknown[][]> {
    return page.evaluate(() => Reflect.get(window, 'testEvents') as unknown[][])
}

/**
 * Opens the home page with the clock of the test, at a fixed time, in the
 * dark mode. A later visit of a test is a new navigation (`page.goto()`), not
 * a reload: a reload puts the page back where it was, with no scroll of the
 * reader.
 */
async function openHome(page: Page): Promise<void> {
    await page.clock.install({ time: FIXED_TIME })
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const answer = await page.goto(PAGES.home, { waitUntil: 'load' })
    expect(answer?.status()).toBe(200)
    await settle(page)
}

/**
 * Scrolls until the bottom of the screen passes a share of the page, and
 * waits for the scroll event. A page that an engine opens where the last one
 * was (WebKit, for a new visit of the same address) goes to the top first, so
 * the reader always scrolls down to the share.
 */
async function scrollToShare(page: Page, share: number): Promise<void> {
    await page.evaluate(async (part) => {
        const scrolled = (top: number): Promise<void> =>
            new Promise<void>((resolve) => {
                window.addEventListener(
                    'scroll',
                    () => {
                        resolve()
                    },
                    { once: true }
                )
                window.scrollTo(0, top)
            })
        const top = Math.ceil(part * document.documentElement.scrollHeight - window.innerHeight)
        if (window.scrollY >= top) await scrolled(0)
        if (top > 0) await scrolled(top)
    }, share)
    // The page reads the scroll in the next frame, which the clock of the test gives.
    await page.clock.runFor(50)
}

/**
 * The mouse leaves the page toward the top. The engines do not all give an
 * event for a move out of the view, so the test sends the event that a move
 * out of the top edge gives: `mouseout` on the page with no target to go to.
 */
async function leaveTop(page: Page, clientY = -1): Promise<void> {
    await page.evaluate((y) => {
        document.documentElement.dispatchEvent(
            new MouseEvent('mouseout', { bubbles: true, clientY: y, relatedTarget: null })
        )
    }, clientY)
}

async function popupOpen(page: Page): Promise<boolean> {
    return page.locator(POPUP).evaluate((dialog: HTMLDialogElement) => dialog.open)
}

/** The width of the breakpoint `lg` of Tailwind, where the hero gets two columns (issue 258). */
const LARGE = 1024

/** The edges of a box on the page, in CSS pixels. */
interface Box {
    readonly left: number
    readonly top: number
    readonly right: number
    readonly bottom: number
}

/** The boxes of the hero: the hero, its text (the label, the title, the intro), its search and the subscribe block. */
async function heroLayout(
    page: Page
): Promise<{ hero: Box; text: Box[]; search: Box; block: Box }> {
    return page.evaluate(() => {
        const box = (element: Element | null): Box => {
            const rect = element?.getBoundingClientRect()
            return {
                left: rect?.left ?? Number.NaN,
                top: rect?.top ?? Number.NaN,
                right: rect?.right ?? Number.NaN,
                bottom: rect?.bottom ?? Number.NaN
            }
        }
        const hero = document.querySelector('.hero')
        const block = document.querySelector('[data-subscribe="home"]')
        return {
            hero: box(hero),
            text: [...(hero?.querySelectorAll('p, h1') ?? [])]
                .filter((element) => block?.contains(element) !== true)
                .map(box),
            search: box(document.querySelector('#home-search')),
            block: box(block)
        }
    })
}

/**
 * The envelope before the title of a subscribe box: an inline drawing in the
 * stroke of the theme, hidden from assistive technology, on the left of the
 * first word, and the title keeps its text (no emoji).
 */
async function expectEnvelope(box: Locator): Promise<void> {
    const title = box.getByRole('heading', { level: 2 })
    await expect(title).toHaveText(TITLE)
    const icon = title.locator('svg')
    await expect(icon).toHaveCount(1)
    await expect(icon).toBeVisible()
    await expect(icon).toHaveAttribute('aria-hidden', 'true')
    await expect(icon).toHaveAttribute('fill', 'none')
    await expect(icon).toHaveAttribute('stroke', 'currentColor')
    const place = await title.evaluate((heading) => {
        const svg = heading.querySelector('svg')?.getBoundingClientRect()
        const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT)
        let text: Node | null = walker.nextNode()
        while (text !== null && (text.textContent ?? '').trim() === '') text = walker.nextNode()
        const range = document.createRange()
        if (text !== null) range.selectNodeContents(text)
        const first = range.getClientRects()[0]
        return {
            iconRight: svg?.right ?? Number.NaN,
            iconTop: svg?.top ?? Number.NaN,
            iconBottom: svg?.bottom ?? Number.NaN,
            textLeft: first?.left ?? Number.NaN,
            textTop: first?.top ?? Number.NaN,
            textBottom: first?.bottom ?? Number.NaN
        }
    })
    // Before the first word, on the first line.
    expect(place.iconRight).toBeLessThanOrEqual(place.textLeft)
    expect(place.iconBottom).toBeGreaterThan(place.textTop)
    expect(place.iconTop).toBeLessThan(place.textBottom)
}

/** True when the page runs on a desktop with a mouse, by the media query of the popup. */
async function desktop(page: Page): Promise<boolean> {
    return page.evaluate((query) => window.matchMedia(query).matches, DESKTOP_MEDIA)
}

/** Opens the popup from a fresh page: half the page, then a mouse exit toward the top. */
async function openPopup(page: Page): Promise<void> {
    await openHome(page)
    await scrollToShare(page, 0.6)
    await leaveTop(page)
    await expect(page.locator(POPUP)).toBeVisible()
}

test.describe('the subscribe block of the home page (issue 200)', () => {
    test('shows under the search of the hero, with its form and its Knowii link', async ({
        page
    }) => {
        await guard(page)
        await openHome(page)
        const block = page.locator('[data-subscribe="home"]')
        await expect(block.getByRole('heading', { level: 2 })).toHaveText(TITLE)
        await expect(block).toContainText(TEXT)
        await expect(block.getByRole('textbox', { name: 'Your email address' })).toBeVisible()
        await expect(block.getByRole('button', { name: 'Subscribe' })).toBeVisible()
        await expect(block.getByRole('link', { name: 'Subscribe to the newsletter' })).toBeHidden()
        const knowii = block.getByRole('link', { name: 'Or go deeper with Knowii' })
        await expect(knowii).toHaveAttribute('href', /^https:\/\/[^/]*store[^/]*\/product\//u)
        await expect(knowii).toHaveAttribute('data-cta-product', 'knowii-community')
        await expect(knowii).toHaveAttribute('data-cta-position', 'home')
        await expect(knowii).toHaveAttribute('data-cta-slot', '0')
        await expect(knowii).toHaveAttribute('data-cta-page', '/')
        // In the hero, within the screen; its place by the width is the next test.
        const box = await block.boundingBox()
        expect(await block.evaluate((element) => element.closest('.hero') !== null)).toBe(true)
        expect((box?.x ?? -1) >= 0).toBe(true)
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
            page.viewportSize()?.width ?? 0
        )
    })

    // Issue 258: under the search below 1024 px (phones and tablets, as
    // before), in a right column next to the text and the search from 1024 px,
    // centered on the height of the hero. A desktop also checks the edges of
    // the breakpoint.
    test('sits under the search below 1024 px, and in a right column from 1024 px', async ({
        page
    }, info) => {
        await guard(page)
        await openHome(page)
        const widths = info.project.name.endsWith('-desktop')
            ? [1023, LARGE, page.viewportSize()?.width ?? 0]
            : [page.viewportSize()?.width ?? 0]
        for (const width of widths) {
            if (width !== page.viewportSize()?.width) {
                await page.setViewportSize({ width, height: page.viewportSize()?.height ?? 800 })
            }
            const hero = await heroLayout(page)
            const where = `at ${String(width)} px`
            expect(hero.block.right, where).toBeLessThanOrEqual(width)
            if (width >= LARGE) {
                // Right of the label, the title, the intro and the search, beside them.
                const text = Math.max(...hero.text.map((box) => box.right))
                expect(hero.block.left, where).toBeGreaterThan(text)
                expect(hero.block.top, where).toBeLessThan(hero.search.bottom)
                expect(hero.block.bottom, where).toBeGreaterThan(hero.text[0]?.top ?? 0)
                const middle = (box: Box): number => (box.top + box.bottom) / 2
                expect(Math.abs(middle(hero.block) - middle(hero.hero)), where).toBeLessThanOrEqual(
                    1
                )
            } else {
                // Under the search, on its left edge, at most 42 rem wide.
                expect(hero.block.top, where).toBeGreaterThan(hero.search.bottom)
                expect(Math.abs(hero.block.left - hero.search.left), where).toBeLessThanOrEqual(0.5)
                expect(hero.block.right - hero.block.left, where).toBeLessThanOrEqual(672)
            }
        }
    })

    test('shows an envelope icon before its title, hidden from assistive technology', async ({
        page
    }) => {
        await guard(page)
        await openHome(page)
        const block = page.locator('[data-subscribe="home"]')
        // The name of the block stays its title.
        await expect(page.getByRole('region', { name: TITLE })).toHaveAttribute(
            'data-subscribe',
            'home'
        )
        await expectEnvelope(block)
    })

    test('signs up through the service, and sends newsletter_signup once, after a success only', async ({
        page
    }) => {
        const outside = await guard(page)
        await openHome(page)
        // Nothing goes to another host before the submit (PERF-27).
        await scrollToShare(page, 1)
        expect(outside.members).toEqual([])
        expect(outside.refused).toEqual([])

        const block = page.locator('[data-subscribe="home"]')
        const field = block.getByRole('textbox', { name: 'Your email address' })
        outside.answer = 'down'
        await field.fill('reader@example.com')
        await block.getByRole('button', { name: 'Subscribe' }).click()
        await expect(block.getByRole('status')).toHaveText(FAILED)
        await expect(field).toBeFocused()
        expect(await eventsOf(page)).toEqual([])

        outside.answer = 'sent'
        await block.getByRole('button', { name: 'Subscribe' }).click()
        await expect(block.getByRole('status')).toHaveText(SENT)
        await expect(block.locator('form')).toBeHidden()
        expect((await eventsOf(page)).filter(([name]) => name === 'newsletter_signup')).toEqual([
            ['newsletter_signup', { props: { position: 'home' } }]
        ])
        expect(outside.members).toEqual([
            `${MEMBERS}integrity-token/`,
            `${MEMBERS}integrity-token/`,
            `${MEMBERS}send-magic-link`
        ])
        expect(outside.refused).toEqual([])
        expect(await page.evaluate(() => localStorage.getItem('newsletter'))).toBe('signed-up')
    })
})

test.describe('the subscribe block before its script', () => {
    // A submit before the script runs, or after it failed to load, would send
    // the form to the page itself, with the address in the URL: the form
    // shows only once its script took it over.
    test('shows no form while its script is not there', async ({ page }) => {
        await guard(page)
        await page.route(/HomeNewsletter/u, (route) => route.abort())
        await openHome(page)
        await expect(page.locator('[data-subscribe="home"] form')).toBeHidden()
        await page.keyboard.press('Enter')
        expect(new URL(page.url()).search).toBe('')
    })
})

test.describe('the subscribe block with no script', () => {
    test.use({ javaScriptEnabled: false })

    test('the page reads in full, and the block shows a link to the subscribe page', async ({
        page
    }) => {
        const answer = await page.goto(PAGES.home)
        expect(answer?.status()).toBe(200)
        await expect(page.locator('main')).toBeVisible()
        await expect(page.locator('[data-recent]').first()).toBeVisible()
        await expect(page.locator('[data-topics]')).toBeVisible()
        await expect(page.locator('[data-type-hubs]')).toBeVisible()
        const block = page.locator('[data-subscribe="home"]')
        await expect(block.getByRole('heading', { level: 2 })).toHaveText(TITLE)
        await expect(block.locator('form')).toBeHidden()
        await expect(
            block.getByRole('link', { name: 'Subscribe to the newsletter' })
        ).toHaveAttribute('href', SIGNUP_PAGE)
        await expect(block.getByRole('link', { name: 'Or go deeper with Knowii' })).toBeVisible()
        // The popup is closed, and stays closed.
        await expect(page.locator(POPUP)).toBeHidden()
    })
})

test.describe('the exit popup of the home page (issue 200)', () => {
    test.beforeEach(async ({ page }, info) => {
        test.skip(
            !info.project.name.endsWith('-desktop'),
            'a desktop with a mouse only: the phone and the tablet have their own test'
        )
        await guard(page)
    })

    test('opens on a mouse exit toward the top after half the page, not before', async ({
        page
    }) => {
        await openHome(page)
        expect(await desktop(page)).toBe(true)
        await leaveTop(page)
        await scrollToShare(page, 0.4)
        await leaveTop(page)
        expect(await popupOpen(page)).toBe(false)
        await scrollToShare(page, 0.55)
        // A move out at the side or the bottom is no exit toward the top.
        await leaveTop(page, 300)
        expect(await popupOpen(page)).toBe(false)
        await leaveTop(page)
        await expect(page.locator(POPUP)).toBeVisible()
        await expect(page.locator(POPUP).getByRole('heading', { level: 2 })).toHaveText(TITLE)
        await expect(page.locator(POPUP)).toContainText(TEXT)
        await expect(
            page.locator(POPUP).getByRole('textbox', { name: 'Your email address' })
        ).toBeFocused()
        await expect(
            page.locator(POPUP).getByRole('link', { name: 'Or go deeper with Knowii' })
        ).toHaveAttribute('data-cta-position', 'exit')
        // Its name, its icon, and no motion for a reader who asked for less.
        await expect(page.getByRole('dialog', { name: TITLE })).toBeVisible()
        await expectEnvelope(page.locator(POPUP))
        expect(
            await page
                .locator(POPUP)
                .evaluate((dialog) => dialog.getAnimations({ subtree: true }).length)
        ).toBe(0)
        // No violation of level A and AA with the popup open.
        const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'])
            .analyze()
        expect(unexpectedViolations('home', results.violations)).toEqual([])
    })

    test('opens after 25 s on the page with no scroll', async ({ page }) => {
        await openHome(page)
        await page.clock.runFor(24_000)
        await leaveTop(page)
        expect(await popupOpen(page)).toBe(false)
        await page.clock.runFor(1_000)
        await leaveTop(page)
        await expect(page.locator(POPUP)).toBeVisible()
    })

    test('opens once in 7 days, and once on a page', async ({ page }) => {
        await openPopup(page)
        await page.keyboard.press('Escape')
        await leaveTop(page)
        expect(await popupOpen(page)).toBe(false)

        await page.clock.setSystemTime(FIXED_TIME.getTime() + 7 * DAY - 60_000)
        await page.goto(PAGES.home)
        await scrollToShare(page, 0.6)
        await leaveTop(page)
        expect(await popupOpen(page)).toBe(false)

        await page.clock.setSystemTime(FIXED_TIME.getTime() + 7 * DAY + 60_000)
        await page.goto(PAGES.home)
        await scrollToShare(page, 0.6)
        await leaveTop(page)
        await expect(page.locator(POPUP)).toBeVisible()
    })

    for (const [why, value] of [
        ['a signup', 'signed-up'],
        ['"Don\'t show this again" of the bar', 'dismissed']
    ] as const) {
        test(`never opens after ${why}`, async ({ page }) => {
            await page.addInitScript((stored) => {
                localStorage.setItem('newsletter', stored)
            }, value)
            await openHome(page)
            await scrollToShare(page, 1)
            await page.clock.runFor(30_000)
            await leaveTop(page)
            expect(await popupOpen(page)).toBe(false)
        })
    }

    test('closes with Escape, its button and the backdrop, keeps the focus inside, and gives it back', async ({
        page
    }) => {
        const closes = [
            async (): Promise<void> => {
                await page.keyboard.press('Escape')
            },
            async (): Promise<void> => {
                await page.locator(POPUP).getByRole('button', { name: 'Close' }).click()
            },
            async (): Promise<void> => {
                // A click on the backdrop, in a corner of the screen.
                await page.mouse.click(4, (page.viewportSize()?.height ?? 800) - 4)
            }
        ]
        await openHome(page)
        for (const close of closes) {
            // A new visit: the memory of the last opening goes.
            await page.evaluate(() => {
                localStorage.removeItem('newsletter-exit')
            })
            await page.goto(PAGES.home)
            const before = page.locator('#home-search')
            await before.evaluate((field: HTMLElement) => {
                field.focus({ preventScroll: true })
            })
            await scrollToShare(page, 0.6)
            await leaveTop(page)
            await expect(page.locator(POPUP)).toBeVisible()
            // Tab and Shift+Tab never leave it.
            for (let step = 0; step < 8; step += 1) {
                await page.keyboard.press(step % 3 === 2 ? 'Shift+Tab' : 'Tab')
                expect(
                    await page.evaluate(
                        (selector) =>
                            document.querySelector(selector)?.contains(document.activeElement) ??
                            false,
                        POPUP
                    )
                ).toBe(true)
            }
            await close()
            await expect(page.locator(POPUP)).toBeHidden()
            await expect(before).toBeFocused()
        }
    })

    test('"Don\'t show this again" closes it for good, and the bar of a note page too', async ({
        page
    }) => {
        /** Scrolls a note page to half its text, and says whether its bar shows. */
        const barShows = async (): Promise<boolean> => {
            await page.goto(PAGES.long)
            await scrollToShare(page, 0.5)
            await page.clock.runFor(500)
            return page.locator('[data-newsletter]').isVisible()
        }
        await openPopup(page)
        expect(await barShows()).toBe(true)
        await page.evaluate(() => {
            localStorage.removeItem('newsletter-exit')
        })
        await page.goto(PAGES.home)
        await scrollToShare(page, 0.6)
        await leaveTop(page)
        await page.locator(POPUP).getByRole('button', { name: "Don't show this again" }).click()
        await expect(page.locator(POPUP)).toBeHidden()
        expect(await page.evaluate(() => localStorage.getItem('newsletter'))).toBe('dismissed')
        expect(await barShows()).toBe(false)
    })

    test('a drag from the field that ends on the backdrop keeps it open, with the address', async ({
        page
    }) => {
        await openPopup(page)
        const field = page.locator(POPUP).getByRole('textbox', { name: 'Your email address' })
        await field.fill('reader@example.com')
        const box = await field.boundingBox()
        await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) - 5, (box?.y ?? 0) + 10)
        await page.mouse.down()
        await page.mouse.move(8, 8, { steps: 5 })
        await page.mouse.up()
        expect(await popupOpen(page)).toBe(true)
        await expect(field).toHaveValue('reader@example.com')
    })

    test('keeps one modal dialog: no palette over it, and no popup over the palette', async ({
        page
    }) => {
        const modals = (): Promise<number> =>
            page.evaluate(
                () =>
                    [...document.querySelectorAll('dialog')].filter((d) => d.matches(':modal'))
                        .length
            )
        await openPopup(page)
        await page.keyboard.press('Control+k')
        await page.clock.runFor(1_000)
        expect(await modals()).toBe(1)
        expect(await popupOpen(page)).toBe(true)

        await page.evaluate(() => {
            localStorage.removeItem('newsletter-exit')
        })
        await page.goto(PAGES.home)
        await scrollToShare(page, 0.6)
        await page.keyboard.press('Control+k')
        await expect(page.locator('dialog[open]:not([data-subscribe])')).toBeVisible()
        await leaveTop(page)
        expect(await popupOpen(page)).toBe(false)
        expect(await modals()).toBe(1)
    })

    test('signs up with the position exit', async ({ page }) => {
        await openPopup(page)
        const popup = page.locator(POPUP)
        await popup.getByRole('textbox', { name: 'Your email address' }).fill('reader@example.com')
        await popup.getByRole('button', { name: 'Subscribe' }).click()
        await expect(popup.getByRole('status')).toHaveText(SENT)
        expect((await eventsOf(page)).filter(([name]) => name === 'newsletter_signup')).toEqual([
            ['newsletter_signup', { props: { position: 'exit' } }]
        ])
    })
})

test.describe('the exit popup on a touch screen', () => {
    test('never opens', async ({ page }, info) => {
        test.skip(info.project.name.endsWith('-desktop'), 'a phone and a tablet only')
        await guard(page)
        await openHome(page)
        // Every phone and tablet project, Firefox too: its phone is a window with a touch screen.
        expect(await desktop(page)).toBe(false)
        await scrollToShare(page, 1)
        await page.clock.runFor(30_000)
        await leaveTop(page)
        expect(await popupOpen(page)).toBe(false)
        expect(await page.evaluate(() => localStorage.getItem('newsletter-exit'))).toBeNull()
    })
})
