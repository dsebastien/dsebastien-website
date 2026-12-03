import { expect, test } from '@playwright/test'
import {
    CANVAS,
    checkSvg,
    downloaded,
    engine,
    isDesktop,
    openChoices,
    STATUS
} from './canvas-pictures.ts'

// The pictures of a canvas with no clipboard (issue 170, D29 point 5): an
// address that is not secure has none, and a copy says to use Download. In a
// file of its own, as the name of the site is mapped to this machine when
// Chromium starts.

// The address of the site under another name than this machine: not secure, so no clipboard.
test.use({
    launchOptions: async ({ browserName }, use) => {
        await use(
            browserName === 'chromium'
                ? { args: ['--host-resolver-rules=MAP garden.invalid 127.0.0.1'] }
                : {}
        )
    }
})

test('a copy says to use Download', async ({ page, baseURL }, info) => {
    test.skip(engine(info) !== 'chromium', 'only Chromium maps a name to this machine')
    const port = new URL(baseURL ?? '').port
    await page.goto(`http://garden.invalid:${port}${CANVAS}`, { waitUntil: 'load' })
    expect(await page.evaluate(() => isSecureContext)).toBe(false)
    if (!isDesktop(info)) await page.locator('label[for="cv-board"]').click()
    await openChoices(page)
    await page.getByRole('button', { name: 'Copy as PNG' }).click()

    await expect(page.locator(STATUS)).toHaveText(
        'This browser cannot copy a picture from this page (it needs a secure address). Use Download PNG.'
    )
    await page.getByRole('button', { name: 'Copy as SVG' }).click()
    await expect(page.locator(STATUS)).toHaveText(/Use Download SVG\.$/u)
    const svg = await downloaded(page, 'Download SVG')
    checkSvg(svg.bytes.toString('utf8'))
})
