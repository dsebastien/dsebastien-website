import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { MODES, PAGE_TYPES, SCREENSHOTS, openPage } from './pages.ts'

// The screenshots of the UI tests (issue 92): each page type in both modes, at
// the size of its project (Chromium and WebKit, phone, tablet and desktop),
// against the reference image in `__screenshots__/<project>/`. A shot holds
// the first screen of the page, so the images stay small (the long note too);
// the photos and videos of a note are flat boxes of their size. Animations
// and transitions are off, the caret is hidden, the network of the home hero
// (issue 81) is hidden, the clock is fixed, and the fonts and the images are
// loaded first (`openPage()`). The default theme only (Aurora, R107).

/** The style of every shot: the network of the hero draws from a random seed. */
const STYLE = fileURLToPath(new URL('./screenshot.css', import.meta.url))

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
                    await page.locator('[data-properties] > summary').click()
                    await expect(page.locator('[data-properties]')).toHaveAttribute('open', '')
                    await page.mouse.move(0, 0)
                }
                await expect(page).toHaveScreenshot(`${type}-${mode}.png`, {
                    // The photos of a note are noise: a flat box keeps their place and size.
                    mask: [page.locator('main img, main video')],
                    maskColor: MASK,
                    stylePath: STYLE
                })
            })
        }
    }
})
