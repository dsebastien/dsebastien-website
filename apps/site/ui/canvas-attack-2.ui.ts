import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'
import { onBoard } from '../src/canvas/render.ts'

// The second review of the board (issue 167): HTML that the build or the
// author writes into a card with no position and no transform, but with a
// box that WebKit gives a layer of its own (a scroll box, a clip, an opacity,
// a stacking context). Each part has a magenta fill, only so that the
// screenshot finds it (set through the CSSOM, as the policy refuses a style attribute); the property under test comes from the CSS of the site
// (a block of code, a table, a class of the site) or from the motion sheet.
// The HTML goes into the card as the build writes it there (`onBoard()` of
// `render.ts`): the build is where the board leaves such boxes out, as the
// main CSS file has no byte left for a rule (R133).
// `bun run ui canvas-attack-2` builds and serves the fixture site.

const CANVAS: string = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, 'canvas') : undefined
    if (typeof path !== 'string') throw new Error('UI_PAGES has no canvas page')
    return path
})()

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

async function openBoard(page: Page, info: TestInfo, motion: boolean): Promise<void> {
    await page.emulateMedia({
        colorScheme: 'dark',
        reducedMotion: motion ? 'no-preference' : 'reduce'
    })
    const answer = await page.goto(CANVAS, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator('[data-cv-controls]').first()).toBeVisible()
    // The text of the cards, as the script shows it near (issue 168): the static board is far.
    await page.evaluate(() => {
        for (const text of document.querySelectorAll('[data-cv-picture] [data-cv-near]')) {
            text.setAttribute('display', 'inline')
        }
    })
    await page.evaluate(() => {
        window.scrollTo(0, 0)
    })
}

const FILL = 'background:#f0f'
const LONG = 'x'.repeat(400)

/** Each case: a name, the HTML that goes into the first card, and motion. */
const CASES: readonly (readonly [string, string, boolean?])[] = [
    [
        'a block of code with a long line (overflow-x of .note-text pre)',
        `<pre data-m="${FILL}"><code>${LONG}</code></pre>`
    ],
    [
        'a wide table (block, overflow-x of .note-text table)',
        `<table data-m="${FILL}"><tbody><tr><td>${LONG}</td></tr></tbody></table>`
    ],
    ['the class truncate', `<p class="truncate" data-m="${FILL}">${LONG}</p>`],
    [
        'the class overflow-y-auto',
        `<div class="overflow-y-auto" data-m="${FILL};height:40px"><p>a</p><p>b</p><p>c</p><p>d</p></div>`
    ],
    [
        'the class line-clamp-2',
        `<p class="line-clamp-2" data-m="${FILL}">${'word '.repeat(200)}</p>`
    ],
    [
        'a flex box with a z-index (classes flex and z-50)',
        `<div class="flex"><span class="z-50" data-m="${FILL};width:100%">a</span></div>`
    ],
    ['an opacity below 1', `<div data-m="${FILL};opacity:0.97;height:40px">a</div>`],
    [
        'an open details with the motion sheet',
        `<details open><summary>s</summary><div data-m="${FILL};height:40px">a</div></details>`,
        true
    ],
    // Classes that the main CSS file holds and that make a layer in WebKit.
    ['the class isolate', `<div class="isolate" data-m="${FILL};height:40px">a</div>`],
    ['the class blur (a filter)', `<div class="blur" data-m="${FILL};height:40px">a</div>`],
    ['the class sepia (a filter)', `<div class="sepia" data-m="${FILL};height:40px">a</div>`],
    [
        'the class properties-json (overflow-x auto)',
        `<pre class="properties-json" data-m="${FILL}">${LONG}</pre><div class="properties-json" data-m="${FILL}">${LONG}</div>`
    ],
    [
        // The motion script adds `motion-image` to a lazy image out of view: the page adds it here.
        'an image that the motion script fades in (motion-image)',
        `<img alt="a" data-c="motion-image" data-m="${FILL};display:block;width:120px;height:40px">`,
        true
    ],
    [
        'the class motion-in with the motion sheet',
        `<div class="motion-in" data-m="${FILL};height:40px">a</div>`,
        true
    ]
]

test.describe('a card with a layer of its own in WebKit stays in its card', () => {
    for (const [name, html, motion] of CASES) {
        test(`${name}: nothing draws outside the card`, async ({ page }, info) => {
            await openBoard(page, info, motion === true)
            const board = onBoard(html)
            await page.evaluate((html) => {
                const first = document.querySelector('[data-cv-picture] foreignObject > div')
                if (first === null) throw new Error('no card')
                first.insertAdjacentHTML('afterbegin', html)
                // The policy of the pages refuses a style attribute: the marker goes through the CSSOM.
                for (const element of first.querySelectorAll<HTMLElement>('[data-m]')) {
                    element.style.cssText = element.dataset['m'] ?? ''
                    const added = element.dataset['c']
                    if (added !== undefined) element.classList.add(added)
                }
            }, board)
            if (motion === true) await page.waitForTimeout(100)
            const rects = await page.evaluate(() => {
                const card = document.querySelector('[data-cv-picture] foreignObject')
                if (card === null) throw new Error('no card')
                const { left, top, right, bottom } = card.getBoundingClientRect()
                return { left, top, right, bottom, width: innerWidth, height: innerHeight }
            })
            const { data, info: size } = await sharp(await page.screenshot({ animations: 'allow' }))
                .raw()
                .toBuffer({ resolveWithObject: true })
            const scale = size.width / rects.width
            let outside = 0
            let inside = 0
            for (let y = 0; y < rects.height; y += 2) {
                for (let x = 0; x < rects.width; x += 2) {
                    const at =
                        (Math.round(y * scale) * size.width + Math.round(x * scale)) * size.channels
                    const [r = 0, g = 255, b = 0] = [data[at], data[at + 1], data[at + 2]]
                    if (r < 240 || g > 15 || b < 240) continue
                    const inCard =
                        x >= rects.left - 1 &&
                        x <= rects.right + 1 &&
                        y >= rects.top - 1 &&
                        y <= rects.bottom + 1
                    if (inCard) inside += 1
                    else outside += 1
                }
            }
            console.warn(
                `ATTACK2 ${info.project.name} ${name}: outside ${String(outside)} inside ${String(inside)}`
            )
            expect(inside).toBeGreaterThan(0)
            expect(outside).toBe(0)
        })
    }
})
