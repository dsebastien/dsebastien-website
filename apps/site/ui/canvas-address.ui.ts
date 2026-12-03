import { expect, test, type Page, type TestInfo } from '@playwright/test'

// The address of one card (issue 177, D30 (b), point 14 of "The build" of the
// canonical form), with real events in Chromium, WebKit and Firefox, at the
// phone and the desktop size of their project. The canvases are the ones of
// the fixture vault: on `Garden board`, `compost` is the card of `Compost
// basics`, `plan` the card of `Plan of the season` (which leads to it),
// `label` the text card `North corner` (no edge), and `shed` a withheld card;
// `Shade map` has a card `photo` too, as `Garden board` has. A desktop opens
// on the board, a phone on the list. Invented names only.

const PAGES: Record<string, unknown> = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    if (typeof pages !== 'object' || pages === null) throw new Error('UI_PAGES is no object')
    return pages as Record<string, unknown>
})()

function pageOf(name: string): string {
    const path = PAGES[name]
    if (typeof path !== 'string') throw new Error(`UI_PAGES has no page ${name}`)
    return path
}

const CANVAS = pageOf('canvas')
const SHADE = pageOf('canvasImages')

const PICTURE = '[data-cv-picture]'

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

/** From 48rem the page shows the board, below it the list (point 7). */
function isWide(page: Page): boolean {
    return (page.viewportSize()?.width ?? 0) >= 768
}

/** The errors of the page and of its scripts. */
function errorsOf(page: Page): string[] {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
        // WebKit warns about a key of the viewport of the site (`interactive-widget`).
        if (message.type() === 'error' && !message.text().startsWith('Viewport argument')) {
            errors.push(message.text())
        }
    })
    return errors
}

/** What the board shows: its view and the cards dimmed. */
interface Shown {
    /** The addresses of the dimmed cards. */
    dim: string[]
    viewBox: string | null
}

async function shown(page: Page): Promise<Shown> {
    return page.evaluate(() => {
        const picture = document.querySelector('[data-cv-picture]')
        const cards = [...(picture?.querySelectorAll('[data-cv-card]') ?? [])]
        const dim = cards.filter(
            (card) => card.querySelector(':scope > rect')?.getAttribute('stroke-opacity') === '.2'
        )
        return {
            dim: dim.map((card) => card.getAttribute('data-cv-card') ?? ''),
            viewBox: picture?.getAttribute('viewBox') ?? null
        }
    })
}

/** Opens `path` and waits for the module of the board, which an address of a card loads at once. */
async function openAt(page: Page, path: string): Promise<void> {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const answer = await page.goto(path, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
}

async function live(page: Page): Promise<void> {
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
}

/** On a phone, the board shows once the reader chooses it. */
async function showBoard(page: Page): Promise<void> {
    if (!isWide(page)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator(PICTURE)).toBeVisible()
}

/**
 * The view of the flight to a card (point 10): a click on it, on the page with no
 * fragment, at the same size. Then another document, so the next address loads a page.
 */
async function flightTo(page: Page, path: string, address: string): Promise<string | null> {
    await openAt(page, path)
    await showBoard(page)
    await page.locator(PICTURE).focus()
    await live(page)
    await page.locator(`[data-cv-card="${address}"]`).click()
    const view = await page.locator(PICTURE).getAttribute('viewBox')
    await page.goto('about:blank')
    return view
}

test.describe('an address of a card, with a script (issue 177)', () => {
    test('opens on that card: the board flies to it and selects it', async ({ page }) => {
        const errors = errorsOf(page)
        const flown = await flightTo(page, CANVAS, 'card-compost')
        await openAt(page, `${CANVAS}#card-compost`)
        await live(page)
        if (!isWide(page)) {
            // A phone opens on the list, at the place of the card.
            await expect(page.locator('#card-compost')).toBeInViewport()
            await expect(page.locator(PICTURE)).toBeHidden()
        }
        await showBoard(page)
        await expect.poll(async () => (await shown(page)).viewBox).toBe(flown)
        const state = await shown(page)
        // Lit with its neighbors (the plan leads to it, it leads to the sisters); the rest is dimmed.
        expect(state.dim).toContain('card-label')
        expect(state.dim).not.toContain('card-compost')
        expect(state.dim).not.toContain('card-plan')
        // Near: the text of the card shows.
        await expect(page.locator('[data-cv-card="card-compost"] > foreignObject')).toHaveAttribute(
            'display',
            'inline'
        )
        expect(new URL(page.url()).hash).toBe('#card-compost')
        // A wide screen with a script keeps its list hidden, as before: the board has the card.
        if (isWide(page)) await expect(page.locator('[data-cv-list]')).toBeHidden()
        expect(errors).toEqual([])
    })

    test('two canvases with the same id of a card: each opens on its own card', async ({
        page
    }) => {
        const places: string[] = []
        for (const path of [CANVAS, SHADE]) {
            const flown = await flightTo(page, path, 'card-photo')
            await openAt(page, `${path}#card-photo`)
            await live(page)
            await showBoard(page)
            await expect.poll(async () => (await shown(page)).viewBox).toBe(flown)
            places.push(
                (await page.locator('[data-cv-card="card-photo"] > rect').getAttribute('x')) ?? ''
            )
        }
        expect(places).toEqual(['1140', '1040'])
    })

    for (const [name, fragment] of [
        ['a withheld card', '#card-shed'],
        ['a card that left the canvas', '#card-gone'],
        ['the number of an item', '#canvas-card-2'],
        ['markup', '#<img src=x onerror=window.hit=1>'],
        ['a selector of CSS', '#"],[data-cv-card],a[x="'],
        ['10,000 characters', `#card-${'b'.repeat(10_000)}`]
    ] as const) {
        test(`a fragment that names no card opens the whole board: ${name}`, async ({ page }) => {
            const errors = errorsOf(page)
            await openAt(page, CANVAS)
            const whole = await page.locator(PICTURE).getAttribute('viewBox')
            // Another document first: a change of the fragment alone stays in the page.
            await page.goto('about:blank')
            await openAt(page, `${CANVAS}${fragment}`)
            await showBoard(page)
            // The first use of the board loads the module.
            await page.locator(PICTURE).focus()
            await live(page)
            const state = await shown(page)
            expect(state.viewBox).toBe(whole)
            expect(state.dim).toEqual([])
            const html = await page.content()
            expect(html).not.toContain('onerror')
            expect(html).not.toContain('b'.repeat(50))
            expect(await page.evaluate(() => 'hit' in window)).toBe(false)
            expect(errors).toEqual([])
        })
    }
})

test.describe('the address follows the selection (issue 177)', () => {
    test('a click names the card, Escape takes it away, with no new step of the history; back and forward', async ({
        page
    }) => {
        await openAt(page, '/')
        await openAt(page, CANVAS)
        await showBoard(page)
        await page.locator(PICTURE).focus()
        await live(page)
        const card = (address: string) => page.locator(`[data-cv-card="${address}"]`)
        await card('card-plan').click()
        await expect.poll(() => new URL(page.url()).hash).toBe('#card-plan')
        await page.keyboard.press('Escape')
        await expect.poll(() => new URL(page.url()).hash).toBe('')
        await page.keyboard.press('0')
        await card('card-label').click()
        await expect.poll(() => new URL(page.url()).hash).toBe('#card-label')
        const flown = (await shown(page)).viewBox
        // No step of the history: Back leaves the page.
        await page.goBack({ waitUntil: 'load' })
        expect(new URL(page.url()).pathname).toBe('/')
        // Forward comes back to the address of the selected card, on that card.
        await page.goForward({ waitUntil: 'load' })
        expect(new URL(page.url()).hash).toBe('#card-label')
        await showBoard(page)
        await live(page)
        await expect.poll(async () => (await shown(page)).viewBox).toBe(flown)
        expect((await shown(page)).dim).toContain('card-plan')
    })

    test('a pointer over a card changes nothing of the address', async ({ page }, info) => {
        test.skip(!isDesktop(info), 'a phone has no hover')
        await openAt(page, CANVAS)
        await page.locator(PICTURE).hover()
        await live(page)
        await page.locator('[data-cv-card="card-compost"]').click()
        await page.keyboard.press('0')
        await expect.poll(() => new URL(page.url()).hash).toBe('#card-compost')
        await page.locator('[data-cv-card="card-label"]').hover()
        expect(new URL(page.url()).hash).toBe('#card-compost')
        await page.mouse.move(1, 1)
        expect(new URL(page.url()).hash).toBe('#card-compost')
    })
})

test.describe('an address of a card, with no script (issue 177)', () => {
    test.use({ javaScriptEnabled: false })

    test('a phone opens on the place of the card in the list', async ({ page }) => {
        await openAt(page, `${CANVAS}#card-frost`)
        test.skip(isWide(page), 'from 48rem the list does not show with no script')
        await expect(page.locator('#card-frost')).toBeInViewport()
        await expect(page.locator('#canvas-card-1')).not.toBeInViewport()
    })

    test('a wide screen shows the list too, at the item of the card, under the board; Board hides it again', async ({
        page
    }) => {
        await openAt(page, `${CANVAS}#card-frost`)
        test.skip(!isWide(page), 'the phone is the test above')
        await expect(page.locator(PICTURE)).toBeVisible()
        await expect(page.locator('[data-cv-list]')).toBeVisible()
        await expect(page.locator('#card-frost')).toBeInViewport()
        // The radio button Board still wins: the reader can hide the list.
        await page.locator('label[for="cv-board"]').click()
        await expect(page.locator('[data-cv-list]')).toBeHidden()
        await expect(page.locator(PICTURE)).toBeVisible()
    })

    test('a wide screen with an address that names no card keeps its list hidden', async ({
        page
    }) => {
        await openAt(page, `${CANVAS}#card-shed`)
        test.skip(!isWide(page), 'the phone shows the list anyway')
        await expect(page.locator('[data-cv-list]')).toBeHidden()
    })
})
