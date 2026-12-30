import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'

// The gestures of the board of a canvas page (issue 167, D28), with real
// events in Chromium, WebKit and Firefox, at the phone and the desktop size of
// their project: the wheel, a drag from the ground, from a card and from a
// link, a click on a link, the keys, the buttons, and on a touch screen a
// pinch, two fingers and one finger. The fixture site with the budget sample
// is built and served by `bun run ui`; the canvas is the board of the
// fixture vault (`FIXTURE_CANVASES`). The tests read the `viewBox` of the
// picture, the one attribute that the script changes.
//
// The touches: Playwright sends one finger only (a tap). In Chromium the
// fingers are real touches of the browser (the DevTools protocol); WebKit
// and Firefox have no such door, so there the test makes the touch events
// in the page: they run the code of the board, not the gestures of the
// browser.

/** The address of the canvas page, from `bun run ui`. */
const CANVAS: string = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, 'canvas') : undefined
    if (typeof path !== 'string') throw new Error('UI_PAGES has no canvas page')
    return path
})()

const PICTURE = '[data-cv-picture]'

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

/** Opens the canvas page with its board; on a phone the reader chooses the board. */
async function openBoard(page: Page, info: TestInfo): Promise<void> {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const answer = await page.goto(CANVAS, { waitUntil: 'load' })
    // A second visit of the page in a test can answer 304 from the cache.
    expect([200, 304]).toContain(answer?.status())
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator('[data-cv-controls]')).toBeVisible()
    await page.locator(PICTURE).scrollIntoViewIfNeeded()
}

/** The `viewBox` of the picture, as numbers. */
async function viewBox(page: Page): Promise<number[]> {
    return ((await page.locator(PICTURE).getAttribute('viewBox')) ?? '').split(' ').map(Number)
}

/** The width of the part of the canvas in view: smaller when the board zooms in. */
async function shownWidth(page: Page): Promise<number> {
    return (await viewBox(page))[2] ?? 0
}

/** Waits until the module of the board runs. */
async function live(page: Page): Promise<void> {
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
}

/** The first card of the board that holds a link of the site. */
const LINKED_CARD = '[data-cv-card]:has(foreignObject a[href^="/"])'

/**
 * Flies to the first card with a link of the site (issue 168, D22): the first
 * view of the fixture board is far, where a card shows its title only, and a
 * click on a card flies to it, near, where its text and its links show.
 */
async function nearCard(page: Page, info: TestInfo): Promise<void> {
    if (isDesktop(info)) await page.locator(PICTURE).hover()
    await live(page)
    await page.locator(LINKED_CARD).first().click()
    await expect(page.locator(`${LINKED_CARD} foreignObject`).first()).toBeVisible()
}

/**
 * The address without the fragment of a card. A selection names its card in the address
 * 200 ms after it rests (issue 177), so before and after a press the fragment may be there or not.
 */
function withoutCard(url: string): string {
    return url.replace(/#card-[\w-]{1,64}$/u, '')
}

/** A point of the screen over the board, on what `kind` names, found from the page. */
async function pointOn(
    page: Page,
    kind: 'ground' | 'far card' | 'card' | 'link'
): Promise<{ x: number; y: number }> {
    const point = await page.evaluate((kind) => {
        const picture = document.querySelector('[data-cv-picture]')
        if (picture === null) return undefined
        const inView = (x: number, y: number): boolean =>
            x > 0 && y > 0 && x < innerWidth && y < innerHeight
        if (kind === 'far card') {
            // The middle of a card in the far view (its title), that nothing covers.
            for (const far of picture.querySelectorAll('[data-cv-card] > [data-cv-far]')) {
                const box = far.getBoundingClientRect()
                const x = box.left + box.width / 2
                const y = box.top + box.height / 2
                if (!inView(x, y)) continue
                const hit = document.elementFromPoint(x, y)
                if (hit !== null && far.contains(hit)) return { x, y }
            }
            return undefined
        }
        if (kind !== 'ground') {
            // The middle of a part of a link, or of a paragraph of a card, that nothing covers.
            const parts =
                kind === 'link'
                    ? [...picture.querySelectorAll('foreignObject a[href^="/"]')]
                    : [...picture.querySelectorAll('foreignObject p')]
            for (const part of parts) {
                for (const rectangle of part.getClientRects()) {
                    const x = rectangle.left + Math.min(rectangle.width / 2, 12)
                    const y = rectangle.top + rectangle.height / 2
                    if (!inView(x, y)) continue
                    const hit = document.elementFromPoint(x, y)
                    if (hit === null || !part.contains(hit)) continue
                    if (kind === 'card' && hit.closest('a') !== null) continue
                    return { x, y }
                }
            }
            return undefined
        }
        const box = picture.getBoundingClientRect()
        for (let y = box.top + 8; y < box.bottom - 8; y += 4) {
            for (let x = box.left + 8; x < box.right - 8; x += 4) {
                // The drag of the test (40 px left, 20 px up) stays in the window: out
                // of it, a browser gives no move to a board whose module still loads.
                if (!inView(x, y) || !inView(x - 40, y - 20)) continue
                const hit = document.elementFromPoint(x, y)
                if (hit === null || !picture.contains(hit)) continue
                if (hit.closest('[data-cv-card]') === null && hit.closest('text') === null) {
                    return { x, y }
                }
            }
        }
        return undefined
    }, kind)
    if (point === undefined) throw new Error(`no ${kind} in view on the board`)
    return point
}

/** Records on the window whether the page kept the last event of a type (nothing prevented it). */
async function watch(page: Page, type: string): Promise<void> {
    await page.evaluate((type) => {
        addEventListener(
            type,
            (event) => {
                document.documentElement.dataset[`kept${type}`] = String(!event.defaultPrevented)
            },
            { passive: true }
        )
    }, type)
}

async function kept(page: Page, type: string): Promise<string | undefined> {
    return (await page.locator('html').getAttribute(`data-kept${type}`)) ?? undefined
}

/** Drags the mouse from a point by a distance, in steps. */
async function drag(
    page: Page,
    from: { x: number; y: number },
    dx: number,
    dy: number
): Promise<void> {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 })
    await page.mouse.up()
}

/**
 * The middle of the picture, in the middle of the screen, once the page is still. A drag of
 * one finger can fling the page after the finger lifts, as far as under the header, so a later
 * touch at the place of before can miss the picture.
 */
async function middle(page: Page): Promise<{ x: number; y: number }> {
    // Still: the same scroll over five frames in a row.
    await page.evaluate(
        () =>
            new Promise<void>((done) => {
                let last = scrollY
                let same = 0
                const frame = (): void => {
                    same = scrollY === last ? same + 1 : 0
                    last = scrollY
                    if (same >= 5) done()
                    else requestAnimationFrame(frame)
                }
                requestAnimationFrame(frame)
            })
    )
    return page.locator(PICTURE).evaluate((element) => {
        element.scrollIntoView({ block: 'center' })
        const box = element.getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    })
}

/**
 * Fingers on the screen: each step is the places of the fingers; at the end
 * they lift. False when the engine can make no touch event in a page.
 */
async function fingers(
    page: Page,
    steps: readonly (readonly [number, number])[][]
): Promise<boolean> {
    if (page.context().browser()?.browserType().name() === 'chromium') {
        const session = await page.context().newCDPSession(page)
        const points = (places: readonly (readonly [number, number])[]) =>
            places.map(([x, y], id) => ({ x, y, id }))
        for (const [index, places] of steps.entries()) {
            const before = steps[index - 1]?.length ?? 0
            await session.send('Input.dispatchTouchEvent', {
                type: places.length > before ? 'touchStart' : 'touchMove',
                touchPoints: points(places)
            })
        }
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await session.detach()
        return true
    }
    return page.evaluate((steps) => {
        const picture = document.querySelector('[data-cv-picture]')
        if (picture === null) return false
        try {
            new Touch({ identifier: 0, target: picture, clientX: 0, clientY: 0 })
        } catch {
            return false
        }
        const touches = (places: readonly (readonly [number, number])[]) =>
            places.map(
                ([clientX, clientY], identifier) =>
                    new Touch({ identifier, target: picture, clientX, clientY })
            )
        let down = 0
        for (const places of steps) {
            const type = places.length > down ? 'touchstart' : 'touchmove'
            down = places.length
            const list = touches(places)
            picture.dispatchEvent(
                new TouchEvent(type, {
                    touches: list,
                    targetTouches: list,
                    changedTouches: list,
                    bubbles: true,
                    cancelable: true
                })
            )
        }
        picture.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }))
        return true
    }, steps)
}

test.describe('the board of a canvas page (issue 167)', () => {
    test('with the page: the bar shows, and the zoom and the pan wait for the first use', async ({
        page
    }, info) => {
        const scripts: string[] = []
        page.on('request', (request) => {
            if (request.resourceType() === 'script') scripts.push(request.url())
        })
        const loaded = (): string[] => scripts.filter((url) => /\/board\.[\w-]+\.js$/u.test(url))
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
        await page.goto(CANVAS, { waitUntil: 'load' })
        // On a phone the list shows first: the hidden board loads nothing.
        expect(loaded()).toEqual([])
        await openBoard(page, info)
        if (isDesktop(info)) {
            // On a desktop the board shows, but waits for a pointer over it.
            expect(loaded()).toEqual([])
            await expect(page.locator('[data-cv-board]')).not.toHaveAttribute('data-cv-live')
            await page.locator(PICTURE).hover()
        }
        // On a screen with no hover, the board loads them once it is in view.
        await live(page)
        expect(loaded()).toHaveLength(1)
        // Four buttons with names, 44 px on a touch screen too. Firefox places a
        // box on a grid of 1/60 px: at a position that is not a whole pixel, a
        // box of 44 px measures a little less.
        const bar = page.locator('[data-cv-controls]')
        const least = 44 - 1 / 60
        for (const name of ['Zoom out', 'Zoom in', 'Show the whole canvas', 'Full screen']) {
            const box = await bar.getByRole('button', { name, exact: true }).boundingBox()
            expect(box?.width, name).toBeGreaterThanOrEqual(least)
            expect(box?.height, name).toBeGreaterThanOrEqual(least)
        }
        // The picture is a focus stop with a name.
        await expect(page.locator(PICTURE)).toHaveAttribute('tabindex', '0')
        await expect(page.locator(PICTURE)).toHaveAccessibleName(/^The board of /u)
    })

    test('the buttons zoom in, zoom out and show the whole canvas', async ({ page }, info) => {
        await openBoard(page, info)
        const whole = await shownWidth(page)
        const bar = page.locator('[data-cv-controls]')
        await bar.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect.poll(() => shownWidth(page)).toBeLessThan(whole)
        const near = await shownWidth(page)
        await bar.getByRole('button', { name: 'Zoom out', exact: true }).click()
        await expect.poll(() => shownWidth(page)).toBeGreaterThan(near)
        await bar.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await bar.getByRole('button', { name: 'Show the whole canvas', exact: true }).click()
        await expect.poll(() => shownWidth(page)).toBeCloseTo(whole, 1)
    })

    test('with the focus, the arrows move, + and - zoom, 0 shows the whole canvas', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const whole = await viewBox(page)
        await page.locator(PICTURE).focus()
        await page.keyboard.press('+')
        await expect.poll(() => shownWidth(page)).toBeLessThan(whole[2] ?? 0)
        const near = await viewBox(page)
        await page.keyboard.press('ArrowRight')
        await expect.poll(async () => (await viewBox(page))[0]).toBeGreaterThan(near[0] ?? 0)
        await page.keyboard.press('ArrowDown')
        await expect.poll(async () => (await viewBox(page))[1]).toBeGreaterThan(near[1] ?? 0)
        await page.keyboard.press('-')
        await expect.poll(() => shownWidth(page)).toBeGreaterThan(near[2] ?? 0)
        await page.keyboard.press('0')
        await expect.poll(() => viewBox(page)).toEqual(whole)
    })

    test('the full screen button is a toggle with one name', async ({ page }, info) => {
        await openBoard(page, info)
        const button = page.getByRole('button', { name: 'Full screen', exact: true })
        await button.click()
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        await page.evaluate(async () => {
            if (document.fullscreenElement !== null) await document.exitFullscreen()
            else document.querySelector<HTMLElement>('[data-cv-fullscreen]')?.click()
        })
        await expect(button).toHaveAttribute('aria-pressed', 'false')
    })

    test('where the browser has no full screen, the board covers the window, grows, and Escape leaves it', async ({
        page
    }, info) => {
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        await openBoard(page, info)
        const before = await page.locator(PICTURE).boundingBox()
        await page.getByRole('button', { name: 'Full screen', exact: true }).click()
        const full = page.locator('[data-cv-full]')
        await expect(full).toHaveAttribute('data-graph-maximized', '')
        const size = page.viewportSize()
        await expect
            .poll(async () => (await page.locator(PICTURE).boundingBox())?.height ?? 0)
            .toBeGreaterThan(Math.max(before?.height ?? 0, (size?.height ?? 0) / 2))
        // The view follows the shape of the screen: the picture is not cut.
        const [, , width = 0, height = 0] = await viewBox(page)
        const box = await page.locator(PICTURE).boundingBox()
        expect(width / height).toBeCloseTo((box?.width ?? 0) / (box?.height ?? 1), 1)
        await page.keyboard.press('Escape')
        await expect(full).not.toHaveAttribute('data-graph-maximized')
        await expect
            .poll(async () => Math.round((await page.locator(PICTURE).boundingBox())?.height ?? 0))
            .toBe(Math.round(before?.height ?? 0))
    })

    test('the script writes no style attribute', async ({ page }, info) => {
        await openBoard(page, info)
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await page.locator(PICTURE).focus()
        await page.keyboard.press('ArrowLeft')
        await expect.poll(() => shownWidth(page)).toBeGreaterThan(0)
        // The focus can scroll a group under the pointer, which lights it (issue 306): off the board.
        if (isDesktop(info)) await page.mouse.move(1, 1)
        // The veil of a card that was dimmed leaves an empty one (`lit.ts`, through the CSSOM).
        const styled = '[style]:not([style=""])'
        await expect(
            page.locator(`[data-cv-board] ${styled}, [data-cv-board]${styled}`)
        ).toHaveCount(0)
    })
})

test.describe('the board with a mouse (issue 167)', () => {
    test.skip(({ hasTouch }) => hasTouch, 'a mouse: the desktop size')

    test('the wheel zooms at the pointer; at the whole canvas a turn down scrolls the page', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await watch(page, 'wheel')
        const ground = await pointOn(page, 'ground')
        await page.mouse.move(ground.x, ground.y)
        const whole = await viewBox(page)
        // A turn down at the whole canvas is for the page.
        await page.mouse.wheel(0, 200)
        await expect.poll(() => kept(page, 'wheel')).toBe('true')
        await live(page)
        expect(await viewBox(page)).toEqual(whole)
        // The page may have scrolled under the pointer: point at the board again.
        await page.locator(PICTURE).scrollIntoViewIfNeeded()
        const again = await pointOn(page, 'ground')
        await page.mouse.move(again.x, again.y)
        const box = await page.locator(PICTURE).boundingBox()
        if (box === null) throw new Error('no picture')
        const before = await viewBox(page)
        // The point of the canvas under the pointer.
        const under = (view: number[]): [number, number] => [
            (view[0] ?? 0) + ((again.x - box.x) / box.width) * (view[2] ?? 0),
            (view[1] ?? 0) + ((again.y - box.y) / box.height) * (view[3] ?? 0)
        ]
        await page.mouse.wheel(0, -200)
        await expect.poll(() => kept(page, 'wheel')).toBe('false')
        await expect.poll(() => shownWidth(page)).toBeLessThan(before[2] ?? 0)
        const after = await viewBox(page)
        expect(under(after)[0]).toBeCloseTo(under(before)[0], 0)
        expect(under(after)[1]).toBeCloseTo(under(before)[1], 0)
    })

    test('a drag from the ground, from a card and from a link moves the board', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const start = page.url()
        for (const kind of ['ground', 'far card', 'card', 'link'] as const) {
            // From far the ground and a card (its title); near (issue 168) a card and its link.
            if (kind === 'far card') await live(page)
            if (kind === 'card') await nearCard(page, info)
            const before = await viewBox(page)
            await drag(page, await pointOn(page, kind), -40, -20)
            await expect
                .poll(async () => (await viewBox(page))[0], kind)
                .toBeGreaterThan(before[0] ?? 0)
            expect((await viewBox(page))[1], kind).toBeGreaterThan(before[1] ?? 0)
            // A drag moves and keeps the scale: the release on a card flies nowhere.
            expect((await viewBox(page))[2], kind).toBeCloseTo(before[2] ?? 0, 3)
            // No text is selected, and the drag from a link opened nothing.
            expect(await page.evaluate(() => getSelection()?.toString() ?? ''), kind).toBe('')
            // A press on a card selects it, and the address follows the selection (issue 177):
            // only the fragment of a card may come.
            expect(withoutCard(page.url()), kind).toBe(start)
        }
        // The drag gave the board the focus (a link of a card that the press took keeps it).
        expect(
            await page.evaluate(
                () =>
                    document
                        .querySelector('[data-cv-picture]')
                        ?.contains(document.activeElement) === true
            )
        ).toBe(true)
    })

    test('a click on a link of a card opens it', async ({ page }, info) => {
        await openBoard(page, info)
        await nearCard(page, info)
        const before = withoutCard(page.url())
        const link = await pointOn(page, 'link')
        await page.mouse.click(link.x, link.y)
        await expect.poll(() => withoutCard(page.url())).not.toBe(before)
        expect(new URL(page.url()).pathname).not.toContain('.canvas')
    })
})

test.describe('the board on a touch screen (issue 167)', () => {
    test.skip(({ hasTouch }) => !hasTouch, 'fingers: the phone size')

    test('a pinch zooms the board, and the page keeps none of it', async ({ page }, info) => {
        await openBoard(page, info)
        await live(page)
        await watch(page, 'touchmove')
        const box = await page.locator(PICTURE).boundingBox()
        if (box === null) throw new Error('no picture')
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        const before = await shownWidth(page)
        const sent = await fingers(page, [
            [
                [x - 20, y],
                [x + 20, y]
            ],
            [
                [x - 40, y],
                [x + 40, y]
            ],
            [
                [x - 60, y],
                [x + 60, y]
            ]
        ])
        test.skip(!sent, 'this engine makes no touch event in a page')
        await expect.poll(() => shownWidth(page)).toBeLessThan(before * 0.6)
        expect(await kept(page, 'touchmove')).toBe('false')
    })

    test('two fingers move the board', async ({ page }, info) => {
        await openBoard(page, info)
        await live(page)
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        const box = await page.locator(PICTURE).boundingBox()
        if (box === null) throw new Error('no picture')
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        const before = await viewBox(page)
        const sent = await fingers(page, [
            [
                [x - 20, y],
                [x + 20, y]
            ],
            [
                [x - 30, y - 10],
                [x + 10, y - 10]
            ],
            [
                [x - 40, y - 20],
                [x, y - 20]
            ]
        ])
        test.skip(!sent, 'this engine makes no touch event in a page')
        await expect.poll(async () => (await viewBox(page))[0]).toBeGreaterThan(before[0] ?? 0)
        expect((await viewBox(page))[1]).toBeGreaterThan(before[1] ?? 0)
        expect((await viewBox(page))[2]).toBeCloseTo(before[2] ?? 0, 0)
    })

    test('one finger scrolls the page and leaves the board; in the full screen it moves the board', async ({
        page
    }, info) => {
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        await openBoard(page, info)
        await live(page)
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await watch(page, 'touchmove')
        const box = await page.locator(PICTURE).boundingBox()
        if (box === null) throw new Error('no picture')
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        const before = await viewBox(page)
        const sent = await fingers(page, [[[x, y]], [[x, y - 20]], [[x, y - 40]]])
        test.skip(!sent, 'this engine makes no touch event in a page')
        await expect.poll(() => kept(page, 'touchmove')).toBe('true')
        expect(await viewBox(page)).toEqual(before)
        // In the full screen no page is left: one finger moves the board.
        await page.getByRole('button', { name: 'Full screen', exact: true }).click()
        await expect(page.locator('[data-cv-full]')).toHaveAttribute('data-graph-maximized', '')
        const full = await page.locator(PICTURE).boundingBox()
        if (full === null) throw new Error('no picture')
        const center = { x: full.x + full.width / 2, y: full.y + full.height / 2 }
        const view = await viewBox(page)
        await fingers(page, [
            [[center.x, center.y]],
            [[center.x, center.y - 20]],
            [[center.x, center.y - 40]]
        ])
        await expect.poll(async () => (await viewBox(page))[1]).toBeGreaterThan(view[1] ?? 0)
        expect(await kept(page, 'touchmove')).toBe('false')
    })

    // Issue 189, decision of the author: after a drag of one finger, which scrolls the page,
    // a hint over the board says how to move it, then hides; nothing of the page moves.
    test('one finger shows a hint over the board, which hides; two fingers hide it at once', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await live(page)
        const hint = page.locator('[data-cv-hint]')
        await expect(hint).toHaveAttribute('aria-live', 'polite')
        await expect(hint).toHaveText('')
        // The boxes and the scroll of the page, read in one frame: the browser can scroll
        // after a drag over a few frames, and two reads could fall on either side of one.
        const places = () =>
            page.evaluate(() => {
                const at = (selector: string) => {
                    const rect = document.querySelector(selector)?.getBoundingClientRect()
                    if (rect === undefined) throw new Error(`no ${selector}`)
                    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
                }
                return {
                    picture: at('[data-cv-picture]'),
                    bar: at('[data-cv-controls]'),
                    hint: at('[data-cv-hint]'),
                    scroll: scrollY
                }
            })
        const before = await places()
        const box = before.picture
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        const sent = await fingers(page, [[[x, y]], [[x, y - 20]], [[x, y - 40]]])
        test.skip(!sent, 'this engine makes no touch event in a page')
        await expect(hint).toHaveText(
            'Use two fingers to move the canvas, or open it in full screen'
        )
        // Over the picture, inside the screen, and nothing moved in the page (the
        // drag may scroll it, when the page is long enough): no shift of the layout.
        await expect(hint).toBeVisible()
        const now = await places()
        const after = now.picture
        const shown = now.hint
        const scroll = now.scroll - before.scroll
        expect(after.y + scroll).toBeCloseTo(box.y, 0)
        expect(now.bar.y + scroll).toBeCloseTo(before.bar.y, 0)
        expect(shown.y).toBeGreaterThanOrEqual(after.y)
        expect(shown.y + shown.height).toBeLessThanOrEqual(after.y + after.height)
        expect(shown.x).toBeGreaterThanOrEqual(0)
        expect(shown.x + shown.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
        // It hides after a few seconds.
        await expect(hint).toHaveText('', { timeout: 5_000 })
        // Two fingers take it away at once.
        const { x: mx, y: my } = await middle(page)
        await fingers(page, [[[mx, my]], [[mx, my - 30]]])
        await expect(hint).not.toHaveText('')
        const { x: tx, y: ty } = await middle(page)
        // Still shown (it hides after 3 s by itself), so only the two fingers can empty it now.
        await expect(hint).not.toHaveText('')
        await fingers(page, [
            [
                [tx - 20, ty],
                [tx + 20, ty]
            ]
        ])
        await expect(hint).toHaveText('', { timeout: 500 })
    })

    test('a tap on a link of a card opens it', async ({ page }, info) => {
        await openBoard(page, info)
        await nearCard(page, info)
        const before = withoutCard(page.url())
        const link = await pointOn(page, 'link')
        await page.touchscreen.tap(link.x, link.y)
        await expect.poll(() => withoutCard(page.url())).not.toBe(before)
        expect(new URL(page.url()).pathname).not.toContain('.canvas')
    })
})

test.describe('the cards and the keyboard of the board (issue 167, after the attack review)', () => {
    test('a link before the board shows on focus and leads past its cards, to its bar (issue 168)', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        // The module runs: each card is a stop of the keys.
        await page.locator(PICTURE).hover()
        await live(page)
        const skip = page.locator('.cv-view > a.skip-link')
        await expect(skip).toHaveText('Skip the board')
        // Hidden until it has the focus: Tab from the switch of the forms reaches it.
        expect(await skip.evaluate((link) => link.getBoundingClientRect().bottom)).toBeLessThan(0)
        await page.locator('#cv-list').focus()
        let presses = 0
        // WebKit, as Safari with its default settings, gives no link the focus
        // with Tab: there the link takes the focus from the page.
        if (info.project.name.startsWith('webkit')) await skip.focus()
        for (; presses < 4 && !info.project.name.startsWith('webkit'); presses += 1) {
            await page.keyboard.press('Tab')
            if (await skip.evaluate((link) => link === document.activeElement)) break
        }
        expect(await skip.evaluate((link) => link === document.activeElement)).toBe(true)
        const place = await skip.evaluate((link) => {
            const { top, bottom, left, right } = link.getBoundingClientRect()
            return { top, bottom, left, right, width: innerWidth, height: innerHeight }
        })
        expect(place.top).toBeGreaterThanOrEqual(0)
        expect(place.bottom).toBeLessThanOrEqual(place.height)
        expect(place.left).toBeGreaterThanOrEqual(0)
        expect(place.right).toBeLessThanOrEqual(place.width)
        // Enter, then Tab: the first button of the bar, past every card.
        await page.keyboard.press('Enter')
        await page.keyboard.press('Tab')
        expect(
            await page.evaluate(
                () =>
                    document.activeElement?.closest('[data-cv-controls]') !== null &&
                    document.activeElement?.tagName === 'BUTTON'
            )
        ).toBe(true)
    })

    test('the HTML of a card is drawn at its place and its size (WebKit too)', async ({
        page
    }, info) => {
        await openBoard(page, info)
        // Near (issue 168): the text of the card shows.
        await nearCard(page, info)
        // A block of a known color in the card, where the page says it is.
        const expected = await page.evaluate((selector) => {
            const card = document.querySelector(`${selector} foreignObject > div`)
            if (card === null) throw new Error('no card')
            const probe = document.createElement('div')
            probe.style.cssText = 'background:#f0f;width:50%;height:30px'
            card.prepend(probe)
            probe.scrollIntoView({ block: 'center' })
            const { left, top, right, bottom } = probe.getBoundingClientRect()
            return { left, top, right, bottom, width: innerWidth, height: innerHeight }
        }, LINKED_CARD)
        const { data, info: size } = await sharp(await page.screenshot())
            .raw()
            .toBuffer({ resolveWithObject: true })
        const scale = size.width / expected.width
        const painted = [Infinity, Infinity, -Infinity, -Infinity]
        for (let y = 0; y < expected.height; y += 1) {
            for (let x = 0; x < expected.width; x += 1) {
                const at =
                    (Math.round(y * scale) * size.width + Math.round(x * scale)) * size.channels
                if (data[at] !== 255 || data[at + 1] !== 0 || data[at + 2] !== 255) continue
                painted[0] = Math.min(painted[0] ?? 0, x)
                painted[1] = Math.min(painted[1] ?? 0, y)
                painted[2] = Math.max(painted[2] ?? 0, x)
                painted[3] = Math.max(painted[3] ?? 0, y)
            }
        }
        expect(Math.abs((painted[0] ?? 0) - expected.left)).toBeLessThanOrEqual(3)
        expect(Math.abs((painted[1] ?? 0) - expected.top)).toBeLessThanOrEqual(3)
        expect(Math.abs((painted[2] ?? 0) - expected.right)).toBeLessThanOrEqual(3)
        expect(Math.abs((painted[3] ?? 0) - expected.bottom)).toBeLessThanOrEqual(3)
    })

    test('Escape leaves the full screen and gives the focus back to its button; Tab is never caught', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        await openBoard(page, info)
        const inBoard = (): Promise<string> =>
            page.evaluate(() => {
                const active = document.activeElement
                if (active?.closest('[data-cv-controls]')) return 'bar'
                if (active?.closest('[data-cv-picture]')) return 'picture'
                return 'out'
            })
        // On the page, Tab goes from the picture through its links and its bar, then out.
        await page.locator(PICTURE).focus()
        const seen: string[] = []
        for (let press = 0; press < 60 && (seen.at(-1) ?? '') !== 'out'; press += 1) {
            await page.keyboard.press('Tab')
            seen.push(await inBoard())
        }
        expect(seen).toContain('bar')
        expect(seen.at(-1)).toBe('out')
        // In the full screen, Tab reaches the bar from the picture, and Escape leaves it.
        const button = page.getByRole('button', { name: 'Full screen', exact: true })
        await button.focus()
        await page.keyboard.press('Enter')
        await expect(page.locator('[data-cv-full]')).toHaveAttribute('data-graph-maximized', '')
        await page.locator(PICTURE).focus()
        const full: string[] = []
        for (let press = 0; press < 60 && (full.at(-1) ?? '') !== 'bar'; press += 1) {
            await page.keyboard.press('Tab')
            full.push(await inBoard())
        }
        expect(full.at(-1)).toBe('bar')
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-cv-full]')).not.toHaveAttribute('data-graph-maximized')
        await expect(button).toBeFocused()
    })

    test('in the full screen the keys move and zoom the board, the keys of the browser stay its own, and Escape leaves it', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        await openBoard(page, info)
        const button = page.getByRole('button', { name: 'Full screen', exact: true })
        await button.click()
        const full = page.locator('[data-cv-full]')
        await expect(full).toHaveAttribute('data-graph-maximized', '')
        await page.locator(PICTURE).focus()
        await live(page)
        await page.keyboard.press('0')
        const whole = await viewBox(page)
        await page.keyboard.press('+')
        await expect.poll(() => shownWidth(page)).toBeLessThan(whole[2] ?? 0)
        const near = await viewBox(page)
        await page.keyboard.press('ArrowRight')
        await expect.poll(async () => (await viewBox(page))[0]).toBeGreaterThan(near[0] ?? 0)
        await page.keyboard.press('ArrowUp')
        await expect.poll(async () => (await viewBox(page))[1]).toBeLessThan(near[1] ?? 0)
        // The board runs: a key with Ctrl or Alt is still the browser's (its zoom, its history).
        await page.evaluate(() => {
            addEventListener('keydown', (event) => {
                const log = document.documentElement.dataset['keys'] ?? ''
                document.documentElement.dataset['keys'] =
                    `${log}${(event as KeyboardEvent).key}:${String(event.defaultPrevented)};`
            })
        })
        const moved = await viewBox(page)
        for (const key of ['Control+=', 'Control+-', 'Control+0', 'Alt+ArrowLeft']) {
            await page.keyboard.press(key)
        }
        const keys = (await page.locator('html').getAttribute('data-keys')) ?? ''
        for (const key of ['=', '-', '0', 'ArrowLeft']) expect(keys).toContain(`;${key}:false;`)
        expect(keys).not.toContain('true')
        expect(await viewBox(page)).toEqual(moved)
        await expect(full).toHaveAttribute('data-graph-maximized', '')
        // `0` shows the whole canvas again; Escape leaves the full screen, the focus on its button.
        await page.keyboard.press('0')
        await expect.poll(() => viewBox(page)).toEqual(whole)
        await page.keyboard.press('Escape')
        await expect(full).not.toHaveAttribute('data-graph-maximized')
        await expect(button).toBeFocused()
    })

    for (const motion of ['reduce', 'no-preference'] as const) {
        test(`a reader who asks for ${motion} motion: the view changes at once, with no animation`, async ({
            page
        }, info) => {
            await openBoard(page, info)
            await page.emulateMedia({ reducedMotion: motion })
            await page.locator(PICTURE).focus()
            await live(page)
            // One click, one task: the new view is there at once, and nothing of the board animates.
            const result = await page.evaluate(() => {
                const picture = document.querySelector('[data-cv-picture]')
                const before = picture?.getAttribute('viewBox')
                document.querySelector<HTMLElement>('[data-cv-zoom="in"]')?.click()
                const moving = document.getAnimations().filter((animation) => {
                    const target = (animation.effect as KeyframeEffect | null)?.target
                    return target?.closest('[data-cv-board]') != null
                }).length
                return { before, after: picture?.getAttribute('viewBox'), moving }
            })
            expect(result.after).not.toBe(result.before)
            expect(result.moving).toBe(0)
        })
    }
})
