import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import type { Canvas } from '../src/canvas/cleaned.ts'
import { renderCanvas } from '../src/canvas/render.ts'
import { downloaded, openBoard as openPictures, openChoices } from './canvas-pictures.ts'

// A selected card lit with its edges and its neighbors (issue 176, D30 (a),
// R122), with real events in Chromium, WebKit and Firefox, at the phone and
// the desktop size of their project. The canvas is the board of the fixture
// vault: `Plan of the season` leads to `Compost basics`, which leads to the
// card of `Three sisters`; the photo leads to a withheld card; `North corner`
// has no edge. An invented canvas of 400 cards takes the place of the board
// for the time of a selection and for two edges between the same two cards.
// The tests read the attributes that the module of the selection writes (the
// opacity of a line, of its veil and of an edge), and the pixels where the
// look matters. Invented names only.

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

/** The cards of the board by their titles: lit or dimmed, and the edges lit and dimmed. */
interface Lit {
    lit: string[]
    dim: string[]
    edges: { lit: number; dim: number }
}

async function litState(page: Page): Promise<Lit> {
    return page.evaluate(() => {
        const picture = document.querySelector('[data-cv-picture]')
        const cards = [...(picture?.querySelectorAll('[data-cv-card]') ?? [])]
        const title = (card: Element): string =>
            (card.querySelector('[data-cv-far] text')?.textContent ?? '').trim()
        const dimmed = (card: Element): boolean => {
            const line = card.querySelector(':scope > rect')
            return (
                line?.getAttribute('stroke-opacity') === '.2' &&
                getComputedStyle(line).fill !== 'none'
            )
        }
        const edges = [...(picture?.querySelectorAll('[data-canvas-edge]') ?? [])].map(
            (edge) => edge.closest('[data-cv-ends]')?.getAttribute('stroke-opacity') === '.2'
        )
        return {
            lit: cards.filter((card) => !dimmed(card)).map(title),
            dim: cards.filter(dimmed).map(title),
            edges: {
                lit: edges.filter((dim) => !dim).length,
                dim: edges.filter(Boolean).length
            }
        }
    })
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

async function viewBox(page: Page): Promise<string> {
    return (await page.locator(PICTURE).getAttribute('viewBox')) ?? ''
}

test.describe('a selected card is lit with its edges and its neighbors (issue 176)', () => {
    test('a click on a card lights it, its edges and the cards that they reach, and dims the rest', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const before = await litState(page)
        expect(before.dim).toEqual([])
        await press(page, info, 'Compost')
        await expect.poll(async () => (await litState(page)).dim.length).toBeGreaterThan(0)
        const state = await litState(page)
        expect(state.lit).toHaveLength(3)
        expect(state.lit.join(' | ')).toMatch(/Plan of the season/u)
        expect(state.lit.join(' | ')).toMatch(/Compost/u)
        expect(state.lit.join(' | ')).toMatch(/sisters/u)
        expect(state.dim).toHaveLength(before.lit.length - 3)
        expect(state.edges).toEqual({ lit: 2, dim: 4 })
    })

    test('Escape shows the whole canvas and takes the selection away; 0 keeps it', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        const whole = await viewBox(page)
        await press(page, info, 'Compost')
        await expect.poll(() => viewBox(page)).not.toBe(whole)
        await expect.poll(async () => (await litState(page)).lit.length).toBe(3)
        await page.keyboard.press('0')
        await expect.poll(() => viewBox(page)).toBe(whole)
        expect((await litState(page)).lit).toHaveLength(3)
        await press(page, info, 'Compost')
        await expect.poll(() => viewBox(page)).not.toBe(whole)
        // The pointer leaves the board: a pointer over a card would light it.
        await page.mouse.move(1, 1)
        await page.keyboard.press('Escape')
        await expect.poll(() => viewBox(page)).toBe(whole)
        await expect.poll(async () => (await litState(page)).dim).toEqual([])
        expect((await litState(page)).edges.dim).toBe(0)
        // A second Escape changes nothing more.
        await page.keyboard.press('Escape')
        expect(await viewBox(page)).toBe(whole)
        expect((await litState(page)).dim).toEqual([])
    })

    test('the focus of the keys selects a card, with no flight', async ({ page }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        await page.locator(PICTURE).focus()
        const whole = await viewBox(page)
        await page.keyboard.press('Tab')
        const focused = page.locator(`${CARD}:focus`)
        await expect(focused).toHaveCount(1)
        const name = ((await focused.locator('[data-cv-far] text').textContent()) ?? '').trim()
        await expect.poll(async () => (await litState(page)).dim.length).toBeGreaterThan(0)
        expect((await litState(page)).lit).toContain(name)
        expect(await viewBox(page)).toBe(whole)
        // The next card takes the selection with the focus.
        await page.keyboard.press('Tab')
        const next = ((await focused.locator('[data-cv-far] text').textContent()) ?? '').trim()
        expect(next).not.toBe(name)
        await expect.poll(async () => (await litState(page)).lit).toContain(next)
    })

    test('a screen reader hears, on the focus of a card, the cards that it leads to', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await expect(card(page, 'Plan of the season')).toHaveAccessibleDescription(
            /^Leads to Compost basics \(feeds\)$/u
        )
        // A withheld card is "Not published" and nothing else.
        await expect(card(page, 'garden-plan')).toHaveAccessibleDescription(
            'Leads to Not published (kept in)'
        )
        // A card that leads nowhere has no description.
        await expect(card(page, 'North corner')).toHaveAccessibleDescription('')
    })

    test('a card with no connection changes nothing; an edge to a withheld card lights with its card and the chip (issue 306)', async ({
        page
    }, info) => {
        await openBoard(page, info)
        const chip = async (): Promise<string> =>
            page.evaluate(() => {
                const part = document.querySelector('[data-cv-chip]')
                return part?.getAttribute('fill-opacity') === '.2' ? 'dimmed' : 'lit'
            })
        await press(page, info, 'Compost')
        await expect.poll(chip).toBe('dimmed')
        await page.locator(PICTURE).focus()
        await page.keyboard.press('0')
        await press(page, info, 'North corner')
        await expect.poll(async () => (await litState(page)).dim).toEqual([])
        expect((await litState(page)).edges.dim).toBe(0)
        expect(await chip()).toBe('lit')
        await page.locator(PICTURE).focus()
        await page.keyboard.press('0')
        await press(page, info, 'garden-plan')
        await expect.poll(async () => (await litState(page)).lit).toHaveLength(1)
        expect((await litState(page)).edges.lit).toBe(1)
        expect(await chip()).toBe('lit')
    })

    test('a pointer over a card lights it only on a screen with a hover; there is no hover listener elsewhere (R95)', async ({
        page
    }, info) => {
        await page.addInitScript(() => {
            const hover = /^(mouse(over|out|enter|leave)|pointer(over|out|enter|leave))$/u
            const add = Reflect.get(EventTarget.prototype, 'addEventListener') as (
                ...args: unknown[]
            ) => unknown
            Reflect.set(
                EventTarget.prototype,
                'addEventListener',
                function (this: EventTarget, ...args: unknown[]): unknown {
                    if (typeof args[0] === 'string' && hover.test(args[0])) {
                        const log = Reflect.get(window, 'hoverListeners') as string[] | undefined
                        Reflect.set(window, 'hoverListeners', [...(log ?? []), args[0]])
                    }
                    return Reflect.apply(add, this, args)
                }
            )
        })
        await openBoard(page, info)
        const hover = await page.evaluate(() => matchMedia('(any-hover: hover)').matches)
        if (!hover) {
            // A tap selects; nothing listens for a hover.
            await press(page, info, 'Compost')
            await expect.poll(async () => (await litState(page)).lit).toHaveLength(3)
            const listeners = await page.evaluate(
                (): unknown => Reflect.get(window, 'hoverListeners') as unknown
            )
            expect(listeners).toBeUndefined()
            return
        }
        await card(page, 'garden-plan').hover()
        await expect
            .poll(async () => (await litState(page)).lit)
            .toEqual([expect.stringMatching(/garden/u)])
        // Off the board, the selection shows again: none here.
        await page.mouse.move(1, 1)
        await expect.poll(async () => (await litState(page)).dim).toEqual([])
    })

    test('a dimmed card keeps its text in its box, under a veil, in the three engines (no layer in a card)', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await press(page, info, 'garden-plan')
        await expect
            .poll(async () => (await litState(page)).lit)
            .toEqual([expect.stringMatching(/garden/u)])
        // The whole canvas (`0` keeps the selection), with the text of every card, set by hand.
        // The pointer leaves the board and its bar first, on every screen: over a card it would
        // light that card, and the tap of a phone leaves it in WebKit, where the hover of a button
        // under it can change after the scroll below, between the two pictures.
        await page.mouse.move(1, 1)
        await page.locator(PICTURE).focus()
        await page.keyboard.press('0')
        await page.evaluate(() => {
            for (const part of document.querySelectorAll('[data-cv-near],[data-cv-far]')) {
                part.setAttribute('display', part.hasAttribute('data-cv-near') ? 'inline' : 'none')
            }
        })
        const dimmed = card(page, 'Plan of the season')
        await dimmed.evaluate((element) => {
            element.scrollIntoView({ block: 'center' })
        })
        await expect(dimmed.locator(':scope > rect')).toHaveAttribute('stroke-opacity', '.2')
        const shot = async (): Promise<{ data: Buffer; width: number; channels: number }> => {
            const { data, info: size } = await sharp(await page.screenshot())
                .raw()
                .toBuffer({ resolveWithObject: true })
            return { data, width: size.width, channels: size.channels }
        }
        const plain = await shot()
        const expected = await dimmed.evaluate((element) => {
            const div = element.querySelector('foreignObject > div')
            const line = element.querySelector(':scope > rect')
            if (div === null || line === null) throw new Error('no card')
            // The text of the card in a known color, through the CSSOM (the policy refuses a style
            // attribute): nothing moves, only the color of its letters changes.
            for (const part of [div, ...div.querySelectorAll<HTMLElement>('*')]) {
                if (part instanceof HTMLElement) part.style.color = '#f0f'
            }
            const text = div.ownerDocument.createRange()
            text.selectNodeContents(div)
            const box = (rect: DOMRect) => ({
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom
            })
            return {
                text: box(text.getBoundingClientRect()),
                card: box(line.getBoundingClientRect()),
                width: innerWidth,
                height: innerHeight
            }
        })
        const probed = await shot()
        const scale = probed.width / expected.width
        const painted = [Infinity, Infinity, -Infinity, -Infinity]
        let full = 0
        for (let y = 0; y < expected.height; y += 1) {
            for (let x = 0; x < expected.width; x += 1) {
                const at =
                    (Math.round(y * scale) * probed.width + Math.round(x * scale)) * probed.channels
                const differs = [0, 1, 2].some(
                    (channel) =>
                        Math.abs(
                            (probed.data[at + channel] ?? 0) - (plain.data[at + channel] ?? 0)
                        ) > 8
                )
                if (!differs) continue
                if (
                    probed.data[at] === 255 &&
                    probed.data[at + 1] === 0 &&
                    probed.data[at + 2] === 255
                )
                    full += 1
                painted[0] = Math.min(painted[0] ?? 0, x)
                painted[1] = Math.min(painted[1] ?? 0, y)
                painted[2] = Math.max(painted[2] ?? 0, x)
                painted[3] = Math.max(painted[3] ?? 0, y)
            }
        }
        // The letters paint where the page says (the top of their first line, below its leading),
        // inside the box of their card (which clips the rest), and under the veil: no pure color.
        expect(painted[0]).toBeLessThan(Infinity)
        expect(Math.abs((painted[1] ?? 0) - expected.text.top)).toBeLessThanOrEqual(12)
        expect(painted[0] ?? 0).toBeGreaterThanOrEqual(expected.card.left - 1)
        expect(painted[1] ?? 0).toBeGreaterThanOrEqual(expected.card.top - 1)
        expect(painted[2] ?? 0).toBeLessThanOrEqual(expected.card.right + 1)
        expect(painted[3] ?? 0).toBeLessThanOrEqual(expected.card.bottom + 1)
        expect(full).toBe(0)
    })

    for (const design of ['aurora', 'signal'] as const) {
        for (const mode of ['dark', 'light'] as const) {
            test(`the lit part keeps its contrast (WCAG AA), ${design} ${mode}`, async ({
                page
            }, info) => {
                test.skip(!isDesktop(info), 'the colors: one size')
                await openBoard(page, info, `${CANVAS}?design=${design}`, mode)
                await press(page, info, 'Compost')
                await expect.poll(async () => (await litState(page)).lit).toHaveLength(3)
                const ratios = await page.evaluate(() => {
                    const paint = document.createElement('canvas').getContext('2d', {
                        willReadFrequently: true
                    })
                    if (paint === null) throw new Error('no canvas')
                    /** A color of the CSSOM as sRGB numbers, through a pixel. */
                    const rgb = (color: string): number[] => {
                        paint.clearRect(0, 0, 1, 1)
                        paint.fillStyle = color
                        paint.fillRect(0, 0, 1, 1)
                        return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3)
                    }
                    const luminance = (color: string): number => {
                        const [r = 0, g = 0, b = 0] = rgb(color).map((value) => {
                            const channel = value / 255
                            return channel <= 0.04045
                                ? channel / 12.92
                                : ((channel + 0.055) / 1.055) ** 2.4
                        })
                        return 0.2126 * r + 0.7152 * g + 0.0722 * b
                    }
                    const ratio = (one: string, two: string): number => {
                        const [light, dark] = [luminance(one), luminance(two)].sort((a, b) => b - a)
                        return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05)
                    }
                    const page = getComputedStyle(document.documentElement).backgroundColor
                    const picture = document.querySelector('[data-cv-picture]')
                    const lit = [...(picture?.querySelectorAll('[data-cv-card]') ?? [])].filter(
                        (card) =>
                            card.querySelector(':scope > rect')?.getAttribute('stroke-opacity') !==
                            '.2'
                    )
                    const result: Record<string, number> = {}
                    // A hexadecimal color of the author is his own: the line keeps it (point 6).
                    const own = (element: Element): boolean =>
                        (element.getAttribute('stroke') ?? '').startsWith('#')
                    for (const card of lit) {
                        const name = (
                            card.querySelector('[data-cv-far] text')?.textContent ?? ''
                        ).trim()
                        const line = card.querySelector(':scope > rect')
                        const title = card.querySelector('[data-cv-far] text')
                        const text = card.querySelector('foreignObject > div')
                        if (line === null || title === null || text === null) continue
                        if (!own(line)) {
                            result[`${name}: line`] = ratio(getComputedStyle(line).stroke, page)
                        }
                        result[`${name}: title`] = ratio(getComputedStyle(title).fill, page)
                        const style = getComputedStyle(text)
                        result[`${name}: text`] = ratio(style.color, style.backgroundColor)
                    }
                    const edges = [
                        ...(picture?.querySelectorAll('[data-canvas-edge]') ?? [])
                    ].filter(
                        (edge) =>
                            edge.closest('[data-cv-ends]')?.getAttribute('stroke-opacity') !== '.2'
                    )
                    edges.forEach((edge, index) => {
                        if (own(edge)) return
                        result[`edge ${String(index + 1)}`] = ratio(
                            getComputedStyle(edge).stroke,
                            page
                        )
                    })
                    const label = picture?.querySelector('text[font-size="14"]:not([data-cv-near])')
                    if (label !== null && label !== undefined) {
                        result['edge label'] = ratio(getComputedStyle(label).fill, page)
                    }
                    return result
                })
                console.warn(
                    `CONTRAST ${design} ${mode}: ${Object.entries(ratios)
                        .map(([name, value]) => `${name} ${value.toFixed(2)}`)
                        .join(', ')}`
                )
                expect(Object.keys(ratios).length).toBeGreaterThan(8)
                for (const [name, value] of Object.entries(ratios)) {
                    // Text 4.5:1; a line or an edge 3:1 (WCAG 1.4.11).
                    const floor = /line|edge \d/u.test(name) ? 3 : 4.5
                    expect(value, name).toBeGreaterThanOrEqual(floor)
                }
            })
        }
    }
})

/** An invented canvas of 400 cards in 20 rows, each card to the next of its row, and two edges between the first two. */
function largeCanvas(): Canvas {
    const nodes: Canvas['nodes'][number][] = []
    const edges: Canvas['edges'][number][] = []
    for (let index = 0; index < 400; index += 1) {
        nodes.push({
            id: `c${String(index)}`,
            type: 'text',
            text: `Bed ${String(index)}`,
            x: (index % 20) * 240,
            y: Math.floor(index / 20) * 160,
            width: 200,
            height: 120
        })
        if (index % 20 !== 19) {
            edges.push({
                id: `e${String(index)}`,
                fromNode: `c${String(index)}`,
                toNode: `c${String(index + 1)}`
            })
        }
    }
    edges.push({ id: 'back', fromNode: 'c1', toNode: 'c0', label: 'back' })
    return { nodes, edges }
}

test.describe('a canvas of 400 cards (issue 176)', () => {
    test('one selection is fast; two edges between the same two cards both light', async ({
        page
    }, info) => {
        const html = renderCanvas(largeCanvas(), {
            title: 'Large garden',
            cardOf: (node) => {
                const title = node.type === 'text' ? node.text : ''
                return { title, html: `<p>${title}</p>` }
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
        await openBoard(page, info)
        expect(await page.locator(CARD).count()).toBe(400)
        // The module of the selection loads with the board: wait for its first selection.
        await page.locator(CARD).nth(200).focus()
        await expect.poll(async () => (await litState(page)).dim.length).toBeGreaterThan(0)
        const time = await page.evaluate(() => {
            const first = document.querySelectorAll<SVGElement>('[data-cv-card]')[0]
            const start = performance.now()
            first?.focus()
            return performance.now() - start
        })
        console.warn(
            `SELECTION ${info.project.name}: one selection on 400 cards in ${time.toFixed(1)} ms`
        )
        expect(time).toBeLessThan(100)
        const state = await litState(page)
        expect(state.lit.sort()).toEqual(['Bed 0', 'Bed 1'])
        expect(state.edges.lit).toBe(2)
        expect(state.edges.dim).toBe(380 - 1)
    })
})

// Issue 170 with 176: the picture of a canvas is the canvas, not a state of the page. A
// selection that dims the other cards changes nothing of the picture, and stays on the board.
test('a selection does not change the picture of the canvas, and stays on the board', async ({
    page
}, info) => {
    test.skip(!isDesktop(info), 'the downloads: the desktop size')
    await openPictures(page, info, 'dark')
    await openChoices(page)
    const before = (await downloaded(page, 'Download SVG')).bytes.toString('utf8')
    // The photo has one edge, to a withheld card: every other card and edge is dimmed.
    await page.locator(PICTURE).scrollIntoViewIfNeeded()
    await page.locator(PICTURE).hover()
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
    await card(page, 'garden-plan').focus()
    await page.mouse.move(1, 1)
    await expect.poll(async () => (await litState(page)).dim.length).toBeGreaterThan(0)
    const dim = (await litState(page)).dim.length
    const button = page.getByRole('button', { name: 'Picture' })
    if ((await button.getAttribute('aria-expanded')) !== 'true') await openChoices(page)
    const after = (await downloaded(page, 'Download SVG')).bytes.toString('utf8')
    expect(after).not.toMatch(/(?:stroke|fill)-opacity="0?\.[28]"/u)
    expect(after).toBe(before)
    await page.mouse.move(1, 1)
    expect((await litState(page)).dim).toHaveLength(dim)
})
