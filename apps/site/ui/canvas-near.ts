import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'

// The near view of a board as a reader reaches it (issue 168, D22): the
// static board is far, where a card shows its title only, and the module of
// the board shows the text of the cards near. A test of what a card draws
// waits for the module, then flies to the card with a click (a tap on a touch
// screen), as a reader does: text set to show by hand would be hidden again
// when the module loads on a phone (it loads when the board comes into view).
// It imports nothing of the site: Playwright runs it in Node.

/** The first card of the board: its `foreignObject` is the first one of the picture. */
export const FIRST_CARD = '[data-cv-picture] [data-cv-card]'

function isDesktop(info: TestInfo): boolean {
    return info.project.name.endsWith('-desktop')
}

/** Waits until the module of the first board runs (a pointer over it on a desktop; in view on a phone). */
export async function liveBoard(page: Page, info: TestInfo): Promise<void> {
    const picture = page.locator('[data-cv-picture]').first()
    await picture.scrollIntoViewIfNeeded()
    if (isDesktop(info)) await picture.hover()
    await page.locator('[data-cv-board][data-cv-live]').first().waitFor({ state: 'attached' })
}

/**
 * Flies to `card` (the first card by default) and waits until its text
 * shows, near; the text is then scrolled into view.
 */
export async function nearCard(page: Page, info: TestInfo, card?: Locator): Promise<void> {
    await liveBoard(page, info)
    const target = card ?? page.locator(FIRST_CARD).first()
    if (isDesktop(info)) await target.click()
    else await target.tap()
    const text = target.locator(':scope > foreignObject')
    await expect(text).toBeVisible()
    await text.evaluate((element) => {
        element.scrollIntoView({ block: 'center' })
    })
}
