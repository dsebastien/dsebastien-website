import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import { nearCard } from './canvas-near.ts'

// The image behind a group of a canvas (issue 179, D10), in a real browser:
// the board of the fixture canvas `Shade map.canvas` has an image behind
// three of its groups (cover, ratio, repeat) and a fourth group whose image
// is in a deny list folder. Two screenshots of the board, with and without
// the images, give the pixels that the images draw: each image draws inside
// the box of its group and nowhere else, and under the cards, whose text
// still shows. No image snapshot: the test counts pixels. The board is
// looked at twice (issue 168, D22): far, its first view, where a card is its
// title and its line and has no body, so the image shows inside the box of a
// card, and each image draws inside its group; then near, after a flight to
// a card of the first group as a reader makes it, where the text of a card
// shows on its body, over the image.
// `bun run ui canvas-group-image` builds and serves the fixture site.

const CANVAS: string = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, 'canvasImages') : undefined
    if (typeof path !== 'string') throw new Error('UI_PAGES has no canvas page with group images')
    return path
})()

const PICTURE = '[data-cv-picture]'
const IMAGE = 'rect[fill^="url(#cv-bg-"]'

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

async function openBoard(page: Page, info: TestInfo): Promise<void> {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const answer = await page.goto(CANVAS, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator('[data-cv-controls]')).toBeVisible()
    await page.locator(PICTURE).scrollIntoViewIfNeeded()
    await page.waitForLoadState('networkidle')
}

interface Box {
    left: number
    top: number
    right: number
    bottom: number
}

/** A card: its box and the radius of its corners on the screen. */
interface Card extends Box {
    radius: number
}

/** The screen as raw pixels, with the scale from CSS pixels. */
async function shot(page: Page): Promise<{ data: Buffer; width: number; channels: number }> {
    const { data, info } = await sharp(await page.screenshot())
        .raw()
        .toBuffer({ resolveWithObject: true })
    return { data, width: info.width, channels: info.channels }
}

/** What the images draw on the screen: two screenshots of the board, with and without them. */
async function imagePixels(page: Page): Promise<{
    outside: number
    underCards: number
    drawn: number[]
    open: number[]
    cards: number
    text: number | undefined
}> {
    const shown = await shot(page)
    await page.evaluate((selector) => {
        for (const rect of document.querySelectorAll(selector)) {
            rect.setAttribute('visibility', 'hidden')
        }
    }, `${PICTURE} ${IMAGE}`)
    const hidden = await shot(page)
    await page.evaluate((selector) => {
        for (const rect of document.querySelectorAll(selector)) rect.removeAttribute('visibility')
    }, `${PICTURE} ${IMAGE}`)
    const boxes = await page.evaluate((selector) => {
        const box = (element: Element): Box => {
            const { left, top, right, bottom } = element.getBoundingClientRect()
            return { left, top, right, bottom }
        }
        const picture = document.querySelector('[data-cv-picture]')
        if (picture === null) throw new Error('no board')
        return {
            picture: box(picture),
            groups: [...picture.querySelectorAll(selector)].map(box),
            // The cards that show their text (near); far, a card has no body.
            cards: [...picture.querySelectorAll('foreignObject')]
                .filter((card) => card.getAttribute('display') !== 'none')
                .map((card) => {
                    const body = card.firstElementChild
                    // The rounded corners of a card are in the units of the canvas.
                    const scale =
                        card.getBoundingClientRect().width / Number(card.getAttribute('width'))
                    const radius =
                        body === null ? 0 : parseFloat(getComputedStyle(body).borderTopLeftRadius)
                    return { ...box(card), radius: (Number.isNaN(radius) ? 0 : radius) * scale }
                }),
            width: innerWidth,
            height: innerHeight
        }
    }, IMAGE)
    const scale = shown.width / boxes.width
    const pixel = (image: typeof shown, x: number, y: number): number[] => {
        const at = (Math.round(y * scale) * image.width + Math.round(x * scale)) * image.channels
        return [image.data[at] ?? 0, image.data[at + 1] ?? 0, image.data[at + 2] ?? 0]
    }
    const distance = (a: number[], b: number[]): number =>
        a.reduce((sum, value, index) => sum + Math.abs(value - (b[index] ?? 0)), 0)
    const within = (box: Box, x: number, y: number, margin: number): boolean =>
        x >= box.left + margin &&
        x <= box.right - margin &&
        y >= box.top + margin &&
        y <= box.bottom - margin

    // Inside a card, away from its edge and from its rounded corners.
    const onCard = (card: Card, x: number, y: number): boolean => {
        if (!within(card, x, y, 3)) return false
        const corner = card.radius + 3
        const nearX = x < card.left + corner || x > card.right - corner
        const nearY = y < card.top + corner || y > card.bottom - corner
        return !(nearX && nearY)
    }

    let outside = 0
    let underCards = 0
    const drawn = boxes.groups.map(() => 0)
    const open = boxes.groups.map(() => 0)
    const top = Math.max(0, boxes.picture.top)
    const bottom = Math.min(boxes.height - 1, boxes.picture.bottom)
    const left = Math.max(0, boxes.picture.left)
    const right = Math.min(boxes.width - 1, boxes.picture.right)
    for (let y = Math.ceil(top); y <= bottom; y += 1) {
        for (let x = Math.ceil(left); x <= right; x += 1) {
            const changed = distance(pixel(shown, x, y), pixel(hidden, x, y)) > 30
            const group = boxes.groups.findIndex((box) => within(box, x, y, -2))
            if (group === -1) {
                if (changed) outside += 1
                continue
            }
            if (boxes.cards.some((card) => onCard(card, x, y))) {
                if (changed) underCards += 1
                continue
            }
            if (boxes.cards.some((card) => within(card, x, y, -3))) continue
            if (!boxes.groups.some((box, index) => index === group && within(box, x, y, 3))) {
                continue
            }
            open[group] = (open[group] ?? 0) + 1
            if (changed) drawn[group] = (drawn[group] ?? 0) + 1
        }
    }

    // A card over an image still shows its text: the first shown card of the cover group.
    const card = boxes.cards.find((box) =>
        within(boxes.groups[0] ?? { left: 0, top: 0, right: 0, bottom: 0 }, box.left, box.top, -2)
    )
    let text: number | undefined
    if (card !== undefined) {
        const fill = pixel(shown, card.right - 4, card.bottom - 4)
        text = 0
        for (let y = Math.ceil(card.top + 3); y <= card.bottom - 3; y += 1) {
            for (let x = Math.ceil(card.left + 3); x <= card.right - 3; x += 1) {
                if (x > right || y > bottom || x < left || y < top) continue
                if (distance(pixel(shown, x, y), fill) > 60) text += 1
            }
        }
    }
    return { outside, underCards, drawn, open, cards: boxes.cards.length, text }
}

test('the image behind a group draws inside its group and under its cards', async ({
    page
}, info) => {
    await openBoard(page, info)
    // The three groups with a published image; the image of the deny list folder is not there.
    const images = page.locator(`${PICTURE} ${IMAGE}`)
    await expect(images).toHaveCount(3)
    const answers = await page.evaluate(async () => {
        const hrefs = [...document.querySelectorAll('[data-cv-picture] pattern image')].map(
            (image) => image.getAttribute('href') ?? ''
        )
        return Promise.all(
            hrefs.map(async (href) => {
                const answer = await fetch(href)
                return `${String(answer.status)} ${answer.headers.get('content-type') ?? ''}`
            })
        )
    })
    expect(answers).toHaveLength(3)
    for (const answer of answers) expect(answer).toMatch(/^200 image\//u)

    // Far, the first view: the whole board, each image inside its group.
    const far = await imagePixels(page)
    console.warn(
        `GROUP-IMAGE far ${info.project.name}: outside ${String(far.outside)} drawn ${far.drawn.join('/')} of ${far.open.join('/')}`
    )
    expect(far.outside, 'an image draws outside the box of its group').toBe(0)
    for (const [index, count] of far.drawn.entries()) {
        // `ratio` shows the whole wide image: a band of the box, part of it under a card.
        expect(count, `group ${String(index)}`).toBeGreaterThan((far.open[index] ?? 0) * 0.05)
    }

    // Near: a flight to the first card of the cover group, as a reader makes it.
    const index = await page.evaluate((selector) => {
        const group = document.querySelector(selector)
        if (group === null) throw new Error('no image')
        const number = (element: Element, name: string): number =>
            Number(element.getAttribute(name))
        const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) =>
            number(group, name)
        )
        return [...document.querySelectorAll('[data-cv-picture] [data-cv-card]')].findIndex(
            (card) => {
                const line = card.querySelector(':scope > rect')
                if (line === null) return false
                const middleX = number(line, 'x') + number(line, 'width') / 2
                const middleY = number(line, 'y') + number(line, 'height') / 2
                return (
                    middleX >= (x ?? 0) &&
                    middleX <= (x ?? 0) + (width ?? 0) &&
                    middleY >= (y ?? 0) &&
                    middleY <= (y ?? 0) + (height ?? 0)
                )
            }
        )
    }, `${PICTURE} ${IMAGE}`)
    expect(index, 'a card in the cover group').toBeGreaterThanOrEqual(0)
    await nearCard(page, info, page.locator(`${PICTURE} [data-cv-card]`).nth(index))
    const near = await imagePixels(page)
    console.warn(
        `GROUP-IMAGE near ${info.project.name}: outside ${String(near.outside)} under cards ${String(near.underCards)} cards ${String(near.cards)} text ${String(near.text)}`
    )
    expect(near.cards, 'the cards show their text near').toBeGreaterThan(0)
    expect(near.outside, 'an image draws outside the box of its group').toBe(0)
    expect(near.underCards, 'an image draws over a card').toBe(0)
    expect(near.text, 'the text of the card').toBeGreaterThan(0)
})
