import { expect, test, type Page } from '@playwright/test'
import { PIN_KEY, PIN_OFF, WIDTH_KEY } from '../src/folders/pin.ts'
import { PAGES, openPage } from './pages.ts'

// The drawer of the folders in real engines (issue 211, slice 2, R147): the
// Folders button of the header opens it on a tablet and a desktop, the menu
// button at the left of the header (issue 252), the More sheet and the palette
// open it on a phone; it opens at the current note with
// its path open, closes with Escape, the backdrop or a note. On a wide screen
// it is pinned beside the text by default (issue 255), with no layout shift,
// and a reader who unpins it keeps that choice.

const DRAWER = 'dialog.folders-drawer'

/** True when the focus is inside the drawer. */
async function focusInDrawer(page: Page): Promise<boolean> {
    return page.evaluate(
        (selector) => document.querySelector(selector)?.contains(document.activeElement) ?? false,
        DRAWER
    )
}

/** The layout shifts of the page since it started, in the unit of the Layout Instability API. */
async function startShiftCount(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const names: string[] = []
        const total = { value: 0, names }
        Object.assign(window, { shifts: total })
        new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
                const shift = entry as PerformanceEntry & {
                    value: number
                    hadRecentInput: boolean
                    sources?: { node?: Element }[]
                }
                if (shift.hadRecentInput) continue
                total.value += shift.value
                for (const source of shift.sources ?? []) {
                    const node = source.node
                    names.push(`${node?.tagName ?? '?'}.${node?.className ?? ''}`)
                }
            }
        }).observe({ type: 'layout-shift', buffered: true })
    })
}

/** True when the point of the page is on the handle that resizes the pinned drawer. */
async function handleAt(page: Page, x: number, y: number): Promise<boolean> {
    return page.evaluate(
        ([left, top]) =>
            document.elementFromPoint(left ?? 0, top ?? 0)?.closest('[role="separator"]') != null,
        [x, y]
    )
}

async function shiftsOf(page: Page): Promise<{ value: number; names: string[] }> {
    return page.evaluate(() => Reflect.get(window, 'shifts') as { value: number; names: string[] })
}

test.describe('the drawer of the folders from the header', () => {
    test.beforeEach(() => {
        test.skip(
            test.info().project.name.endsWith('-phone'),
            'a phone has no Folders button: the More sheet and the palette open it'
        )
    })

    test('opens at the current note with its path open, and closes with Escape, the focus back on its button', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        const button = page.locator('header [data-folders-link]')
        await button.click()
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('open', '')
        const current = drawer.locator('[aria-current="page"]')
        await expect(current).toBeVisible()
        await expect(current).toHaveText('Rain barrel')
        expect(await focusInDrawer(page)).toBe(true)
        // The folders of its path are open; the others are closed.
        await expect(drawer.locator('li[aria-expanded="true"]').first()).toBeVisible()
        await expect(drawer.locator('li[aria-expanded="false"]').first()).toBeVisible()
        // The filter stays at the top while the tree opens at the note (review of issue 253).
        const filter = await drawer.getByRole('searchbox').boundingBox()
        expect(filter?.y ?? -1).toBeGreaterThanOrEqual(0)
        expect(filter?.y ?? 999).toBeLessThan(130)
        // It slides in from the left, over the page, with the same panel at every size.
        const box = await drawer.locator('.folders-panel').boundingBox()
        expect(box?.x).toBe(0)
        expect(box?.width ?? 0).toBeLessThanOrEqual(320)
        await page.keyboard.press('Escape')
        await expect(drawer).toBeHidden()
        await expect(button).toBeFocused()
    })

    test('closes with a tap on the backdrop, and with a tap on a note, which opens it', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        const button = page.locator('header [data-folders-link]')
        await button.click()
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('open', '')
        const width = page.viewportSize()?.width ?? 0
        await page.mouse.click(Math.round(width / 2), 300)
        await expect(drawer).toBeHidden()
        await button.click()
        const other = drawer.locator('a.folder-note:not([aria-current])').first()
        await expect(other).toBeVisible()
        const href = await other.getAttribute('href')
        await other.click()
        await page.waitForURL((url) => url.pathname === href)
    })

    test('filters the names of the folders, and has a link to the folders page at its foot', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        await page.locator('header [data-folders-link]').click()
        const drawer = page.locator(DRAWER)
        const filter = drawer.getByRole('searchbox', { name: 'Filter the folders' })
        await filter.fill('garden')
        await expect(drawer.locator('.folder-name', { hasText: 'Garden' }).first()).toBeVisible()
        await expect(drawer.locator('[role="status"]')).toContainText(/\d folders? (and|match)/u)
        await expect(drawer.getByRole('link', { name: 'Open the folders page' })).toHaveAttribute(
            'href',
            '/-/folders'
        )
    })

    test('finds a note by the names of its folders and its title, and marks it (issue 293)', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        await page.locator('header [data-folders-link]').click()
        const drawer = page.locator(DRAWER)
        const filter = drawer.getByRole('searchbox', { name: 'Filter the folders' })
        await filter.fill('recipes crust')
        const found = drawer.locator('a.folder-match', { hasText: 'Salt + pepper crust' })
        await expect(found).toBeVisible()
        await expect(found.locator('xpath=ancestor::li[@aria-expanded][1]')).toHaveAttribute(
            'aria-expanded',
            'true'
        )
        await expect(drawer.locator('[role="status"]')).toContainText('note')
        const href = await found.getAttribute('href')
        await found.click()
        await page.waitForURL((url) => url.pathname === href)
    })

    test('finds a note by its title on the folders page too (issue 293)', async ({ page }) => {
        await page.goto('/-/folders')
        const folders = page.locator('[data-folders]')
        await folders.getByRole('searchbox', { name: 'Filter the folders' }).fill('recipes crust')
        await expect(
            folders.locator('a.folder-match', { hasText: 'Salt + pepper crust' })
        ).toBeVisible()
    })

    test('opens at the top level on a page with no folder', async ({ page }) => {
        await openPage(page, 'home', 'dark')
        await page.locator('header [data-folders-link]').click()
        const drawer = page.locator(DRAWER)
        await expect(drawer.locator('li[aria-expanded="false"]').first()).toBeVisible()
        await expect(drawer.locator('li[aria-expanded="true"]')).toHaveCount(0)
        await expect(drawer.locator('[aria-current="page"]')).toHaveCount(0)
    })

    test('has no menu button at the left of the header: the header does not change (issue 252)', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        await expect(page.locator('header [data-folders-menu]')).toBeHidden()
        await expect(page.locator('header [data-folders-link]')).toBeVisible()
    })

    test('the palette opens it with its command', async ({ page }) => {
        await openPage(page, 'short', 'dark')
        await page.keyboard.press('Control+k')
        // The palette loads at its first opening: type when it is there.
        const field = page.locator('dialog.palette input')
        await expect(field).toBeFocused()
        await page.keyboard.type('>folders')
        await expect(page.getByRole('option', { name: /Open the folders/u })).toBeVisible()
        await page.keyboard.press('Enter')
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('open', '')
        await expect(drawer.locator('[aria-current="page"]')).toBeVisible()
    })
})

test.describe('the drawer of the folders on a phone', () => {
    test.beforeEach(() => {
        test.skip(
            !test.info().project.name.endsWith('-phone'),
            'the More sheet shows on a phone only'
        )
    })

    test('opens from the Folders entry of the More sheet, and gives the focus back to the More button', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        await expect(page.locator('header [data-folders-link]')).toBeHidden()
        const more = page.getByRole('button', { name: 'More actions' })
        await more.click()
        await page.locator('#more-sheet').getByRole('button', { name: 'Folders' }).click()
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('open', '')
        await expect(drawer.locator('[aria-current="page"]')).toBeVisible()
        expect(await focusInDrawer(page)).toBe(true)
        // No keyboard on a phone: the focus is not in the filter field.
        await expect(drawer.getByRole('searchbox')).not.toBeFocused()
        // The panel fills the screen (issue 253): its Close button closes it.
        const box = await drawer.locator('.folders-panel').boundingBox()
        expect(box).toEqual({ x: 0, y: 0, ...(page.viewportSize() ?? { width: 0, height: 0 }) })
        await drawer.getByRole('button', { name: 'Close the folders' }).click()
        await expect(drawer).toBeHidden()
        await expect(more).toBeFocused()
    })

    // Issue 253: Back closes the drawer and leaves the reader on the page; Close and Escape
    // leave no entry in the history; a tap on a note opens it in place of the entry.
    test('Back closes it, Escape leaves no entry in the history, and a note replaces its entry', async ({
        page
    }) => {
        await openPage(page, 'home', 'dark')
        await page.goto(PAGES.short)
        const menu = page.locator('header [data-folders-menu]')
        const drawer = page.locator(DRAWER)
        await menu.click()
        await expect(drawer).toHaveAttribute('open', '')
        await page.evaluate(() => {
            history.back()
        })
        await expect(drawer).toBeHidden()
        expect(page.url()).toContain(PAGES.short)
        await expect(menu).toBeFocused()
        await menu.click()
        await expect(drawer).toHaveAttribute('open', '')
        await page.keyboard.press('Escape')
        await expect(drawer).toBeHidden()
        await menu.click()
        const other = drawer.locator('a.folder-note:not([aria-current])').first()
        const href = (await other.getAttribute('href')) ?? ''
        await other.click()
        await page.waitForURL((url) => url.pathname === href)
        await page.goBack()
        await expect(page).toHaveURL((url) => url.pathname === PAGES.short)
        await page.goBack()
        await expect(page).toHaveURL((url) => url.pathname === PAGES.home)
    })

    // Issue 252: the menu button at the far left of the header, on every page with the drawer.
    for (const type of ['short', 'home', 'folder'] as const) {
        test(`opens from the menu button at the left of the header on the ${type} page, and gives the focus back to it`, async ({
            page
        }) => {
            await openPage(page, type, 'dark')
            const menu = page.locator('header [data-folders-menu]')
            await expect(menu).toHaveAccessibleName('Menu')
            const box = await menu.boundingBox()
            // Issue 286: 4 px from the edge, so that its icon is 16 px from it.
            expect(box?.x).toBe(4)
            expect(box?.width).toBe(44)
            expect(box?.height).toBe(44)
            const logo = await page.locator('header a[href="/"]').boundingBox()
            expect(logo?.x ?? 0).toBeGreaterThan((box?.x ?? 0) + (box?.width ?? 0))
            const drawer = page.locator(DRAWER)
            await menu.click()
            await expect(drawer).toHaveAttribute('open', '')
            expect(await focusInDrawer(page)).toBe(true)
            // R219: the pages of the site first, then the folders.
            await expect(drawer.getByRole('heading')).toHaveText(['Menu', 'Folders'])
            await expect(drawer.getByRole('link', { name: 'Note types' })).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(drawer).toBeHidden()
            await expect(menu).toBeFocused()
            await menu.click()
            await drawer.getByRole('button', { name: 'Close the menu' }).click()
            await expect(drawer).toBeHidden()
            await expect(menu).toBeFocused()
        })
    }

    test('the palette opens it with its command', async ({ page }) => {
        await openPage(page, 'short', 'dark')
        await page.locator('[data-palette]').click()
        await expect(page.locator('dialog.palette input')).toBeFocused()
        await page.keyboard.type('>folders')
        await expect(page.getByRole('option', { name: /Open the folders/u })).toBeVisible()
        await page.keyboard.press('Enter')
        await expect(page.locator(DRAWER)).toHaveAttribute('open', '')
    })

    test('has no Pin button: the screen is not wide', async ({ page }) => {
        await openPage(page, 'short', 'dark')
        await page.getByRole('button', { name: 'More actions' }).click()
        await page.locator('#more-sheet').getByRole('button', { name: 'Folders' }).click()
        await expect(page.locator(`${DRAWER} [data-folders-pin]`)).toBeHidden()
    })
})

test.describe('the button that reveals the current page (issue 261)', () => {
    /** Opens the drawer from the header: the menu button on a phone, the Folders button elsewhere. */
    async function openDrawer(page: Page): Promise<void> {
        const phone = test.info().project.name.endsWith('-phone')
        const control = phone ? 'header [data-folders-menu]' : 'header [data-folders-link]'
        await page.locator(control).click()
        await expect(page.locator(DRAWER)).toHaveAttribute('open', '')
    }

    test('opens the path again, keeps the folders that the reader opened, and clears a filter that hides the note', async ({
        page
    }) => {
        await openPage(page, 'short', 'dark')
        await openDrawer(page)
        const drawer = page.locator(DRAWER)
        const reveal = drawer.getByRole('button', { name: 'Reveal the current page' })
        await expect(reveal).toBeVisible()
        await expect(reveal).toHaveAttribute('title', 'Reveal the current page')
        const current = drawer.locator('[aria-current="page"]')
        await expect(current).toBeVisible()
        // The reader opens another folder and closes the folder of the note.
        const other = drawer.locator('li[aria-expanded="false"]').first()
        const name = (await other.locator(':scope > .folder-row .folder-name').textContent()) ?? ''
        const opened = drawer.locator('li[role="treeitem"]').filter({
            has: page.locator(':scope > .folder-row .folder-name', { hasText: name })
        })
        await opened.locator(':scope > .folder-row').click()
        await expect(opened).toHaveAttribute('aria-expanded', 'true')
        await drawer
            .locator('li[aria-expanded="true"]')
            .first()
            .locator(':scope > .folder-row')
            .click()
        await expect(current).toBeHidden()
        await reveal.click()
        await expect(current).toBeFocused()
        await expect(current).toBeInViewport()
        await expect(opened).toHaveAttribute('aria-expanded', 'true')
        // A filter that hides the note: the keyboard reveals it, and the filter is cleared.
        const filter = drawer.getByRole('searchbox', { name: 'Filter the folders' })
        await filter.fill(name)
        await expect(drawer.locator('[role="status"]')).toContainText(/\d folders? (and|match)/u)
        await expect(current).toHaveCount(0)
        await reveal.focus()
        await page.keyboard.press('Enter')
        await expect(filter).toHaveValue('')
        await expect(current).toBeFocused()
        await expect(current).toBeInViewport()
    })

    test('is hidden on a page that is not in the tree', async ({ page }) => {
        await openPage(page, 'home', 'dark')
        await openDrawer(page)
        const drawer = page.locator(DRAWER)
        await expect(drawer.locator('li[role="treeitem"]').first()).toBeVisible()
        await expect(drawer.locator('[data-folders-reveal]')).toBeHidden()
    })
})

test.describe('a page that loads nothing of the drawer before it opens', () => {
    test('loads no folder list and no drawer code before the first opening', async ({ page }) => {
        const requests: string[] = []
        page.on('request', (request) => requests.push(new URL(request.url()).pathname))
        await openPage(page, 'short', 'dark')
        await page.waitForTimeout(500)
        expect(requests.filter((path) => path.startsWith('/-/folders'))).toEqual([])
        expect(requests.filter((path) => path.includes('drawer-bundle'))).toEqual([])
    })
})

test.describe('the pinned drawer on a wide screen', () => {
    test.beforeEach(() => {
        test.skip(!test.info().project.name.endsWith('-desktop'), 'a wide screen is a desktop')
    })

    test('is pinned on a first visit, an unpin stays across a reload and the next page, and so does a pin', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        await openPage(page, 'short', 'dark')
        const html = page.locator('html')
        const drawer = page.locator(DRAWER)
        await expect(html).toHaveAttribute('data-folders-pinned', '')
        await expect(drawer).toHaveAttribute('data-pinned', '')
        await expect(drawer).toHaveAttribute('open', '')
        await expect(drawer.getByRole('button', { name: 'Pin' })).toHaveAttribute(
            'aria-pressed',
            'true'
        )
        // No backdrop: the page stays usable beside it.
        await page.locator('[data-note-title]').click()
        await expect(drawer).toHaveAttribute('open', '')
        await page.goto(PAGES.person)
        await expect(drawer).toHaveAttribute('data-pinned', '')
        await expect(page.locator(`${DRAWER} [aria-current="page"]`)).toBeVisible()
        await drawer.getByRole('button', { name: 'Pin' }).click()
        await expect(drawer).toBeHidden()
        await expect(html).not.toHaveAttribute('data-folders-pinned')
        expect(await page.evaluate((key) => localStorage.getItem(key), PIN_KEY)).toBe(PIN_OFF)
        // A reload, then another page: no pin, no reserved place, no drawer.
        for (const reload of [true, false]) {
            if (reload) await page.reload()
            else await page.goto(PAGES.short)
            await expect(html).not.toHaveAttribute('data-folders-pinned')
            await expect(page.locator('body')).toHaveCSS('padding-left', '0px')
            await expect(drawer).toHaveCount(0)
        }
        // Pin again: it stays pinned on the next load.
        await page.locator('header [data-folders-link]').click()
        await drawer.getByRole('button', { name: 'Pin' }).click()
        await expect(drawer).toHaveAttribute('data-pinned', '')
        await page.reload()
        await expect(html).toHaveAttribute('data-folders-pinned', '')
        await expect(drawer).toHaveAttribute('data-pinned', '')
    })

    test('takes no focus when it shows pinned on a first visit: the skip link is still the first Tab stop', async ({
        page,
        browserName
    }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        await openPage(page, 'short', 'dark')
        await expect(page.locator(DRAWER)).toHaveAttribute('data-pinned', '')
        expect(await focusInDrawer(page)).toBe(false)
        // WebKit moves the focus with Tab to form controls only: the skip link is a link.
        if (browserName === 'webkit') return
        await page.keyboard.press('Tab')
        await expect(page.getByRole('link', { name: 'Skip to the content' })).toBeFocused()
    })

    test('a narrow window that widens gets the pinned drawer, and takes no focus', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await openPage(page, 'short', 'dark')
        await page.setViewportSize({ width: 1800, height: 900 })
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('data-pinned', '')
        await expect(drawer.locator('.folders-panel')).toBeVisible()
        expect(await focusInDrawer(page)).toBe(false)
    })

    test('an open overlay becomes the pinned drawer when the window widens: no empty column', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await openPage(page, 'short', 'dark')
        await page.locator('header [data-folders-link]').click()
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('open', '')
        await expect(drawer).not.toHaveAttribute('data-pinned')
        await page.setViewportSize({ width: 1800, height: 900 })
        await expect(drawer).toHaveAttribute('data-pinned', '')
        await expect(drawer).toHaveAttribute('open', '')
        await expect(page.locator('html')).not.toHaveClass(/folders-open/u)
        await expect(drawer.locator('.folders-panel')).toBeVisible()
        // A pinned drawer stays on Escape.
        await page.keyboard.press('Escape')
        await expect(drawer).toHaveAttribute('open', '')
        await expect(drawer).toHaveAttribute('data-pinned', '')
    })

    test('leaves the folders page to its own tree: no pinned drawer and no reserved place', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        const requests: string[] = []
        page.on('request', (request) => requests.push(new URL(request.url()).pathname))
        await page.goto('/-/folders')
        await page.waitForTimeout(500)
        await expect(page.locator('body')).toHaveCSS('padding-left', '0px')
        await expect(page.locator(DRAWER)).toHaveCount(0)
        expect(requests.filter((path) => path.includes('drawer-bundle'))).toEqual([])
    })

    test('with no script, pins nothing and reserves no place', async ({ browser, baseURL }) => {
        const context = await browser.newContext({
            javaScriptEnabled: false,
            viewport: { width: 1800, height: 900 },
            ...(baseURL === undefined ? {} : { baseURL })
        })
        try {
            const page = await context.newPage()
            await page.goto(PAGES.short)
            await expect(page.locator('html')).not.toHaveAttribute('data-folders-pinned')
            await expect(page.locator('body')).toHaveCSS('padding-left', '0px')
        } finally {
            await context.close()
        }
    })

    test('keeps the text where it is from the first paint of a first visit: no layout shift, and the text is not narrowed', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        await startShiftCount(page)
        await page.clock.setFixedTime('2031-05-01T00:00:00Z')
        await page.goto(PAGES.long, { waitUntil: 'commit' })
        // Before the code of the drawer: the place is reserved, the text is where it will stay.
        await page.waitForSelector('[data-note-body]', { state: 'attached' })
        const text = page.locator('.note-text').first()
        const before = await text.boundingBox()
        await expect(page.locator(DRAWER)).toHaveAttribute('data-pinned', '')
        await page.evaluate(async () => {
            await document.fonts.ready
        })
        const after = await text.boundingBox()
        expect(after?.x).toBe(before?.x)
        expect(after?.width).toBe(before?.width)
        // 41 rem of text, as a page with no drawer.
        expect(after?.width).toBe(656)
        // The drawer holds the left of the screen, the text starts after it.
        expect(after?.x ?? 0).toBeGreaterThan(288)
        const shifts = await shiftsOf(page)
        // What the pin could move: the frame of the page, the layout of the note, the drawer.
        // A paragraph that its late font reflows is not the pin (it shifts without it too).
        const frame =
            /^(BODY|MAIN|HEADER|FOOTER|NAV|DIALOG|ASIDE)\.|note-layout|note-outline|title-band|site-header|folders/u
        expect(shifts.names.filter((name) => frame.test(name))).toEqual([])
    })

    test('on a screen that is not wide, a first visit gets the overlay, no reserved place and no drawer code at load', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        const requests: string[] = []
        page.on('request', (request) => requests.push(new URL(request.url()).pathname))
        await openPage(page, 'short', 'dark')
        await page.waitForTimeout(500)
        expect(requests.filter((path) => path.startsWith('/-/folders'))).toEqual([])
        expect(requests.filter((path) => path.includes('drawer-bundle'))).toEqual([])
        await expect(page.locator('body')).toHaveCSS('padding-left', '0px')
        await page.locator('header [data-folders-link]').click()
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('open', '')
        await expect(drawer).not.toHaveAttribute('data-pinned')
        await expect(drawer.getByRole('button', { name: 'Pin' })).toBeHidden()
    })

    test('resizes with a drag of its handle: the text keeps its column, and the width stays for the next load with no shift (issue 292)', async ({
        page
    }) => {
        // 112.5 rem: the drawer gets 8.5 rem of free space past 104 rem, so 26.5 rem at most.
        await page.setViewportSize({ width: 1800, height: 900 })
        await openPage(page, 'long', 'dark')
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('data-pinned', '')
        const handle = page.getByRole('separator', { name: 'Resize the folders' })
        await expect(handle).toBeVisible()
        await expect(handle).toHaveAttribute('aria-valuenow', '18')
        await expect(handle).toHaveAttribute('aria-valuemax', '26.5')
        const text = page.locator('.note-text').first()
        const box = await handle.boundingBox()
        const x = (box?.x ?? 0) + (box?.width ?? 0) / 2
        const y = (box?.y ?? 0) + 200
        // The handle starts at the edge of the drawer, outside it: the rows keep their clicks.
        expect(Math.round(box?.x ?? 0)).toBe(288)
        expect(await handleAt(page, 284, y)).toBe(false)
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 32, y, { steps: 4 })
        await page.mouse.move(x + 64, y, { steps: 4 })
        await page.mouse.up()
        await expect(handle).toHaveAttribute('aria-valuenow', '22')
        expect((await drawer.boundingBox())?.width).toBe(352)
        await expect(page.locator('body')).toHaveCSS('padding-left', '352px')
        expect((await text.boundingBox())?.width).toBe(656)
        expect(await page.evaluate((key) => localStorage.getItem(key), WIDTH_KEY)).toBe('22')
        // Past the free space it stops, and the page never scrolls sideways.
        await page.mouse.move(x + 64, y)
        await page.mouse.down()
        await page.mouse.move(x + 400, y, { steps: 4 })
        await page.mouse.up()
        await expect(handle).toHaveAttribute('aria-valuenow', '26.5')
        expect((await text.boundingBox())?.width).toBe(656)
        expect(
            await page.evaluate(
                () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
            )
        ).toBe(true)
        // The next load keeps the width from the first paint: the text does not move.
        await startShiftCount(page)
        await page.goto(PAGES.long, { waitUntil: 'commit' })
        await page.waitForSelector('[data-note-body]', { state: 'attached' })
        await expect(page.locator('body')).toHaveCSS('padding-left', '424px')
        const before = await text.boundingBox()
        await expect(drawer).toHaveAttribute('data-pinned', '')
        expect((await drawer.boundingBox())?.width).toBe(424)
        expect((await text.boundingBox())?.x).toBe(before?.x)
        const shifts = await shiftsOf(page)
        expect(shifts.names.filter((name) => /folders|note-layout|^BODY\./u.test(name))).toEqual([])
        // A double click gives the default width back.
        await handle.dblclick()
        await expect(handle).toHaveAttribute('aria-valuenow', '18')
        await expect(page.locator('body')).toHaveCSS('padding-left', '288px')
        expect(await page.evaluate((key) => localStorage.getItem(key), WIDTH_KEY)).toBeNull()
    })

    test('resizes with the keyboard: the arrows by 1 rem, Home and End to the limits, Enter to the default (issue 292)', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        await openPage(page, 'short', 'dark')
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('data-pinned', '')
        const handle = page.getByRole('separator', { name: 'Resize the folders' })
        await handle.focus()
        await page.keyboard.press('ArrowRight')
        await expect(handle).toHaveAttribute('aria-valuenow', '19')
        expect((await drawer.boundingBox())?.width).toBe(304)
        await page.keyboard.press('ArrowLeft')
        await page.keyboard.press('ArrowLeft')
        await expect(handle).toHaveAttribute('aria-valuenow', '17')
        await page.keyboard.press('Home')
        await expect(handle).toHaveAttribute('aria-valuenow', '14')
        expect((await drawer.boundingBox())?.width).toBe(224)
        await page.keyboard.press('End')
        await expect(handle).toHaveAttribute('aria-valuenow', '26.5')
        // A narrower window clamps the drawer to its free space: the text keeps its column.
        await page.setViewportSize({ width: 1700, height: 900 })
        await expect(handle).toHaveAttribute('aria-valuenow', '20.25')
        expect((await drawer.boundingBox())?.width).toBe(324)
        await page.keyboard.press('Enter')
        await expect(handle).toHaveAttribute('aria-valuenow', '18')
        expect(await page.evaluate((key) => localStorage.getItem(key), WIDTH_KEY)).toBeNull()
        await expect(handle).toBeFocused()
    })

    test('keeps the rows and the scroll bar of the tree free, also with a touch screen: the handle lies outside the drawer (issue 292)', async ({
        browser,
        baseURL
    }) => {
        for (const hasTouch of [false, true]) {
            const context = await browser.newContext({
                hasTouch,
                viewport: { width: 1888, height: 900 },
                ...(baseURL === undefined ? {} : { baseURL })
            })
            try {
                const page = await context.newPage()
                await page.goto(PAGES.short)
                await expect(page.locator(DRAWER)).toHaveAttribute('data-pinned', '')
                const handle = page.getByRole('separator', { name: 'Resize the folders' })
                await expect(handle).toBeVisible()
                const box = await handle.boundingBox()
                const edge = (await page.locator(DRAWER).boundingBox())?.width ?? 0
                expect(Math.round(box?.x ?? 0)).toBe(Math.round(edge))
                const coarse = await page.evaluate(
                    () => matchMedia('(any-pointer: coarse)').matches
                )
                // 24 px for a finger: the room between the drawer and the page (R186).
                expect(box?.width).toBe(coarse ? 24 : 8)
                for (const inside of [2, 10, 20]) {
                    expect(await handleAt(page, edge - inside, 300), `${String(inside)} px`).toBe(
                        false
                    )
                }
                expect(await handleAt(page, edge + 4, 300)).toBe(true)
            } finally {
                await context.close()
            }
        }
    })

    test('has no handle in the overlay of a screen that is not wide', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await openPage(page, 'short', 'dark')
        await page.locator('header [data-folders-link]').click()
        await expect(page.locator(DRAWER)).toHaveAttribute('open', '')
        await expect(page.getByRole('separator', { name: 'Resize the folders' })).toHaveCount(0)
    })

    test('reveals the current page in the pinned drawer: only the tree scrolls, the page stays (issue 261)', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        await openPage(page, 'long', 'dark')
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('data-pinned', '')
        const current = drawer.locator('[aria-current="page"]')
        await expect(current).toBeVisible()
        await drawer
            .locator('li[aria-expanded="true"]')
            .first()
            .locator(':scope > .folder-row')
            .click()
        await expect(current).toBeHidden()
        await page.evaluate(() => {
            window.scrollTo(0, 600)
        })
        const before = await page.evaluate(() => window.scrollY)
        expect(before).toBeGreaterThan(0)
        await drawer.getByRole('button', { name: 'Reveal the current page' }).click()
        await expect(current).toBeFocused()
        await expect(current).toBeInViewport()
        expect(await page.evaluate(() => window.scrollY)).toBe(before)
    })
})
