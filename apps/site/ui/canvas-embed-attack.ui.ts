import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page, type TestInfo } from '@playwright/test'

// The attack review of issue 166 (the embed of a canvas in a note, D16) in
// real browsers: Chromium, WebKit and Firefox, at the phone and the desktop
// size of their project. The notes are those of the review
// (`src/canvas/embed-attack-fixture.ts`): `canvas-embed-attack-site.ts`
// builds that site one time per run and serves it to each worker. The sizes
// of the titles are reported, not judged: the author decides on the look.
// `bun run ui canvas-embed-attack` runs this file alone. Invented names only.

const HELPER = fileURLToPath(new URL('./canvas-embed-attack-site.ts', import.meta.url))
const GARDEN_NOTE = '/Embed+attacks/Garden+embed'
const GARDEN_PAGE = '/50+Field+guide/Garden+board.canvas'
const TWIN_NOTE = '/Embed+attacks/Twin'
const TALL_NOTE = '/Embed+attacks/Tall'
const EMBED = '[data-cv-embed]'

let helper: ChildProcess | undefined
let base = ''

test.beforeAll(async () => {
    test.setTimeout(900_000)
    const child = spawn('bun', [HELPER, process.env['UI_BASE_URL'] ?? ''], {
        stdio: ['pipe', 'pipe', 'inherit']
    })
    helper = child
    base = await new Promise<string>((resolve, reject) => {
        let text = ''
        child.stdout.on('data', (chunk: Buffer) => {
            text += chunk.toString('utf8')
            const line = text.split('\n').find((one) => one.startsWith('{'))
            if (line !== undefined) resolve((JSON.parse(line) as { url: string }).url)
        })
        child.on('exit', (code) => {
            reject(new Error(`the site of the review stopped with ${String(code)}`))
        })
    })
})

test.afterAll(() => {
    helper?.stdin?.end()
    helper?.kill()
})

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

async function open(page: Page, path: string): Promise<void> {
    const answer = await page.goto(`${base}${path}`, { waitUntil: 'load' })
    expect(answer?.status()).toBe(200)
}

/** The size on the screen of the titles of the cards of the embed, in px: the smallest and the largest. */
async function titleSizes(page: Page): Promise<{ min: number; max: number; height: number }> {
    return page.evaluate((selector) => {
        const svg = document.querySelector(`${selector} svg`)
        if (!(svg instanceof SVGSVGElement)) throw new Error('no board')
        const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width
        const sizes = [...svg.querySelectorAll('[data-cv-card] [data-cv-far] text')].map(
            (text) => Number(text.getAttribute('font-size')) * scale
        )
        return {
            min: Math.round(Math.min(...sizes) * 10) / 10,
            max: Math.round(Math.max(...sizes) * 10) / 10,
            height: Math.round(svg.getBoundingClientRect().height)
        }
    }, EMBED)
}

test('the embed is drawn inside the column of the text', async ({ page }) => {
    await open(page, GARDEN_NOTE)
    const body = await page.locator('[data-note-body]').boundingBox()
    const embed = await page.locator(EMBED).boundingBox()
    const svg = await page.locator(`${EMBED} svg`).boundingBox()
    if (body === null || embed === null || svg === null) throw new Error('not drawn')
    expect(embed.x).toBeGreaterThanOrEqual(body.x - 0.5)
    expect(embed.x + embed.width).toBeLessThanOrEqual(body.x + body.width + 0.5)
    expect(svg.width).toBeGreaterThan(embed.width - 4)
    expect(svg.height).toBeGreaterThan(50)
})

// The decision of the author of 2026-12-03 (point 11 of "The build"): an embed is never higher
// than 80 percent of the screen, by one rule of the main CSS file. The tall canvas of the review
// was thousands of px high in a note, at every size.
test('a tall embed is at most 80 percent of the height of the screen', async ({ page }) => {
    await open(page, TALL_NOTE)
    const measured = await page.evaluate((selector) => {
        const svg = document.querySelector(`${selector} svg`)
        if (svg === null) throw new Error('no board')
        return {
            limit: parseFloat(getComputedStyle(svg).maxHeight),
            height: svg.getBoundingClientRect().height,
            screen: window.innerHeight
        }
    }, EMBED)
    expect(Math.abs(measured.limit - measured.screen * 0.8)).toBeLessThanOrEqual(1)
    expect(measured.height).toBeGreaterThan(50)
    expect(measured.height).toBeLessThanOrEqual(measured.screen * 0.8 + 1)
})

test('a phone of 320 px has no sideways scroll on a note with an embed', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    for (const path of [GARDEN_NOTE, TALL_NOTE, '/Embed+attacks/Places', '/Embed+attacks/Big']) {
        await open(page, path)
        const sideways = await page.evaluate(() => {
            const root = document.scrollingElement ?? document.documentElement
            return Math.max(0, root.scrollWidth - root.clientWidth)
        })
        expect(`${path}: ${String(sideways)}`).toBe(`${path}: 0`)
    }
})

test('the link "Open the canvas" opens the page of the canvas', async ({ page }) => {
    await open(page, GARDEN_NOTE)
    await page.locator(EMBED).getByRole('link', { name: 'Open the canvas' }).click()
    await expect(page).toHaveURL(`${base}${GARDEN_PAGE}`)
    await expect(page.locator('h1')).toHaveText('Garden board')
})

test('a note page loads neither the module of the board nor the script of the canvas page', async ({
    page
}, info) => {
    const scripts = new Set<string>()
    page.on('request', (request) => {
        if (request.resourceType() === 'script') scripts.add(new URL(request.url()).pathname)
    })
    // The scripts of the canvas page with its board in use, less those of a note page.
    await open(page, GARDEN_PAGE)
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await page.locator('[data-cv-picture]').hover()
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
    const canvas = new Set(scripts)
    scripts.clear()
    await open(page, TWIN_NOTE)
    for (const script of scripts) canvas.delete(script)
    expect(canvas.size).toBeGreaterThan(0)
    scripts.clear()
    await open(page, GARDEN_NOTE)
    const embed = page.locator(`${EMBED} svg`)
    await embed.scrollIntoViewIfNeeded()
    await embed.hover()
    await embed.click({ position: { x: 10, y: 10 } })
    // Mobile WebKit has no wheel in Playwright.
    if (isDesktop(info)) await page.mouse.wheel(0, 200)
    await page.waitForTimeout(500)
    expect([...scripts].filter((script) => canvas.has(script))).toEqual([])
    expect(await page.locator('[data-cv-live]').count()).toBe(0)
    await expect(page).toHaveURL(`${base}${GARDEN_NOTE}`)
})

test('the Tab key stops in the embed only on its link, and the picture has a name', async ({
    page,
    browserName
}) => {
    await open(page, GARDEN_NOTE)
    await expect(page.getByRole('group', { name: 'The board of Garden board' })).toHaveCount(1)
    const stops: string[] = []
    for (let step = 0; step < 80; step += 1) {
        await page.keyboard.press('Tab')
        const stop = await page.evaluate((selector) => {
            const active = document.activeElement
            if (active === null || active.closest(selector) === null) return undefined
            return `${active.tagName.toLowerCase()} ${active.textContent.trim()}`
        }, EMBED)
        if (stop !== undefined) stops.push(stop)
    }
    // WebKit gives no link a stop of the Tab key by default: no stop at all there.
    expect([...new Set(stops)].filter((stop) => stop !== 'a Open the canvas')).toEqual([])
    if (browserName !== 'webkit') expect(stops).toContain('a Open the canvas')
})

test('the size of the titles of the fixture canvas on the screen, at 390 px and at 1440 px (reported)', async ({
    page
}, info) => {
    const report: string[] = []
    for (const width of isDesktop(info) ? [1440] : [390]) {
        await page.setViewportSize({ width, height: 900 })
        await open(page, GARDEN_NOTE)
        const garden = await titleSizes(page)
        await open(page, TALL_NOTE)
        const tall = await titleSizes(page)
        report.push(
            `${info.project.name} at ${String(width)} px: titles ${String(garden.min)} to ${String(garden.max)} px, board ${String(garden.height)} px high; the tall canvas of 40 cards: ${String(tall.height)} px high`
        )
    }
    console.warn(report.join('\n'))
    await info.attach('sizes', { body: report.join('\n'), contentType: 'text/plain' })
})
