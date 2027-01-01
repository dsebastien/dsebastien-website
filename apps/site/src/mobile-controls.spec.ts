import { describe, expect, test } from 'bun:test'
import type { Page } from 'playwright-core'
import {
    GRAPH_PATH,
    SEARCH_PATH,
    canonicalPath,
    folderPath,
    tagPagePath
} from '@dsebastien-website/resolver'
import { BUDGET_SAMPLE } from '@dsebastien-website/testing'
import {
    GRAPH_NOTE,
    KEYBOARD_HEIGHT,
    LIST_FOLDER,
    MODES,
    SCREEN_HEIGHT,
    WIDE,
    WIDTHS,
    atOnce,
    check,
    openSheet,
    phone,
    phoneSite,
    screenshot,
    siteAndChrome,
    still,
    usePhoneSite,
    visit,
    withPhone
} from './mobile-phones.ts'
import { READER_KEY } from './reader.ts'

// The mobile rules on the controls of the built fixture site (issue 91): the
// command palette, the bar of the current section, the reading progress, the
// newsletter bar, the header, the global and the local graph, the Appearance
// panel. The phones and the site: `mobile-phones.ts`.
usePhoneSite()

describe('the mobile rules (issue 91)', () => {
    test('the site builds and Chrome starts', () => {
        const { exitCode, browser } = phoneSite()
        expect(exitCode).toBe(0)
        expect(browser).toBeDefined()
    })

    test('the command palette passes, also with the keyboard open', async () => {
        await atOnce(
            WIDTHS,
            (width) => `${String(width)} px, dark`,
            (width) =>
                withPhone(width, 'dark', async (page) => {
                    await visit(page, canonicalPath(WIDE))
                    await page.locator('[data-palette]').first().tap()
                    const field = page.getByRole('dialog').getByRole('combobox')
                    await field.waitFor()
                    await field.fill('gar')
                    await page.getByRole('dialog').getByRole('option').first().waitFor()
                    expect(await check(page)).toEqual([])
                    await screenshot(page, `${String(width)}-palette`, false)
                    // The keyboard of a phone takes the bottom of the screen; with
                    // `interactive-widget=resizes-content`, the page gets the rest.
                    await page.setViewportSize({ width, height: KEYBOARD_HEIGHT })
                    const box = await field.boundingBox()
                    expect(box).not.toBeNull()
                    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0)
                    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(KEYBOARD_HEIGHT)
                    expect(await check(page)).toEqual([])
                })
        )
    }, 300_000)

    // Issue 300 gave the line under a title one line (`.palette-option-line`),
    // but the rule of the excerpt came after it and won. The description of the
    // fixture note is short, so the test makes the line long in the step that
    // measures it: the palette draws its rows again while the answers arrive.
    test('a description in the palette takes one line', async () => {
        await atOnce(
            [...WIDTHS, 1280],
            (width) => `${String(width)} px, dark`,
            (width) =>
                withPhone(width, 'dark', async (page) => {
                    await visit(page, canonicalPath(WIDE))
                    await page.locator('[data-palette]').first().tap()
                    await page.getByRole('dialog').getByRole('combobox').fill('seeds of time')
                    await page.locator('dialog .palette-option-line').first().waitFor()
                    const line = await page.evaluate(() => {
                        const element = document.querySelector('dialog .palette-option-line')
                        if (element === null) throw new Error('no description in the palette')
                        element.textContent = 'A long description of an invented note. '.repeat(8)
                        return {
                            text: element.scrollHeight,
                            shown: element.getBoundingClientRect().height,
                            height: parseFloat(getComputedStyle(element).lineHeight)
                        }
                    })
                    expect(line.text).toBeGreaterThan(1.5 * line.height)
                    expect(line.shown).toBeGreaterThan(0.5 * line.height)
                    expect(line.shown).toBeLessThan(1.5 * line.height)
                })
        )
    }, 120_000)

    // Story 8 (PAGE-04): on a screen without the left rail, a bar under the
    // header names the current section; a tap on it opens the outline.
    test('a long note shows the current section in a bar under the header', async () => {
        await atOnce(
            WIDTHS,
            (width) => `${String(width)} px, dark`,
            (width) =>
                withPhone(width, 'dark', async (page) => {
                    await visit(page, canonicalPath(BUDGET_SAMPLE.long))
                    const bar = page.locator('[data-section-bar]')
                    expect(await bar.isVisible()).toBe(false)
                    // The bar comes before the parts of the note in the order of the keyboard.
                    expect(
                        await page.evaluate(() => {
                            const button = document.querySelector('[data-section-bar]')
                            const layout = document.querySelector('.note-layout')
                            return (
                                button !== null &&
                                layout !== null &&
                                (button.compareDocumentPosition(layout) &
                                    Node.DOCUMENT_POSITION_FOLLOWING) !==
                                    0
                            )
                        })
                    ).toBe(true)
                    // A link of the outline leads to a heading that neither the
                    // header nor the bar hides.
                    // On a phone the outline is a sheet that an item of the More sheet opens (issues 141 and 187).
                    const fold = page.locator('[data-outline="fold"]')
                    if (width < 640) await openSheet(page, 'outline')
                    else await fold.locator('summary').tap()
                    const link = fold.locator('a[href^="#"]').nth(3)
                    const text = (await link.textContent())?.trim() ?? ''
                    const id = decodeURIComponent((await link.getAttribute('href'))?.slice(1) ?? '')
                    await link.tap()
                    await page.waitForFunction(
                        (wanted) =>
                            document
                                .querySelector('[data-section-bar]')
                                ?.textContent.includes(wanted),
                        text
                    )
                    expect(await bar.isVisible()).toBe(true)
                    const barBox = await bar.boundingBox()
                    const heading = await page.locator(`[id="${id}"]`).boundingBox()
                    expect(barBox?.height ?? 0).toBeGreaterThanOrEqual(44)
                    expect(heading?.y ?? 0).toBeGreaterThanOrEqual(
                        (barBox?.y ?? 0) + (barBox?.height ?? 0)
                    )
                    expect(await check(page)).toEqual([])
                    await screenshot(page, `${String(width)}-section-bar`, false)
                    // A tap on the bar opens the outline and shows it: the sheet on a phone.
                    await page.evaluate(() => {
                        const outline = document.querySelector('[data-outline="fold"]')
                        if (outline instanceof HTMLDetailsElement) outline.open = false
                    })
                    await bar.tap()
                    expect(
                        await fold.evaluate((element) => (element as HTMLDetailsElement).open)
                    ).toBe(true)
                    await page.waitForFunction(() => {
                        const outline = document.querySelector('[data-outline="fold"]')
                        const top = outline?.getBoundingClientRect().top ?? -1
                        return top >= 0 && top < innerHeight
                    })
                    // Back at the top of the page, the bar goes away.
                    await page.evaluate(() => {
                        scrollTo({ top: 0, behavior: 'instant' })
                    })
                    await page.waitForFunction(
                        () =>
                            document.querySelector<HTMLElement>('[data-section-bar]')?.hidden ===
                            true
                    )
                })
        )
    }, 300_000)

    // Issue 240: on a note page the strip of the header shows the reading
    // progress, the part of the text above the bottom of the screen in its full
    // color. Other pages, and a reader who asks for less motion, keep the strip
    // as it was; the header keeps its height.
    test('the strip of the header shows the reading progress of a note page only', async () => {
        const read = async (page: Page, at: 'top' | 'middle' | 'end'): Promise<ReadingProgress> => {
            await page.evaluate((where) => {
                const text = document.querySelector('article[data-note-body]')
                if (text === null) throw new Error('no text of a note')
                const box = text.getBoundingClientRect()
                const top = scrollY + box.top
                const tops = {
                    top: 0,
                    middle: top + box.height / 2 - innerHeight,
                    end: document.documentElement.scrollHeight
                }
                scrollTo({ top: tops[where], behavior: 'instant' })
            }, at)
            await page.evaluate(
                () =>
                    new Promise((done) => {
                        requestAnimationFrame(() => requestAnimationFrame(done))
                    })
            )
            return page.evaluate(READING_PROGRESS)
        }
        const home = await phone(390, 'dark')
        let height: number
        try {
            const page = await home.newPage()
            await visit(page, '/')
            const progress = await page.evaluate(READING_PROGRESS)
            expect(progress.read).toBeNull()
            height = progress.header
            expect(height).toBeGreaterThan(0)
            for (const path of [folderPath(LIST_FOLDER), tagPagePath('garden', 1), GRAPH_PATH]) {
                await visit(page, path)
                expect((await page.evaluate(READING_PROGRESS)).read, path).toBeNull()
            }
        } finally {
            await home.close()
        }
        for (const mode of MODES) {
            const context = await phone(390, mode)
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(BUDGET_SAMPLE.long))
                const top = await read(page, 'top')
                const middle = await read(page, 'middle')
                const end = await read(page, 'end')
                expect(top.read ?? -1, mode).toBeGreaterThanOrEqual(0)
                expect(top.read ?? 1, mode).toBeLessThan(0.25)
                expect(middle.read ?? 0, mode).toBeCloseTo(0.5, 1)
                expect(end.read, mode).toBe(1)
                for (const at of [top, middle, end]) expect(at.header, mode).toBe(height)
                expect(await check(page)).toEqual([])
            } finally {
                await context.close()
            }
        }
        const reduced = await phone(390, 'dark', true)
        try {
            const page = await reduced.newPage()
            await visit(page, canonicalPath(BUDGET_SAMPLE.long))
            expect((await read(page, 'middle')).read).toBeNull()
        } finally {
            await reduced.close()
        }
    }, 300_000)

    // The newsletter bar (NEWS-01) is hidden when the page loads: the rules
    // run again once it shows, after 30 percent of the note.
    test('the newsletter bar passes once it shows', async () => {
        const phones = WIDTHS.flatMap((width) => MODES.map((mode) => ({ width, mode })))
        await atOnce(
            phones,
            ({ width, mode }) => `${String(width)} px, ${mode}`,
            ({ width, mode }) =>
                withPhone(width, mode, async (page) => {
                    await visit(page, canonicalPath(BUDGET_SAMPLE.long))
                    await page.evaluate(() => {
                        const note = document.querySelector('[data-note-body]')
                        if (note === null) throw new Error('no note body')
                        const box = note.getBoundingClientRect()
                        const top = box.top + scrollY + box.height * 0.5 - innerHeight
                        scrollTo({ top, behavior: 'instant' })
                    })
                    await page.locator('[data-newsletter]').waitFor({ state: 'visible' })
                    expect(await check(page), `${String(width)} px, ${mode}`).toEqual([])
                })
        )
    }, 60_000)

    test('the bar goes away when the screen becomes wide', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            await visit(page, canonicalPath(BUDGET_SAMPLE.long))
            const bar = page.locator('[data-section-bar]')
            await page.evaluate(() => {
                scrollTo({ top: 3000, behavior: 'instant' })
            })
            await bar.waitFor({ state: 'visible' })
            await page.setViewportSize({ width: 1280, height: 800 })
            await bar.waitFor({ state: 'hidden' })
            expect(await page.locator('[data-outline="rail"]').isVisible()).toBe(true)
        } finally {
            await context.close()
        }
    }, 120_000)

    // Issue 100, points 3 and 13: on a phone the controls of the header (the
    // Appearance button of issue 138, the search link) are 44 px high, as the
    // rows of the results; they stay on one line with the site name, and
    // nothing goes past the edge. Issue 286: the whole name is on one line, in
    // each mode and each theme, beside a flower of 20 px where it has the room
    // (from 360 px). With a mouse on a wide screen the controls are 36 px,
    // the look of the mockups.
    // Issue 301: the graph page had 16 px at the edges of its header in place of 4, and at 349 px
    // neither rule of the site name applied: the name was cut in both cases. At 350 px the larger
    // name had less room than its width in the second theme.
    test('the header keeps its controls whole on one line from 320 to 390 px, also on the graph page', async () => {
        for (const width of [320, 350, 359, 360, 390]) {
            for (const mode of MODES) {
                const context = await phone(width, mode)
                try {
                    const page = await context.newPage()
                    for (const path of [
                        '/',
                        '/?design=signal',
                        canonicalPath(WIDE),
                        GRAPH_PATH,
                        `${SEARCH_PATH}?q=garden`
                    ]) {
                        await visit(page, path)
                        await page.locator('[data-appearance-button]').waitFor()
                        const header = await page.evaluate(HEADER_BOXES)
                        const where = `${path} at ${String(width)} px, ${mode}`
                        checkPhoneHeader(header, width, where, false)
                    }
                    // A note in the reader mode: the toggle of the header is a fifth button.
                    await page.evaluate((key) => {
                        localStorage.setItem(key, 'on')
                    }, READER_KEY)
                    for (const path of [
                        canonicalPath(WIDE),
                        `${canonicalPath(WIDE)}?design=signal`
                    ]) {
                        await visit(page, path)
                        await page.locator('[data-reader-toggle="header"]').waitFor()
                        await page.locator('[data-appearance-button]').waitFor()
                        const header = await page.evaluate(HEADER_BOXES)
                        const where = `${path} in the reader mode at ${String(width)} px, ${mode}`
                        checkPhoneHeader(header, width, where, true)
                        // The site name stays the accessible name of the home link.
                        const home = page
                            .locator('header')
                            .getByRole('link', { name: 'Sébastien’s Notes', exact: true })
                        expect(await home.count(), where).toBe(1)
                        expect(await home.isVisible(), where).toBe(true)
                    }
                } finally {
                    await context.close()
                }
            }
        }
    }, 180_000)

    // Issue 138 and R219: the header has no mode button; the command of the
    // palette switches the mode through the closed Appearance panel.
    test('the palette switches the mode, with the Appearance panel closed', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            await visit(page, '/')
            await page.locator('[data-appearance-button]').waitFor()
            expect(await page.locator('[data-appearance-panel]').isVisible()).toBe(false)
            await page.locator('[data-search-link]').click()
            const field = page.locator('dialog[open] input')
            await field.waitFor()
            await field.fill('>light')
            await page.getByRole('option', { name: /Switch to the light mode/u }).waitFor()
            await field.press('Enter')
            await page.locator('dialog[open]').waitFor({ state: 'hidden' })
            await page.waitForFunction(() => document.documentElement.dataset['theme'] === 'light')
            expect(
                await page.evaluate(() => [
                    document.documentElement.dataset['theme'],
                    localStorage.getItem('mode'),
                    document.querySelector<HTMLInputElement>('[data-mode-choice][value="light"]')
                        ?.checked
                ])
            ).toEqual(['light', 'light', true])
        } finally {
            await context.close()
        }
    }, 60_000)

    test('the header keeps its controls at 36 px with a mouse on a wide screen', async () => {
        const { browser, server } = siteAndChrome()
        const context = await browser.newContext({
            viewport: { width: 1280, height: 800 },
            colorScheme: 'dark',
            baseURL: server.url
        })
        try {
            const page = await context.newPage()
            await visit(page, '/')
            await page.locator('[data-appearance]:not(.invisible)').waitFor()
            const header = await page.evaluate(HEADER_BOXES)
            expect(header.controls.map((control) => [control.name, control.height])).toEqual([
                ['appearance', 36],
                ['folders', 36],
                ['graph', 36],
                ['search', 36]
            ])
        } finally {
            await context.close()
        }
    }, 60_000)

    // R219: from 640 px the words "Maps" and "About" follow the site name, and one
    // Appearance button holds the theme and the mode, with its panel under it.
    test('from 640 px the header has "Maps" and "About", and the Appearance panel hangs from its button', async () => {
        const { browser, server } = siteAndChrome()
        await atOnce(
            [640, 700, 768, 1280, 1920],
            (width) => `${String(width)} px`,
            async (width) => {
                const touch = width < 1024
                const context = await browser.newContext({
                    viewport: { width, height: 800 },
                    isMobile: touch,
                    hasTouch: touch,
                    colorScheme: 'light',
                    baseURL: server.url
                })
                try {
                    const page = await context.newPage()
                    for (const path of ['/?design=signal', canonicalPath(WIDE), GRAPH_PATH]) {
                        await visit(page, path)
                        await page.locator('[data-appearance]:not(.invisible)').waitFor()
                        const words = page.getByRole('navigation', { name: 'Site', exact: true })
                        expect(await words.getByRole('link').allInnerTexts(), path).toEqual([
                            'Maps',
                            'About'
                        ])
                        const header = await page.evaluate(HEADER_BOXES)
                        expect(header.name.cut, path).toBe(false)
                        expect(header.name.lines, path).toBe(1)
                        expect(header.pageWidth, path).toBeLessThanOrEqual(width)
                        const row = await words.boundingBox()
                        expect(row?.x ?? 0, path).toBeGreaterThanOrEqual(header.name.right)
                        expect((row?.x ?? 0) + (row?.width ?? width), path).toBeLessThanOrEqual(
                            header.controls[0]?.left ?? 0
                        )
                        for (const word of await words.getByRole('link').all()) {
                            expect((await word.boundingBox())?.height ?? 0, path).toBe(
                                touch ? 44 : 36
                            )
                        }
                    }
                    const button = page.locator('[data-appearance-button]')
                    await button.click()
                    const panel = page.locator('[data-appearance-panel]')
                    await panel.waitFor({ state: 'visible' })
                    await still(page)
                    const [from, box] = [await button.boundingBox(), await panel.boundingBox()]
                    if (from === null || box === null) throw new Error('no button or no panel')
                    // Its right edge is the one of its button, and its top is under the header.
                    expect(Math.abs(box.x + box.width - (from.x + from.width))).toBeLessThan(1)
                    expect(box.y).toBeGreaterThanOrEqual(65)
                    expect(box.y - (from.y + from.height)).toBeLessThan(32)
                } finally {
                    await context.close()
                }
            }
        )
    }, 120_000)

    // Issue 252: on a phone, the button at the far left of the header opens the
    // folder drawer on every page that has it; Escape and Close give the focus back.
    // R219: it is the menu of the site: the pages first, then the folders.
    test('the menu button of a phone opens the menu on a note, the home page and a list page', async () => {
        for (const width of [320, 390]) {
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                for (const path of ['/', canonicalPath(GRAPH_NOTE), folderPath(LIST_FOLDER)]) {
                    const where = `${path} at ${String(width)} px`
                    await visit(page, path)
                    const button = page.locator('header [data-folders-menu]')
                    expect(await button.getAttribute('aria-label'), where).toBe('Menu')
                    const drawer = page.locator('dialog.folders-drawer')
                    for (const way of ['Escape', 'Close']) {
                        await button.tap()
                        await drawer.waitFor({ state: 'visible' })
                        expect(
                            await page.evaluate(
                                () =>
                                    document
                                        .querySelector('dialog.folders-drawer')
                                        ?.contains(document.activeElement) ?? false
                            ),
                            where
                        ).toBe(true)
                        expect(await drawer.getByRole('heading').allTextContents(), where).toEqual([
                            'Menu',
                            'Folders'
                        ])
                        // The pages are above the folders, in two columns of 44 px rows.
                        const pages = drawer.getByRole('navigation', { name: 'Site pages' })
                        const links = await pages.getByRole('link').all()
                        expect(links.length, where).toBeGreaterThan(4)
                        for (const link of links) {
                            expect((await link.boundingBox())?.height ?? 0, where).toBe(44)
                        }
                        // The tree scrolls in its own box, so its filter says where it starts.
                        const tree = await drawer.getByRole('searchbox').boundingBox()
                        const above = await pages.boundingBox()
                        expect((above?.y ?? 0) + (above?.height ?? 999), where).toBeLessThan(
                            tree?.y ?? 0
                        )
                        if (way === 'Escape') await page.keyboard.press('Escape')
                        else await drawer.getByRole('button', { name: 'Close the menu' }).tap()
                        await drawer.waitFor({ state: 'hidden' })
                        expect(
                            await page.evaluate(() =>
                                document.activeElement?.hasAttribute('data-folders-menu')
                            ),
                            `${where}, ${way}`
                        ).toBe(true)
                    }
                    expect(page.url(), where).not.toContain('/-/folders')
                }
            } finally {
                await context.close()
            }
        }
    }, 120_000)

    // R219: on a low screen (a phone held sideways, or with its keyboard open) the pages and the
    // filter would leave the tree no room, so the whole panel scrolls under its title bar.
    test('the menu scrolls as a whole on a low screen, and its tree stays within reach', async () => {
        const context = await phone(568, 'dark')
        try {
            const page = await context.newPage()
            await page.setViewportSize({ width: 568, height: 320 })
            await visit(page, canonicalPath(GRAPH_NOTE))
            await page.locator('header [data-folders-menu]').tap()
            const drawer = page.locator('dialog.folders-drawer')
            const current = drawer.locator('[aria-current="page"]')
            await current.waitFor({ state: 'attached' })
            await still(page)
            expect(await check(page)).toEqual([])
            const panel = drawer.locator('.folders-panel')
            // The menu opens at its pages, not at the note of the tree.
            expect(await panel.evaluate((element) => element.scrollTop)).toBe(0)
            expect(await drawer.getByRole('link', { name: 'Note types' }).isVisible()).toBe(true)
            await drawer.getByRole('button', { name: 'Reveal the current page' }).tap()
            await page.waitForFunction(() => {
                const row = document.querySelector('dialog.folders-drawer [aria-current="page"]')
                const box = row?.getBoundingClientRect()
                return box !== undefined && box.top >= 0 && box.bottom <= innerHeight
            })
            // Its title bar with Close stays at the top, over the rows that scroll under it.
            expect(
                await page.evaluate(() => {
                    const close = document.querySelector('[data-folders-close]')
                    const box = close?.getBoundingClientRect()
                    if (box === undefined) return false
                    const at = document.elementFromPoint(
                        box.left + box.width / 2,
                        box.top + box.height / 2
                    )
                    return box.top >= 0 && box.top < 16 && at === close
                })
            ).toBe(true)
        } finally {
            await context.close()
        }
    }, 60_000)

    // With no script the button opens the popover of the HTML: the same pages, and the folders page.
    test('with no script the menu button opens the pages of the site, and Close closes them', async () => {
        const { browser, server } = siteAndChrome()
        for (const [width, height] of [
            [320, 740],
            [568, 320]
        ] as const) {
            const context = await browser.newContext({
                viewport: { width, height },
                isMobile: true,
                hasTouch: true,
                javaScriptEnabled: false,
                baseURL: server.url
            })
            try {
                const page = await context.newPage()
                await page.goto('/')
                const menu = page.locator('[data-site-menu]')
                expect(await menu.isVisible()).toBe(false)
                await page.getByRole('button', { name: 'Menu', exact: true }).tap()
                await menu.waitFor({ state: 'visible' })
                expect(await menu.boundingBox()).toEqual({ x: 0, y: 0, width, height })
                expect(await menu.getByRole('link').allInnerTexts()).toContain('Folders')
                // The link to the folders page starts where the first column of the pages starts.
                const left = async (name: string): Promise<number | undefined> =>
                    (await menu.getByRole('link', { name, exact: true }).boundingBox())?.x
                expect(await left('Folders')).toBe(await left('Tags'))
                await screenshot(page, `${String(width)}-menu-no-script`, false)
                await menu.getByRole('button', { name: 'Close' }).tap()
                await menu.waitFor({ state: 'hidden' })
                await page.getByRole('button', { name: 'Menu', exact: true }).tap()
                await menu.getByRole('link', { name: 'Tags' }).tap()
                await page.waitForURL((url) => url.pathname === '/-/tags')
            } finally {
                await context.close()
            }
        }
    }, 60_000)

    // Issue 253: on a phone the properties, the outline, the local graph and the folder drawer
    // fill the screen, with a title bar and Close; the page under them does not scroll; Close,
    // Escape and Back close them, the focus goes back, and Close and Escape leave no entry in the
    // history (Back from the note then leads to the page before it).
    test('the four panels of a phone fill the screen, and Close, Escape and Back close them', async () => {
        const panels = [
            { name: 'outline', note: BUDGET_SAMPLE.long },
            { name: 'properties', note: '30 People/Ada Quillfeather.md' },
            { name: 'graph', note: GRAPH_NOTE },
            { name: 'folders', note: GRAPH_NOTE }
        ] as const
        for (const width of [360, 390]) {
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                for (const { name, note } of panels) {
                    const where = `${name} at ${String(width)} px`
                    const path = canonicalPath(note)
                    await visit(page, '/')
                    await visit(page, path)
                    const drawer = name === 'folders'
                    const panel = page.locator(
                        drawer ? 'dialog.folders-drawer .folders-panel' : `[data-sheet="${name}"]`
                    )
                    const closer = page.locator(
                        drawer
                            ? 'dialog.folders-drawer [data-folders-close]'
                            : `[data-sheet="${name}"] [data-sheet-close]`
                    )
                    const home = drawer ? '[data-folders-menu]' : '[data-more]'
                    const open = async (): Promise<void> => {
                        if (drawer) await page.locator('header [data-folders-menu]').tap()
                        else await openSheet(page, name)
                        await panel.waitFor({ state: 'visible' })
                        await still(page)
                    }
                    const focusIsHome = (): Promise<boolean> =>
                        page.evaluate(
                            (selector) => document.activeElement?.matches(selector) ?? false,
                            home
                        )
                    await open()
                    const scrolled = await page.evaluate(() => scrollY)
                    const box = await panel.boundingBox()
                    expect(box, where).toEqual({ x: 0, y: 0, width, height: SCREEN_HEIGHT })
                    // The title bar with Close, at the top right, of the size of a finger.
                    const close = await closer.boundingBox()
                    expect(close?.y ?? 99, where).toBeLessThan(16)
                    expect((close?.x ?? 0) + (close?.width ?? 0), where).toBeGreaterThan(width - 24)
                    expect(close?.height ?? 0, where).toBeGreaterThanOrEqual(44)
                    if (drawer) {
                        // The pages and the filter stay in place while the tree opens at the
                        // note (review P5, R219), and the tree keeps half of the screen.
                        await page.locator('dialog.folders-drawer [aria-current="page"]').waitFor()
                        const filter = await panel.getByRole('searchbox').boundingBox()
                        expect(filter?.y ?? -1, where).toBeGreaterThan(200)
                        expect(filter?.y ?? 999, where).toBeLessThan(SCREEN_HEIGHT / 2)
                        await screenshot(page, `${String(width)}-menu-${name}`, false)
                    }
                    // The page under the panel does not scroll.
                    await page.mouse.move(width / 2, SCREEN_HEIGHT / 2)
                    await page.mouse.wheel(0, 3000)
                    await page.waitForTimeout(200)
                    expect(await page.evaluate(() => scrollY), where).toBe(scrolled)
                    expect(
                        await page.evaluate(
                            () => getComputedStyle(document.documentElement).overflowY
                        ),
                        where
                    ).toBe('hidden')
                    if (name === 'graph') {
                        // The picture fills the height under the title bar, its buttons under it.
                        await page.locator('[data-local-graph][data-graph-ready]').waitFor()
                        await panel.evaluate((element) => {
                            element.scrollTop = 0
                        })
                        const stage = await panel.locator('.local-graph-stage').boundingBox()
                        const bar = await panel.locator('[data-graph-fit]').boundingBox()
                        const top = await panel.locator('summary').boundingBox()
                        expect(stage?.y, where).toBe((top?.y ?? 0) + (top?.height ?? 0))
                        expect(stage?.height ?? 0, where).toBeGreaterThan(SCREEN_HEIGHT - 140)
                        expect((bar?.y ?? 0) + (bar?.height ?? 0), where).toBeLessThanOrEqual(
                            SCREEN_HEIGHT
                        )
                        // The canvas draws at the size of the stage, and a drag on it moves the
                        // graph.
                        const canvas = panel.locator('canvas')
                        expect((await canvas.boundingBox())?.height, where).toBe(stage?.height)
                        expect(
                            await canvas.evaluate(
                                (element) => getComputedStyle(element).touchAction
                            ),
                            where
                        ).toBe('none')
                    }
                    expect(await check(page), where).toEqual([])
                    await closer.tap()
                    await panel.waitFor({ state: 'hidden' })
                    expect(await focusIsHome(), `${where}: Close`).toBe(true)
                    expect(await page.evaluate(() => scrollY), where).toBe(scrolled)
                    await open()
                    await page.keyboard.press('Escape')
                    await panel.waitFor({ state: 'hidden' })
                    expect(await focusIsHome(), `${where}: Escape`).toBe(true)
                    await open()
                    await page.evaluate(() => {
                        history.back()
                    })
                    await panel.waitFor({ state: 'hidden' })
                    expect(new URL(page.url()).pathname, `${where}: Back`).toBe(path)
                    expect(await focusIsHome(), `${where}: Back`).toBe(true)
                    // No dead entry: Back from the note leads to the page before it.
                    await page.goBack()
                    expect(new URL(page.url()).pathname, `${where}: history`).toBe('/')
                }
            } finally {
                await context.close()
            }
        }
    }, 240_000)

    // R219, R155: a random note opens in place of the entry of the menu, as a link of it does.
    test('the random note of the menu leaves no entry of the menu behind', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            const path = canonicalPath(GRAPH_NOTE)
            await visit(page, '/')
            await visit(page, path)
            await page.locator('header [data-folders-menu]').tap()
            await page.locator('dialog.folders-drawer').getByText('Random note').tap()
            await page.waitForURL((url) => url.pathname !== path)
            expect(await page.locator('h1[data-note-title]').count()).toBe(1)
            await page.goBack()
            expect(new URL(page.url()).pathname).toBe(path)
            await page.goBack()
            expect(new URL(page.url()).pathname).toBe('/')
        } finally {
            await context.close()
        }
    }, 60_000)

    // Review P2 of issue 253: a reload on the entry of a sheet keeps that entry; the next opening
    // takes it, so Back closes the sheet and the Back after it leaves the note.
    test('after a reload on the entry of a sheet, Back closes the next sheet and then leaves the note', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            const path = canonicalPath(GRAPH_NOTE)
            await visit(page, '/')
            await visit(page, path)
            const sheet = page.locator('[data-sheet="graph"]')
            await openSheet(page, 'graph')
            await sheet.waitFor({ state: 'visible' })
            await page.reload()
            await still(page)
            await openSheet(page, 'graph')
            await sheet.waitFor({ state: 'visible' })
            await page.goBack()
            await sheet.waitFor({ state: 'hidden' })
            expect(new URL(page.url()).pathname).toBe(path)
            await page.goBack()
            expect(new URL(page.url()).pathname).toBe('/')
        } finally {
            await context.close()
        }
    }, 60_000)

    // Review P1 of issue 253: a double tap on a neighbor in the sheet of the local graph opens its
    // note in place of the entry of the sheet, as a link of the sheet does: no dead entry.
    test('a double tap on a neighbor in the sheet of the local graph leaves no entry of the sheet behind', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            const path = canonicalPath(GRAPH_NOTE)
            await visit(page, '/')
            await visit(page, path)
            await openSheet(page, 'graph')
            await page.locator('[data-local-graph][data-graph-ready]').waitFor()
            await still(page)
            const box = await page.locator('[data-local-graph] canvas').boundingBox()
            const middle = {
                x: (box?.x ?? 0) + (box?.width ?? 0) / 2,
                y: (box?.y ?? 0) + (box?.height ?? 0) / 2
            }
            // The first neighbor is on the first ring, up and to the right of the note
            // (`local-graph.ts`): find it along that ray, by the card that a tap shows.
            const angle = -Math.PI / 2 + 0.4
            const card = page.locator('[data-local-graph] [data-graph-card]')
            let found: { x: number; y: number } | undefined
            for (let distance = 40; distance < 260 && found === undefined; distance += 8) {
                const point = {
                    x: middle.x + Math.cos(angle) * distance,
                    y: middle.y + Math.sin(angle) * distance
                }
                await page.touchscreen.tap(point.x, point.y)
                await page.waitForTimeout(700)
                if (await card.isVisible()) found = point
            }
            if (found === undefined) throw new Error('no neighbor on the ray of the first one')
            await page.touchscreen.tap(found.x, found.y)
            await page.touchscreen.tap(found.x, found.y)
            await page.waitForURL((url) => url.pathname !== path)
            await page.goBack()
            expect(new URL(page.url()).pathname).toBe(path)
            await page.goBack()
            expect(new URL(page.url()).pathname).toBe('/')
        } finally {
            await context.close()
        }
    }, 120_000)

    test('the panels of a tablet do not change: the drawer at the left, the blocks in the column, no entry in the history', async () => {
        const context = await phone(768, 'dark')
        try {
            const page = await context.newPage()
            await visit(page, canonicalPath(GRAPH_NOTE))
            const entries = await page.evaluate(() => history.length)
            await page.locator('header [data-folders-link]').tap()
            const panel = page.locator('dialog.folders-drawer .folders-panel')
            await panel.waitFor({ state: 'visible' })
            await still(page)
            expect((await panel.boundingBox())?.width).toBe(320)
            expect(await page.evaluate(() => history.length)).toBe(entries)
            // The filter stays at the top while the tree opens at the note (review P5).
            await page.locator('dialog.folders-drawer [aria-current="page"]').waitFor()
            const filter = await panel.getByRole('searchbox').boundingBox()
            expect(filter?.y ?? -1).toBeGreaterThanOrEqual(0)
            expect(filter?.y ?? 999).toBeLessThan(130)
            await page.keyboard.press('Escape')
            await panel.waitFor({ state: 'hidden' })
            const graph = page.locator('[data-local-graph]')
            expect(await graph.evaluate((element) => getComputedStyle(element).position)).toBe(
                'static'
            )
            expect(await page.locator('[data-sheet-close]').first().isVisible()).toBe(false)
        } finally {
            await context.close()
        }
    }, 60_000)

    // Issue 138: the panel opens under the header, inside the screen, with the
    // focus on the current theme; a choice shows at once; Escape and a tap
    // outside close it and give the focus back to the button.
    // Issue 52 (R115): the global graph on a phone, as good as on a desktop.
    test('the graph fills a phone under the header and the breadcrumb, pinches, pans, and shows a card on a tap', async () => {
        for (const [width, height] of [
            [390, SCREEN_HEIGHT],
            [SCREEN_HEIGHT, 390]
        ] as const) {
            const where = `${String(width)} x ${String(height)}`
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                await page.setViewportSize({ width, height })
                await visit(page, GRAPH_PATH)
                await page.locator('[data-graph-ready]').waitFor({ state: 'attached' })
                expect(await check(page), where).toEqual([])
                const canvas = page.locator('[data-graph-canvas]')
                const box = await canvas.boundingBox()
                const bar = await page.locator('.graph-bar').boundingBox()
                expect(Math.round(box?.width ?? 0), where).toBe(width)
                const header = await page.locator('header').first().boundingBox()
                // The row of the breadcrumb (NAV-08, issue 204) is under the header, and
                // the picture right under it.
                const trail = await page.locator('.graph-breadcrumb').boundingBox()
                expect(Math.round(trail?.y ?? 0), where).toBe(
                    Math.round((header?.y ?? 0) + (header?.height ?? 0))
                )
                expect(Math.round(box?.y ?? 0), where).toBe(
                    Math.round((trail?.y ?? 0) + (trail?.height ?? 0))
                )
                // The bar is under the picture, in the screen: it covers nothing of the graph.
                expect((box?.y ?? 0) + (box?.height ?? 0), where).toBeLessThanOrEqual(
                    (bar?.y ?? 0) + 1
                )
                expect((bar?.y ?? 0) + (bar?.height ?? 0), where).toBeLessThanOrEqual(height + 1)
                expect(
                    await canvas.evaluate((element) => getComputedStyle(element).touchAction),
                    where
                ).toBe('none')
                // Two fingers move apart: the graph zooms in, and the page does not move.
                const zoom = async (): Promise<number> =>
                    Number(await canvas.getAttribute('data-graph-zoom'))
                const before = await zoom()
                const session = await context.newCDPSession(page)
                const middle = {
                    x: (box?.x ?? 0) + (box?.width ?? 0) / 2,
                    y: (box?.y ?? 0) + (box?.height ?? 0) / 2
                }
                const touch = async (
                    type: 'touchStart' | 'touchMove' | 'touchEnd',
                    spread: number
                ): Promise<void> => {
                    await session.send('Input.dispatchTouchEvent', {
                        type,
                        touchPoints:
                            type === 'touchEnd'
                                ? []
                                : [
                                      { x: middle.x - spread, y: middle.y, id: 1 },
                                      { x: middle.x + spread, y: middle.y, id: 2 }
                                  ]
                    })
                }
                await touch('touchStart', 20)
                for (const spread of [40, 60, 80, 100]) await touch('touchMove', spread)
                await touch('touchEnd', 0)
                await page.waitForTimeout(100)
                expect(await zoom(), where).toBeGreaterThan(before * 2)
                expect(await page.evaluate(() => scrollY), where).toBe(0)
                // A tap on a node shows its card: the search puts the note in the middle.
                await page.locator('[data-graph-search]').fill('Rain barrel')
                // The list of the answers pops (issue 153): a tap waits until it is still, or
                // Playwright, which finds the answer moving, scrolls the page to tap it.
                await page.locator('.graph-answer').first().waitFor()
                await still(page)
                await page.locator('.graph-answer').first().tap()
                expect(await page.evaluate(() => scrollY), where).toBe(0)
                // The camera flies to the note: the canvas is marked until the frame that ends it.
                await page.waitForFunction(
                    () =>
                        !document
                            .querySelector('[data-graph-canvas]')
                            ?.hasAttribute('data-graph-moving')
                )
                await still(page)
                await page.locator('[data-graph-card-close]').tap()
                // The focus goes back to the element that had it: the search field.
                expect(
                    await page.evaluate(() =>
                        document.activeElement?.hasAttribute('data-graph-search')
                    ),
                    where
                ).toBe(true)
                await page.locator('[data-graph-card]').waitFor({ state: 'hidden' })
                await page.waitForFunction(
                    () =>
                        !document
                            .querySelector('[data-graph-canvas]')
                            ?.hasAttribute('data-graph-moving')
                )
                expect(await page.evaluate(() => scrollY), where).toBe(0)
                await page.touchscreen.tap(middle.x, middle.y)
                await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
                expect(await page.locator('[data-graph-card-link]').textContent(), where).toBe(
                    'Rain barrel'
                )
                // The filters open over the picture, above the bar, within the screen.
                await page.locator('[data-graph-filters] > summary').tap()
                const panel = await page.locator('.graph-filter-panel').boundingBox()
                expect(panel?.x ?? -1, where).toBeGreaterThanOrEqual(0)
                expect((panel?.x ?? 0) + (panel?.width ?? 0), where).toBeLessThanOrEqual(width)
                expect(panel?.y ?? -1, where).toBeGreaterThanOrEqual(64)
                expect(await check(page), where).toEqual([])
                await screenshot(page, `graph-${String(width)}x${String(height)}`, false)
                // A tap outside closes the panel, and so does Escape.
                const filters = page.locator('[data-graph-filters]')
                await page.locator('[data-graph-status]').tap()
                expect(await filters.getAttribute('open'), where).toBeNull()
                await page.locator('[data-graph-filters] > summary').tap()
                expect(await filters.getAttribute('open'), where).toBe('')
                await page.keyboard.press('Escape')
                expect(await filters.getAttribute('open'), where).toBeNull()
            } finally {
                await context.close()
            }
        }
    }, 120_000)

    // Issue 52: a graph opened on a note shows its card; closing it gives the
    // focus to the canvas, never to the search field (a phone would open its keyboard).
    test('the card of a graph opened on a note gives the focus back to the canvas', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            await visit(
                page,
                `${GRAPH_PATH}?note=${encodeURIComponent(canonicalPath('10 Garden/Rain barrel.md'))}`
            )
            await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
            await page.locator('[data-graph-card-close]').tap()
            await page.locator('[data-graph-card]').waitFor({ state: 'hidden' })
            expect(
                await page.evaluate(() => document.activeElement?.hasAttribute('data-graph-canvas'))
            ).toBe(true)
        } finally {
            await context.close()
        }
    }, 60_000)

    // Issue 206: a tap on a node shows its card and opens nothing; a double tap opens its note.
    test('a double tap on a node of the graph opens its note', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            const note = canonicalPath('10 Garden/Rain barrel.md')
            await visit(page, `${GRAPH_PATH}?note=${encodeURIComponent(note)}`)
            await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
            await page.locator('[data-graph-card-close]').tap()
            await page.locator('[data-graph-card]').waitFor({ state: 'hidden' })
            await page.waitForFunction(
                () =>
                    !document
                        .querySelector('[data-graph-canvas]')
                        ?.hasAttribute('data-graph-moving')
            )
            const box = await page.locator('[data-graph-canvas]').boundingBox()
            const x = (box?.x ?? 0) + (box?.width ?? 0) / 2
            const y = (box?.y ?? 0) + (box?.height ?? 0) / 2
            const graph = page.url()
            await page.touchscreen.tap(x, y)
            await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
            await page.waitForTimeout(700)
            expect(page.url()).toBe(graph)
            await page.touchscreen.tap(x, y)
            await page.touchscreen.tap(x, y)
            await page.waitForURL((url) => url.pathname === note)
        } finally {
            await context.close()
        }
    }, 60_000)

    // Issue 52: only the graph covers the safe areas, and pads its edges.
    test('only the graph page covers the safe areas of a phone', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            const viewportOf = async (path: string): Promise<string | null> => {
                await visit(page, path)
                return page.locator('meta[name="viewport"]').getAttribute('content')
            }
            expect(await viewportOf(GRAPH_PATH)).toContain('viewport-fit=cover')
            expect(await page.locator('html[data-safe-areas]').count()).toBe(1)
            for (const path of ['/', canonicalPath(WIDE), SEARCH_PATH]) {
                expect(await viewportOf(path), path).not.toContain('viewport-fit')
                expect(await page.locator('html[data-safe-areas]').count(), path).toBe(0)
            }
        } finally {
            await context.close()
        }
    }, 60_000)

    test('the local graph of a note is a sheet on a phone, with its picture and its list under it', async () => {
        for (const mode of MODES) {
            const context = await phone(390, mode)
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(GRAPH_NOTE))
                await openSheet(page, 'graph')
                const sheet = page.locator('[data-local-graph]')
                await page.locator('[data-local-graph][data-graph-ready]').waitFor()
                expect(await sheet.evaluate((element) => getComputedStyle(element).position)).toBe(
                    'fixed'
                )
                const canvas = await sheet.locator('canvas').boundingBox()
                const list = await sheet.locator('[data-graph-neighbors]').boundingBox()
                expect(canvas?.height ?? 0).toBeGreaterThan(100)
                expect(list?.y ?? 0).toBeGreaterThanOrEqual(
                    (canvas?.y ?? 0) + (canvas?.height ?? 0) - 1
                )
                expect(await check(page), mode).toEqual([])
                await screenshot(page, `local-graph-${mode}`, false)
                await page.keyboard.press('Escape')
                await sheet.waitFor({ state: 'hidden' })
            } finally {
                await context.close()
            }
        }
    }, 120_000)

    // R219: a phone held sideways has the Appearance button and no other control of the theme and
    // the mode. Its panel hangs from a header that stays in place, so the page cannot scroll to
    // the end of it: on a low screen the panel scrolls itself.
    test('every choice of the Appearance panel is within reach on a phone held sideways', async () => {
        for (const [width, height] of [
            [568, 320],
            [740, 288],
            [844, 300]
        ] as const) {
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                await page.setViewportSize({ width, height })
                await visit(page, canonicalPath(WIDE))
                const button = page.getByRole('button', { name: 'Appearance' })
                await button.waitFor()
                // The item that installs the site shows when the browser offers it (R118).
                await page.evaluate(() => {
                    document.querySelector('[data-install]')?.removeAttribute('hidden')
                })
                await button.tap()
                await page.locator('[data-appearance-panel]').waitFor({ state: 'visible' })
                await still(page)
                const controls = page.locator(
                    '[data-appearance-panel] :is(label, [data-install-button])'
                )
                const lost: string[] = []
                for (const control of await controls.all()) {
                    await control.scrollIntoViewIfNeeded()
                    const hit = await control.evaluate((element) => {
                        const box = element.getBoundingClientRect()
                        const at = document.elementFromPoint(
                            box.left + box.width / 2,
                            box.top + box.height / 2
                        )
                        return box.bottom <= innerHeight && at !== null && element.contains(at)
                    })
                    if (!hit) lost.push((await control.innerText()).trim())
                }
                expect(lost, `${String(width)} x ${String(height)} px`).toEqual([])
            } finally {
                await context.close()
            }
        }
    }, 60_000)

    test('the Appearance panel of a phone opens, chooses and closes', async () => {
        for (const width of [320, 390]) {
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(WIDE))
                const button = page.getByRole('button', { name: 'Appearance' })
                await button.waitFor()
                const where = `${String(width)} px`
                const focused = (): Promise<string | null | undefined> =>
                    page.evaluate(() =>
                        document.activeElement?.hasAttribute('data-appearance-button')
                            ? 'button'
                            : document.activeElement?.getAttribute('value')
                    )
                expect(await button.getAttribute('aria-expanded'), where).toBe('false')
                await button.click()
                const panel = page.locator('[data-appearance-panel]')
                await panel.waitFor({ state: 'visible' })
                // The panel pops (issue 153): it is measured once it is still.
                await still(page)
                expect(await button.getAttribute('aria-expanded'), where).toBe('true')
                expect(await focused(), where).toBe('aurora')
                const box = await panel.boundingBox()
                expect(box?.x ?? -1, where).toBeGreaterThanOrEqual(0)
                expect((box?.x ?? 0) + (box?.width ?? 0), where).toBeLessThanOrEqual(width)
                expect(box?.y ?? 0, where).toBeGreaterThanOrEqual(64)
                for (const name of ['Aurora', 'Signal', 'Dark', 'Light']) {
                    const row = page.locator('.appearance-choice', { hasText: name })
                    const height = (await row.boundingBox())?.height ?? 0
                    expect(height, `${where}: ${name}`).toBeGreaterThanOrEqual(44)
                }
                await page.getByRole('radio', { name: 'Signal' }).click()
                await page.waitForFunction(
                    () => document.documentElement.dataset['design'] === 'signal'
                )
                await page.getByRole('radio', { name: 'Light' }).click()
                // With the motion, a change shows at the end of its reveal (issue 153).
                await page.waitForFunction(
                    () => document.documentElement.dataset['theme'] === 'light'
                )
                expect(
                    await page.evaluate(() => [
                        document.documentElement.dataset['design'],
                        document.documentElement.dataset['theme'],
                        localStorage.getItem('design'),
                        localStorage.getItem('mode')
                    ]),
                    where
                ).toEqual(['signal', 'light', 'signal', 'light'])
                await page.keyboard.press('Escape')
                await panel.waitFor({ state: 'hidden' })
                expect(await button.getAttribute('aria-expanded'), where).toBe('false')
                expect(await focused(), where).toBe('button')
                await button.click()
                await panel.waitFor({ state: 'visible' })
                await page.mouse.click(10, 300)
                await panel.waitFor({ state: 'hidden' })
                expect(await focused(), where).toBe('button')
                const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth)
                expect(pageWidth, where).toBeLessThanOrEqual(width)
            } finally {
                await context.close()
            }
        }
    }, 120_000)
})

interface ReadingProgress {
    /** The share of the strip in its full color, from 0 to 1; null when the strip shows no progress. */
    read: number | null
    /** The height of the header. */
    header: number
}

/**
 * The reading progress of the strip of the header (issue 240): its muted part
 * is the pseudo-element before the header, scaled down from the right as the
 * reader goes through the text.
 */
function READING_PROGRESS(): ReadingProgress {
    const header = document.querySelector('.site-header')
    if (header === null) throw new Error('the page has no header')
    const muted = getComputedStyle(header, '::before')
    const height = header.getBoundingClientRect().height
    if (muted.content === 'none' || muted.content === 'normal')
        return { read: null, header: height }
    const scale = muted.scale === 'none' ? 1 : parseFloat(muted.scale)
    return { read: Math.round((1 - scale) * 1000) / 1000, header: height }
}

/** The header of a phone (issues 100, 252 and 286). */
function checkPhoneHeader(
    header: ReturnType<typeof HEADER_BOXES>,
    width: number,
    where: string,
    reader: boolean
): void {
    expect(
        header.controls.map((control) => control.name),
        where
    ).toEqual(
        reader
            ? ['menu', 'reader', 'appearance', 'graph', 'search']
            : ['menu', 'appearance', 'graph', 'search']
    )
    expect(header.row.height, where).toBe(64)
    // Issue 252: the button of the folder drawer is at the far left, before the logo.
    // Issue 286: 4 px from the edge, so that its icon is 16 px from it, as the text of the page.
    expect(header.controls[0]?.left, where).toBe(4)
    expect(header.mark?.left ?? header.name.left, where).toBeGreaterThanOrEqual(
        header.controls[0]?.right ?? width
    )
    for (const control of header.controls) {
        const named = `${where}: ${control.name}`
        expect(control.height, named).toBeGreaterThanOrEqual(44)
        expect(control.width, named).toBeGreaterThanOrEqual(44)
        expect(control.top, named).toBeGreaterThanOrEqual(0)
        expect(control.bottom, named).toBeLessThanOrEqual(64)
        expect(control.right, named).toBeLessThanOrEqual(width)
    }
    // No control covers the next one.
    for (const [index, control] of header.controls.entries()) {
        const before = header.controls[index - 1]
        if (before === undefined) continue
        expect(control.left, `${where}: ${control.name}`).toBeGreaterThanOrEqual(before.right)
    }
    expect(header.name.text, where).toBe('Sébastien’s Notes')
    // Issue 286: in the reader mode below 360 px, five buttons of 44 px leave 72 px: the flower
    // of 20 px shows alone, and the name is for screen readers only (no cut text).
    if (reader && width < 360) {
        expect(header.name.width, where).toBeLessThanOrEqual(1)
        expect(header.mark?.width, where).toBe(20)
        expect(header.mark?.height, where).toBe(20)
        expect(header.mark?.right ?? width, where).toBeLessThanOrEqual(
            header.controls[1]?.left ?? 0
        )
        expect(header.pageWidth, where).toBeLessThanOrEqual(width)
        return
    }
    // Issue 286: the whole name on one line, not cut.
    expect(header.name.right, where).toBeLessThanOrEqual(header.controls[1]?.left ?? 0)
    expect(header.name.lines, where).toBe(1)
    expect(header.name.cut, where).toBe(false)
    // The flower is 20 px on a phone, from 360 px; below, and in the reader mode, the name takes
    // its room.
    if (width < 360 || reader) {
        expect(header.mark, where).toBeNull()
    } else {
        expect(header.mark?.width, where).toBe(20)
        expect(header.mark?.height, where).toBe(20)
        expect(header.mark?.right ?? width, where).toBeLessThanOrEqual(header.name.left - 6)
    }
    expect(header.pageWidth, where).toBeLessThanOrEqual(width)
}

/** The boxes of the header of the page: its row, the flower, the site name, and each shown control. */
function HEADER_BOXES(): {
    row: { height: number }
    mark: { left: number; right: number; width: number; height: number } | null
    name: {
        text: string
        left: number
        right: number
        width: number
        lines: number
        cut: boolean
    }
    controls: {
        name: string
        top: number
        bottom: number
        left: number
        right: number
        width: number
        height: number
    }[]
    pageWidth: number
} {
    const header = document.querySelector('.site-header')
    const row = header?.firstElementChild
    const name = row?.querySelector('a[href="/"] .display')
    if (!(row instanceof HTMLElement) || !(name instanceof HTMLElement)) {
        throw new Error('the header has no row or no site name')
    }
    const named: [string, string][] = [
        // The button of the folder drawer of a phone (issue 252).
        ['menu', '[data-folders-menu]'],
        // The toggle of the reader mode, in the header of a phone in the reader mode (issue 4).
        ['reader', '[data-reader-toggle="header"]'],
        ['appearance', '[data-appearance-button]'],
        // The links to the folder tree (issue 205) and to the graph.
        ['folders', '[data-folders-link]'],
        ['graph', '[data-graph-link]'],
        ['search', '[data-search-link]']
    ]
    const controls = []
    for (const [label, selector] of named) {
        const control = row.querySelector(selector)
        // A control that its script did not show yet, or that the size of the screen hides.
        if (!(control instanceof HTMLElement) || !control.checkVisibility()) continue
        const box = control.getBoundingClientRect()
        controls.push({
            name: label,
            top: box.top,
            bottom: box.bottom,
            left: box.left,
            right: box.right,
            width: box.width,
            height: box.height
        })
    }
    const box = name.getBoundingClientRect()
    const lineHeight = parseFloat(getComputedStyle(name).lineHeight)
    const flower = row.querySelector('a[href="/"] svg')
    const markBox =
        flower instanceof SVGElement && flower.checkVisibility()
            ? flower.getBoundingClientRect()
            : null
    return {
        row: { height: row.getBoundingClientRect().height },
        mark:
            markBox === null
                ? null
                : {
                      left: markBox.left,
                      right: markBox.right,
                      width: markBox.width,
                      height: markBox.height
                  },
        name: {
            text: name.textContent.trim(),
            left: box.left,
            right: box.right,
            width: box.width,
            lines: Math.round(box.height / lineHeight),
            cut: name.scrollWidth > name.clientWidth
        },
        controls,
        pageWidth: document.documentElement.scrollWidth
    }
}
