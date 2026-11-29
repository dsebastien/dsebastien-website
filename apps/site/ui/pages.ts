import type { Page } from '@playwright/test'

// The pages of the UI tests (issue 92). `scripts/ui-tests.ts` builds the
// fixture site with the budget sample and gives the address of the page of
// each page type in UI_PAGES; this file reads it. It imports nothing of the
// site: Playwright runs it in Node.

/** The sizes of the suite: a phone, a tablet and a desktop screen. */
export const SIZES = {
    phone: { width: 390, height: 844, phone: true },
    tablet: { width: 820, height: 1180, phone: true },
    desktop: { width: 1280, height: 800, phone: false }
} as const

export type SizeName = keyof typeof SIZES

export const MODES = ['dark', 'light'] as const

export type Mode = (typeof MODES)[number]

/** The page types of the suite, in the order of the reports. */
export const PAGE_TYPES = [
    'home',
    'short',
    'long',
    'media',
    'hub',
    'person',
    'folder',
    'backlinks',
    'notFound',
    'graph'
] as const

export type PageType = (typeof PAGE_TYPES)[number]

/** The address of the page of each page type, from `bun run ui`. */
export const PAGES: Readonly<Record<PageType, string>> = readPages()

function readPages(): Record<PageType, string> {
    const text = process.env['UI_PAGES']
    if (text === undefined) {
        throw new Error('run the UI tests with `bun run ui`: it names the pages in UI_PAGES')
    }
    const value: unknown = JSON.parse(text)
    const pages: Partial<Record<PageType, string>> = {}
    for (const type of PAGE_TYPES) {
        const path: unknown =
            typeof value === 'object' && value !== null ? Reflect.get(value, type) : undefined
        if (typeof path !== 'string' || !path.startsWith('/')) {
            throw new Error(`UI_PAGES has no path for the page type ${type}`)
        }
        pages[type] = path
    }
    return pages as Record<PageType, string>
}

/** True when the screenshots run: only in the pinned container image (`scripts/ui-container.ts`). */
export const SCREENSHOTS = process.env['UI_SCREENSHOTS'] === '1'

/** The time of the clock of a page: nothing on a page depends on the day of the run. */
export const FIXED_TIME = new Date('2031-05-01T12:00:00Z')

/** The status that the page of each page type answers. */
export function statusOf(type: PageType): number {
    return type === 'notFound' ? 404 : 200
}

/**
 * Opens the page of a page type in a mode, with a fixed clock, and waits until
 * it is still: the fonts loaded and every image of the page decoded (a lazy
 * image too, so a screenshot never catches one half loaded).
 */
export async function openPage(page: Page, type: PageType, mode: Mode): Promise<void> {
    await page.clock.setFixedTime(FIXED_TIME)
    await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' })
    const answer = await page.goto(PAGES[type], { waitUntil: 'load' })
    if (answer?.status() !== statusOf(type)) {
        throw new Error(`${PAGES[type]} answered ${String(answer?.status())}`)
    }
    await settle(page)
}

/** Waits for the fonts and the images of the page, and for the first picture of a graph (issue 52). */
export async function settle(page: Page): Promise<void> {
    if ((await page.locator('[data-graph]').count()) > 0) {
        await page.locator('[data-graph-ready]').waitFor({ state: 'attached' })
    }
    await page.evaluate(async () => {
        await document.fonts.ready
        const images = [...document.images]
        for (const image of images) image.loading = 'eager'
        await Promise.all(images.map((image) => image.decode().catch(() => undefined)))
    })
}
