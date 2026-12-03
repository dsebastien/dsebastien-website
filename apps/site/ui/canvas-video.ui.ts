import AxeBuilder from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import { liveBoard, nearCard } from './canvas-near.ts'

// The video card of a link card of a video (issue 169, D24, CARD-09, point 15
// of "The build" of the canonical form), in the three browser engines: the
// fixture canvas `Video wall.canvas` has a link card of a video. No request
// leaves the site before the click of the reader; a click on the card (on
// its link) puts the player of the host without cookies in its place, on the
// board and in the list; the click does not fly; a drag from the card moves
// the board and starts no player; the keys reach it; a phone opens on the
// list. The player is a page of the test (the route of its address): its
// green and a layer of its own inside it show where each engine draws the
// frame (the fault of WebKit of point 9 draws a layer outside its card).
// `bun run ui canvas-video` builds and serves the fixture site.

const CANVAS: string = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, 'canvasVideos') : undefined
    if (typeof path !== 'string') throw new Error('UI_PAGES has no canvas page with video cards')
    return path
})()

const TOUR = 'https://www.youtube.com/watch?v=GardenTour1'
const PLAYER = 'https://www.youtube-nocookie.com/embed/GardenTour1?autoplay=1'
const PICTURE = '[data-cv-picture]'
/** The card of the video with no start time on the board. */
const BOARD_CARD = `${PICTURE} [data-cv-card]:has([data-video-id="GardenTour1"]:not([data-video-start]))`
const LIST_CARD = '[data-cv-list] [data-video-id="GardenTour1"]:not([data-video-start])'
/** The player of the test: one green, with a layer of its own. */
const PLAYER_PAGE =
    '<!doctype html><body style="margin:0;background:#00ff00;height:100vh"><div style="will-change:transform;width:40%;height:40%;background:#00ff00"></div></body>'

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

function isPhone(info: TestInfo): boolean {
    return info.project.name.endsWith('-phone')
}

/** Every request to another site, in order; the player answers with the page of the test. */
async function watch(context: BrowserContext, origin: string): Promise<string[]> {
    const asked: string[] = []
    await context.route('**/*', async (route) => {
        const url = route.request().url()
        if (url.startsWith(`${origin}/`)) {
            await route.fallback()
            return
        }
        asked.push(url)
        if (url.startsWith('https://www.youtube-nocookie.com/')) {
            await route.fulfill({ contentType: 'text/html', body: PLAYER_PAGE })
        } else {
            await route.abort()
        }
    })
    return asked
}

async function viewBox(page: Page): Promise<string> {
    return (await page.locator(PICTURE).getAttribute('viewBox')) ?? ''
}

/**
 * The green pixels of the screen, inside and outside the box of the card
 * (its `foreignObject`, which clips it), and the size of the frame.
 */
async function greenOf(page: Page): Promise<{ inside: number; outside: number; frame: number }> {
    const { data, info } = await sharp(await page.screenshot())
        .raw()
        .toBuffer({ resolveWithObject: true })
    const boxes = await page.evaluate((selector) => {
        const card = document.querySelector(`${selector} > foreignObject`)
        const frame = card === null ? null : card.querySelector('iframe')
        if (card === null || frame === null) {
            throw new Error('no player in the card')
        }
        const box = (element: Element): { l: number; t: number; r: number; b: number } => {
            const { left, top, right, bottom } = element.getBoundingClientRect()
            return { l: left, t: top, r: right, b: bottom }
        }
        return { card: box(card), frame: box(frame), width: innerWidth }
    }, BOARD_CARD)
    const scale = info.width / boxes.width
    let inside = 0
    let outside = 0
    for (let at = 0; at < data.length; at += info.channels) {
        const [r = 0, g = 0, b = 0] = [data[at], data[at + 1], data[at + 2]]
        if (!(g > 230 && r < 40 && b < 40)) continue
        const pixel = at / info.channels
        const x = (pixel % info.width) / scale
        const y = Math.floor(pixel / info.width) / scale
        const { card } = boxes
        if (x >= card.l - 1 && x <= card.r + 1 && y >= card.t - 1 && y <= card.b + 1) inside += 1
        else outside += 1
    }
    const { frame } = boxes
    const visible = {
        width: Math.max(0, Math.min(frame.r, boxes.card.r) - Math.max(frame.l, boxes.card.l)),
        height: Math.max(0, Math.min(frame.b, boxes.card.b) - Math.max(frame.t, boxes.card.t))
    }
    return { inside, outside, frame: visible.width * visible.height * scale * scale }
}

test.describe('the video card of a link card of a video (issue 169)', () => {
    test('on the board: nothing of another site before the click; the click on the card does not fly and puts the player in its card, drawn in its place at every zoom', async ({
        page,
        context,
        baseURL
    }, info) => {
        test.skip(!isDesktop(info), 'the board: the desktop size')
        const asked = await watch(context, baseURL ?? '')
        await page.goto(CANVAS, { waitUntil: 'load' })
        await nearCard(page, info, page.locator(BOARD_CARD))
        await page.waitForLoadState('networkidle')
        expect(asked).toEqual([])
        const near = await viewBox(page)
        const link = page.locator(`${BOARD_CARD} a.link-card-link`)
        await expect(link).toHaveAttribute('href', TOUR)
        await link.click()
        const frame = page.locator(`${BOARD_CARD} iframe.link-card-player`)
        await expect(frame).toHaveAttribute('src', PLAYER)
        expect(await viewBox(page)).toBe(near)
        await expect.poll(() => asked).toEqual([PLAYER])
        await page.waitForTimeout(500)
        for (const step of ['near', 'zoom in', 'zoom out']) {
            if (step !== 'near') {
                await page.locator(`[data-cv-zoom="${step === 'zoom in' ? 'in' : 'out'}"]`).click()
                await page.waitForTimeout(300)
            }
            const green = await greenOf(page)
            // The frame fills its place, and nothing of it is drawn outside its card.
            expect(green.outside, step).toBe(0)
            expect(green.inside, step).toBeGreaterThan(green.frame * 0.9)
        }
        expect(asked).toEqual([PLAYER])
    })

    test('a drag that starts on the card moves the board and starts no player', async ({
        page,
        context,
        baseURL
    }, info) => {
        test.skip(!isDesktop(info), 'a mouse: the desktop size')
        const asked = await watch(context, baseURL ?? '')
        await page.goto(CANVAS, { waitUntil: 'load' })
        await nearCard(page, info, page.locator(BOARD_CARD))
        const near = await viewBox(page)
        const box = await page.locator(`${BOARD_CARD} a.link-card-link`).boundingBox()
        if (box === null) throw new Error('no card')
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 20, {
            steps: 6
        })
        await page.mouse.up()
        await expect.poll(() => viewBox(page)).not.toBe(near)
        await page.waitForTimeout(300)
        expect(await page.locator('iframe').count()).toBe(0)
        expect(asked).toEqual([])
    })

    test('with the keys: Tab reaches the card, Enter flies to it, Tab reaches its link, Enter starts the player', async ({
        page,
        context,
        baseURL
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        const asked = await watch(context, baseURL ?? '')
        await page.goto(CANVAS, { waitUntil: 'load' })
        await page.locator(PICTURE).focus()
        await liveBoard(page, info)
        const card = page.locator(BOARD_CARD)
        // The cards are stops of the keys in the order of the board: Tab until this one.
        for (let presses = 0; presses < 10; presses += 1) {
            if (await card.evaluate((element) => element === document.activeElement)) break
            await page.keyboard.press('Tab')
        }
        await expect(card).toBeFocused()
        const whole = await viewBox(page)
        await page.keyboard.press('Enter')
        await expect.poll(() => viewBox(page)).not.toBe(whole)
        const link = page.locator(`${BOARD_CARD} a.link-card-link`)
        // WebKit gives Tab to a link only with a setting of the reader (Option+Tab in Safari).
        if (info.project.name.startsWith('webkit')) await link.focus()
        else await page.keyboard.press('Tab')
        await expect(link).toBeFocused()
        expect(asked).toEqual([])
        await page.keyboard.press('Enter')
        await expect(page.locator(`${BOARD_CARD} iframe.link-card-player`)).toHaveAttribute(
            'src',
            PLAYER
        )
        await expect.poll(() => asked).toEqual([PLAYER])
    })

    test('a phone opens on the list: nothing of another site before the tap; the tap puts the player in the card of the list', async ({
        page,
        context,
        baseURL
    }, info) => {
        test.skip(!isPhone(info), 'the list: the phone size')
        const asked = await watch(context, baseURL ?? '')
        await page.goto(CANVAS, { waitUntil: 'load' })
        await expect(page.locator('[data-cv-list]')).toBeVisible()
        await expect(page.locator('[data-cv-board]')).toBeHidden()
        const card = page.locator(LIST_CARD)
        await card.scrollIntoViewIfNeeded()
        await page.waitForLoadState('networkidle')
        expect(asked).toEqual([])
        // The rules of WCAG at level A and AA, on the list with the card, then with its player.
        const scan = async (): Promise<unknown[]> =>
            (
                await new AxeBuilder({ page })
                    .include('[data-cv-list]')
                    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'])
                    .analyze()
            ).violations.map((violation) => violation.id)
        expect(await scan()).toEqual([])
        await card.locator('a.link-card-link').tap()
        await expect(card.locator('iframe.link-card-player')).toHaveAttribute('src', PLAYER)
        await expect.poll(() => asked).toEqual([PLAYER])
        expect(await scan()).toEqual([])
    })
})

test.describe('the video card with no script (issue 169)', () => {
    test.use({ javaScriptEnabled: false })

    test('the card is a link to the video', async ({ page, context, baseURL }, info) => {
        test.skip(!isPhone(info), 'the list: the phone size')
        const asked = await watch(context, baseURL ?? '')
        await page.goto(CANVAS, { waitUntil: 'load' })
        const link = page.locator(`${LIST_CARD} a.link-card-link`)
        await expect(link).toHaveAttribute('href', TOUR)
        expect(asked).toEqual([])
        await link.tap()
        await expect.poll(() => asked[0]).toBe(TOUR)
        expect(asked.some((url) => url.includes('youtube-nocookie'))).toBe(false)
    })
})
