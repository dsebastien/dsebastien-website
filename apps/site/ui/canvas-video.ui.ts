import AxeBuilder from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { liveBoard, nearCard } from './canvas-near.ts'

// The video card of a link card of a video (issue 169, D24, CARD-09, point 15
// of "The build" of the canonical form), in the three browser engines: the
// fixture canvas `Video wall.canvas` has a link card of a video. No request
// leaves the site before the click of the reader. In the list a click on the
// card (on its link) puts the player of the host without cookies in its
// place. On the board the card is the still image with a link to the video
// (WebKit on Linux draws a frame in a card outside it, the fault of point 9):
// the click opens the address and does not fly; a drag from the card moves
// the board and opens nothing; the keys reach it. A phone opens on the list.
// The player is a page of the test (the route of its address).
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
const BOARD_CARD = `${PICTURE} [data-cv-card]:has(a.link-card-link[href="${TOUR}"])`
const LIST_CARD = '[data-cv-list] [data-video-id="GardenTour1"]:not([data-video-start])'
/** The player of the test. */
const PLAYER_PAGE = '<!doctype html><p>player</p>'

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

test.describe('the video card of a link card of a video (issue 169)', () => {
    test('on the board: nothing of another site before the click; the click on the card opens the video, with no player', async ({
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
        await expect(page.locator(`${BOARD_CARD} .link-card-video`)).not.toHaveAttribute(
            'data-video-id'
        )
        // The click opens the address as a link: the page goes, so no player and no flight remain to see.
        await page.locator(`${BOARD_CARD} a.link-card-link`).click()
        await expect.poll(() => asked[0]).toBe(TOUR)
        expect(asked.some((url) => url.includes('youtube-nocookie'))).toBe(false)
    })

    test('the list on a desktop: the click puts the player in the card of the list', async ({
        page,
        context,
        baseURL
    }, info) => {
        test.skip(!isDesktop(info), 'the desktop size')
        const asked = await watch(context, baseURL ?? '')
        await page.goto(CANVAS, { waitUntil: 'load' })
        await page.locator('label[for="cv-list"]').click()
        const card = page.locator(LIST_CARD)
        await card.scrollIntoViewIfNeeded()
        expect(asked).toEqual([])
        await card.locator('a.link-card-link').click()
        await expect(card.locator('iframe.link-card-player')).toHaveAttribute('src', PLAYER)
        await expect.poll(() => asked).toEqual([PLAYER])
    })

    test('a drag that starts on the card moves the board and opens nothing', async ({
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
        expect(page.url()).toContain(CANVAS)
    })

    test('with the keys: Tab reaches the card on the board, Enter flies to it, Tab reaches its link, Enter opens the video', async ({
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
        await expect.poll(() => asked[0]).toBe(TOUR)
        expect(asked.some((url) => url.includes('youtube-nocookie'))).toBe(false)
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
