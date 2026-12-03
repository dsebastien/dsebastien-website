import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import { nearCard } from './canvas-near.ts'

// The attacks on the board of a canvas page (issue 167): raw HTML of a card
// that tries to leave its card (the paint containment moved to the picture),
// the embed rules at the seam, two boards on a page, the layout shift when
// the script shows the bar, the size of the buttons, the keys of the browser
// before the module loads, and the links of the board against the list.
// `bun run ui canvas-attack` builds and serves the fixture site.

const CANVAS: string = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, 'canvas') : undefined
    if (typeof path !== 'string') throw new Error('UI_PAGES has no canvas page')
    return path
})()

/** The page of the canvas of the budget sample (about 60 cards). */
const OTHER_CANVAS = '/95+Budget+sample/Sample+board.canvas'

const PICTURE = '[data-cv-picture]'

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

async function openBoard(page: Page, info: TestInfo, path = CANVAS): Promise<void> {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const answer = await page.goto(path, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator('[data-cv-controls]').first()).toBeVisible()
}

async function viewBox(page: Page, index = 0): Promise<number[]> {
    return ((await page.locator(PICTURE).nth(index).getAttribute('viewBox')) ?? '')
        .split(' ')
        .map(Number)
}

const ATTACKS: readonly (readonly [string, string, string?])[] = [
    ['fixed over the window', 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:99999'],
    [
        'absolute with large negative offsets',
        'position:absolute;top:-3000px;left:-3000px;width:9000px;height:9000px'
    ],
    ['negative margins', 'margin:-2000px;width:6000px;height:6000px'],
    ['a huge width', 'width:99999px;height:60px'],
    [
        'relative with large offsets',
        'position:relative;left:-5000px;top:-5000px;width:12000px;height:12000px'
    ],
    ['sticky at the top of the window', 'position:sticky;top:0;width:9000px;height:9000px'],
    ['a transform', 'transform:translate(-3000px,-3000px) scale(30)'],
    ['an image with a large size', 'display:block;width:6000px;height:6000px', 'img'],
    ['an open details with tall content', 'height:9000px;width:9000px', 'details']
]

test.describe('raw HTML of a card on the board (the paint containment of the picture)', () => {
    for (const [name, css, kind] of ATTACKS) {
        test(`${name}: nothing draws outside the card`, async ({ page }, info) => {
            await openBoard(page, info)
            // Near (issue 168): the text of the first card shows, as a reader sees it.
            await nearCard(page, info)
            await page.evaluate(
                ([css, kind]) => {
                    const first = document.querySelector('[data-cv-picture] foreignObject > div')
                    if (first === null) throw new Error('no card')
                    // At the start of the card: near, the top of the card is in view.
                    const make = (tag: string, parent: Element): HTMLElement => {
                        const element = document.createElement(tag)
                        element.style.cssText = `background:#f0f;${css ?? ''}`
                        element.textContent = 'x'
                        if (parent === first) parent.prepend(element)
                        else parent.append(element)
                        return element
                    }
                    if (kind === 'details') {
                        const details = document.createElement('details')
                        details.open = true
                        const summary = document.createElement('summary')
                        summary.textContent = 'open'
                        details.append(summary)
                        first.prepend(details)
                        make('div', details)
                    } else if (kind === 'img') {
                        const image = make('img', first)
                        image.setAttribute('width', '6000')
                        image.setAttribute('height', '6000')
                    } else {
                        make('div', first)
                    }
                },
                [css, kind]
            )
            const rects = await page.evaluate(() => {
                const card = document.querySelector('[data-cv-picture] foreignObject')
                if (card === null) throw new Error('no card')
                const { left, top, right, bottom } = card.getBoundingClientRect()
                const board = document.querySelector('[data-cv-picture]')?.getBoundingClientRect()
                if (board === undefined) throw new Error('no picture')
                return {
                    left,
                    top,
                    right,
                    bottom,
                    board: {
                        left: board.left,
                        top: board.top,
                        right: board.right,
                        bottom: board.bottom
                    },
                    width: innerWidth,
                    height: innerHeight
                }
            })
            const { data, info: size } = await sharp(await page.screenshot())
                .raw()
                .toBuffer({ resolveWithObject: true })
            const scale = size.width / rects.width
            let outside = 0
            let overCards = 0
            let inside = 0
            for (let y = 0; y < rects.height; y += 2) {
                for (let x = 0; x < rects.width; x += 2) {
                    const at =
                        (Math.round(y * scale) * size.width + Math.round(x * scale)) * size.channels
                    if (data[at] !== 255 || data[at + 1] !== 0 || data[at + 2] !== 255) continue
                    const inCard =
                        x >= rects.left - 1 &&
                        x <= rects.right + 1 &&
                        y >= rects.top - 1 &&
                        y <= rects.bottom + 1
                    const inBoard =
                        x >= rects.board.left &&
                        x <= rects.board.right &&
                        y >= rects.board.top &&
                        y <= rects.board.bottom
                    if (inCard) inside += 1
                    else if (inBoard) overCards += 1
                    else outside += 1
                }
            }
            console.warn(
                `ATTACK ${info.project.name} ${name}: outside the board ${String(outside)} over the rest of the board ${String(overCards)} inside ${String(inside)}`
            )
            // The attack is drawn: the card shows (near), and its part with it.
            expect(inside).toBeGreaterThan(0)
            expect(outside).toBe(0)
            expect(overCards).toBe(0)
        })
    }
})

test.describe('a transform in a card (point 9 of "The build" of the canonical form)', () => {
    test('an element inside an SVG of a card keeps its transform, and only it; no other element has one', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await nearCard(page, info)
        const styles = await page.evaluate(() => {
            const card = document.querySelector('[data-cv-picture] foreignObject > div')
            if (card === null) throw new Error('no card')
            const box = document.createElement('div')
            box.style.cssText = 'transform:translateX(40px);rotate:10deg;position:sticky'
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
            svg.setAttribute('viewBox', '0 0 10 10')
            svg.setAttribute('width', '100')
            svg.setAttribute('height', '100')
            const group = document.createElementNS('http://www.w3.org/2000/svg', 'g')
            group.setAttribute('transform', 'translate(3 4)')
            group.style.cssText = 'rotate:45deg'
            const square = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
            square.setAttribute('width', '1')
            square.setAttribute('height', '1')
            group.append(square)
            svg.append(group)
            card.append(box, svg)
            const style = getComputedStyle(box)
            // The place of the square in units of the SVG (WebKit gives no
            // computed transform for the attribute: the drawn place says it).
            const frame = svg.getBoundingClientRect()
            const drawn = square.getBoundingClientRect()
            const unit = frame.width / 10
            return {
                drawn: frame.width,
                box: [style.transform, style.rotate, style.position],
                svg: getComputedStyle(svg).transform,
                square: [
                    (drawn.left - frame.left) / unit,
                    (drawn.top - frame.top) / (frame.height / 10),
                    drawn.width / unit
                ]
            }
        })
        // The SVG is drawn (near): its place on the screen is real.
        expect(styles.drawn).toBeGreaterThan(0)
        expect(styles.box).toEqual(['none', 'none', 'static'])
        expect(styles.svg).toBe('none')
        // Moved by its transform (3, 4), and not turned by its rotate (a turned square is wider).
        const [x = 0, y = 0, width = 0] = styles.square
        expect(x).toBeCloseTo(3, 1)
        expect(y).toBeCloseTo(4, 1)
        expect(width).toBeCloseTo(1, 1)
    })
})

test.describe('the bar of the board', () => {
    test('each button of the bar is 44 px at least, with the focus ring kept', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const sizes = await page.locator('[data-cv-controls] button').evaluateAll((buttons) =>
            buttons.map((button) => {
                const { width, height } = button.getBoundingClientRect()
                return [Math.round(width), Math.round(height)]
            })
        )
        // Five with the button of the pictures (issue 170).
        expect(sizes).toHaveLength(5)
        for (const [width, height] of sizes) {
            expect(width).toBeGreaterThanOrEqual(44)
            expect(height).toBeGreaterThanOrEqual(44)
        }
    })
})

test.describe('the layout shift of the script (R57: 0.02 at most)', () => {
    test.skip(({ browserName }) => browserName !== 'chromium', 'the layout shift API')

    for (const [name, path] of [
        ['the first canvas', CANVAS],
        ['the budget sample canvas', OTHER_CANVAS]
    ] as const) {
        test(`${name} shifts less than 0.02`, async ({ page }, info) => {
            await page.addInitScript(() => {
                const state = { total: 0 }
                Reflect.set(window, '__cls', state)
                new PerformanceObserver((list) => {
                    for (const entry of list.getEntries()) {
                        const shift = entry as PerformanceEntry & {
                            value: number
                            hadRecentInput: boolean
                        }
                        if (!shift.hadRecentInput) state.total += shift.value
                    }
                }).observe({ type: 'layout-shift', buffered: true })
            })
            await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
            await page.goto(path, { waitUntil: 'load' })
            await page.waitForFunction(
                () => document.querySelector('[data-cv-controls]')?.hasAttribute('hidden') === false
            )
            await page.waitForTimeout(1500)
            console.warn(`PATH ${path}`)
            // On a phone the reader has to choose the board: that is an input, not a shift.
            const total = await page.evaluate(() => {
                const state: unknown = Reflect.get(window, '__cls')
                return typeof state === 'object' && state !== null
                    ? Number(Reflect.get(state, 'total'))
                    : -1
            })
            info.annotations.push({ type: 'cls', description: String(total) })
            console.warn(`CLS ${info.project.name} ${name}: ${String(total)}`)
            expect(total).toBeLessThanOrEqual(0.02)
        })
    }
})

test.describe('a board in a note (the embed seam of issue 166)', () => {
    test.skip(({ hasTouch }) => hasTouch, 'a wheel: the desktop size')

    test.beforeEach(async ({ page }) => {
        await page.addInitScript(() => {
            new MutationObserver(() => {
                for (const figure of document.querySelectorAll('[data-cv-board]')) {
                    figure.setAttribute('data-cv-embed', '')
                }
            }).observe(document, { childList: true, subtree: true })
        })
    })

    test('the wheel scrolls the page unless the board has the focus or the control key is held', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await page.locator(PICTURE).scrollIntoViewIfNeeded()
        const box = await page.locator(PICTURE).boundingBox()
        if (box === null) throw new Error('no picture')
        await page.mouse.move(box.x + 20, box.y + 20)
        await page.locator('[data-cv-board]').first().hover()
        await page.waitForSelector('[data-cv-board][data-cv-live]')
        const whole = await viewBox(page)
        // Without the focus: the wheel is for the page, even a turn that would zoom in.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await page.mouse.wheel(0, -300)
        await page.waitForTimeout(300)
        expect(await viewBox(page)).toEqual(whole)
        // With the control key: it zooms.
        await page.keyboard.down('Control')
        await page.mouse.wheel(0, -300)
        await page.keyboard.up('Control')
        await expect.poll(async () => (await viewBox(page))[2]).toBeLessThan(whole[2] ?? 0)
        // With the focus: it zooms too.
        await page.locator(PICTURE).focus()
        const zoomed = (await viewBox(page))[2] ?? 0
        await page.mouse.wheel(0, -300)
        await expect.poll(async () => (await viewBox(page))[2]).toBeLessThan(zoomed)
    })
})

test.describe('two boards on one page', () => {
    test.skip(({ hasTouch }) => hasTouch, 'a mouse: the desktop size')

    test('each board has its own view and its own bar', async ({ page }, info) => {
        await page.addInitScript(() => {
            let done = false
            new MutationObserver(() => {
                const figure = document.querySelector('[data-cv-board]')
                if (done || figure === null || figure.querySelector('[data-cv-controls]') === null)
                    return
                done = true
                figure.after(figure.cloneNode(true))
            }).observe(document, { childList: true, subtree: true })
        })
        await openBoard(page, info)
        await expect(page.locator(PICTURE)).toHaveCount(2)
        const second = page.locator('[data-cv-board]').nth(1)
        await second.scrollIntoViewIfNeeded()
        const before = await viewBox(page, 1)
        const other = await viewBox(page, 0)
        await second.locator('[data-cv-zoom="in"]').click()
        await expect.poll(async () => (await viewBox(page, 1))[2]).toBeLessThan(before[2] ?? 0)
        expect(await viewBox(page, 0)).toEqual(other)
    })
})

test.describe('the keys of the browser before the module loads', () => {
    test.skip(({ hasTouch }) => hasTouch, 'a keyboard: the desktop size')

    test('the zoom of the browser and the back key are not taken while the module loads', async ({
        page
    }, info) => {
        await page.route(/\/board\.[\w-]+\.js$/u, async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 2500))
            await route.continue()
        })
        await openBoard(page, info)
        await page.evaluate(() => {
            addEventListener('keydown', (event) => {
                const log = document.documentElement.dataset['keys'] ?? ''
                document.documentElement.dataset['keys'] =
                    `${log}${(event as KeyboardEvent).key}:${String(event.defaultPrevented)};`
            })
        })
        // The focus starts the load (2.5 s); the keys come while it runs.
        await page.locator(PICTURE).focus()
        await page.keyboard.press('Control+=')
        await page.keyboard.press('Control+-')
        await page.keyboard.press('Control+0')
        await page.keyboard.press('Alt+ArrowLeft')
        const keys = await page.locator('html').getAttribute('data-keys')
        expect(await page.locator('[data-cv-board][data-cv-live]').count()).toBe(0)
        expect(keys).not.toContain('true')
    })
})

test.describe('the links of the board against the list', () => {
    test('the board holds the links that the list holds, and a withheld card holds nothing', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const links = await page.evaluate(() => {
            const hrefs = (selector: string): string[] =>
                [...document.querySelectorAll(selector)]
                    .map((link) => link.getAttribute('href') ?? '')
                    .sort()
            const withheld = [...document.querySelectorAll('[data-cv-picture] .cv-chip')].map(
                (chip) => ({
                    text: (chip.nextElementSibling?.textContent ?? '').trim(),
                    next: chip.nextElementSibling?.tagName ?? ''
                })
            )
            return {
                board: hrefs('[data-cv-picture] foreignObject a'),
                list: hrefs('[data-cv-list] [data-note-body] a'),
                all: hrefs('[data-cv-picture] a'),
                withheld
            }
        })
        expect(links.board).toEqual(links.list)
        expect(links.all).toEqual(links.board)
        for (const chip of links.withheld)
            expect(chip).toEqual({ text: 'Not published', next: 'text' })
    })
})
