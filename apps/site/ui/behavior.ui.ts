import { expect, test, type Locator, type Page } from '@playwright/test'
import {
    FIXED_TIME,
    PAGES,
    PAGE_TYPES,
    openPage,
    settle,
    statusOf,
    type PageType
} from './pages.ts'

// The behavior of the pages in real engines (issue 92): Chromium, WebKit and
// Firefox, at the phone and the desktop size of their project. The fixture
// site with the budget sample is built and served by `bun run ui`.

/** What lies outside the screen on the side, or makes the page scroll sideways. A clipping or scrolling box checks its own content. */
async function outsideTheScreen(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const width = document.documentElement.clientWidth
        const found: string[] = []
        if (document.documentElement.scrollWidth > width) {
            found.push(`the page is ${String(document.documentElement.scrollWidth)} px wide`)
        }
        const name = (element: Element): string =>
            `${element.tagName.toLowerCase()}${element.id === '' ? '' : `#${element.id}`}` +
            (typeof element.className === 'string' && element.className !== ''
                ? `.${element.className.split(/\s+/u).slice(0, 3).join('.')}`
                : '')
        for (const element of document.body.querySelectorAll('*')) {
            const style = getComputedStyle(element)
            if (style.display === 'none' || style.visibility === 'hidden') continue
            const box = element.getBoundingClientRect()
            if (box.width === 0 || box.height === 0) continue
            let clipped = false
            for (
                let parent = element.parentElement;
                parent !== null && parent !== document.body;
                parent = parent.parentElement
            ) {
                if (getComputedStyle(parent).overflowX !== 'visible') {
                    clipped = true
                    break
                }
            }
            if (clipped) continue
            if (box.left < -1 || box.right > width + 1) {
                found.push(
                    `${name(element)} from ${String(Math.round(box.left))} to ${String(Math.round(box.right))} px`
                )
            }
        }
        return found
    })
}

/** True when the element of the selector is in the screen. */
async function inTheScreen(page: Page, selector: string): Promise<boolean> {
    return page
        .locator(selector)
        .first()
        .evaluate((element) => {
            const box = element.getBoundingClientRect()
            return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
        })
}

/** The row and the button that ask for the full text of the search. */
const TEXT_ROW = 'Search in the text of the notes'
/** A word of the text of the fixture notes that no title and no alias holds. */
const TEXT_ONLY = 'gutter'

/** True when the project is a desktop size: its outline is a rail, not a folding block. */
function isDesktop(projectName: string): boolean {
    return projectName.endsWith('-desktop')
}

/**
 * Opens the More sheet of the note header (issue 187), the only place of the
 * outline, the properties, the local graph, the reader mode and the download on a phone.
 */
async function openMore(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'More actions' }).click()
    await expect(page.locator('#more-sheet')).toBeVisible()
}

/** Clicks an item of the More sheet of the note header on a phone. */
async function chooseInMore(page: Page, name: string): Promise<void> {
    await openMore(page)
    await page.locator('#more-sheet').getByRole('button', { name, exact: true }).click()
}

/**
 * A click or a tap, one or two times, at a point of a canvas. The two taps
 * of a double tap go with no check between them (`touchscreen.tap`), so a
 * slow machine does not part them by more than the time of a double tap.
 */
async function pressNode(
    page: Page,
    canvas: Locator,
    point: { x: number; y: number },
    projectName: string,
    times: 1 | 2
): Promise<void> {
    if (isDesktop(projectName)) {
        await canvas.click({ position: point, clickCount: times })
        return
    }
    const box = await canvas.boundingBox()
    if (box === null) throw new Error('no canvas')
    for (let tap = 0; tap < times; tap += 1) {
        await page.touchscreen.tap(box.x + point.x, box.y + point.y)
    }
}

/**
 * A point of a neighbor on the canvas of a local graph: a pointer over it on a
 * desktop lights a node that is not the note of the page, and a tap on it
 * shows a card (the note of the page has none); the neighbor is then selected
 * and its card shows. The points are 32 px apart, so two taps of the search
 * are never a double tap.
 */
async function neighborPoint(
    page: Page,
    canvas: Locator,
    card: Locator,
    projectName: string
): Promise<{ x: number; y: number }> {
    const box = await canvas.boundingBox()
    if (box === null) throw new Error('no canvas')
    for (let y = 16; y < box.height; y += 32) {
        for (let x = 16; x < box.width; x += 32) {
            if (isDesktop(projectName)) {
                await page.mouse.move(box.x + x, box.y + y)
                // The canvas marks its lit node when it draws, at the next
                // frame: before it, the mark is the one of the last point.
                await page.evaluate(
                    () =>
                        new Promise<void>((done) => {
                            requestAnimationFrame(() => {
                                requestAnimationFrame(() => {
                                    done()
                                })
                            })
                        })
                )
                const focus = await canvas.getAttribute('data-graph-focus')
                if (focus === null || focus === '0') continue
                await canvas.click({ position: { x, y } })
                await expect(card).toBeVisible()
                return { x, y }
            }
            await canvas.tap({ position: { x, y } })
            if (await card.isVisible()) return { x, y }
        }
    }
    throw new Error('no neighbor on the canvas')
}

test.describe('the layout', () => {
    for (const type of PAGE_TYPES) {
        test(`${type}: no sideways scroll, nothing outside the screen`, async ({ page }) => {
            await openPage(page, type, 'dark')
            expect(await outsideTheScreen(page)).toEqual([])
        })
    }
})

test.describe('the folders button of the header (issue 205)', () => {
    test('shows on a tablet and a desktop; a phone has the menu button at the left instead, and the whole site name on one line', async ({
        page
    }, info) => {
        await openPage(page, 'home', 'light')
        const link = page.locator('header [data-folders-link]')
        const menu = page.locator('header [data-folders-menu]')
        if (info.project.name.endsWith('-phone')) {
            await expect(link).toBeHidden()
            // Issue 252 (R154): the menu button at the left, and nothing scrolls sideways.
            // Issue 286: the whole name on one line, not cut, beside a flower of 20 px.
            await expect(menu).toBeVisible()
            const name = page.locator('header .display.truncate')
            const shown = await name.evaluate((element) => ({
                cut: element.scrollWidth > element.clientWidth,
                lines: Math.round(
                    element.getBoundingClientRect().height /
                        parseFloat(getComputedStyle(element).lineHeight)
                )
            }))
            expect(shown).toEqual({ cut: false, lines: 1 })
            const flower = await page.locator('header a[href="/"] svg').boundingBox()
            expect([flower?.width, flower?.height]).toEqual([20, 20])
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
            ).toBe(true)
        } else {
            await expect(link).toBeVisible()
            await expect(menu).toBeHidden()
        }
    })
})

test.describe('the breadcrumb', () => {
    test('its items share one line: the text of the current page is centered on the links', async ({
        page
    }) => {
        await openPage(page, 'long', 'light')
        // The middle of the text itself: a box can stretch while its text stays at its top.
        const middles = await page.evaluate(() => {
            const middle = (element: Element | null): number => {
                const range = document.createRange()
                range.selectNodeContents(element ?? document.body)
                const box = range.getBoundingClientRect()
                return box.top + box.height / 2
            }
            const trail = document.querySelector('nav[aria-label="Breadcrumb"]')
            return {
                link: middle(trail?.querySelector('a') ?? null),
                current: middle(trail?.querySelector('[aria-current="page"]') ?? null)
            }
        })
        expect(Math.abs(middles.current - middles.link)).toBeLessThanOrEqual(1)
    })
})

test.describe('the cards of a list page (issue 226)', () => {
    test('the meta line sits at the bottom of each card: a row keeps it aligned with a short and a long title', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info.project.name), 'a row has one card on a phone')
        await page.clock.setFixedTime(FIXED_TIME)
        const answer = await page.goto('/-/recent/added', { waitUntil: 'load' })
        expect(answer?.status()).toBe(200)
        await settle(page)
        // The titles of the fixture vault all take one line at this size: the
        // first card gets a title of several lines, as a long real title has.
        await page
            .locator('[data-list] [data-listed-note] > :first-child')
            .first()
            .evaluate((title) => {
                title.textContent = `${title.textContent} `.repeat(6).trim()
            })
        const rows = await page.evaluate(() => {
            const found = new Map<number, { title: number; meta: number }[]>()
            for (const card of document.querySelectorAll('[data-list] [data-listed-note]')) {
                const title = card.firstElementChild
                const meta = card.lastElementChild
                if (title === null || meta === null || title === meta) continue
                const top = Math.round(card.getBoundingClientRect().top)
                const row = found.get(top) ?? []
                row.push({
                    title: title.getBoundingClientRect().height,
                    meta: meta.getBoundingClientRect().bottom
                })
                found.set(top, row)
            }
            return [...found.values()].filter((row) => row.length > 1)
        })
        // A row where one title takes more lines than another: the case to check.
        const mixed = rows.filter((row) => {
            const heights = row.map((card) => card.title)
            return Math.max(...heights) - Math.min(...heights) > 4
        })
        expect(mixed.length).toBeGreaterThan(0)
        for (const row of rows) {
            const bottoms = row.map((card) => card.meta)
            expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThanOrEqual(1)
        }
    })
})

/**
 * The control that gives the next mode, found by its role and its name: the
 * mode button of the header, or, on a phone (issue 138), the radio of that
 * mode in the panel of the Appearance button, which opens first.
 */
async function modeSwitch(
    page: Page,
    next: 'light' | 'dark'
): Promise<ReturnType<Page['getByRole']>> {
    const button = page.getByRole('button', { name: `Switch to the ${next} mode` })
    const appearance = page.getByRole('button', { name: 'Appearance' })
    if (await button.isVisible()) return button
    await expect(appearance).toBeVisible()
    await appearance.click()
    const radio = page
        .getByRole('group', { name: 'Mode' })
        .getByRole('radio', { name: next === 'light' ? 'Light' : 'Dark' })
    await expect(radio).toBeVisible()
    return radio
}

test.describe('the switch of the mode', () => {
    test('a click changes the mode, and the page keeps the choice', async ({ page }) => {
        await openPage(page, 'short', 'dark')
        const root = page.locator('html')
        await expect(root).toHaveAttribute('data-theme', 'dark')
        await (await modeSwitch(page, 'light')).click()
        await expect(root).toHaveAttribute('data-theme', 'light')
        expect(await page.evaluate(() => localStorage.getItem('mode'))).toBe('light')
        // The choice wins over the mode of the system, also on another page.
        await page.goto(PAGES.home)
        await expect(root).toHaveAttribute('data-theme', 'light')
        await (await modeSwitch(page, 'dark')).click()
        await expect(root).toHaveAttribute('data-theme', 'dark')
        await page.reload()
        await expect(root).toHaveAttribute('data-theme', 'dark')
    })

    test('with no choice, the page follows the mode of the system', async ({ page }) => {
        await openPage(page, 'short', 'light')
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
        await page.emulateMedia({ colorScheme: 'dark' })
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    })
})

test.describe('the properties panel', () => {
    test('a click and the key p open and close it', async ({ page }, info) => {
        test.skip(
            !isDesktop(info.project.name),
            'a phone has the sheet: see "the sheets of a phone"'
        )
        await openPage(page, 'person', 'dark')
        const panel = page.locator('[data-properties]')
        const summary = panel.locator('> summary')
        await expect(panel).not.toHaveAttribute('open')
        await summary.click()
        await expect(panel).toHaveAttribute('open', '')
        await expect(panel.locator('dl')).toBeVisible()
        await summary.click()
        await expect(panel).not.toHaveAttribute('open')
        await page.locator('h1').first().click()
        await page.keyboard.press('p')
        await expect(panel).toHaveAttribute('open', '')
        await page.keyboard.press('p')
        await expect(panel).not.toHaveAttribute('open')
    })

    test('it keeps no choice: it is closed at each load, and the old stored choice goes', async ({
        page
    }, info) => {
        await openPage(page, 'person', 'dark')
        await page.evaluate(() => {
            localStorage.setItem('properties', 'open')
        })
        const panel = page.locator('[data-properties]')
        if (isDesktop(info.project.name)) await panel.locator('> summary').click()
        else await chooseInMore(page, 'Properties')
        await expect(panel).toHaveAttribute('open', '')
        await page.reload()
        await expect(panel).not.toHaveAttribute('open')
        expect(await page.evaluate(() => localStorage.getItem('properties'))).toBeNull()
    })
})

// The reader mode of a note page (issue 4, R109): a style switch on the same HTML.
test.describe('the reader mode', () => {
    test('the toggle and the key r keep the header, the title, the dates, the text, the outline and the related content, on every note page', async ({
        page
    }, info) => {
        await openPage(page, 'long', 'dark')
        const root = page.locator('html')
        const toggle = page.locator('[data-reader-toggle="band"]')
        const header = page.locator('[data-reader-toggle="header"]')
        await expect(toggle).toHaveAttribute('aria-pressed', 'false')
        await expect(header).toBeHidden()
        // A phone has the reader mode in the More sheet, not in the row (issue 187).
        const turnOn = async (): Promise<void> => {
            if (isDesktop(info.project.name)) await toggle.click()
            else await chooseInMore(page, 'Reader mode')
        }
        await turnOn()
        await expect(root).toHaveAttribute('data-reader', 'on')
        await expect(toggle).toHaveAttribute('aria-pressed', 'true')
        for (const selector of ['body > footer', '[data-type-badge]']) {
            await expect(page.locator(selector)).toBeHidden()
        }
        // The header stays (R109); on a phone it holds a second toggle.
        await expect(page.locator('.site-header')).toBeVisible()
        if (isDesktop(info.project.name)) await expect(header).toBeHidden()
        else await expect(header).toHaveAttribute('aria-pressed', 'true')
        await expect(page.locator('[data-note-title]')).toBeVisible()
        await expect(page.locator('.title-band time').first()).toBeVisible()
        await expect(page.locator('[data-reader-end]')).toBeVisible()
        // On a phone the outline keeps its item of the More sheet, and the properties lose theirs (issue 141).
        if (isDesktop(info.project.name)) {
            await expect(page.locator('[data-outline="rail"]')).toBeVisible()
        } else {
            await openMore(page)
            await expect(page.locator('[data-sheet-button="outline"]')).toBeVisible()
            await expect(page.locator('[data-sheet-button="properties"]')).toBeHidden()
            await page.keyboard.press('Escape')
            await expect(page.locator('#more-sheet')).toBeHidden()
        }
        // The mode holds on another note page from its first paint, and leaves the parts there.
        await page.goto(PAGES.short)
        await expect(root).toHaveAttribute('data-reader', 'on')
        await expect(page.locator('[data-properties]')).toBeHidden()
        // The related content stays (decision of the author of 2026-12-11): a
        // reader who reads in the reader mode still wants the notes around this one.
        // "Part of" and "Read next" stay too (R213).
        const around = [
            '[data-note-lead]',
            '[data-read-next]',
            '[data-related]',
            '[data-backlinks]'
        ]
        for (const selector of around) {
            await expect(page.locator(selector), selector).toBeVisible()
        }
        // They and the end line take the width of the text.
        const right = (selector: string) =>
            page
                .locator(selector)
                .evaluate((node) => Math.round(node.getBoundingClientRect().right))
        const text = await right('.note-text')
        for (const selector of ['[data-reader-end]', ...around]) {
            expect(Math.abs((await right(selector)) - text), selector).toBeLessThanOrEqual(1)
        }
        await page.locator('[data-note-title]').click()
        await page.keyboard.press('r')
        await expect(root).not.toHaveAttribute('data-reader', 'on')
        if (isDesktop(info.project.name)) {
            await expect(page.locator('[data-properties]')).toBeVisible()
        } else {
            await openMore(page)
            await expect(page.locator('[data-sheet-button="properties"]')).toBeVisible()
            await page.keyboard.press('Escape')
        }
        expect(await page.evaluate(() => localStorage.getItem('reader'))).toBeNull()
        // On a phone the toggle of the header leaves the mode with no scroll back to the title.
        if (!isDesktop(info.project.name)) {
            await turnOn()
            await page.evaluate(() => {
                scrollTo(0, 2000)
            })
            await expect(header).toBeInViewport()
            await header.click()
            await expect(root).not.toHaveAttribute('data-reader', 'on')
        }
    })

    test('the palette turns it on and off, and r typed in the field of the palette is text', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        const root = page.locator('html')
        const field = page.locator('dialog [role="combobox"]')
        // The full text answers after a pause and draws the list again, with its
        // rows above the commands: a click in that time lands on no row (issue
        // 256). The list is no longer busy once the last answer is drawn.
        const choose = async (name: RegExp): Promise<void> => {
            const list = page.locator('dialog [role="listbox"]')
            await expect(list).toHaveAttribute('aria-busy', 'false')
            await page.getByRole('option', { name }).click()
        }
        await page.locator('[data-note-title]').click()
        await page.keyboard.press('/')
        await expect(field).toBeFocused()
        await page.keyboard.type('r')
        await expect(field).toHaveValue('r')
        await expect(root).not.toHaveAttribute('data-reader', 'on')
        await page.keyboard.type('eader mode')
        await choose(/Turn on the reader mode/u)
        await expect(root).toHaveAttribute('data-reader', 'on')
        await page.keyboard.press('/')
        await expect(field).toBeFocused()
        await page.keyboard.type('reader mode')
        await choose(/Turn off the reader mode/u)
        await expect(root).not.toHaveAttribute('data-reader', 'on')
    })

    test('the settings change the text and hold; the panel closes on Escape and outside', async ({
        page
    }, info) => {
        await openPage(page, 'long', 'light')
        const desktop = isDesktop(info.project.name)
        if (desktop) await page.locator('[data-reader-toggle="band"]').click()
        else await chooseInMore(page, 'Reader mode')
        // On a phone the settings are an item of the More sheet; the button of the row is hidden.
        const button = page.locator('[data-reader-settings]')
        const open = async (): Promise<void> => {
            if (desktop) await button.click()
            else await chooseInMore(page, 'Reader settings')
        }
        const panel = page.getByRole('group', { name: 'Reader settings' })
        const text = page.locator('[data-note-body]')
        const size = (): Promise<string> =>
            text.evaluate((element) => getComputedStyle(element).fontSize)
        await open()
        await expect(panel).toBeVisible()
        await expect(button).toHaveAttribute('aria-expanded', 'true')
        await expect(panel.getByRole('radio', { name: 'Sans' })).toBeFocused()
        // Every control of the panel is 44 px at least on a phone (DES-11).
        if (!isDesktop(info.project.name)) {
            for (const control of await panel.locator('button, label').all()) {
                const box = await control.boundingBox()
                expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
                expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
            }
        }
        expect(await size()).toBe('18px')
        await panel.getByRole('button', { name: 'Larger text' }).click()
        expect(await size()).toBe('20px')
        await panel.getByRole('radio', { name: 'Serif' }).check()
        expect(await text.evaluate((element) => getComputedStyle(element).fontFamily)).toContain(
            'serif'
        )
        await page.keyboard.press('Escape')
        await expect(panel).toBeHidden()
        if (desktop) await expect(button).toBeFocused()
        await open()
        await expect(panel).toBeVisible()
        await page.locator('[data-note-title]').click()
        await expect(panel).toBeHidden()
        await page.reload()
        await expect(page.locator('html')).toHaveAttribute('data-reader-size', '20')
        expect(await size()).toBe('20px')
    })
})

// Issue 257: the full text answers late and draws the list again. A
// press held on a row holds that drawing until its click, so the row stays
// under the pointer or the finger, and the click opens it.
test.describe('a press on a row of the palette while the full text arrives', () => {
    /**
     * The palette of a note page with "text" in its field: the command of the
     * reader mode (its keyword) shows under the titles and the notes of the full
     * text. The reader asks for the full text with its row (issue 275). The
     * files of the full-text index wait until `answer()`, so the full text
     * comes during the press; the titles are drawn before it starts.
     * `answer()` lets the files go and ends when they all came: the page shows
     * nothing of an answer that waits for a press, so the test watches the files.
     */
    async function heldPalette(
        page: Page
    ): Promise<{ row: Locator; list: Locator; answer: () => Promise<void> }> {
        let open = (): void => undefined
        const held = new Promise<void>((resolve) => {
            open = resolve
        })
        const FULL_TEXT_FILES = '/-/search/pagefind/'
        let loading = 0
        let asked = 0
        let changed = Date.now()
        const count = (step: number) => (request: { url(): string }) => {
            if (!request.url().includes(FULL_TEXT_FILES)) return
            loading += step
            if (step > 0) asked += 1
            changed = Date.now()
        }
        page.on('request', count(1))
        page.on('requestfinished', count(-1))
        page.on('requestfailed', count(-1))
        await page.route(`**${FULL_TEXT_FILES}**`, async (route) => {
            await held
            await route.continue()
        })
        const answer = async (): Promise<void> => {
            open()
            // No file of the full text in flight, and none asked for in half a second.
            await expect
                .poll(() => loading === 0 && Date.now() - changed >= 500, { intervals: [100] })
                .toBe(true)
        }
        await openPage(page, 'short', 'dark')
        await page.locator('[data-note-title]').click()
        await page.keyboard.press('/')
        const field = page.locator('dialog [role="combobox"]')
        await expect(field).toBeFocused()
        // One query: the title answer of a shorter query cannot come later.
        await field.fill('text')
        const list = page.locator('dialog [role="listbox"]')
        await expect(
            page.getByRole('option', { name: /Headings with the same text/u })
        ).toBeVisible()
        const row = page.getByRole('option', { name: /Turn on the reader mode/u })
        await expect(row).toBeVisible()
        await page.getByRole('option', { name: TEXT_ROW }).click()
        await expect(list).toHaveAttribute('aria-busy', 'true')
        // The first file of the full text waits.
        await expect.poll(() => asked).toBeGreaterThan(0)
        return { row, list, answer }
    }

    /** True when the engine can hold a finger on the screen (Chromium, through its protocol). */
    function canHoldFinger(page: Page): boolean {
        return page.context().browser()?.browserType().name() === 'chromium'
    }

    /** A finger on the middle of the row, held until `lift()` or `cancel()`. */
    async function holdFinger(
        page: Page,
        row: Locator
    ): Promise<{ lift: () => Promise<void>; cancel: () => Promise<void> }> {
        const box = await row.boundingBox()
        if (box === null) throw new Error('no row')
        const session = await page.context().newCDPSession(page)
        await session.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
        })
        const end = async (type: 'touchEnd' | 'touchCancel'): Promise<void> => {
            await session.send('Input.dispatchTouchEvent', { type, touchPoints: [] })
            await session.detach()
        }
        return { lift: () => end('touchEnd'), cancel: () => end('touchCancel') }
    }

    /** True while the element is still in the page: the list did not draw it again. */
    async function still(row: Locator): Promise<() => Promise<boolean>> {
        const pressed = await row.elementHandle()
        return () => pressed.evaluate((element) => element.isConnected)
    }

    test('a click or a tap on the row opens it', async ({ page }, info) => {
        const desktop = isDesktop(info.project.name)
        test.skip(!desktop && !canHoldFinger(page), 'a held finger: Chromium only')
        const { row, list, answer } = await heldPalette(page)
        const box = await row.boundingBox()
        if (box === null) throw new Error('no row')
        const inPlace = await still(row)
        let finger: Awaited<ReturnType<typeof holdFinger>> | undefined
        if (desktop) {
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
            await page.mouse.down()
        } else {
            finger = await holdFinger(page, row)
        }
        await answer()
        // The list, its busy state and its count wait for the click.
        await expect(list).toHaveAttribute('aria-busy', 'true')
        expect(await inPlace()).toBe(true)
        expect(await row.boundingBox()).toEqual(box)
        if (finger === undefined) await page.mouse.up()
        else await finger.lift()
        await expect(page.locator('html')).toHaveAttribute('data-reader', 'on')
    })

    test('a press that ends with no click still shows the full text', async ({ page }, info) => {
        const desktop = isDesktop(info.project.name)
        test.skip(!desktop && !canHoldFinger(page), 'a held finger: Chromium only')
        const { row, list, answer } = await heldPalette(page)
        const inPlace = await still(row)
        if (desktop) {
            // The pointer leaves the list with the button held, to the field.
            await row.hover()
            await page.mouse.down()
            await answer()
            await expect(list).toHaveAttribute('aria-busy', 'true')
            expect(await inPlace()).toBe(true)
            await page.locator('dialog [role="combobox"]').hover()
            await expect.poll(inPlace).toBe(false)
            await page.mouse.up()
        } else {
            // The browser cancels the press of the finger (a scroll takes it).
            const finger = await holdFinger(page, row)
            await answer()
            await expect(list).toHaveAttribute('aria-busy', 'true')
            expect(await inPlace()).toBe(true)
            await finger.cancel()
            await expect.poll(inPlace).toBe(false)
        }
        await expect(list).toHaveAttribute('aria-busy', 'false')
        await expect(page.locator('html')).not.toHaveAttribute('data-reader', 'on')
        await expect(page.locator('dialog.palette')).toHaveAttribute('open', '')
    })
})

// Issue 275 (R194): the titles come as the reader types; the full text loads
// when the reader asks for it, or when no title matches.
test.describe('the titles first, the full text when it is wanted (issue 275)', () => {
    /** The addresses of the files of the full text that the page asked for. */
    function fullTextRequests(page: Page): string[] {
        const asked: string[] = []
        page.on('request', (request) => {
            if (request.url().includes('/-/search/pagefind/')) asked.push(request.url())
        })
        return asked
    }

    /** Opens the palette of a note page and types the query. */
    async function paletteWith(page: Page, query: string): Promise<Locator> {
        await openPage(page, 'short', 'dark')
        await page.locator('[data-note-title]').click()
        await page.keyboard.press('/')
        const palette = page.locator('dialog.palette')
        await expect(palette.locator('[role="combobox"]')).toBeFocused()
        await palette.locator('[role="combobox"]').fill(query)
        return palette
    }

    /** A click of the mouse, or a tap of the finger on a phone. */
    async function press(target: Locator, projectName: string): Promise<void> {
        if (isDesktop(projectName)) await target.click()
        else await target.tap()
    }

    test('the palette shows the titles and loads no full text until its row is used', async ({
        page
    }, info) => {
        const asked = fullTextRequests(page)
        const palette = await paletteWith(page, 'text')
        await expect(
            palette.getByRole('option', { name: /Headings with the same text/u })
        ).toBeVisible()
        const row = palette.getByRole('option', { name: TEXT_ROW })
        await expect(row).toBeVisible()
        // The line counts the titles when the pause is over.
        await expect(palette.locator('.palette-status')).toHaveText(/^\d+ titles?$/u)
        expect(asked).toEqual([])
        await press(row, info.project.name)
        await expect(palette.locator('.palette-status')).toContainText(
            'with these words in the text'
        )
        await expect(row).toBeHidden()
        await expect(palette).toHaveAttribute('open', '')
        expect(asked.length).toBeGreaterThan(0)
        expect(await outsideTheScreen(page)).toEqual([])
    })

    test('Enter on the row of the palette runs the full text', async ({ page }) => {
        const palette = await paletteWith(page, 'text')
        const titles = palette.getByRole('group', { name: 'Titles' }).getByRole('option')
        await expect(titles.first()).toBeVisible()
        const count = await titles.count()
        for (let step = 0; step < count; step += 1) await page.keyboard.press('ArrowDown')
        const row = palette.getByRole('option', { name: TEXT_ROW })
        await expect(row).toHaveAttribute('aria-selected', 'true')
        await page.keyboard.press('Enter')
        await expect(palette.locator('.palette-status')).toContainText(
            'with these words in the text'
        )
        await expect(row).toBeHidden()
        await expect(palette).toHaveAttribute('open', '')
    })

    test('the palette starts the full text by itself when no title matches', async ({ page }) => {
        const palette = await paletteWith(page, TEXT_ONLY)
        await expect(palette.locator('.palette-status')).toContainText(
            'with these words in the text'
        )
        await expect(palette.getByRole('group', { name: 'Titles' })).toHaveCount(0)
        await expect(palette.getByRole('option', { name: TEXT_ROW })).toBeHidden()
    })

    test('the search page: the titles as the reader types, then the button or Enter', async ({
        page
    }, info) => {
        const asked = fullTextRequests(page)
        await page.goto('/-/search')
        const field = page.locator('[data-search-input]')
        const status = page.locator('[data-search-status]')
        const button = page.getByRole('button', { name: TEXT_ROW })
        await field.fill('text')
        await expect(status).toHaveText(/^\d+ titles?$/u)
        expect(asked).toEqual([])
        await press(button, info.project.name)
        await expect(status).toContainText('with these words in the text')
        await expect(button).toBeHidden()
        await field.fill('heading')
        await expect(status).toHaveText(/^\d+ titles?$/u)
        await expect(page.locator('[data-search-text]')).toBeHidden()
        await field.press('Enter')
        await expect(status).toContainText('with these words in the text')
        expect(await outsideTheScreen(page)).toEqual([])
    })

    test('the search page with a query in its address runs the full text', async ({ page }) => {
        await page.goto('/-/search?q=text')
        await expect(page.locator('[data-search-status]')).toContainText(
            'with these words in the text'
        )
    })
})

test.describe('the outline', () => {
    test('it folds on a phone and is a rail on a desktop, and its link leads to the heading', async ({
        page
    }, info) => {
        await openPage(page, 'long', 'dark')
        let outline
        if (isDesktop(info.project.name)) {
            await expect(page.locator('[data-outline="fold"]')).toBeHidden()
            outline = page.locator('[data-outline="rail"]')
        } else {
            // A phone: an item of the More sheet opens the folding block as a sheet (issues 141 and 187).
            await expect(page.locator('[data-outline="rail"]')).toBeHidden()
            const fold = page.locator('[data-outline="fold"]')
            await expect(fold).toBeHidden()
            await chooseInMore(page, 'On this page')
            await expect(fold).toHaveAttribute('open', '')
            await expect(fold).toBeVisible()
            outline = fold
        }
        const link = outline.locator('a').nth(2)
        await expect(link).toBeVisible()
        const href = await link.getAttribute('href')
        expect(href).toMatch(/^#/u)
        await link.click()
        await expect(page).toHaveURL(
            new RegExp(`${(href ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u')
        )
        const id = decodeURIComponent((href ?? '#').slice(1))
        await expect.poll(() => inTheScreen(page, `[id="${id.replace(/"/gu, '\\"')}"]`)).toBe(true)
        // The link closes the sheet of a phone.
        if (!isDesktop(info.project.name)) await expect(outline).toBeHidden()
    })
})

// Issue 141 (R111): on a phone, the properties panel and the outline are
// sheets that two items of the More sheet open; the text starts right
// under the title band. A tablet and a desktop keep the blocks and the rails.
test.describe('the sheets of a phone', () => {
    test('the folding blocks leave the column, and the text starts under the title band', async ({
        page
    }, info) => {
        await openPage(page, 'long', 'dark')
        const outline = page.getByRole('button', { name: 'On this page' })
        const properties = page.getByRole('button', { name: 'Properties', exact: true })
        if (isDesktop(info.project.name)) {
            await expect(outline).toBeHidden()
            await expect(properties).toBeHidden()
            return
        }
        await expect(page.locator('[data-properties]')).toBeHidden()
        await expect(page.locator('[data-outline="fold"]')).toBeHidden()
        // The header holds Share and More only; the items are in the sheet of More.
        await expect(page.locator('[data-note-actions] > :is(a, button):visible')).toHaveCount(2)
        await openMore(page)
        await expect(outline).toBeVisible()
        for (const button of [outline, properties]) {
            const box = await button.boundingBox()
            expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
            expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
        }
        await page.keyboard.press('Escape')
        const gap = await page.evaluate(() => {
            const band = document.querySelector('.title-band')?.getBoundingClientRect().bottom ?? 0
            const text =
                document.querySelector('[data-note-body]')?.getBoundingClientRect().top ?? 0
            return text - band
        })
        expect(gap).toBeLessThanOrEqual(48)
        // The dates hold one line, under the title on a phone.
        const dates = page.locator('[data-note-dates]')
        expect((await dates.boundingBox())?.height ?? 99).toBeLessThan(28)
    })

    test('the properties open as a sheet, and close on Escape, the key p and a tap outside', async ({
        page
    }, info) => {
        test.skip(isDesktop(info.project.name), 'a desktop has the right rail')
        await openPage(page, 'person', 'dark')
        const button = page.locator('[data-sheet-button="properties"]')
        const more = page.getByRole('button', { name: 'More actions' })
        const open = (): Promise<void> => chooseInMore(page, 'Properties')
        const sheet = page.locator('[data-sheet="properties"]')
        const panel = page.locator('[data-properties]')
        await expect(button).toHaveAttribute('aria-expanded', 'false')
        await open()
        await expect(sheet).toBeVisible()
        await expect(panel).toHaveAttribute('open', '')
        await expect(button).toHaveAttribute('aria-expanded', 'true')
        await expect(panel.locator('> summary')).toBeFocused()
        expect(await sheet.evaluate((element) => getComputedStyle(element).position)).toBe('fixed')
        // Opening the sheet scrolls nothing.
        expect(await page.evaluate(() => scrollY)).toBe(0)
        await page.keyboard.press('Escape')
        await expect(sheet).toBeHidden()
        await expect(panel).not.toHaveAttribute('open')
        // The button is an item of the sheet of More, closed: the focus goes to More.
        await expect(more).toBeFocused()
        await page.keyboard.press('p')
        await expect(sheet).toBeVisible()
        await page.keyboard.press('p')
        await expect(sheet).toBeHidden()
        await expect(more).toBeFocused()
        await open()
        await expect(sheet).toBeVisible()
        // It fills the screen (issue 253): its Close button closes it.
        expect(await sheet.boundingBox()).toEqual({
            x: 0,
            y: 0,
            ...(page.viewportSize() ?? { width: 0, height: 0 })
        })
        await sheet.getByRole('button', { name: 'Close the properties' }).click()
        await expect(sheet).toBeHidden()
        await expect(more).toBeFocused()
        // Its summary closes it too, and the page loads with it closed.
        await open()
        await panel.locator('> summary').click()
        await expect(sheet).toBeHidden()
        await expect(more).toBeFocused()
        await open()
        await page.reload()
        await expect(sheet).toBeHidden()
    })

    // Issue 253: a sheet fills the screen; Back closes it and leaves the reader on the note, and
    // Close and Escape leave no entry in the history.
    test('Back closes a sheet, and Close leaves no entry in the history', async ({
        page
    }, info) => {
        test.skip(isDesktop(info.project.name), 'a desktop has the rails')
        await openPage(page, 'home', 'dark')
        await page.goto(PAGES.short)
        const sheet = page.locator('[data-sheet="graph"]')
        await chooseInMore(page, 'Local graph')
        await expect(sheet).toBeVisible()
        // The picture fills the height under the title bar.
        await page.locator('[data-local-graph][data-graph-ready]').waitFor()
        const stage = await sheet.locator('.local-graph-stage').boundingBox()
        expect(stage?.height ?? 0).toBeGreaterThan((page.viewportSize()?.height ?? 0) - 140)
        await page.evaluate(() => {
            history.back()
        })
        await expect(sheet).toBeHidden()
        expect(page.url()).toContain(PAGES.short)
        await expect(page.getByRole('button', { name: 'More actions' })).toBeFocused()
        await chooseInMore(page, 'Local graph')
        await sheet.getByRole('button', { name: 'Close the local graph' }).click()
        await expect(sheet).toBeHidden()
        await page.goBack()
        await expect(page).toHaveURL((url) => url.pathname === PAGES.home)
    })

    test('the command of the palette opens the sheet of the properties', async ({ page }, info) => {
        test.skip(isDesktop(info.project.name), 'a desktop has the right rail')
        await openPage(page, 'person', 'dark')
        await page.locator('[data-note-title]').click()
        await page.keyboard.press('/')
        await expect(page.locator('dialog [role="combobox"]')).toBeFocused()
        await page.keyboard.type('properties')
        // The full text draws the list again after a pause (issue 256): wait for it.
        await expect(page.locator('dialog [role="listbox"]')).toHaveAttribute('aria-busy', 'false')
        await page.getByRole('option', { name: /properties of this note/u }).click()
        await expect(page.locator('[data-sheet="properties"]')).toBeVisible()
        await expect(page.locator('[data-properties] > summary')).toBeFocused()
    })

    test('the sheet of the outline is over the newsletter bar, and the reader mode closes it', async ({
        page
    }, info) => {
        test.skip(isDesktop(info.project.name), 'a desktop has the left rail')
        await openPage(page, 'long', 'dark')
        const newsletter = page.locator('aside.newsletter-bar')
        await page.evaluate(() => {
            scrollTo(0, document.documentElement.scrollHeight * 0.6)
        })
        await expect(newsletter).toBeVisible()
        await page.locator('[data-section-bar]').click()
        const sheet = page.locator('[data-sheet="outline"]')
        await expect(sheet).toBeVisible()
        // The last row of the sheet, scrolled into its view, is not under the bar.
        const last = sheet.locator('a').last()
        await last.evaluate((element) => {
            element.scrollIntoView({ block: 'end' })
        })
        expect(
            await last.evaluate((element) => {
                const box = element.getBoundingClientRect()
                const top = document.elementFromPoint(box.left + 4, box.top + box.height / 2)
                return top !== null && element.contains(top)
            })
        ).toBe(true)
        await page.keyboard.press('r')
        await expect(page.locator('html')).toHaveAttribute('data-reader', 'on')
        await expect(sheet).toBeHidden()
        await expect(page.locator('[data-sheet-button="outline"]')).toHaveAttribute(
            'aria-expanded',
            'false'
        )
    })

    test('a focus that leaves the sheet of the outline closes it', async ({ page }, info) => {
        test.skip(isDesktop(info.project.name), 'a desktop has the left rail')
        await openPage(page, 'long', 'dark')
        const button = page.locator('[data-sheet-button="outline"]')
        const sheet = page.locator('[data-sheet="outline"]')
        await chooseInMore(page, 'On this page')
        await expect(sheet).toBeVisible()
        // Firefox gives the focus to a box that scrolls: a focus moved by script, not by Tab.
        const share = page.getByRole('button', { name: 'Share', exact: true })
        await share.focus()
        await expect(sheet).toBeHidden()
        await expect(share).toBeFocused()
        await expect(button).toHaveAttribute('aria-expanded', 'false')
    })
})

// Issue 52 (GRAPH-01 to GRAPH-03, PAGE-06, R115): the global graph and the
// local graph of a note, on a phone as on a desktop.
test.describe('the graph', () => {
    test('opens from the button of the header and with g then g', async ({ page }, info) => {
        await openPage(page, 'short', 'dark')
        await expect(page.getByRole('banner').getByRole('link', { name: 'Graph' })).toHaveAttribute(
            'href',
            '/-/graph'
        )
        test.skip(!isDesktop(info.project.name), 'a phone has no keyboard')
        await page.locator('[data-note-title]').click()
        await page.keyboard.press('g')
        await page.keyboard.press('g')
        await page.waitForURL(/\/-\/graph$/u)
        await page.locator('[data-graph-ready]').waitFor({ state: 'attached' })
    })

    test('takes the screen under the header and the breadcrumb, with its controls under the picture', async ({
        page
    }) => {
        await openPage(page, 'graph', 'dark')
        const boxes = await page.evaluate(() => {
            const box = (selector: string): DOMRect | undefined =>
                document.querySelector(selector)?.getBoundingClientRect()
            return {
                header: box('header')?.bottom ?? 0,
                breadcrumb: box('.graph-breadcrumb'),
                canvas: box('[data-graph-canvas]'),
                bar: box('.graph-bar'),
                width: Math.round(box('main')?.width ?? 0),
                height: innerHeight
            }
        })
        // The breadcrumb (NAV-08) is a row of the stage, between the header and the picture.
        expect(Math.round(boxes.breadcrumb?.top ?? -1)).toBe(Math.round(boxes.header))
        expect(Math.round(boxes.canvas?.top ?? -1)).toBe(Math.round(boxes.breadcrumb?.bottom ?? 0))
        expect(Math.round(boxes.canvas?.width ?? 0)).toBe(boxes.width)
        expect(Math.round(boxes.canvas?.bottom ?? 0)).toBeLessThanOrEqual(
            Math.round(boxes.bar?.top ?? 0)
        )
        expect(Math.round(boxes.bar?.bottom ?? 0)).toBeLessThanOrEqual(boxes.height)
    })

    test('the search selects a note, shows its card and gives it the focus', async ({ page }) => {
        await openPage(page, 'graph', 'dark')
        await page.locator('[data-graph-search]').fill('Rain barrel')
        await page.locator('.graph-answer').first().click()
        const link = page.locator('[data-graph-card-link]')
        await expect(link).toBeVisible()
        await expect(link).toBeFocused()
        await expect(link).toHaveAttribute('href', '/10+Garden/Rain+barrel')
        await page.locator('[data-graph-card-close]').click()
        await expect(page.locator('[data-graph-card]')).toBeHidden()
    })

    test('a tap or a click on a node shows its card', async ({ page }) => {
        await openPage(page, 'graph', 'dark')
        await page.locator('[data-graph-search]').fill('Rain barrel')
        await page.locator('.graph-answer').first().click()
        await page.locator('[data-graph-card-close]').click()
        // The note is in the middle of the picture now.
        const canvas = page.locator('[data-graph-canvas]')
        const box = await canvas.boundingBox()
        if (box === null) throw new Error('no canvas')
        await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } })
        await expect(page.locator('[data-graph-card-link]')).toHaveText('Rain barrel')
    })

    test('the filters and the reset change what the graph shows', async ({ page }) => {
        await openPage(page, 'graph', 'dark')
        const status = page.locator('[data-graph-status]')
        const all = await status.textContent()
        // The panel is the legend: open from the first view on a wide screen (issue 152).
        const filters = page.locator('[data-graph-filters]')
        if ((await filters.getAttribute('open')) === null) {
            await page.locator('[data-graph-filters] > summary').click()
        }
        await page.locator('input[data-graph-family][value="others"]').uncheck()
        await expect(status).not.toHaveText(all ?? '')
        await page.locator('[data-graph-reset]').click()
        await expect(status).toHaveText(all ?? '')
    })

    test('the local graph opens with its button, its key or its summary, and draws its neighbors', async ({
        page
    }, info) => {
        await openPage(page, 'short', 'dark')
        const block = page.locator('[data-local-graph]')
        if (isDesktop(info.project.name)) {
            await page.locator('[data-note-title]').click()
            await page.keyboard.press('l')
        } else {
            await chooseInMore(page, 'Local graph')
            expect(await block.evaluate((element) => getComputedStyle(element).position)).toBe(
                'fixed'
            )
        }
        await expect(block).toHaveAttribute('open', '')
        await page.locator('[data-local-graph][data-graph-ready]').waitFor()
        await expect(block.locator('[data-graph-neighbors] a').first()).toBeVisible()
        // The neighbor list is under the picture.
        const canvas = await block.locator('canvas').boundingBox()
        const list = await block.locator('[data-graph-neighbors]').boundingBox()
        expect((list?.y ?? 0) >= (canvas?.y ?? 0) + (canvas?.height ?? 0) - 1).toBe(true)
    })
    // Issue 150 (R122): a pointer over a node, or a tap on it, lights its links
    // and its neighbors; the canvas names the lit node for the tests.
    test('Escape and the whole graph take the selection and its card away', async ({ page }) => {
        await openPage(page, 'graph', 'dark')
        const canvas = page.locator('[data-graph-canvas]')
        const card = page.locator('[data-graph-card]')
        for (const way of ['Escape', '0']) {
            await page.locator('[data-graph-search]').fill('Rain barrel')
            await page.locator('.graph-answer').first().click()
            await expect(card).toBeVisible()
            await canvas.focus()
            await page.keyboard.press(way)
            await expect(card).toBeHidden()
            await expect(canvas).not.toHaveAttribute('data-graph-focus')
        }
    })

    test('a pointer over a node or a tap on it lights its neighborhood', async ({ page }, info) => {
        await openPage(page, 'graph', 'dark')
        await page.locator('[data-graph-search]').fill('Rain barrel')
        await page.locator('.graph-answer').first().click()
        await page.locator('[data-graph-card-close]').click()
        const canvas = page.locator('[data-graph-canvas]')
        await expect(canvas).not.toHaveAttribute('data-graph-focus')
        const box = await canvas.boundingBox()
        if (box === null) throw new Error('no canvas')
        const middle = { x: box.width / 2, y: box.height / 2 }
        if (isDesktop(info.project.name)) {
            await page.mouse.move(box.x + middle.x, box.y + middle.y)
        } else {
            await canvas.tap({ position: middle })
        }
        await expect(canvas).toHaveAttribute('data-graph-focus', /^\d+$/u)
        expect(Number(await canvas.getAttribute('data-graph-near'))).toBeGreaterThan(0)
        if (isDesktop(info.project.name)) {
            // The pointer leaves: nothing is lit, as no node is selected.
            await page.mouse.move(0, 0)
            await expect(canvas).not.toHaveAttribute('data-graph-focus')
        }
    })

    test('the local graph zooms, shows the whole graph again, and lights a neighbor of its list', async ({
        page
    }, info) => {
        await openPage(page, 'short', 'dark')
        const block = page.locator('[data-local-graph]')
        if (isDesktop(info.project.name)) await block.locator('> summary').click()
        else await chooseInMore(page, 'Local graph')
        await page.locator('[data-local-graph][data-graph-ready]').waitFor()
        const canvas = block.locator('[data-graph-canvas]')
        const zoom = async (): Promise<number> =>
            Number(await canvas.getAttribute('data-graph-zoom'))
        const start = await zoom()
        await block.getByRole('button', { name: 'Zoom in' }).click()
        await expect.poll(zoom).toBeGreaterThan(start)
        await block.getByRole('button', { name: 'Show the whole graph' }).click()
        await expect.poll(zoom).toBeCloseTo(start, 3)
        await block.getByRole('button', { name: 'Zoom out' }).click()
        await expect.poll(zoom).toBeLessThan(start)
        if (isDesktop(info.project.name)) {
            const box = await canvas.boundingBox()
            if (box === null) throw new Error('no canvas')
            // The block fills the width of the rail, at a height that shows the rings.
            expect(box.height).toBeGreaterThanOrEqual(280)
            // A wheel over the picture scrolls the page, until a click chose the picture.
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
            const before = await zoom()
            // The page sees the wheel after the canvas: nothing prevented its scroll.
            await page.evaluate(() => {
                addEventListener('wheel', (event) => {
                    document.documentElement.dataset['wheelKept'] = String(!event.defaultPrevented)
                })
            })
            await page.mouse.wheel(0, 200)
            await expect(page.locator('html')).toHaveAttribute('data-wheel-kept', 'true')
            expect(await zoom()).toBe(before)
            await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } })
            await expect(canvas).toBeFocused()
            await page.mouse.wheel(0, -200)
            await expect.poll(zoom).toBeGreaterThan(before)
            await page.mouse.move(0, 0)
            // The focus of an entry of the list lights its node.
            await block.locator('[data-graph-neighbors] a').first().focus()
            await expect(canvas).toHaveAttribute('data-graph-focus', '1')
        } else {
            // A tap on the note in the middle lights it and its neighbors.
            await block.getByRole('button', { name: 'Show the whole graph' }).click()
            const box = await canvas.boundingBox()
            if (box === null) throw new Error('no canvas')
            await canvas.tap({ position: { x: box.width / 2, y: box.height / 2 } })
            await expect(canvas).toHaveAttribute('data-graph-focus', '0')
            expect(Number(await canvas.getAttribute('data-graph-near'))).toBe(
                await block.locator('[data-graph-neighbors] a').count()
            )
        }
    })

    // Issue 206: a tap or a click on a node shows its card and opens nothing; a
    // double click or a double tap opens its note.
    test('a double click or a double tap on a node of the graph opens its note', async ({
        page
    }, info) => {
        await openPage(page, 'graph', 'dark')
        await page.locator('[data-graph-search]').fill('Rain barrel')
        await page.locator('.graph-answer').first().click()
        await page.locator('[data-graph-card-close]').click()
        const canvas = page.locator('[data-graph-canvas]')
        const box = await canvas.boundingBox()
        if (box === null) throw new Error('no canvas')
        const middle = { x: box.width / 2, y: box.height / 2 }
        const graph = page.url()
        await pressNode(page, canvas, middle, info.project.name, 1)
        await expect(page.locator('[data-graph-card-link]')).toHaveText('Rain barrel')
        await page.waitForTimeout(700)
        expect(page.url()).toBe(graph)
        await pressNode(page, canvas, middle, info.project.name, 2)
        await page.waitForURL(/\/10\+Garden\/Rain\+barrel$/u)
    })

    test('a double click or a double tap on a neighbor of a local graph opens its note', async ({
        page
    }, info) => {
        await openPage(page, 'short', 'dark')
        const block = page.locator('[data-local-graph]')
        if (isDesktop(info.project.name)) await block.locator('> summary').click()
        else await chooseInMore(page, 'Local graph')
        await page.locator('[data-local-graph][data-graph-ready]').waitFor()
        const canvas = block.locator('[data-graph-canvas]')
        const card = block.locator('[data-graph-card]')
        const point = await neighborPoint(page, canvas, card, info.project.name)
        await expect(card).toBeVisible()
        const href = await card.locator('[data-graph-card-link]').getAttribute('href')
        if (href === null) throw new Error('no card')
        const note = page.url()
        await page.waitForTimeout(700)
        expect(page.url()).toBe(note)
        await pressNode(page, canvas, point, info.project.name, 2)
        await page.waitForURL((url) => url.href === new URL(href, note).href)
    })

    // The size of a real full screen depends on the engine and its screen: the
    // test checks the state of the button; the cover of the window is checked
    // in the next test, where the browser has no full screen.
    test('the graph goes full screen with its button, and leaves it', async ({ page }) => {
        await openPage(page, 'graph', 'dark')
        const button = page.getByRole('button', { name: 'Full screen' })
        await button.click()
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        await page.evaluate(async () => {
            if (document.fullscreenElement !== null) await document.exitFullscreen()
            else document.querySelector<HTMLElement>('[data-graph-fullscreen]')?.click()
        })
        await expect(button).toHaveAttribute('aria-pressed', 'false')
    })

    test('where the browser has no full screen, a graph covers the window and Escape leaves it', async ({
        page
    }, info) => {
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        // The box of the element against the window, and the element at the top of the header.
        const covers = async (selector: string): Promise<string> =>
            page.evaluate((selector) => {
                const element = document.querySelector(selector)
                const box = element?.getBoundingClientRect()
                const header = document.querySelector('header')?.getBoundingClientRect()
                const hit = document.elementFromPoint(innerWidth / 2, (header?.top ?? 0) + 8)
                const size = (value: number | undefined): number => Math.round(value ?? -1)
                return [
                    size(box?.top),
                    size(box?.left),
                    size(box?.width) - document.documentElement.clientWidth,
                    size(box?.height) - innerHeight,
                    element?.contains(hit) === true
                        ? 'over the header'
                        : hit?.outerHTML.slice(0, 80)
                ].join(' ')
            }, selector)
        const covered = '0 0 0 0 over the header'
        await openPage(page, 'graph', 'dark')
        const button = page.getByRole('button', { name: 'Full screen' })
        await button.click()
        await expect(page.locator('[data-graph]')).toHaveAttribute('data-graph-maximized', '')
        expect(await covers('[data-graph]')).toBe(covered)
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-graph]')).not.toHaveAttribute('data-graph-maximized')
        await expect(button).toHaveAttribute('aria-pressed', 'false')
        // The local graph of a note, from its block or its sheet: Escape leaves
        // the full screen, and the sheet stays open.
        await openPage(page, 'short', 'dark')
        const block = page.locator('[data-local-graph]')
        if (isDesktop(info.project.name)) await block.locator('> summary').click()
        else await chooseInMore(page, 'Local graph')
        await page.locator('[data-local-graph][data-graph-ready]').waitFor()
        const local = block.getByRole('button', { name: 'Full screen' })
        await local.click()
        await expect(local).toHaveAttribute('aria-pressed', 'true')
        expect(await covers('[data-graph-full]')).toBe(covered)
        await page.keyboard.press('Escape')
        await expect(local).toHaveAttribute('aria-pressed', 'false')
        await expect(block).toHaveAttribute('open', '')
    })
})

// Issue 153 (R127): the motion of the site, for a reader who accepts it. The
// other tests and the screenshots run with less motion, the setting of the
// suite, so no animation moves a picture: these check that a part that moves
// ends as it ends with none, and that the keys still work during its motion.
test.describe('the motion of the site', () => {
    /** Opens a page for a reader who accepts motion, once its late style sheet is there. */
    async function openMoving(page: Page, type: PageType): Promise<void> {
        await page.clock.setFixedTime(FIXED_TIME)
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
        await page.goto(PAGES[type], { waitUntil: 'load' })
        await settle(page)
        await page.waitForFunction(
            () => document.querySelector<HTMLLinkElement>('link[data-motion]')?.sheet != null
        )
    }

    /** Waits until no animation of the page runs, but the ones with no end. */
    async function still(page: Page): Promise<void> {
        await page.waitForFunction(() =>
            document
                .getAnimations()
                .every(
                    (animation) =>
                        animation.playState !== 'running' ||
                        animation.timeline !== document.timeline ||
                        animation.effect?.getComputedTiming().iterations === Infinity
                )
        )
    }

    test('a folding block or a sheet that opens ends where it ends with no motion', async ({
        page
    }, info) => {
        const open = async (): Promise<string> => {
            if (isDesktop(info.project.name)) {
                await page.locator('[data-properties] > summary').click()
            } else {
                await chooseInMore(page, 'Properties')
            }
            await expect(page.locator('[data-properties]')).toHaveAttribute('open', '')
            await still(page)
            return page.locator('[data-properties] dl').evaluate((element) => {
                const box = element.getBoundingClientRect()
                const style = getComputedStyle(element)
                return [box.x, box.y, box.width, box.height]
                    .map((value) => Math.round(value))
                    .concat([Number(style.opacity)])
                    .join(' ')
            })
        }
        // The page with no motion first: a second load of one address can answer 304.
        await openPage(page, 'person', 'dark')
        const atRest = await open()
        await openMoving(page, 'person')
        expect(await open()).toBe(atRest)
    })

    test('the palette opens and closes', async ({ page }, info) => {
        await openMoving(page, 'short')
        if (isDesktop(info.project.name)) await page.keyboard.press('Control+k')
        else await page.locator('[data-palette]').click()
        const palette = page.locator('dialog.palette')
        await expect(palette).toHaveAttribute('open', '')
        await expect(palette.locator('input')).toBeFocused()
        await page.keyboard.type('garden')
        await expect(palette.getByRole('option').first()).toBeVisible()
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        await expect(palette).not.toHaveAttribute('open')
        await expect(palette).toBeHidden()
        await page.locator('[data-palette]').focus()
        await page.keyboard.press('Control+k')
        await expect(palette).toHaveAttribute('open', '')
        await page.keyboard.press('Escape')
        await expect(palette).toBeHidden()
    })

    test('Escape still leaves the full screen of the graph', async ({ page }) => {
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        await openMoving(page, 'graph')
        const button = page.getByRole('button', { name: 'Full screen' })
        await button.click()
        await expect(page.locator('[data-graph]')).toHaveAttribute('data-graph-maximized', '')
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-graph]')).not.toHaveAttribute('data-graph-maximized')
        await expect(button).toHaveAttribute('aria-pressed', 'false')
    })

    test('the change of the mode reveals the new mode and keeps the choice', async ({
        page
    }, info) => {
        await openMoving(page, 'short')
        const before = await page.evaluate(() => document.documentElement.dataset['theme'])
        const after = before === 'dark' ? 'light' : 'dark'
        if (isDesktop(info.project.name)) {
            await page.locator('button[data-mode-switch]').click()
        } else {
            // A phone changes the mode in its Appearance panel.
            await page.locator('[data-appearance-button]').click()
            await page.locator(`label:has([data-mode-choice][value="${after}"])`).click()
            await expect(page.locator(`[data-mode-choice][value="${after}"]`)).toBeChecked()
        }
        await expect(page.locator('html')).toHaveAttribute('data-theme', after)
        expect(await page.evaluate(() => localStorage.getItem('mode'))).toBe(after)
        await expect(page.locator('html')).not.toHaveAttribute('data-motion-reveal')
    })
})

// Issue 299 (R213): "Part of" and "In short" are right under the title, "Read
// next" is right after the text, at every width.
test.describe('the lead and "Read next" of a note page', () => {
    /** A book with a description that its text does not hold. */
    const DESCRIBED = '/20+Library/20.04+Books/Seeds+of+Time+(Book)'

    for (const width of [320, 390, 768, 1280]) {
        test(`keep their place at ${String(width)} px, and move nothing`, async ({
            page
        }, info) => {
            // Firefox and WebKit report no layout shift: their list stays empty.
            await page.addInitScript(() => {
                const shifts: number[] = []
                Reflect.set(window, 'shifts', shifts)
                if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return
                new PerformanceObserver((entries) => {
                    for (const entry of entries.getEntries()) {
                        shifts.push(Number(Reflect.get(entry, 'value')))
                    }
                }).observe({ type: 'layout-shift', buffered: true })
            })
            await page.setViewportSize({ width, height: 900 })
            for (const [path, part] of [
                [PAGES.short, '[data-part-of]'],
                [DESCRIBED, '[data-in-short]']
            ] as const) {
                await page.goto(path, { waitUntil: 'load' })
                await settle(page)
                await expect(page.locator(part)).toBeVisible()
                expect(await outsideTheScreen(page), path).toEqual([])
                const boxOf = async (selector: string) => {
                    const box = await page.locator(selector).first().boundingBox()
                    if (box === null) throw new Error(`${selector} has no box on ${path}`)
                    return box
                }
                const band = await boxOf('.title-band')
                const lead = await boxOf('[data-note-lead]')
                const text = await boxOf('[data-note-body]')
                // Only the space of the layout is between the title band and the lead.
                expect(lead.y - (band.y + band.height)).toBeLessThanOrEqual(33)
                expect(lead.y + lead.height).toBeLessThan(text.y)
                expect(Math.abs(lead.x - text.x)).toBeLessThanOrEqual(1)
                // The book has no related note, so no "Read next".
                if (path === PAGES.short) {
                    const next = await boxOf('[data-read-next]')
                    expect(next.y).toBeGreaterThan(text.y + text.height)
                }
                if (!isDesktop(info.project.name)) {
                    for (const link of await page
                        .locator(':is([data-part-of], [data-read-next]) a')
                        .all()) {
                        expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44)
                    }
                }
                const shifts = await page.evaluate(() => Reflect.get(window, 'shifts') as number[])
                const total = shifts.reduce((sum, value) => sum + value, 0)
                expect(total, path).toBeLessThanOrEqual(0.02)
            }
        })
    }
})

// Issue 304 (R214): the next film of the same director, with a name of one long
// word: the card stays on the screen at every width, and it is a target for a finger.
test('"Read next" names the next note of the collection, and a long name stays in the card', async ({
    page
}, info) => {
    const card = page.locator('[data-read-next] a')
    const why = page.locator('[data-read-next] [data-related-why]')
    for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/20+Library/20.01+Films/The+Lantern+Keeper+(2019)', { waitUntil: 'load' })
        await settle(page)
        await expect(why).toHaveText('Same director: Ada Quillfeather')
        await why.evaluate((node) => {
            node.textContent = `Same director: ${'Quillfeather'.repeat(12)}`
        })
        expect(await outsideTheScreen(page), String(width)).toEqual([])
        const [outer, inner] = [await card.boundingBox(), await why.boundingBox()]
        if (outer === null || inner === null) throw new Error('the card has no box')
        expect(inner.x + inner.width, String(width)).toBeLessThanOrEqual(outer.x + outer.width)
        if (!isDesktop(info.project.name)) expect(outer.height).toBeGreaterThanOrEqual(44)
    }
    await card.click()
    await expect(page.locator('[data-note-title]')).toHaveText('The Quiet Orchard (2021)')
})

test.describe('the backlinks', () => {
    test('a link of a backlink leads to the note that links here', async ({ page }) => {
        await openPage(page, 'hub', 'dark')
        const link = page.locator('[data-backlinks] a.link-control').first()
        const href = await link.getAttribute('href')
        expect(href).not.toBeNull()
        await link.click()
        await page.waitForURL((url) => url.pathname === new URL(href ?? '/', page.url()).pathname)
        await expect(page.locator(`main a[href="${PAGES.hub}"]`).first()).toBeAttached()
    })

    // Issue 299 (R213): ten show, the others of the page are in a fold.
    test('the fold opens with the keyboard and shows the other backlinks', async ({ page }) => {
        await openPage(page, 'hub', 'dark')
        const entries = page.locator('[data-backlinks] [data-backlink]')
        await expect(entries).toHaveCount(50)
        await expect(entries.nth(9)).toBeVisible()
        await expect(entries.nth(10)).toBeHidden()
        const summary = page.locator('[data-backlinks-fold] > summary')
        await expect(summary).toHaveText(/Show 40 more/u)
        await summary.focus()
        await page.keyboard.press('Enter')
        await expect(entries.nth(49)).toBeVisible()
    })

    test('the hub note leads to the page of all its backlinks', async ({ page }) => {
        await openPage(page, 'hub', 'dark')
        await page.locator(`a[href="${PAGES.backlinks}"]`).click()
        await page.waitForURL((url) => url.pathname === PAGES.backlinks)
        await expect(page.locator('main a.link-control')).toHaveCount(489)
    })
})

test.describe('the header', () => {
    test('the site name and the search are links with their names', async ({ page }) => {
        await openPage(page, 'short', 'dark')
        const header = page.getByRole('banner')
        await expect(header.getByRole('link', { name: /Sébastien/u })).toHaveAttribute('href', '/')
        await expect(header.getByRole('link', { name: 'Search' })).toBeVisible()
    })
})

// Issue 201: the footer of every page, close to the one of the main site
// (the decision of the author on the issue, item by item).
test.describe('the footer (issue 201)', () => {
    /** The groups of links, in their order. */
    const GROUPS = ['This site', 'Products', 'Free resources', 'Sébastien']
    /** The social accounts of the main site: icons, each with a name. */
    const ACCOUNTS = ['X', 'Bluesky', 'YouTube', 'LinkedIn', 'GitHub']
    /** The links of the site itself. No feed link until the site has feeds. */
    const SITE_LINKS = [
        ['Search', '/-/search'],
        ['Graph', '/-/graph'],
        ['Recent', '/-/recent'],
        ['Tags', '/-/tags'],
        ['Note types', '/-/types'],
        ['Folders', '/-/folders'],
        // The site of the suite has stats (issue 58).
        ['Statistics', '/-/stats'],
        ['For AI agents', '/llms.txt']
    ] as const
    /** The store: its links send `cta_clicked` with the position `footer` (business rule 9). */
    const STORE = 'https://www.store.dsebastien.net'

    for (const type of [
        'short',
        'hub',
        'home',
        'notFound'
    ] as const satisfies readonly PageType[]) {
        test(`${type}: the groups, the accounts, the store events and the bottom bar, within the screen`, async ({
            page
        }, info) => {
            await openPage(page, type, 'dark')
            const footer = page.getByRole('contentinfo')
            await footer.scrollIntoViewIfNeeded()
            const nav = footer.getByRole('navigation', { name: 'Footer' })
            await expect(nav.getByRole('heading', { level: 2 })).toHaveText(GROUPS)
            for (const name of ACCOUNTS) {
                await expect(footer.getByRole('link', { name, exact: true })).toHaveAttribute(
                    'href',
                    /^https:\/\//u
                )
            }
            for (const [name, href] of SITE_LINKS) {
                await expect(nav.getByRole('link', { name, exact: true })).toHaveAttribute(
                    'href',
                    href
                )
            }
            // The main site: absolute addresses, also for the links that are relative there.
            for (const name of [
                'Main site',
                'Articles',
                'Newsletter',
                'Beginner’s Guide to Obsidian'
            ]) {
                await expect(nav.getByRole('link', { name, exact: true })).toHaveAttribute(
                    'href',
                    /^https:\/\/www\.dsebastien\.net\//u
                )
            }
            for (const name of ['About', 'Now', 'Affiliates']) {
                await expect(footer.getByRole('link', { name, exact: true })).toHaveAttribute(
                    'href',
                    /^https:\/\/www\.dsebastien\.net\//u
                )
            }
            // The license line (issue 274): a note page says the license of
            // its class (the site of the suite has no third-party list).
            await expect(footer).toContainText(
                type === 'short' || type === 'hub'
                    ? 'Sébastien Dubois. Text under CC BY-NC-SA 4.0.'
                    : 'Sébastien Dubois. Text under CC BY-NC-SA 4.0, unless a note says otherwise.'
            )
            // Every link has a name; no emoji (business rule 11).
            for (const link of await footer.getByRole('link').all()) {
                expect(
                    (
                        await link.evaluate(
                            (element) => element.getAttribute('aria-label') ?? element.textContent
                        )
                    ).trim()
                ).not.toBe('')
            }
            expect(await footer.innerText()).not.toMatch(/\p{Emoji_Presentation}|\u{FE0F}/u)
            // Only the links to the store carry the event, numbered in their order.
            const events = footer.locator('a[data-cta-position]')
            const store = footer.locator(`a[href^="${STORE}"]`)
            expect(await events.count()).toBe(await store.count())
            expect(await store.count()).toBeGreaterThan(0)
            for (const [slot, link] of (await store.all()).entries()) {
                await expect(link).toHaveAttribute('data-cta-position', 'footer')
                await expect(link).toHaveAttribute('data-cta-slot', String(slot))
                await expect(link).toHaveAttribute('data-cta-product', /^[a-z-]+$/u)
            }
            // A desktop has the four groups side by side; a phone two by two.
            const tops = await nav
                .getByRole('heading')
                .evaluateAll((headings) =>
                    headings.map((heading) => Math.round(heading.getBoundingClientRect().top))
                )
            if (isDesktop(info.project.name)) expect(new Set(tops).size).toBe(1)
            else {
                expect(tops[1]).toBe(tops[0])
                expect(tops[3]).toBe(tops[2])
                expect(tops[2] ?? 0).toBeGreaterThan(tops[0] ?? 0)
            }
            expect(await outsideTheScreen(page)).toEqual([])
        })
    }

    // Every link of the footer is 44 px at least on a touch screen (R95), as the controls of DES-11.
    test('on a phone, every link of the footer is 44 px at least', async ({ page }, info) => {
        test.skip(isDesktop(info.project.name), 'the sizes of a touch screen')
        await openPage(page, 'home', 'dark')
        const links = await page.locator('body > footer a').all()
        expect(links.length).toBeGreaterThan(20)
        for (const link of links) {
            const box = await link.boundingBox()
            expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
            expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
        }
    })
})

test.describe('the keyboard', () => {
    // Safari, and so WebKit, leaves links out of the order of Tab unless the
    // reader turns that setting on: the skip link and the site name are links.
    test.skip(
        ({ browserName }) => browserName === 'webkit',
        'WebKit moves the focus with Tab to form controls only'
    )

    test('the skip link comes first, shows, and leads to the content', async ({ page }) => {
        await openPage(page, 'short', 'dark')
        await page.keyboard.press('Tab')
        await expect(page.getByRole('link', { name: 'Skip to the content' })).toBeFocused()
        expect(await inTheScreen(page, '.skip-link')).toBe(true)
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(/#content$/u)
        await page.keyboard.press('Tab')
        const inMain = await page.evaluate(() => document.activeElement?.closest('main') !== null)
        expect(inMain).toBe(true)
    })

    test('the focus follows the order of the page: the skip link, the header, then the content', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        const order: string[] = []
        for (let step = 0; step < 12; step += 1) {
            await page.keyboard.press('Tab')
            const place = await page.evaluate(() => {
                const element = document.activeElement
                if (element === null || element === document.body) return 'none'
                if (element.closest('main') !== null) return 'content'
                if (element.closest('header') !== null) return 'header'
                return element.matches('.skip-link') ? 'skip link' : 'other'
            })
            order.push(place)
            if (place === 'content') break
        }
        // The controls of the header may change (their number, a group): the
        // order of the parts may not.
        expect(order[0]).toBe('skip link')
        expect(order.at(-1)).toBe('content')
        expect(order.slice(1, -1).every((place) => place === 'header')).toBe(true)
        expect(order.length).toBeGreaterThan(3)
    })

    // Issue 201: Tab walks the links of the footer in their order, each with the ring of the focus.
    test('Tab walks the links of the footer in their order, each with a visible focus', async ({
        page
    }) => {
        await openPage(page, 'home', 'dark')
        const links = page.locator('body > footer a')
        const count = await links.count()
        expect(count).toBeGreaterThan(20)
        await links.first().focus()
        for (let index = 1; index < count; index += 1) {
            await page.keyboard.press('Tab')
            await expect(links.nth(index)).toBeFocused()
            expect(
                await links.nth(index).evaluate((element) => getComputedStyle(element).outlineStyle)
            ).not.toBe('none')
        }
    })
})

// Issue 58 (slice C): the stats page of the site of the suite, from its stats file.
test.describe('the stats page (issue 58)', () => {
    test('shows the figures and the charts within the screen, each chart with its text alternative', async ({
        page
    }, info) => {
        await page.clock.setFixedTime(FIXED_TIME)
        const answer = await page.goto('/-/stats', { waitUntil: 'load' })
        expect(answer?.status()).toBe(200)
        await settle(page)
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Statistics of the notes')
        await expect(page.locator('[data-stats-headline] dd').first()).toHaveText('640')
        // The charts are images of the build, each with a name, and no chart script.
        const charts = page.locator('main svg[role="img"]')
        expect(await charts.count()).toBeGreaterThan(3)
        for (const chart of await charts.all()) {
            expect((await chart.getAttribute('aria-label'))?.length ?? 0).toBeGreaterThan(20)
        }
        // The data of the breadcrumb is the only script element of the text.
        expect(await page.locator('main script:not([type="application/ld+json"])').count()).toBe(0)
        // A chart over time has its numbers in a table too.
        for (const key of ['cumulative', 'published', 'activity', 'commits']) {
            await expect(page.locator(`[data-stats-chart="${key}"] table`)).toHaveCount(1)
        }
        // A phone shows the heat map of half a year, a wider screen the one of a year.
        const heatMaps = page.locator('[data-stats-chart="activity"] svg[role="img"]')
        const shown = await heatMaps.evaluateAll((maps) =>
            maps
                .filter((map) => map.getBoundingClientRect().width > 0)
                .map((map) => map.getAttribute('aria-label'))
        )
        expect(shown).toHaveLength(1)
        expect(shown[0]).toContain(info.project.name.endsWith('-phone') ? '6 months' : '12 months')
        expect(await outsideTheScreen(page)).toEqual([])
    })
})

test.describe('with no script', () => {
    test.use({ javaScriptEnabled: false })

    for (const type of [
        'short',
        'long',
        'person',
        'home',
        'notFound'
    ] as const satisfies readonly PageType[]) {
        test(`${type}: the page reads, and its switches stay hidden`, async ({
            page,
            browserName
        }) => {
            const answer = await page.goto(PAGES[type])
            expect(answer?.status()).toBe(statusOf(type))
            await expect(page.locator('main')).toBeVisible()
            await expect(page.locator('[data-mode-switch]')).toBeHidden()
            await expect(page.locator('[data-design-switch]')).toBeHidden()
            await expect(page.locator('[data-reader-toggle="band"]')).toBeHidden()
            for (const button of await page.locator('[data-sheet-button]').all()) {
                await expect(button).toBeHidden()
            }
            // Firefox runs no script of a test in a page with scripts off.
            if (browserName !== 'firefox') {
                await settle(page)
                expect(await outsideTheScreen(page)).toEqual([])
            }
        })
    }

    test('the properties panel and the outline open with a click', async ({ page }, info) => {
        await page.goto(PAGES.person)
        const panel = page.locator('[data-properties]')
        await panel.locator('> summary').click()
        await expect(panel).toHaveAttribute('open', '')
        await expect(panel.locator('dl')).toBeVisible()
        await page.goto(PAGES.long)
        if (isDesktop(info.project.name)) {
            await expect(page.locator('[data-outline="rail"] a').first()).toBeVisible()
        } else {
            const fold = page.locator('[data-outline="fold"]')
            await fold.locator('> summary').click()
            await expect(fold.locator('a').first()).toBeVisible()
        }
    })
})
