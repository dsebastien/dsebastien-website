import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import sharp from 'sharp'

// The helpers of the UI tests of the pictures of a canvas (issue 170, D29):
// the page of the canvas of the fixture vault, its choices, its downloads, and
// the checks of a picture. It imports nothing of the site: Playwright runs it
// in Node.

/** The address of the canvas page, from `bun run ui`. */
export const CANVAS: string = (() => {
    const pages: unknown = JSON.parse(process.env['UI_PAGES'] ?? '{}')
    const path: unknown =
        typeof pages === 'object' && pages !== null ? Reflect.get(pages, 'canvas') : undefined
    if (typeof path !== 'string') throw new Error('UI_PAGES has no canvas page')
    return path
})()

/** What the picture must never hold: the card of the note in the folder of the deny list. */
export const WITHHELD = ['Shed inventory', 'Locked Shed', '90 Locked']

export const STATUS = '[data-cv-status]'

export function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

export function engine(info: TestInfo): string {
    return info.project.name.split('-')[0] ?? ''
}

/** Opens the canvas page with its board, in a mode; on a phone the reader chooses the board. */
export async function openBoard(page: Page, info: TestInfo, mode: 'dark' | 'light'): Promise<void> {
    await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' })
    const answer = await page.goto(CANVAS, { waitUntil: 'load' })
    expect([200, 304]).toContain(answer?.status())
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await expect(page.locator('[data-cv-controls]')).toBeVisible()
    await page.evaluate(async () => {
        await document.fonts.ready
    })
}

/** Opens the four choices with the button of the pictures. */
export async function openChoices(page: Page): Promise<void> {
    const button = page.getByRole('button', { name: 'Picture' })
    await button.click()
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('button', { name: 'Download SVG' })).toBeEnabled()
}

/** The frame of the canvas in units, from the picture of the page. */
export async function frameOf(page: Page): Promise<{ width: number; height: number }> {
    const [, , width = 0, height = 0] = (
        (await page.locator('[data-cv-picture]').getAttribute('data-cv-frame')) ?? ''
    )
        .split(' ')
        .map(Number)
    return { width, height }
}

/** Presses a choice and waits for its download: the name and the bytes of the file. */
export async function downloaded(
    page: Page,
    name: string
): Promise<{ name: string; bytes: Buffer }> {
    const waiting = page.waitForEvent('download')
    await page.getByRole('button', { name }).click()
    const file = await waiting
    const path = await file.path()
    // `UI_PICTURES=<folder outside the clone>` keeps each file, to look at it.
    const keep = process.env['UI_PICTURES']
    if (keep !== undefined) {
        const project = test.info().project.name
        const kept = join(keep, `${project}-${String(Date.now())}-${file.suggestedFilename()}`)
        await file.saveAs(kept).catch((error: unknown) => {
            console.warn(`not kept: ${kept}: ${String(error)}`)
        })
    }
    return { name: file.suggestedFilename(), bytes: await readFile(path) }
}

/** The checks of an exported SVG: plain SVG, which loads nothing and names nothing withheld. */
export function checkSvg(svg: string): void {
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(svg).not.toContain('foreignObject')
    expect(svg).not.toContain('<!--')
    expect(svg).not.toContain('<a ')
    expect(svg).not.toMatch(/\sclass="/u)
    expect(svg).not.toMatch(/\sdata-/u)
    // Every address is inside the file: an id of the file, or data.
    for (const [, address = ''] of svg.matchAll(/(?:href|url\()="?([^")]*)/gu)) {
        expect(address.startsWith('#') || address.startsWith('data:'), address).toBe(true)
    }
    for (const name of WITHHELD) expect(svg).not.toContain(name)
    // The near view: the text of the cards, and the chip.
    expect(svg).toContain('Plan of the season')
    expect(svg).toContain('Not published')
}

/** The size of a PNG, and the spread of its pixels: a blank picture has none. */
export async function pngOf(
    bytes: Buffer
): Promise<{ width: number; height: number; spread: number }> {
    const image = sharp(bytes)
    const { width, height, format } = await image.metadata()
    expect(format).toBe('png')
    const stats = await image.stats()
    const spread = Math.max(...stats.channels.slice(0, 3).map((channel) => channel.stdev))
    return { width, height, spread }
}
