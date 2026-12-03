import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import type { Canvas } from '../src/canvas/cleaned.ts'
import { renderCanvas } from '../src/canvas/render.ts'

// Titles from far, text from near, a flight to a card (issue 168, D22), with
// real events in Chromium, WebKit and Firefox, at the phone and the desktop
// size of their project. The fixture board opens far (the whole canvas): a
// card shows its title, and its text and its links show near, after a click
// on it, a tap, or Enter on it. An invented canvas of 12,000 units takes the
// place of the board of the page (the build writes it, the page runs its
// scripts) for the first view of a large canvas. The tests read the
// `viewBox` of the picture and the `display` of the parts of a card, the
// attributes that the script changes. Invented names only.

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

/** Opens the canvas page with its board, and waits for the module of the board. */
async function openBoard(page: Page, info: TestInfo): Promise<void> {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const answer = await page.goto(CANVAS, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator('[data-cv-controls]')).toBeVisible()
    await page.locator(PICTURE).scrollIntoViewIfNeeded()
}

async function live(page: Page, info: TestInfo): Promise<void> {
    if (isDesktop(info)) await page.locator(PICTURE).hover()
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
}

async function viewBox(page: Page): Promise<string> {
    return (await page.locator(PICTURE).getAttribute('viewBox')) ?? ''
}

/** The cards whose text shows, and the titles that show. */
async function shown(page: Page): Promise<{ texts: number; titles: number; links: number }> {
    return page.evaluate(() => {
        const picture = document.querySelector('[data-cv-picture]')
        const visible = (element: Element): boolean => element.getClientRects().length > 0
        const count = (selector: string): number =>
            [...(picture?.querySelectorAll(selector) ?? [])].filter(visible).length
        return {
            texts: count('foreignObject'),
            titles: count('[data-cv-card] [data-cv-far] text'),
            links: count('a')
        }
    })
}

/** Clicks a card (a tap on a touch screen). */
async function press(page: Page, info: TestInfo, index: number): Promise<void> {
    const card = page.locator(CARD).nth(index)
    if (isDesktop(info)) {
        await card.click()
        return
    }
    const box = await card.boundingBox()
    if (box === null) throw new Error('no card')
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

test.describe('titles from far, text from near (issue 168, D22)', () => {
    test('the first view is far: each card shows its title, and no text and no link of a card', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const before = await shown(page)
        expect(before.texts).toBe(0)
        expect(before.links).toBe(0)
        expect(before.titles).toBeGreaterThan(3)
        // The module keeps the far view at the whole canvas.
        await live(page, info)
        expect(await shown(page)).toEqual(before)
    })

    test('a click on a card flies to it and its text shows; 0 shows the whole canvas; each time the same', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await live(page, info)
        const whole = await viewBox(page)
        const flights: string[] = []
        for (let round = 0; round < 2; round += 1) {
            await press(page, info, 1)
            await expect.poll(() => viewBox(page)).not.toBe(whole)
            flights.push(await viewBox(page))
            const near = await shown(page)
            expect(near.texts).toBeGreaterThan(0)
            expect(near.titles).toBe(0)
            await page.locator(PICTURE).focus()
            await page.keyboard.press('0')
            await expect.poll(() => viewBox(page)).toBe(whole)
            expect((await shown(page)).texts).toBe(0)
        }
        expect(flights[1]).toBe(flights[0])
    })

    test('with the keys: Tab reaches a card with a visible focus, Enter flies to it, Escape shows the whole canvas', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        await page.locator(PICTURE).focus()
        await live(page, info)
        const whole = await viewBox(page)
        await page.keyboard.press('Tab')
        const card = page.locator(`${CARD}:focus`)
        await expect(card).toHaveCount(1)
        // The focus ring of the site shows around the card: the pixels change when it goes.
        const box = await card.boundingBox()
        if (box === null) throw new Error('no card')
        const clip = {
            x: Math.max(0, box.x - 6),
            y: Math.max(0, box.y - 6),
            width: box.width + 12,
            height: box.height + 12
        }
        const focused = await page.screenshot({ clip })
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        const blurred = await page.screenshot({ clip })
        const [one, two] = await Promise.all(
            [focused, blurred].map(async (image) => sharp(image).raw().toBuffer())
        )
        let changed = 0
        for (let at = 0; at < (one?.length ?? 0); at += 1) {
            if (one?.[at] !== two?.[at]) changed += 1
        }
        expect(changed).toBeGreaterThan(20)
        await page.locator(CARD).first().focus()
        await page.keyboard.press('Enter')
        await expect.poll(() => viewBox(page)).not.toBe(whole)
        expect((await shown(page)).texts).toBeGreaterThan(0)
        // The focus stays on the card, near too.
        await expect(page.locator(CARD).first()).toBeFocused()
        await page.keyboard.press('Escape')
        await expect.poll(() => viewBox(page)).toBe(whole)
        await expect(page.locator(CARD).first()).toBeFocused()
        // The keys of the browser stay its own on a card: Tab moves on, Ctrl and Alt are not taken.
        await page.evaluate(() => {
            addEventListener('keydown', (event) => {
                const log = document.documentElement.dataset['keys'] ?? ''
                document.documentElement.dataset['keys'] =
                    `${log}${(event as KeyboardEvent).key}:${String(event.defaultPrevented)};`
            })
        })
        for (const key of ['Control+=', 'Control+0', 'Alt+ArrowLeft', 'Tab']) {
            await page.keyboard.press(key)
        }
        const keys = (await page.locator('html').getAttribute('data-keys')) ?? ''
        expect(keys).not.toContain('true')
        expect(await viewBox(page)).toBe(whole)
    })

    test('in the full screen, Escape leaves it and keeps the view of the card', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await page.addInitScript(() => {
            Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined })
        })
        await openBoard(page, info)
        await live(page, info)
        await page.getByRole('button', { name: 'Full screen', exact: true }).click()
        const full = page.locator('[data-cv-full]')
        await expect(full).toHaveAttribute('data-graph-maximized', '')
        await page.locator(PICTURE).focus()
        await page.keyboard.press('0')
        const whole = await viewBox(page)
        await page.locator(CARD).nth(1).click()
        await expect.poll(() => viewBox(page)).not.toBe(whole)
        await page.keyboard.press('Escape')
        await expect(full).not.toHaveAttribute('data-graph-maximized')
        // Escape was for the full screen: the board still shows the card, not the whole canvas.
        expect((await shown(page)).texts).toBeGreaterThan(0)
    })

    for (const motion of ['reduce', 'no-preference'] as const) {
        test(`a reader who asks for ${motion} motion: the flight is at once, with no animation`, async ({
            page
        }, info) => {
            await openBoard(page, info)
            await page.emulateMedia({ reducedMotion: motion })
            await live(page, info)
            const result = await page.evaluate(() => {
                const picture = document.querySelector('[data-cv-picture]')
                const before = picture?.getAttribute('viewBox')
                document
                    .querySelectorAll('[data-cv-card]')[1]
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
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

    test('a title is drawn in its card, in the three engines (no layer in a card)', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await page.evaluate(() => {
            window.scrollTo(0, 0)
        })
        await page.locator(PICTURE).scrollIntoViewIfNeeded()
        const expected = await page.evaluate(() => {
            const card = document.querySelector('[data-cv-card]')
            const title = card?.querySelector<SVGTextElement>('[data-cv-far] text')
            const frame = card?.querySelector('rect')
            if (title === null || title === undefined || frame === null || frame === undefined)
                throw new Error('no title')
            // A known color, through the CSSOM: the policy refuses a style attribute.
            title.style.fill = '#f0f'
            const { left, top, right, bottom } = frame.getBoundingClientRect()
            return { left, top, right, bottom, width: innerWidth, height: innerHeight }
        })
        const { data, info: size } = await sharp(await page.screenshot())
            .raw()
            .toBuffer({ resolveWithObject: true })
        const scale = size.width / expected.width
        let inside = 0
        let outside = 0
        for (let y = 0; y < expected.height; y += 1) {
            for (let x = 0; x < expected.width; x += 1) {
                const at =
                    (Math.round(y * scale) * size.width + Math.round(x * scale)) * size.channels
                const [r = 0, g = 255, b = 0] = [data[at], data[at + 1], data[at + 2]]
                if (r < 200 || g > 60 || b < 200) continue
                const within =
                    x >= expected.left - 1 &&
                    x <= expected.right + 1 &&
                    y >= expected.top - 1 &&
                    y <= expected.bottom + 1
                if (within) inside += 1
                else outside += 1
            }
        }
        expect(inside).toBeGreaterThan(0)
        expect(outside).toBe(0)
    })
})

/** An invented canvas of 12,000 units: six columns of large cards in two groups, with short titles. */
function largeCanvas(): Canvas {
    const titles = ['Beans', 'Peas bed', 'Kale', 'Leeks', 'Onions', 'Squash']
    const nodes: Canvas['nodes'][number][] = [
        { id: 'g1', type: 'group', label: 'North', x: 0, y: 0, width: 5900, height: 4300 },
        { id: 'g2', type: 'group', label: 'South', x: 6100, y: 0, width: 5900, height: 4300 }
    ]
    for (let index = 0; index < 12; index += 1) {
        nodes.push({
            id: `c${String(index)}`,
            type: 'text',
            text: `${titles[index % 6] ?? ''}\n\nSow in rows, ${String(index + 1)} weeks after the frost.`,
            x: 100 + (index % 6) * 2000,
            y: 300 + Math.floor(index / 6) * 2000,
            width: 1800,
            height: 1200
        })
    }
    return { nodes, edges: [] }
}

test.describe('a canvas of 12,000 units (issue 168)', () => {
    test('the titles can be read at the first view, on a desktop and at the size of a phone', async ({
        page
    }, info) => {
        const canvas = largeCanvas()
        const html = renderCanvas(canvas, {
            title: 'Large garden',
            cardOf: (node) => {
                const title = node.type === 'text' ? (node.text.split('\n')[0] ?? '') : ''
                return { title, html: `<p>${title}</p>` }
            }
        })
        const board =
            /<svg [^>]*data-cv-picture[^>]*>[\s\S]*<\/svg>(?=<div class="flex justify-end)/u.exec(
                html
            )?.[0]
        if (board === undefined) throw new Error('no board')
        // The page of the fixture canvas, with the board of the large canvas in place of its own.
        await page.route(
            (url) => url.pathname === new URL(CANVAS, url).pathname,
            async (route) => {
                const answer = await route.fetch()
                const text = await answer.text()
                const replaced = text.replace(
                    /<svg [^>]*data-cv-picture[^>]*>[\s\S]*?<\/svg>(?=<div class="flex justify-end)/u,
                    () => board
                )
                await route.fulfill({ response: answer, body: replaced })
            }
        )
        await openBoard(page, info)
        const sizes = await page.evaluate(() => {
            const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
            if (picture === null) return []
            const scale = picture.getBoundingClientRect().width / picture.viewBox.baseVal.width
            return [...picture.querySelectorAll('[data-cv-far] text, text[data-cv-far]')].map(
                (title) => ({
                    title: title.textContent,
                    pixels: Number(title.getAttribute('font-size')) * scale,
                    height: title.getBoundingClientRect().height
                })
            )
        })
        console.warn(
            `TITLES ${info.project.name}: ${sizes.map((size) => `${size.title} ${size.pixels.toFixed(1)} px`).join(', ')}`
        )
        expect(sizes).toHaveLength(14)
        for (const size of sizes) {
            expect(size.pixels, size.title).toBeGreaterThanOrEqual(9)
            expect(size.height, size.title).toBeGreaterThanOrEqual(9)
        }
    })
})
