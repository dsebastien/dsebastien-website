import { brotliCompressSync, constants } from 'node:zlib'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { Canvas } from '../src/canvas/cleaned.ts'
import { renderCanvas } from '../src/canvas/render.ts'

// The attack review of issue 176 (a selected card lit with its edges and its
// neighbors, D30 (a), R95, R122), with real events in Chromium, WebKit and
// Firefox. The board is the one of the fixture vault: `Plan of the season`
// (a card with links) leads to `Compost basics`, which leads to `Three
// sisters`; the catalog leads to the plan; the photo leads to a withheld card;
// `North corner` has no edge, and the photo one to a withheld card. Invented canvases take the place of the board
// for the colors and for the time of a selection on 400 cards. A test that
// proves a failure is marked `FAILS on 9011450f`. Invented names only.

const CANVAS: string = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, 'canvas') : undefined
    if (typeof path !== 'string') throw new Error('UI_PAGES has no canvas page')
    return path
})()

const PICTURE = '[data-cv-picture]'
const CARD = '[data-cv-card]'

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

function isChromium(info: TestInfo): boolean {
    return info.project.name.startsWith('chromium')
}

/** Opens the canvas page with its board, and waits for the module of the board. */
async function openBoard(
    page: Page,
    info: TestInfo,
    path = CANVAS,
    mode: 'dark' | 'light' = 'dark'
): Promise<void> {
    await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' })
    const answer = await page.goto(path, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator('[data-cv-controls]')).toBeVisible()
    await page.locator(PICTURE).scrollIntoViewIfNeeded()
    if (isDesktop(info)) await page.locator(PICTURE).hover()
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
    // The pointer lights what is under it at once (issue 306): off the board, nothing is lit.
    if (isDesktop(info)) await page.mouse.move(1, 1)
}

/** The titles of the cards whose line is dimmed (a veil and a faint stroke). */
async function dimmed(page: Page): Promise<string[]> {
    return page.evaluate(() =>
        [...document.querySelectorAll('[data-cv-picture] [data-cv-card]')]
            .filter((card) => {
                const line = card.querySelector(':scope > rect')
                return line?.getAttribute('stroke-opacity') === '.2'
            })
            .map((card) => (card.querySelector('[data-cv-far] text')?.textContent ?? '').trim())
    )
}

/** The card whose title starts with `start`. */
function card(page: Page, start: string) {
    return page.locator(CARD).filter({
        has: page.locator('[data-cv-far] text', { hasText: new RegExp(`^\\s*${start}`, 'u') })
    })
}

/** Clicks a card (a tap on a touch screen), on its middle. */
async function press(page: Page, info: TestInfo, start: string): Promise<void> {
    const target = card(page, start)
    if (isDesktop(info)) {
        await target.click()
        return
    }
    const box = await target.boundingBox()
    if (box === null) throw new Error(`no card ${start}`)
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

/** The cards that are lit when `Compost basics` is selected. */
const COMPOST_LIT = 3

async function litCount(page: Page): Promise<number> {
    const all = await page.locator(CARD).count()
    return all - (await dimmed(page)).length
}

test.describe('attack 1: what the page carries (review of issue 176)', () => {
    test('every aria-describedby names an id of the page, at both sizes', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const missing = await page.evaluate(() =>
            [...document.querySelectorAll('[aria-describedby]')].flatMap((element) =>
                (element.getAttribute('aria-describedby') ?? '')
                    .split(' ')
                    .filter((id) => document.getElementById(id) === null)
            )
        )
        expect(missing).toEqual([])
        // Below 48rem the list shows; the description is the same lines.
        const listShows = await page.locator('[data-cv-list]').isVisible()
        console.warn(`DESCRIBEDBY ${info.project.name}: the list shows: ${String(listShows)}`)
    })

    test('the browser itself (Chromium accessibility tree) hears the lines of the hidden list', async ({
        page
    }, info) => {
        test.skip(!isChromium(info), 'the accessibility tree of Chromium through its protocol')
        await openBoard(page, info)
        const session = await page.context().newCDPSession(page)
        await session.send('Accessibility.enable')
        const tree = (await session.send('Accessibility.getFullAXTree')) as {
            nodes: { description?: { value?: unknown }; name?: { value?: unknown } }[]
        }
        const heard = tree.nodes
            .map((one) => {
                const value = one.description?.value
                return typeof value === 'string' ? value : ''
            })
            .filter((value) => value.startsWith('Leads to'))
        console.warn(`AXTREE ${info.project.name}: ${heard.join(' | ')}`)
        expect(heard).toContain('Leads to Compost basics (feeds)')
        expect(heard).toContain('Leads to Not published (kept in)')
    })
})

test.describe('attack 2: the veil and the layers (review of issue 176)', () => {
    test('a dimmed card makes no layer, near and far, and its text stays in its box', async ({
        page
    }, info) => {
        await openBoard(page, info)
        // Near on the plan (a flight), then the focus selects the lone card with no flight.
        await press(page, info, 'Plan of the season')
        await expect(card(page, 'Plan').locator(':scope > foreignObject')).toBeVisible()
        await card(page, 'garden-plan').focus()
        // The pointer leaves the board: over a card it would light that card.
        if (isDesktop(info)) await page.mouse.move(1, 1)
        await expect.poll(() => dimmed(page)).toContain('Plan of the season')
        const read = async (): Promise<{ bad: string[]; text: number[]; box: number[] }> =>
            card(page, 'Plan of the season').evaluate((group) => {
                const bad: string[] = []
                const parts = [group, group.parentElement ?? group, ...group.querySelectorAll('*')]
                for (const part of parts) {
                    const style = getComputedStyle(part)
                    const name = `${part.tagName.toLowerCase()}.${part.getAttribute('class') ?? ''}`
                    if (style.opacity !== '1') bad.push(`${name} opacity ${style.opacity}`)
                    if (style.filter !== 'none') bad.push(`${name} filter ${style.filter}`)
                    if (style.animationName !== 'none')
                        bad.push(`${name} animation ${style.animationName}`)
                    if (style.isolation !== 'auto') bad.push(`${name} isolation`)
                    if (style.mixBlendMode !== 'normal') bad.push(`${name} blend`)
                    if (style.willChange !== 'auto') bad.push(`${name} will-change`)
                }
                const div = group.querySelector('foreignObject > div')
                const line = group.querySelector(':scope > rect')
                const range = document.createRange()
                if (div !== null) range.selectNodeContents(div)
                const t = range.getBoundingClientRect()
                const b = line?.getBoundingClientRect()
                return {
                    bad,
                    text: [t.left, t.top, t.right, t.bottom],
                    box: b === undefined ? [] : [b.left, b.top, b.right, b.bottom]
                }
            })
        const near = await read()
        expect(near.bad).toEqual([])
        const [left = 0, top = 0] = near.text
        const [boxLeft = 0, boxTop = 0, boxRight = 0] = near.box
        expect(left).toBeGreaterThanOrEqual(boxLeft - 1)
        expect(top).toBeGreaterThanOrEqual(boxTop - 1)
        expect(left).toBeLessThanOrEqual(boxRight)
        // Far: the whole canvas, the selection kept.
        await page.locator(PICTURE).focus()
        await page.keyboard.press('0')
        await expect(card(page, 'Plan').locator(':scope > foreignObject')).toBeHidden()
        expect(await dimmed(page)).toContain('Plan of the season')
        expect((await read()).bad).toEqual([])
    })

    test('from far, the title of a dimmed card is over its veil and dimmed, and a click on it selects it (issue 306)', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await card(page, 'garden-plan').focus()
        await expect.poll(() => dimmed(page)).toContain('Compost basics')
        const top = await card(page, 'Compost').evaluate((group) => {
            const title = group.querySelector('[data-cv-far] text')
            const box = title?.getBoundingClientRect()
            if (box === undefined) return 'none'
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
            const style = title === null ? undefined : getComputedStyle(title)
            return `${String(hit?.closest('[data-cv-far]') !== null)} ${style?.fillOpacity ?? ''} ${style?.opacity ?? ''}`
        })
        // The title (or its box) is on top, faint by its paint and by no layer.
        expect(top).toBe('true 0.2 1')
        await press(page, info, 'Compost')
        await expect.poll(() => litCount(page)).toBe(COMPOST_LIT)
    })

    // FAILS on 9011450f: the veil is the `rect` of the line of a dimmed card, with a fill, over
    // its `foreignObject`: it takes the pointer (elementFromPoint gives the `rect` in the three
    // engines), so near, a tap on a link of a dimmed card selects the card and flies to it, and
    // the link does not open. On a screen with a hover the pointer lights the card before its
    // click, so a mouse gets through.
    test('near, a link of a dimmed card is under the pointer, not the veil', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await press(page, info, 'Plan of the season')
        const link = card(page, 'Plan').locator('foreignObject a').first()
        await expect(link).toBeVisible()
        // Before the focus: the group of the beds is under the pointer since the click, and WebKit
        // can say so after the focus, which then lit the group with the plan in it (issue 308).
        if (isDesktop(info)) await page.mouse.move(1, 1)
        await card(page, 'garden-plan').focus()
        await expect.poll(() => dimmed(page)).toContain('Plan of the season')
        const hit = await link.evaluate((element) => {
            element.scrollIntoView({ block: 'center' })
            const box = element.getBoundingClientRect()
            const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
            return top === null ? 'nothing' : top.closest('a') === element ? 'link' : top.tagName
        })
        expect(hit).toBe('link')
    })

    // FAILS on 9011450f: the same veil, as a reader with a touch screen meets it: the tap selects.
    test('near, a tap on a link of a dimmed card opens it', async ({ page }, info) => {
        test.skip(isDesktop(info), 'a touch screen')
        await openBoard(page, info)
        await press(page, info, 'Plan of the season')
        const link = card(page, 'Plan').locator('foreignObject a').first()
        await expect(link).toBeVisible()
        await card(page, 'garden-plan').focus()
        await expect.poll(() => dimmed(page)).toContain('Plan of the season')
        const href = (await link.getAttribute('href')) ?? ''
        const box = await link.boundingBox()
        if (box === null) throw new Error('no link')
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
        await expect.poll(() => new URL(page.url()).pathname, { timeout: 3_000 }).toBe(href)
    })
})

test.describe('attack 4: the states (review of issue 176)', () => {
    // FAILS on 9011450f: the veil takes the color of the page when a card is selected
    // (`getComputedStyle()` once per light); a change of the mode after it leaves the veil of the
    // old mode on the new page: dark blocks on a light page.
    test('a change of the mode after a selection repaints the veil in the color of the new page', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'one width of the header is enough for the veil')
        await openBoard(page, info)
        await card(page, 'garden-plan').focus()
        await expect.poll(() => dimmed(page)).toContain('Compost basics')
        await page.locator('[data-appearance-button]').click()
        await page.locator('label:has([data-mode-choice][value="light"])').click()
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
        // The paint of the veil as the browser draws it (it follows the page: no repaint by script).
        await expect
            .poll(() =>
                card(page, 'Compost').evaluate((group) => {
                    const line = group.querySelector(':scope > rect')
                    const veil = line === null ? '' : getComputedStyle(line).fill
                    return veil === getComputedStyle(document.documentElement).backgroundColor
                })
            )
            .toBe(true)
    })

    test('Escape in the full screen keeps the selection; out of it, the selection is still there', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        // The cover of the window (the full screen of a browser that has none): Escape reaches the page.
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        await openBoard(page, info)
        await press(page, info, 'Compost')
        await expect.poll(() => litCount(page)).toBe(COMPOST_LIT)
        await page.locator('[data-cv-fullscreen]').click()
        const full = page.locator('[data-cv-full]')
        await expect(full).toHaveAttribute('data-graph-maximized', '')
        await page.mouse.move(1, 1)
        await card(page, 'Compost').focus()
        await page.keyboard.press('Escape')
        await expect(full).not.toHaveAttribute('data-graph-maximized')
        expect(await litCount(page)).toBe(COMPOST_LIT)
        // Out of it, Escape on the card takes the selection away.
        await card(page, 'Compost').focus()
        await page.keyboard.press('Escape')
        await expect.poll(() => dimmed(page)).toEqual([])
    })

    test('a click on the ground changes nothing; a click on a dimmed card selects it; two fast selections: the last wins', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await press(page, info, 'Compost')
        await expect.poll(() => litCount(page)).toBe(COMPOST_LIT)
        await page.locator(PICTURE).focus()
        await page.keyboard.press('0')
        // The ground: below the last row of cards, at the left edge of the board.
        const ground = await page.locator(PICTURE).evaluate((svg) => {
            const box = svg.getBoundingClientRect()
            for (let y = box.bottom - 4; y > box.top; y -= 6) {
                for (let x = box.left + 4; x < box.right; x += 6) {
                    if (document.elementFromPoint(x, y) === svg) return { x, y }
                }
            }
            return undefined
        })
        if (ground === undefined) throw new Error('no ground')
        if (isDesktop(info)) await page.mouse.click(ground.x, ground.y)
        else await page.touchscreen.tap(ground.x, ground.y)
        if (isDesktop(info)) await page.mouse.move(1, 1)
        expect(await litCount(page)).toBe(COMPOST_LIT)
        await press(page, info, 'garden-plan')
        if (isDesktop(info)) await page.mouse.move(1, 1)
        await expect.poll(() => litCount(page)).toBe(1)
        await page.evaluate(() => {
            const cards = [...document.querySelectorAll<SVGElement>('[data-cv-card]')]
            cards[0]?.focus()
            cards[cards.length - 1]?.focus()
        })
        const last = await page.evaluate(() => {
            const cards = [...document.querySelectorAll('[data-cv-card]')]
            return cards.at(-1)?.querySelector(':scope > rect')?.getAttribute('stroke-opacity')
        })
        expect(last).toBe('1')
    })

    test('the focus that leaves the board keeps the selection; the switch to the list and back keeps it', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        await card(page, 'Compost').focus()
        await expect.poll(() => litCount(page)).toBe(COMPOST_LIT)
        await page.locator('[data-cv-fit]').focus()
        await page.mouse.move(1, 1)
        expect(await litCount(page)).toBe(COMPOST_LIT)
        await page.locator('label[for="cv-list"]').click()
        await page.locator('label[for="cv-board"]').click()
        expect(await litCount(page)).toBe(COMPOST_LIT)
    })

    test('back and forward: the board comes back with the same selection', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'one size')
        await openBoard(page, info)
        await press(page, info, 'Plan of the season')
        // The click moved the board under the pointer, which then lies on the group of the beds.
        // WebKit says so up to a quarter of a second later: after the focus, it lit the group
        // and its four cards for as long as the pointer stayed (issue 308).
        await page.mouse.move(1, 1)
        await card(page, 'Compost').focus()
        await expect.poll(() => litCount(page)).toBe(COMPOST_LIT)
        // The plan has as many lit cards: the titles say which card is selected.
        const selected = await dimmed(page)
        // The address names the card once the selection rests. Left sooner, the page comes back
        // whole, or on the card that was selected before.
        const id = (await card(page, 'Compost').getAttribute('data-cv-card')) ?? ''
        await expect.poll(() => new URL(page.url()).hash).toBe(`#${id}`)
        await page.goto('/')
        await page.goBack({ waitUntil: 'load' })
        await page.mouse.move(1, 1)
        await expect.poll(() => dimmed(page)).toEqual(selected)
        await page.goForward({ waitUntil: 'load' })
        // The board writes its address 200 ms after its start, and Playwright can take that for the
        // step forward. Without this wait the step back then cancelled the real one (issue 308).
        await page.waitForURL((url) => url.pathname === '/', { waitUntil: 'load' })
        await page.goBack({ waitUntil: 'load' })
        await expect.poll(() => dimmed(page)).toEqual(selected)
    })

    test('a withheld chip is never a stop of the keys and never selected', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        await page.locator(PICTURE).focus()
        const seen: string[] = []
        for (let step = 0; step < 60; step += 1) {
            await page.keyboard.press('Tab')
            const where = await page.evaluate(() => {
                const active = document.activeElement
                if (active === null || active.closest('[data-cv-picture]') === null) return 'out'
                if (active.closest('[data-canvas-chip]') !== null) return 'chip'
                return active.matches('[data-cv-card]') ? 'card' : 'inside'
            })
            if (where === 'out') break
            seen.push(where)
        }
        expect(seen).not.toContain('chip')
        expect(seen.filter((one) => one === 'card')).toHaveLength(await page.locator(CARD).count())
        const chip = await page.evaluate(() =>
            [...(document.querySelector('[data-canvas-chip]')?.attributes ?? [])]
                .map((one) => one.name)
                .join(' ')
        )
        expect(chip).not.toMatch(/opacity|tabindex/u)
    })

    // FAILS on 9011450f: the focus selects a card only when the card itself takes it; Shift+Tab
    // from a card goes into the last link of the card before it, and when that card is no
    // neighbor its link has the focus under the veil (80 percent of the page over its ring).
    // Chromium and Firefox; WebKit has no stop of the keys on a link by default, so it holds.
    test('the focus of the keys in a card is never under a veil (Shift+Tab, near)', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        await press(page, info, 'Plan of the season')
        await expect(card(page, 'Plan').locator(':scope > foreignObject')).toBeVisible()
        await page.mouse.move(1, 1)
        await page.locator('[data-cv-zoom="out"]').focus()
        const veiled: string[] = []
        for (let step = 0; step < 80; step += 1) {
            await page.keyboard.press('Shift+Tab')
            const where = await page.evaluate(() => {
                const active = document.activeElement
                const group = active?.closest('[data-cv-card]')
                if (active === null || active.closest('[data-cv-picture]') === null) return 'out'
                if (group === null || group === undefined || group === active) return 'card'
                const line = group.querySelector(':scope > rect')
                return line?.getAttribute('stroke-opacity') !== '.2'
                    ? 'lit'
                    : `veiled: ${active.tagName} in ${(group.querySelector('[data-cv-far] text')?.textContent ?? '').trim()}`
            })
            if (where === 'out') break
            if (where.startsWith('veiled')) veiled.push(where)
        }
        expect(veiled).toEqual([])
    })

    test('a click on a link of a lit card opens it, near', async ({ page }, info) => {
        test.skip(!isDesktop(info), 'a mouse')
        await openBoard(page, info)
        await press(page, info, 'Plan of the season')
        const link = card(page, 'Plan').locator('foreignObject a').first()
        await expect(link).toBeVisible()
        const href = (await link.getAttribute('href')) ?? ''
        await link.click()
        await expect.poll(() => new URL(page.url()).pathname).toBe(href)
    })
})

test.describe('attack 5: R95 when the hover media changes after the load (review of issue 176)', () => {
    /**
     * The answer of `(any-hover: hover)` and `(hover: hover)` as a device gives it, which the
     * test changes after the load (a mouse that comes or goes): `window.hoverNow`.
     */
    async function stubHover(page: Page, first: boolean): Promise<void> {
        await page.addInitScript((start) => {
            Reflect.set(window, 'hoverNow', start)
            const real = window.matchMedia.bind(window)
            // Each list of a hover query, which tells its change as a device does.
            const lists: EventTarget[] = []
            Reflect.set(window, 'hoverLists', lists)
            Reflect.set(window, 'matchMedia', (query: string) => {
                if (!/hover/u.test(query)) return real(query)
                const list = new EventTarget()
                Object.defineProperty(list, 'media', { value: query })
                Object.defineProperty(list, 'matches', {
                    get: () =>
                        (Reflect.get(window, 'hoverNow') === true) === query.includes(': hover')
                })
                lists.push(list)
                return list
            })
        }, first)
    }

    async function setHover(page: Page, now: boolean): Promise<void> {
        await page.evaluate((value) => {
            Reflect.set(window, 'hoverNow', value)
            const lists = Reflect.get(window, 'hoverLists') as EventTarget[]
            for (const list of lists) list.dispatchEvent(new Event('change'))
        }, now)
    }

    // FAILS on 9011450f: the module reads `any-hover` once, at its start; a screen that loses its
    // hover after it (a tablet whose mouse goes) keeps the hover listener, against R95.
    test('a screen that loses its hover after the load lights no card under a pointer', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'the mouse of the desktop project')
        await stubHover(page, true)
        await openBoard(page, info)
        await card(page, 'Compost').hover()
        await expect.poll(() => litCount(page)).toBe(COMPOST_LIT)
        await page.mouse.move(1, 1)
        await expect.poll(() => dimmed(page)).toEqual([])
        await setHover(page, false)
        await card(page, 'garden-plan').hover()
        await page.waitForTimeout(200)
        expect(await dimmed(page)).toEqual([])
    })

    // FAILS on 9011450f: the same reading at the start: a screen that gets a hover after the
    // load (a mouse on a tablet) never lights a card under the pointer.
    test('a screen that gets a hover after the load lights the card under the pointer', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'the mouse of the desktop project')
        await stubHover(page, false)
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
        await page.goto(CANVAS, { waitUntil: 'load' })
        await expect(page.locator('[data-cv-controls]')).toBeVisible()
        await page.locator(PICTURE).scrollIntoViewIfNeeded()
        await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
        await setHover(page, true)
        await card(page, 'garden-plan').hover()
        await expect.poll(() => litCount(page), { timeout: 2_000 }).toBe(1)
    })
})

test.describe('attack 6: the bytes at the first use of a board (review of issue 176)', () => {
    // FAILED on 9011450f: R134 counts `board.ts` and every file that it imports, as the browser
    // loads them (the shared chunk of the page and the preload helper too). The selection was a
    // second module then (5,488 bytes in all, over the 5,000 of R134); by the decision of the
    // author it is a part of the module of the board, whose limit is 6,000 bytes.
    test('the first use of a board: its requests, and its bytes with Brotli as R134 counts them', async ({
        page
    }, info) => {
        test.skip(!(isChromium(info) && isDesktop(info)), 'one engine: the bytes are the same')
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
        await page.goto(CANVAS, { waitUntil: 'load' })
        await page.waitForLoadState('networkidle')
        const first: string[] = []
        page.on('request', (request) => {
            if (request.resourceType() === 'script') first.push(new URL(request.url()).pathname)
        })
        await page.locator(PICTURE).scrollIntoViewIfNeeded()
        await page.locator(PICTURE).hover()
        await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
        await page.waitForLoadState('networkidle')
        await page.waitForTimeout(300)
        const brotli = (body: Buffer): number =>
            brotliCompressSync(body, {
                params: { [constants.BROTLI_PARAM_QUALITY]: 11 }
            }).byteLength
        // The module of the board and every file that it imports, static or dynamic, as R134 says.
        const board = first.find((path) => /\/board\.[\w-]+\.js$/u.test(path))
        expect(board).toBeDefined()
        const sizes = new Map<string, number>()
        const queue = [board ?? '']
        while (queue.length > 0) {
            const path = queue.shift() ?? ''
            if (sizes.has(path)) continue
            const body = await (await page.request.get(path)).body()
            sizes.set(path, brotli(body))
            const text = body.toString('utf8')
            for (const match of text.matchAll(/["'`](\.\/[\w.-]+\.js)["'`]/gu)) {
                queue.push(new URL(match[1] ?? '', new URL(path, 'http://site')).pathname)
            }
        }
        const sum = [...sizes.values()].reduce((total, size) => total + size, 0)
        console.warn(
            `BYTES first use: ${String(first.length)} requests (${first.join(', ')}); R134: ${String(sum)} B with Brotli: ${[
                ...sizes
            ]
                .map(([name, size]) => `${name} ${String(size)}`)
                .join(', ')}`
        )
        // The decision of the author (R134): the selection is a part of the module of the
        // board, with no request of its own: two requests at the first use. The limit of 6,000
        // bytes is checked on the build (`page-budgets.spec.ts`); the sum that is printed here
        // also follows the import of the pictures, which load at the press of their button.
        expect([...sizes.keys()].filter((name) => /[/]lit[.]/u.test(name))).toEqual([])
        expect(first).toHaveLength(2)
        expect(sum).toBeGreaterThan(0)
    })
})

/** An invented canvas of 400 cards in 20 rows and 800 edges: each card to the next one and to the one below (round). */
function largeCanvas(): Canvas {
    const nodes: Canvas['nodes'][number][] = []
    const edges: Canvas['edges'][number][] = []
    for (let index = 0; index < 400; index += 1) {
        nodes.push({
            id: `n${String(index)}`,
            type: 'text',
            text: `Plot ${String(index)}`,
            x: (index % 20) * 240,
            y: Math.floor(index / 20) * 160,
            width: 200,
            height: 120
        })
        edges.push(
            {
                id: `r${String(index)}`,
                fromNode: `n${String(index)}`,
                toNode: `n${String((index + 1) % 400)}`
            },
            {
                id: `d${String(index)}`,
                fromNode: `n${String(index)}`,
                toNode: `n${String((index + 20) % 400)}`
            }
        )
    }
    return { nodes, edges }
}

/** Puts the board of `canvas` in the place of the board of the fixture page. */
async function withBoard(page: Page, canvas: Canvas, title = 'Invented board'): Promise<void> {
    const html = renderCanvas(canvas, {
        title,
        cardOf: (node) => {
            const name = node.type === 'text' ? node.text : 'example.org'
            return { title: name, html: `<p>${name}</p>` }
        }
    })
    const board =
        /<svg [^>]*data-cv-picture[^>]*>[\s\S]*<\/svg>(?=<div class="flex justify-end)/u.exec(
            html
        )?.[0]
    if (board === undefined) throw new Error('no board')
    await page.route(
        (url) => url.pathname === new URL(CANVAS, url).pathname,
        async (route) => {
            const answer = await route.fetch()
            const text = await answer.text()
            await route.fulfill({
                response: answer,
                body: text.replace(
                    /<svg [^>]*data-cv-picture[^>]*>[\s\S]*?<\/svg>(?=<div class="flex justify-end)/u,
                    () => board
                )
            })
        }
    )
}

test.describe('attack 7: 400 cards and 800 edges (review of issue 176)', () => {
    test('the time of one selection and of one hover', async ({ page }, info) => {
        await withBoard(page, largeCanvas())
        await openBoard(page, info)
        expect(await page.locator(CARD).count()).toBe(400)
        expect(await page.locator('[data-cv-ends]').count()).toBe(800)
        await page.locator(CARD).nth(200).focus()
        await expect.poll(async () => (await dimmed(page)).length).toBeGreaterThan(0)
        const times = await page.evaluate(() => {
            const cards = [...document.querySelectorAll<SVGElement>('[data-cv-card]')]
            const median = (values: number[]): number =>
                [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
            const select: number[] = []
            const hover: number[] = []
            for (let round = 0; round < 7; round += 1) {
                const one = cards[(round * 37) % 400]
                let start = performance.now()
                one?.focus()
                select.push(performance.now() - start)
                const line = cards[(round * 53 + 11) % 400]?.querySelector(':scope > rect')
                start = performance.now()
                line?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
                hover.push(performance.now() - start)
            }
            return {
                select: median(select),
                hover: median(hover),
                hovers: matchMedia('(any-hover: hover)').matches
            }
        })
        console.warn(
            `TIME ${info.project.name}: one selection ${times.select.toFixed(1)} ms; one hover ${
                times.hovers
                    ? `${times.hover.toFixed(1)} ms`
                    : `none (no listener, ${times.hover.toFixed(1)} ms)`
            }`
        )
        expect(times.select).toBeLessThan(100)
        expect(times.hover).toBeLessThan(100)
    })
})

/** The cards of the colors: the six presets and two colors of the author, each with an edge of its color from a hub. */
const TINTS = ['1', '2', '3', '4', '5', '6', '#e0c000', '#303030'] as const

function colorCanvas(): Canvas {
    const nodes: Canvas['nodes'][number][] = [
        { id: 'hub', type: 'text', text: 'Hub', x: 0, y: 400, width: 200, height: 100 },
        { id: 'lone', type: 'text', text: 'Lone', x: 2000, y: 400, width: 200, height: 100 },
        { id: 'gone', type: 'withheld', x: 2400, y: 400, width: 200, height: 100 },
        { id: 'grp', type: 'group', label: 'Tint group', x: -40, y: -60, width: 2000, height: 260 }
    ]
    const edges: Canvas['edges'][number][] = []
    const last = { id: 'last', fromNode: 'lone', toNode: 'gone' }
    TINTS.forEach((color, index) => {
        nodes.push({
            id: `t${String(index)}`,
            type: 'text',
            text: `Tint ${String(index + 1)}`,
            x: index * 240,
            y: 0,
            width: 200,
            height: 100,
            color
        })
        edges.push({
            id: `e${String(index)}`,
            fromNode: 'hub',
            toNode: `t${String(index)}`,
            color,
            label: `to ${String(index + 1)}`
        })
    })
    // The lone card leads to the withheld one: a card with no connection dims nothing (issue 306).
    edges.push(last)
    return { nodes, edges }
}

test.describe('attack 3: the contrast of the lit and the dimmed part (review of issue 176)', () => {
    for (const design of ['aurora', 'signal'] as const) {
        for (const mode of ['dark', 'light'] as const) {
            test(`the colors, lit and dimmed, ${design} ${mode}`, async ({ page }, info) => {
                test.skip(
                    !(isChromium(info) && isDesktop(info)),
                    'the colors: one engine, one size'
                )
                await withBoard(page, colorCanvas(), 'Tint board')
                await openBoard(page, info, `${CANVAS}?design=${design}`, mode)
                await card(page, 'Lone').focus()
                await page.mouse.move(1, 1)
                await expect.poll(async () => (await dimmed(page)).length).toBe(TINTS.length + 1)
                const measure = async (): Promise<Record<string, number>> =>
                    page.evaluate((count) => {
                        const paint = document.createElement('canvas').getContext('2d', {
                            willReadFrequently: true
                        })
                        if (paint === null) throw new Error('no canvas')
                        const rgb = (color: string): number[] => {
                            paint.clearRect(0, 0, 1, 1)
                            paint.fillStyle = color
                            paint.fillRect(0, 0, 1, 1)
                            return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3)
                        }
                        const luminance = (values: number[]): number => {
                            const [r = 0, g = 0, b = 0] = values.map((value) => {
                                const channel = value / 255
                                return channel <= 0.04045
                                    ? channel / 12.92
                                    : ((channel + 0.055) / 1.055) ** 2.4
                            })
                            return 0.2126 * r + 0.7152 * g + 0.0722 * b
                        }
                        const ratio = (one: number[], two: number[]): number => {
                            const [high = 0, low = 0] = [luminance(one), luminance(two)].sort(
                                (a, b) => b - a
                            )
                            return (high + 0.05) / (low + 0.05)
                        }
                        /** A paint at an opacity over the ground. */
                        const over = (color: number[], alpha: number, ground: number[]): number[] =>
                            color.map(
                                (value, at) => value * alpha + (ground[at] ?? 0) * (1 - alpha)
                            )
                        const ground = rgb(
                            getComputedStyle(document.documentElement).backgroundColor
                        )
                        const result: Record<string, number> = {}
                        const cards = [
                            ...document.querySelectorAll('[data-cv-picture] [data-cv-card]')
                        ]
                        for (let index = 1; index <= count; index += 1) {
                            const group = cards.find(
                                (one) =>
                                    (
                                        one.querySelector('[data-cv-far] text')?.textContent ?? ''
                                    ).trim() === `Tint ${String(index)}`
                            )
                            const line = group?.querySelector(':scope > rect')
                            if (line === null || line === undefined) continue
                            const alpha = Number(line.getAttribute('stroke-opacity') ?? '1')
                            result[`line ${String(index)}`] = ratio(
                                over(rgb(getComputedStyle(line).stroke), alpha, ground),
                                ground
                            )
                            const title = group?.querySelector('[data-cv-far] text')
                            if (title !== null && title !== undefined) {
                                result[`title ${String(index)}`] = ratio(
                                    rgb(getComputedStyle(title).fill),
                                    ground
                                )
                            }
                        }
                        const edges = [...document.querySelectorAll('[data-canvas-edge]')]
                        edges.forEach((edge, index) => {
                            const alpha = Number(
                                edge.closest('[data-cv-ends]')?.getAttribute('stroke-opacity') ??
                                    '1'
                            )
                            result[`edge ${String(index + 1)}`] = ratio(
                                over(rgb(getComputedStyle(edge).stroke), alpha, ground),
                                ground
                            )
                        })
                        const label = [...document.querySelectorAll('[data-cv-picture] text')].find(
                            (one) => one.textContent === 'to 1'
                        )
                        if (label !== undefined) {
                            result['edge label'] = ratio(rgb(getComputedStyle(label).fill), ground)
                        }
                        const name = [
                            ...document.querySelectorAll('[data-cv-picture] text[data-cv-far]')
                        ].find((one) => one.textContent === 'Tint group')
                        if (name !== undefined) {
                            result['group name'] = ratio(rgb(getComputedStyle(name).fill), ground)
                        }
                        const chip = document.querySelector('[data-canvas-chip]')
                        const words = chip?.nextElementSibling
                        if (chip !== null && words !== null && words !== undefined) {
                            result['chip words'] = ratio(
                                rgb(getComputedStyle(words).fill),
                                rgb(getComputedStyle(chip).fill)
                            )
                        }
                        return result
                    }, TINTS.length)
                const dim = await measure()
                await card(page, 'Hub').focus()
                await expect.poll(async () => (await dimmed(page)).length).toBe(1)
                const lit = await measure()
                const row = TINTS.map(
                    (tint, index) =>
                        `${tint}: line ${(lit[`line ${String(index + 1)}`] ?? 0).toFixed(2)}/${(dim[`line ${String(index + 1)}`] ?? 0).toFixed(2)}, edge ${(lit[`edge ${String(index + 1)}`] ?? 0).toFixed(2)}/${(dim[`edge ${String(index + 1)}`] ?? 0).toFixed(2)}`
                ).join('; ')
                console.warn(
                    `CONTRAST ${design} ${mode} (lit/dimmed): ${row}; title ${(dim['title 1'] ?? 0).toFixed(2)}, edge label ${(dim['edge label'] ?? 0).toFixed(2)}, group name ${(dim['group name'] ?? 0).toFixed(2)}, chip words ${(dim['chip words'] ?? 0).toFixed(2)}`
                )
                // The presets, lit: 3:1 for a line and an edge (WCAG 1.4.11).
                for (let index = 1; index <= 6; index += 1) {
                    expect(
                        lit[`line ${String(index)}`],
                        `line ${String(index)}`
                    ).toBeGreaterThanOrEqual(3)
                    expect(
                        lit[`edge ${String(index)}`],
                        `edge ${String(index)}`
                    ).toBeGreaterThanOrEqual(3)
                    // Dimmed, a card is still told from the ground.
                    expect(
                        dim[`line ${String(index)}`],
                        `dim line ${String(index)}`
                    ).toBeGreaterThan(1.05)
                }
                // Lit: the titles, the label of an edge, the name of a group, the chip.
                for (const [name, value] of Object.entries(lit)) {
                    if (/^(title|edge label|group name|chip)/u.test(name)) {
                        expect(value, name).toBeGreaterThanOrEqual(4.5)
                    }
                }
            })
        }
    }
})

test.describe('the known failure of issue 168 (a title is drawn in its card, chromium-phone)', () => {
    test('the fonts of a title on the board, as the page loads them', async ({ page }, info) => {
        await openBoard(page, info)
        await page.evaluate(async () => document.fonts.ready)
        const fonts = await card(page, 'Plan of the season').evaluate((group) => {
            const title = group.querySelector('[data-cv-far] text')
            const family = title === null ? '' : getComputedStyle(title).fontFamily
            const loaded = [...document.fonts]
                .filter((face) => face.status === 'loaded')
                .map((face) => `${face.family} ${face.weight}`)
            const weight = title === null ? '' : getComputedStyle(title).fontWeight
            return `family ${family}; weight ${weight}; loaded faces: ${loaded.join(', ') || 'none'}; 600 ready: ${String(document.fonts.check(`600 36px ${family}`))}`
        })
        console.warn(`FONTS ${info.project.name}: ${fonts}`)
        expect(fonts).toContain('family')
    })
})

/** Two groups with an edge between them, a card inside a group in a group, and two cards apart. */
function groupCanvas(): Canvas {
    const at = (id: string, x: number, y: number, width = 160, height = 80) => ({
        id,
        x,
        y,
        width,
        height
    })
    return {
        nodes: [
            { ...at('beds', 0, 0, 260, 400), type: 'group', label: 'Beds' },
            { ...at('store', 500, 0, 400, 400), type: 'group', label: 'Store' },
            { ...at('shelf', 540, 160, 300, 200), type: 'group', label: 'Shelf' },
            { ...at('beans', 40, 60), type: 'text', text: 'Beans' },
            { ...at('kale', 40, 260), type: 'text', text: 'Kale' },
            { ...at('jars', 600, 220), type: 'text', text: 'Jars' },
            { ...at('rake', 600, 50), type: 'text', text: 'Rake' },
            { ...at('gate', 1100, 60), type: 'text', text: 'Gate' },
            { ...at('road', 1100, 260), type: 'text', text: 'Road' }
        ],
        edges: [
            { id: 'e1', fromNode: 'beds', toNode: 'store', label: 'harvest' },
            { id: 'e2', fromNode: 'kale', toNode: 'gate', label: 'sold at' }
        ]
    }
}

test.describe('the groups in the light of the board (issue 306)', () => {
    /** The names of what is lit: the groups, the cards and the labels of the edges. */
    async function lit(page: Page): Promise<string> {
        return page.evaluate(() =>
            [
                ...document.querySelectorAll(
                    '[data-cv-group], [data-cv-card] > [data-cv-far], [data-cv-ends]'
                )
            ]
                .filter((part) => part.getAttribute('fill-opacity') !== '.2')
                .map((part) => [...part.querySelectorAll(':scope > text')].at(-1)?.textContent)
                .toSorted()
                .join(' ')
        )
    }

    test('a card has the edges of its group, and a group is lit with what it holds', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'the mouse of the desktop project')
        await withBoard(page, groupCanvas(), 'Store board')
        await openBoard(page, info)
        const everything = await lit(page)
        await card(page, 'Beans').hover()
        await expect.poll(() => lit(page)).toBe('Beans Beds Jars Rake Shelf Store harvest')
        await card(page, 'Kale').hover()
        await expect
            .poll(() => lit(page))
            .toBe('Beds Gate Jars Kale Rake Shelf Store harvest sold at')
        // Under the pointer, the smaller of two groups: it is in the store, so it has its edge too.
        const shelf = page.locator('[data-cv-group]').filter({ hasText: 'Shelf' })
        await shelf.locator(':scope > rect').hover({ position: { x: 6, y: 6 } })
        await expect.poll(() => lit(page)).toBe('Beans Beds Jars Kale Shelf Store harvest')
        await page.mouse.move(1, 1)
        await expect.poll(() => lit(page)).toBe(everything)
        // Jars is in the shelf and in the store: the edge of the store reaches the beds.
        await card(page, 'Jars').hover()
        await expect.poll(() => lit(page)).toBe('Beans Beds Jars Kale Shelf Store harvest')
        // No connection: the board as it is.
        await card(page, 'Road').hover()
        await expect.poll(() => lit(page)).toBe(everything)
    })

    test('the pointer that starts the board lights the card under it, with no other move', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'the mouse of the desktop project')
        await withBoard(page, groupCanvas(), 'Store board')
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
        await page.goto(CANVAS, { waitUntil: 'load' })
        await expect(page.locator('[data-cv-controls]')).toBeVisible()
        const beans = card(page, 'Beans')
        await beans.scrollIntoViewIfNeeded()
        const box = await beans.boundingBox()
        if (box === null) throw new Error('no card')
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await expect.poll(() => lit(page)).toBe('Beans Beds Jars Rake Shelf Store harvest')
    })
})
