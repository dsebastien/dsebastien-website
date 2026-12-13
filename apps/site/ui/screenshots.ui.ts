import { expect, test } from '@playwright/test'
import { MODES, PAGE_TYPES, SCREENSHOTS, openPage } from './pages.ts'

// The screenshots of the UI tests (issue 92): each page type in both modes, at
// the size of its project (Chromium and WebKit, phone, tablet and desktop),
// against the reference image in `__screenshots__/<project>/`. A shot holds
// the first screen of the page, so the images stay small (the long note too);
// the photos and videos of a note are flat boxes of their size. Animations
// and transitions are off, the caret is hidden, the pages ask for reduced
// motion (the network of the home hero, issue 81, then draws its still frame,
// from a fixed seed), the clock is fixed, and the fonts and the images are
// loaded first (`openPage()`). The default theme only (Aurora, R107).

/** The color of the box over a photo or a video. */
const MASK = '#808080'

test.describe('screenshots', () => {
    test.skip(
        !SCREENSHOTS,
        'the screenshots run only in the pinned container image (bun run ui:docker, or CI)'
    )

    for (const mode of MODES) {
        for (const type of PAGE_TYPES) {
            test(`${type} in the ${mode} mode`, async ({ page }) => {
                await openPage(page, type, mode)
                if (type === 'person') {
                    // On a phone the properties are a sheet that an item of the More sheet opens (issues 141 and 187).
                    const more = page.getByRole('button', { name: 'More actions' })
                    if (await more.isVisible()) {
                        await more.click()
                        await page.locator('[data-sheet-button="properties"]').click()
                    } else await page.locator('[data-properties] > summary').click()
                    await expect(page.locator('[data-properties]')).toHaveAttribute('open', '')
                    await page.mouse.move(0, 0)
                }
                await expect(page).toHaveScreenshot(`${type}-${mode}.png`, {
                    // The photos of a note are noise: a flat box keeps their place and size.
                    // The line of the copyright holds the year of the build (issue 201).
                    mask: [
                        page.locator('main img, main video'),
                        page.locator('body > footer p').filter({ hasText: '©' })
                    ],
                    maskColor: MASK
                })
            })
        }
        // Issue 52 (R115): the local graph of a short note, a sheet on a phone
        // and a folding block elsewhere, with its picture and its list.
        test(`the local graph in the ${mode} mode`, async ({ page }) => {
            await openPage(page, 'short', mode)
            const more = page.getByRole('button', { name: 'More actions' })
            if (await more.isVisible()) {
                await more.click()
                await page.locator('[data-sheet-button="graph"]').click()
            } else await page.locator('[data-local-graph] > summary').click()
            await page.locator('[data-local-graph][data-graph-ready]').waitFor()
            await page.mouse.move(0, 0)
            await page.locator('[data-local-graph]').scrollIntoViewIfNeeded()
            await expect(page).toHaveScreenshot(`local-graph-${mode}.png`)
        })
        // A tap or a click on a node of the global graph shows its card.
        test(`the card of a node of the graph in the ${mode} mode`, async ({ page }) => {
            await openPage(page, 'graph', mode)
            await page.locator('[data-graph-search]').fill('Rain barrel')
            await page.locator('.graph-answer').first().click()
            await expect(page.locator('[data-graph-card]')).toBeVisible()
            await page.mouse.move(0, 0)
            await expect(page).toHaveScreenshot(`graph-card-${mode}.png`)
        })
    }
})
