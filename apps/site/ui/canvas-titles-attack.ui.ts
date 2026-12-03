import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { Canvas } from '../src/canvas/cleaned.ts'
import { renderCanvas } from '../src/canvas/render.ts'

// The attack review of issue 168 (titles from far, text from near, a flight
// to a card) with real events in Chromium, WebKit and Firefox. A test that
// fails proves a failure of the ticket; a test that passes stays as a guard.
// The large boards are invented at run time and take the place of the board
// of the fixture canvas page (as `canvas-titles-behavior.ui.ts` does).
// Invented names only.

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

/** Puts the board of `canvas` in place of the board of the fixture canvas page. */
async function replaceBoard(page: Page, canvas: Canvas): Promise<void> {
    const html = renderCanvas(canvas, {
        title: 'Invented board',
        cardOf: (node) => {
            const title = node.type === 'text' ? (node.text.split('\n')[0] ?? '') : ''
            return { title, html: `<p>${title} <a href="/">home</a></p>` }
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

/** The scale of the view, and whether the parts of the cards match it (near: text; far: titles). */
async function state(page: Page): Promise<{ scale: number; consistent: boolean }> {
    return page.evaluate(() => {
        const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
        if (picture === null) throw new Error('no picture')
        const width = Number((picture.getAttribute('viewBox') ?? '').split(' ')[2])
        const scale = picture.getBoundingClientRect().width / width
        const near = scale >= 0.7
        const parts = [...picture.querySelectorAll('[data-cv-near],[data-cv-far]')]
        const consistent = parts.every(
            (part) =>
                (part.getAttribute('display') !== 'none') ===
                (part.hasAttribute('data-cv-near') === near)
        )
        return { scale, consistent }
    })
}

test.describe('attack 3: the setup of the attack tests of issue 167', () => {
    // FAILS on c862a542 (5 of 12 runs, chromium-phone and webkit-phone, a
    // race): `canvas-attack.ui.ts` and `canvas-attack-2.ui.ts` show the text
    // of the cards by hand, but on a phone the module loads when the board is
    // in view and sets the far view again, so the card they test is hidden:
    // `canvas-attack.ui.ts` then passes with nothing drawn (it never checks
    // `inside`), and `canvas-attack-2.ui.ts` fails on webkit-phone.
    test('the text that the attack tests show by hand stays shown after the module loads', async ({
        page
    }, info) => {
        test.skip(isDesktop(info), 'the module loads with no hover on a phone only')
        await page.goto(CANVAS, { waitUntil: 'load' })
        await page.locator('label[for="cv-board"]').click()
        await expect(page.locator('[data-cv-controls]').first()).toBeVisible()
        await page.evaluate(() => {
            for (const text of document.querySelectorAll('[data-cv-picture] [data-cv-near]')) {
                text.setAttribute('display', 'inline')
            }
        })
        await page.evaluate(() => {
            window.scrollTo(0, 0)
        })
        await page.waitForTimeout(1500)
        const result = await page.evaluate(() => ({
            live: document.querySelector('[data-cv-board][data-cv-live]') !== null,
            display: document
                .querySelector('[data-cv-picture] foreignObject')
                ?.getAttribute('display')
        }))
        console.warn(`ATTACK3 ${info.project.name}: ${JSON.stringify(result)}`)
        expect(result.display).toBe('inline')
    })
})

test.describe('attack 5: the two views and the flight', () => {
    // A guard (green in the three engines on c862a542): the drag from a card
    // in the far view, which `canvas-behavior.ui.ts` no longer tests (its drag
    // "from a card" is now near), moves the board and flies nowhere.
    test('a drag that starts on a card in the far view moves the board and flies nowhere', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a mouse: the desktop size')
        await openBoard(page, info)
        await live(page, info)
        const whole = await viewBox(page)
        const box = await page.locator(CARD).nth(1).boundingBox()
        if (box === null) throw new Error('no card')
        const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(from.x - 40, from.y - 20, { steps: 6 })
        await page.mouse.up()
        await page.waitForTimeout(200)
        const after = (await viewBox(page)).split(' ').map(Number)
        const before = whole.split(' ').map(Number)
        console.warn(`ATTACK5 drag ${info.project.name}: ${whole} -> ${after.join(' ')}`)
        // The same scale: a drag moves, a flight zooms.
        expect(after[2]).toBeCloseTo(before[2] ?? 0, 3)
        expect((await state(page)).scale).toBeLessThan(0.7)
    })

    test('twenty rounds of a click on a card and 0 give the same two views, with the parts in step', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await live(page, info)
        const whole = await viewBox(page)
        const flights = new Set<string>()
        for (let round = 0; round < 20; round += 1) {
            const card = page.locator(CARD).nth(2)
            if (isDesktop(info)) await card.click()
            else {
                const box = await card.boundingBox()
                if (box === null) throw new Error('no card')
                await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
            }
            await expect.poll(() => viewBox(page)).not.toBe(whole)
            flights.add(await viewBox(page))
            expect((await state(page)).consistent).toBe(true)
            await page.locator(PICTURE).focus()
            await page.keyboard.press('0')
            await expect.poll(() => viewBox(page)).toBe(whole)
            expect((await state(page)).consistent).toBe(true)
        }
        expect(flights.size).toBe(1)
    })

    test('near, after a turn of the phone, back and forward: the parts follow the scale', async ({
        page
    }, info) => {
        await openBoard(page, info)
        await live(page, info)
        await page.locator(PICTURE).focus()
        const card = page.locator(CARD).nth(2)
        await card.focus()
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await state(page)).scale).toBeGreaterThanOrEqual(0.7)
        const size = page.viewportSize() ?? { width: 390, height: 844 }
        await page.setViewportSize({ width: size.height, height: size.width })
        await page.waitForTimeout(300)
        expect((await state(page)).consistent).toBe(true)
        await page.setViewportSize(size)
        await page.waitForTimeout(300)
        expect((await state(page)).consistent).toBe(true)
        await page.goto('/', { waitUntil: 'load' })
        await page.goBack({ waitUntil: 'load' })
        await page.waitForTimeout(300)
        const back = await state(page)
        console.warn(`ATTACK5 back ${info.project.name}: ${JSON.stringify(back)}`)
        expect(back.consistent).toBe(true)
    })

    test('in the far view, no link of a card takes the focus of the keys', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        await page.locator(PICTURE).focus()
        await live(page, info)
        const reached: string[] = []
        for (let press = 0; press < 40; press += 1) {
            await page.keyboard.press('Tab')
            const tag = await page.evaluate(() => {
                const active = document.activeElement
                const picture = document.querySelector('[data-cv-picture]')
                return picture?.contains(active) === true ? (active?.tagName ?? '') : 'out'
            })
            if (tag === 'out') break
            reached.push(tag)
        }
        expect(reached.filter((tag) => tag.toLowerCase() === 'a')).toHaveLength(0)
    })
})

/** An invented canvas of `count` cards on a grid of 20 columns. */
function grid(count: number, words: (index: number) => string): Canvas {
    return {
        nodes: Array.from({ length: count }, (_, index) => ({
            id: `n${String(index)}`,
            type: 'text' as const,
            text: words(index),
            x: (index % 20) * 600,
            y: Math.floor(index / 20) * 450,
            width: 500,
            height: 360
        })),
        edges: []
    }
}

test.describe('attack 2: a canvas of 400 cards and the keyboard', () => {
    test('the stops of the keys, the name of a card, the way past the board (numbers for the report)', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        test.setTimeout(180_000)
        await replaceBoard(
            page,
            grid(400, (index) => `Sorrel plot ${String(index)}`)
        )
        await openBoard(page, info)
        await page.locator(PICTURE).focus()
        await live(page, info)
        let presses = 0
        let cards = 0
        for (; presses < 1200; presses += 1) {
            await page.keyboard.press('Tab')
            const where = await page.evaluate(() => {
                const active = document.activeElement
                if (active?.closest('[data-cv-picture]') === null || active === null) return 'out'
                return active.hasAttribute('data-cv-card') ? 'card' : 'other'
            })
            if (where === 'out') break
            if (where === 'card') cards += 1
        }
        let name = '(no Chromium)'
        if (info.project.name.startsWith('chromium')) {
            await page.locator(CARD).first().focus()
            const session = await page.context().newCDPSession(page)
            const { root } = await session.send('DOM.getDocument', { depth: 0 })
            const { nodeId } = await session.send('DOM.querySelector', {
                nodeId: root.nodeId,
                selector: CARD
            })
            const tree = await session.send('Accessibility.getPartialAXTree', {
                nodeId,
                fetchRelatives: false
            })
            const [node] = tree.nodes
            name = `${String(node?.role?.value ?? '?')} "${String(node?.name?.value ?? '')}"`
            await session.detach()
        }
        console.warn(
            `ATTACK2 ${info.project.name}: ${String(presses + 1)} Tab presses to leave the board, ${String(cards)} cards; a focused card is ${name}`
        )
        expect(cards).toBe(400)
    })

    // FAILS on c862a542: the name of a card is the text of its title, and
    // the lines of a title are `tspan` elements with no space between them,
    // so a title on two lines is heard as one glued word ("Sorrelplot 0").
    test('a screen reader hears the title of a card with its spaces', async ({ page }, info) => {
        test.skip(!info.project.name.startsWith('chromium'), 'the tree of Chromium, by CDP')
        await replaceBoard(
            page,
            grid(4, (index) => `Sorrel plot ${String(index)}`)
        )
        await openBoard(page, info)
        await live(page, info)
        const lines = await page.locator(`${CARD} [data-cv-far] tspan`).count()
        expect(lines).toBeGreaterThan(4)
        await page.locator(CARD).first().focus()
        const session = await page.context().newCDPSession(page)
        const { root } = await session.send('DOM.getDocument', { depth: 0 })
        const { nodeId } = await session.send('DOM.querySelector', {
            nodeId: root.nodeId,
            selector: CARD
        })
        const tree = await session.send('Accessibility.getPartialAXTree', {
            nodeId,
            fetchRelatives: false
        })
        await session.detach()
        expect(String(tree.nodes[0]?.name?.value)).toBe('Sorrel plot 0')
    })
})

test.describe('attack 6: the titles of a canvas of 12,000 units', () => {
    // FAILS on c862a542 (the six projects): 9 or 10 of 40 titles leave their
    // card across, by up to 21 px on a desktop: `titleLines()` counts a
    // character as 0.6 sizes, but W, M (weight 600) and an emoji are wider.
    test('the size of the titles on the screen, and whether a title leaves its card (numbers for the report)', async ({
        page
    }, info) => {
        const words = [
            'Beans',
            'Kale',
            'WWWWWW MMMMMM',
            'Mossy stones beside the old pond wall',
            'Thyme',
            'Quill-leaved sorrel and wild garlic in the shade',
            '漢字の庭',
            '🌿🌿🌿'
        ]
        const nodes: Canvas['nodes'][number][] = []
        for (let index = 0; index < 40; index += 1) {
            const width = 300 + (index % 5) * 350
            const height = 200 + (index % 4) * 250
            nodes.push({
                id: `n${String(index)}`,
                type: 'text',
                text: words[index % words.length] ?? '',
                x: (index % 8) * 1500,
                y: Math.floor(index / 8) * 1300,
                width,
                height
            })
        }
        await replaceBoard(page, { nodes, edges: [] })
        await openBoard(page, info)
        const result = await page.evaluate(() => {
            const picture = document.querySelector<SVGSVGElement>('[data-cv-picture]')
            if (picture === null) throw new Error('no picture')
            const scale = picture.getBoundingClientRect().width / picture.viewBox.baseVal.width
            const sizes: number[] = []
            let leaving = 0
            const out: string[] = []
            for (const card of picture.querySelectorAll('[data-cv-card]')) {
                const text = card.querySelector('[data-cv-far] text')
                const frame = card.querySelector(':scope > rect')
                if (text === null || frame === null) continue
                sizes.push(Number(text.getAttribute('font-size')) * scale)
                // The box of the ink of the text against the box of the card, in
                // units of the canvas (getBBox: the same in the three engines),
                // across only: the height of a line box differs by engine.
                const ink = (text as SVGTextElement).getBBox()
                const left = Number(frame.getAttribute('x'))
                const right = left + Number(frame.getAttribute('width'))
                const over = Math.max(left - ink.x, ink.x + ink.width - right)
                if (over > 0.5 / scale) {
                    leaving += 1
                    out.push(`${text.textContent} by ${(over * scale).toFixed(1)} px`)
                }
            }
            sizes.sort((x, y) => x - y)
            return {
                width: picture.viewBox.baseVal.width,
                smallest: sizes[0] ?? 0,
                median: sizes[Math.floor(sizes.length / 2)] ?? 0,
                count: sizes.length,
                leaving,
                out: [...new Set(out)].slice(0, 6)
            }
        })
        console.warn(`ATTACK6 ${info.project.name}: ${JSON.stringify(result)}`)
        expect(result.count).toBe(40)
        expect(result.leaving).toBe(0)
    })
})

test.describe('attack 7: a reader with a keyboard only, on a desktop', () => {
    test('Tab from the top of the page reaches a card, with no pointer over the board', async ({
        page
    }, info) => {
        test.skip(!isDesktop(info), 'a keyboard: the desktop size')
        await openBoard(page, info)
        await page.evaluate(() => {
            ;(document.activeElement as HTMLElement | null)?.blur()
            window.scrollTo(0, 0)
        })
        let presses = 0
        let onCard = false
        for (; presses < 120 && !onCard; presses += 1) {
            await page.keyboard.press('Tab')
            onCard = await page.evaluate(
                () => document.activeElement?.hasAttribute('data-cv-card') === true
            )
        }
        console.warn(`ATTACK7 ${info.project.name}: a card after ${String(presses)} Tab presses`)
        expect(onCard).toBe(true)
        await page.keyboard.press('Enter')
        await expect.poll(async () => (await state(page)).scale).toBeGreaterThanOrEqual(0.7)
    })
})
