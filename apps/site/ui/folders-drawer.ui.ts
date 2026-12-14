import { expect, test, type Page } from '@playwright/test'
import { PAGES, openPage } from './pages.ts'

// The drawer of the folders in real engines (issue 211, slice 2, R147): the
// Folders button of the header opens it on a tablet and a desktop, the menu
// button at the left of the header (issue 252), the More sheet and the palette
// open it on a phone; it opens at the current note with
// its path open, closes with Escape, the backdrop or a note, and a reader
// can pin it beside the text on a wide screen without a layout shift.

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
        await expect(drawer.locator('[role="status"]')).toContainText('in the folders that match')
        await expect(drawer.getByRole('link', { name: 'Open the folders page' })).toHaveAttribute(
            'href',
            '/-/folders'
        )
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
            await expect(menu).toHaveAccessibleName('Folders')
            const box = await menu.boundingBox()
            expect(box?.x).toBe(16)
            expect(box?.width).toBe(44)
            expect(box?.height).toBe(44)
            const logo = await page.locator('header a[href="/"]').boundingBox()
            expect(logo?.x ?? 0).toBeGreaterThan((box?.x ?? 0) + (box?.width ?? 0))
            const drawer = page.locator(DRAWER)
            await menu.click()
            await expect(drawer).toHaveAttribute('open', '')
            expect(await focusInDrawer(page)).toBe(true)
            await page.keyboard.press('Escape')
            await expect(drawer).toBeHidden()
            await expect(menu).toBeFocused()
            await menu.click()
            await drawer.getByRole('button', { name: 'Close the folders' }).click()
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

    test('pins beside the text, stays on the next page, and unpins', async ({ page }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        await openPage(page, 'short', 'dark')
        await page.locator('header [data-folders-link]').click()
        const drawer = page.locator(DRAWER)
        await drawer.getByRole('button', { name: 'Pin' }).click()
        await expect(drawer).toHaveAttribute('data-pinned', '')
        await expect(page.locator('html')).toHaveAttribute('data-folders-pinned', '')
        // No backdrop: the page stays usable beside it.
        await page.locator('[data-note-title]').click()
        await expect(drawer).toHaveAttribute('open', '')
        await page.goto(PAGES.person)
        await expect(page.locator(DRAWER)).toHaveAttribute('data-pinned', '')
        await expect(page.locator(`${DRAWER} [aria-current="page"]`)).toBeVisible()
        await page.getByRole('button', { name: 'Pin' }).click()
        await expect(page.locator(DRAWER)).toBeHidden()
        await expect(page.locator('html')).not.toHaveAttribute('data-folders-pinned')
    })

    test('keeps the text where it is from the first paint: no layout shift, and the text is not narrowed', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1800, height: 900 })
        await startShiftCount(page)
        await page.addInitScript(() => {
            localStorage.setItem('folders-pinned', '1')
        })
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

    test('on a screen that is not wide, a pinned reader gets the overlay and no drawer code at load', async ({
        page
    }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.addInitScript(() => {
            localStorage.setItem('folders-pinned', '1')
        })
        const requests: string[] = []
        page.on('request', (request) => requests.push(new URL(request.url()).pathname))
        await openPage(page, 'short', 'dark')
        await page.waitForTimeout(500)
        expect(requests.filter((path) => path.startsWith('/-/folders'))).toEqual([])
        await page.locator('header [data-folders-link]').click()
        const drawer = page.locator(DRAWER)
        await expect(drawer).toHaveAttribute('open', '')
        await expect(drawer).not.toHaveAttribute('data-pinned')
        await expect(drawer.getByRole('button', { name: 'Pin' })).toBeHidden()
    })
})
