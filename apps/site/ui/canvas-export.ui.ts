import { expect, test } from '@playwright/test'
import {
    checkSvg,
    downloaded,
    engine,
    frameOf,
    isDesktop,
    openBoard,
    openChoices,
    pngOf,
    STATUS
} from './canvas-pictures.ts'

// The pictures of a canvas (issue 170, D29), with real clicks in Chromium,
// WebKit and Firefox, at the phone and the desktop size of their project: the
// button of the pictures, the four choices, the line under the bar, the files
// that the browser downloads and the clipboard read back, in both modes and in
// the full screen. The fixture site with the budget sample is built and served
// by `bun run ui`; the canvas is the board of the fixture vault, with a card
// of a note in a folder of the deny list (`90 Locked Shed`), a chip.

for (const mode of ['dark', 'light'] as const) {
    test.describe(`the pictures of a canvas, in the ${mode} mode`, () => {
        test('the button opens four choices, and the downloads say what they gave', async ({
            page
        }, info) => {
            await openBoard(page, info, mode)
            await expect(page.locator('[data-cv-menu]')).toBeHidden()
            await openChoices(page)
            const svg = await downloaded(page, 'Download SVG')

            // WebKit on Linux writes a space of the name that the page gives as `_` (seen
            // in CI); on Windows and in the other engines the name is as the page gives it.
            const space = engine(info) === 'webkit' ? '[ _]' : ' '
            expect(svg.name).toMatch(new RegExp(`^Garden${space}board\\.svg$`, 'u'))
            await expect(page.locator(STATUS)).toHaveText('Downloaded as SVG.')
            checkSvg(svg.bytes.toString('utf8'))
            // The ground of the picture is the ground of the page behind the board, in its
            // mode: the first background that shows from the board up, as six digits.
            const ground = await page.evaluate(() => {
                const scratch = document.createElement('canvas').getContext('2d')
                if (scratch === null) return ''
                let element: Element | null = document.querySelector('[data-cv-picture]')
                while (element !== null) {
                    scratch.fillStyle = '#000000'
                    scratch.fillStyle = getComputedStyle(element).backgroundColor
                    if (!/^rgba\(.*, 0\)$/u.test(scratch.fillStyle)) return scratch.fillStyle
                    element = element.parentElement
                }
                return '#ffffff'
            })
            expect(ground).toMatch(/^#[0-9a-f]{6}$/u)
            const fill = /<rect [^>]*fill="([^"]*)"/u.exec(svg.bytes.toString('utf8'))?.[1]
            expect(fill).toBe(ground)

            const png = await downloaded(page, 'Download PNG')
            const frame = await frameOf(page)
            const read = await pngOf(png.bytes)

            expect(png.name).toMatch(new RegExp(`^Garden${space}board\\.png$`, 'u'))
            expect(read.width).toBe(Math.floor(frame.width * 2))
            expect(read.height).toBe(Math.floor(frame.height * 2))
            expect(read.spread).toBeGreaterThan(10)
            await expect(page.locator(STATUS)).toHaveText(
                `Downloaded as PNG (${read.width.toLocaleString('en-US')} × ${read.height.toLocaleString('en-US')} px).`
            )
            // The board on the screen did not change: it is still the far view.
            await expect(page.locator('[data-cv-card] > [data-cv-far]').first()).toBeVisible()
            await expect(page.locator('[data-cv-card] > foreignObject').first()).toBeHidden()
        })

        test('the copies, read back from the clipboard where the browser lets a test read it', async ({
            page,
            context
        }, info) => {
            const chromium = engine(info) === 'chromium'
            if (chromium) await context.grantPermissions(['clipboard-read', 'clipboard-write'])
            await openBoard(page, info, mode)
            await openChoices(page)
            await page.getByRole('button', { name: 'Copy as PNG' }).click()
            await expect(page.locator(STATUS)).not.toHaveText(/^Making/u, { timeout: 30_000 })
            const pngMessage = (await page.locator(STATUS).textContent()) ?? ''
            console.warn(`${info.project.name}, ${mode}, Copy as PNG: ${pngMessage}`)
            await page.getByRole('button', { name: 'Copy as SVG' }).click()
            await expect(page.locator(STATUS)).not.toHaveText(/^Making/u, { timeout: 30_000 })
            const svgMessage = (await page.locator(STATUS).textContent()) ?? ''
            console.warn(`${info.project.name}, ${mode}, Copy as SVG: ${svgMessage}`)
            if (!chromium) {
                // WebKit and Firefox give a test no permission to read the clipboard:
                // the line says what the browser did, and it is one of the messages.
                expect(pngMessage).toMatch(/^(?:Copied as PNG \(|The browser refused the copy)/u)
                expect(svgMessage).toMatch(
                    /^(?:Copied as SVG\.|Copied the source of the SVG as text|The browser refused the copy)/u
                )
                return
            }
            expect(svgMessage).toBe('Copied as SVG.')
            const items = await page.evaluate(async () => {
                const read: Record<string, string> = {}
                for (const item of await navigator.clipboard.read()) {
                    for (const type of item.types) {
                        const blob = await item.getType(type)
                        read[type] = type.startsWith('text/')
                            ? await blob.text()
                            : String(blob.size)
                    }
                }
                return read
            })
            checkSvg(items['text/plain'] ?? '')
            expect(Object.keys(items)).toContain('image/svg+xml')

            await page.getByRole('button', { name: 'Copy as PNG' }).click()
            await expect(page.locator(STATUS)).toHaveText(/^Copied as PNG \(/u, { timeout: 30_000 })
            const png = await page.evaluate(async () => {
                const [item] = await navigator.clipboard.read()
                const blob = await item?.getType('image/png')
                return blob === undefined ? [] : [...new Uint8Array(await blob.arrayBuffer())]
            })
            const frame = await frameOf(page)
            const read = await pngOf(Buffer.from(png))
            expect(read.width).toBe(Math.floor(frame.width * 2))
            expect(read.spread).toBeGreaterThan(10)
        })
    })
}

test('in the full screen the choices are there, and a download works', async ({ page }, info) => {
    await openBoard(page, info, 'dark')
    await page.getByRole('button', { name: 'Full screen' }).click()
    await openChoices(page)
    await expect(page.locator('[data-cv-menu]')).toBeInViewport()
    const svg = await downloaded(page, 'Download SVG')

    checkSvg(svg.bytes.toString('utf8'))
    await expect(page.locator(STATUS)).toBeInViewport()
    await expect(page.locator(STATUS)).toHaveText('Downloaded as SVG.')
})

test('a canvas of 12,000 units: the PNG within the limits of the screen, with the message on a phone', async ({
    page
}, info) => {
    await openBoard(page, info, 'dark')
    // An invented canvas made at run time: the frame of the board grows to 12,000 by 8,000 units.
    await page.locator('[data-cv-picture]').evaluate((picture) => {
        picture.setAttribute('data-cv-frame', '-48 -48 12000 8000')
    })
    await openChoices(page)
    const png = await downloaded(page, 'Download PNG')
    const read = await pngOf(png.bytes)
    const message = (await page.locator(STATUS).textContent()) ?? ''
    console.warn(`${info.project.name}: ${message}`)

    if (isDesktop(info)) {
        // 64 million pixels: 82 percent of the size of the canvas, a card of 14 units has 11 px.
        expect([read.width, read.height]).toEqual([9797, 6531])
        expect(message).toBe('Downloaded as PNG (9,797 × 6,531 px).')
    } else {
        // A coarse pointer: 16 million pixels, and the message says the text may be too small.
        expect([read.width, read.height]).toEqual([4898, 3265])
        expect(message).toContain('at 41 percent of the size of the canvas')
    }
    expect(read.spread).toBeGreaterThan(1)
})
