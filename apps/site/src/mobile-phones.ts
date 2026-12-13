import { afterAll, beforeAll, expect } from 'bun:test'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import {
    BUDGET_SAMPLE,
    BUDGET_SAMPLE_CANVAS,
    FIXTURE_CANVASES,
    GONE_NOTE,
    launchChrome
} from '@dsebastien-website/testing'
import {
    FOLDERS_PATH,
    GRAPH_PATH,
    LIBRARY_PATH,
    SEARCH_PATH,
    canonicalPath,
    folderPath,
    otherNotesPath,
    RECENT_PATH,
    recentPath,
    tagLetterPath,
    tagPagePath,
    TAGS_PATH,
    typeHubPath,
    TYPES_PATH
} from '@dsebastien-website/resolver'
import { startServer, type Server } from '../server/serve.ts'
import { MOBILE_RULES, type MobileFinding } from './mobile-rules.ts'
import { useSampleSite, type SampleSite } from './sample-site.ts'

// The phones of the mobile rules (issue 91, PAGE-07, DES-11, R95): every page
// type of the built fixture site, in the installed Chrome, as a phone with a
// touch screen at 320, 390 and 768 px wide, in both modes. The rules
// themselves run in the page (`mobile-rules.ts`): no sideways scroll, every
// control 44 px at least, no action that needs a hover, the viewport, the text
// fields. The fixture vault holds the wide content (`Wide content.md`: a long
// word, a wide table, a long line of code, a wide image) and the budget sample
// (a long outline, a hub with a page of backlinks). Set MOBILE_SCREENSHOTS to
// a folder outside the clone to keep a screenshot of each page.
//
// The tests are in several spec files by topic, so that the workers of a run
// share them: `mobile-page.spec.ts` (every page type), `mobile-titles.spec.ts`
// (the long titles of the lists), `mobile-notes-first-half.spec.ts` and
// `mobile-notes-second-half.spec.ts` (every note page, a half each) and
// `mobile-controls.spec.ts` (the palette, the bars, the header, the graph, the
// Appearance panel). Each calls `usePhoneSite()`, and they all read the one
// built site of the run (`sample-site.ts`).
export const WIDE = '50 Field guide/Text/Wide content.md'
const PROPERTIES = '50 Field guide/Text/Properties.md'
/** A note with neighbors in its local graph. */
export const GRAPH_NOTE = '10 Garden/Rain barrel.md'
/** A folder with no folder note: the site shows a list (URL-16). */
export const LIST_FOLDER = '50 Field guide/Text'
export const WIDTHS = [320, 390, 768] as const
export const MODES = ['dark', 'light'] as const
/** The height of a phone screen, and of what is left of it when its keyboard is open. */
export const SCREEN_HEIGHT = 740
export const KEYBOARD_HEIGHT = 420
const SCREENSHOTS = process.env['MOBILE_SCREENSHOTS']
/** The address of the gone page (410): `GONE_NOTE`, which a second publication unpublishes. */
const GONE = canonicalPath(GONE_NOTE)

/**
 * The longest end of a file: Chrome closes, and the last file of the site
 * removes it (several thousand files), on a busy machine.
 */
const RELEASE_TIMEOUT_MS = 120_000

let site: SampleSite | undefined
let server: Server | undefined
let browser: Browser | undefined

/**
 * The built site and Chrome for the tests of a spec file: the hooks of the
 * file start them, and stop them at its end. Chrome starts while the site is
 * built or found.
 */
export function usePhoneSite(): void {
    beforeAll(async () => {
        const [built, chrome] = await Promise.allSettled([useSampleSite(), launchChrome()])
        if (built.status === 'fulfilled') site = built.value
        if (chrome.status === 'fulfilled') browser = chrome.value
        if (built.status === 'rejected') throw built.reason
        if (chrome.status === 'rejected') throw chrome.reason
        if (site?.exitCode !== 0) return
        server = await startServer({ dist: site.dist, port: 0, attachments: site.attachments })
    }, 600_000)

    afterAll(async () => {
        await browser?.close()
        await server?.stop()
        await site?.release()
    }, RELEASE_TIMEOUT_MS)
}

/** The exit code of the build of the site (-1 before it ends), and Chrome once it started. */
export function phoneSite(): { exitCode: number; browser: Browser | undefined } {
    return { exitCode: site?.exitCode ?? -1, browser }
}

/** The one Chrome of the file; it throws when Chrome did not start. */
export function chrome(): Browser {
    if (browser === undefined) throw new Error('Chrome did not start')
    return browser
}

/** The one Chrome and the server of the site; it throws when the site was not built or Chrome did not start. */
export function siteAndChrome(): { browser: Browser; server: Server } {
    if (browser === undefined || server === undefined) {
        throw new Error('the site was not built or Chrome did not start')
    }
    return { browser, server }
}

/** The canonical path of every note page of the build, sorted. */
export async function notePaths(): Promise<string[]> {
    if (site === undefined || site.exitCode !== 0) return []
    const paths: string[] = []
    for (const file of await readdir(join(site.dist, '-', 'note'))) {
        const html = await Bun.file(join(site.dist, '-', 'note', file)).text()
        const canonical = /<link rel="canonical" href="https:\/\/[^/]+([^"]+)"/u.exec(html)?.[1]
        if (canonical !== undefined) paths.push(canonical)
    }
    return paths.sort()
}

/**
 * A phone of this width in this mode: a touch screen, a coarse pointer, no
 * hover. Its reader accepts motion, as a visitor does by default (issue
 * 153); `reduced` gives a reader who asks for less.
 */
export async function phone(
    width: number,
    mode: (typeof MODES)[number],
    reduced = false
): Promise<BrowserContext> {
    if (browser === undefined || server === undefined) {
        throw new Error('the site was not built or Chrome did not start')
    }
    const context = await browser.newContext({
        viewport: { width, height: SCREEN_HEIGHT },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        colorScheme: mode,
        reducedMotion: reduced ? 'reduce' : 'no-preference',
        baseURL: server.url
    })
    try {
        await watchHovers(context)
    } catch (error) {
        await context.close()
        throw error
    }
    return context
}

/** Records each listener of a hover event: an action that a finger cannot start. */
async function watchHovers(context: BrowserContext): Promise<void> {
    await context.addInitScript(() => {
        const hover = /^(mouse(over|out|enter|leave)|pointer(over|out|enter|leave))$/u
        const record = (type: string): void => {
            const page = window as unknown as { hoverListeners?: string[] }
            page.hoverListeners = [...(page.hoverListeners ?? []), type]
        }
        Reflect.set(window, 'hoverWatch', true)
        const add = Reflect.get(EventTarget.prototype, 'addEventListener') as (
            ...args: unknown[]
        ) => unknown
        Reflect.set(
            EventTarget.prototype,
            'addEventListener',
            function (this: EventTarget, ...args: unknown[]): unknown {
                if (typeof args[0] === 'string' && hover.test(args[0])) record(args[0])
                return Reflect.apply(add, this, args)
            }
        )
    })
}

/**
 * The number of phones that a pass over many pages drives at the same time,
 * each a context of its own in the one Chrome: Chrome draws each phone in a
 * process of its own, so a pass runs on several cores, and this file no
 * longer ends the workers of the run last.
 */
const PHONES_AT_ONCE = 4

/** A phone of `phone()` with the words that name it in a failure. */
export interface NamedPhone {
    name: string
    open: () => Promise<BrowserContext>
}

/** A phone of this width and mode, named for a failure. */
export function namedPhone(
    width: number,
    mode: (typeof MODES)[number],
    reduced = false
): NamedPhone {
    return {
        name: `${String(width)} px, ${mode}${reduced ? ', less motion' : ''}`,
        open: () => phone(width, mode, reduced)
    }
}

/** An error whose message starts with what failed. */
function labelled(label: string, error: unknown): Error {
    const message = error instanceof Error ? error.message : String(error)
    return new Error(`${label}: ${message}`, { cause: error })
}

/**
 * Runs `work` for each item at the same time and waits until every run has
 * ended. When runs fail, it throws one `AggregateError` with every failure,
 * each labelled with `labelOf` of its item, and a message that lists them all.
 */
export async function atOnce<T>(
    items: readonly T[],
    labelOf: (item: T) => string,
    work: (item: T) => Promise<void>
): Promise<void> {
    const ends = await Promise.allSettled(
        items.map(async (item) => {
            try {
                await work(item)
            } catch (error) {
                throw labelled(labelOf(item), error)
            }
        })
    )
    const errors = ends.flatMap((end) => (end.status === 'rejected' ? [end.reason as Error] : []))
    if (errors.length > 0) {
        throw new AggregateError(
            errors,
            [`${String(errors.length)} failure(s):`, ...errors.map((error) => error.message)].join(
                '\n'
            )
        )
    }
}

/**
 * Runs `work` for each item on `PHONES_AT_ONCE` phones at the same time, each
 * a new context of `phone.open()` with one page that takes the next item, and
 * gives the results in the order of the items. A failure, also of the opening
 * of a phone or of its page, stops every phone before its next item; each
 * failure is labelled with the phone and with `labelOf` of its item (its page
 * path), and `atOnce()` throws them all together. Every phone that opened is
 * closed at the end.
 */
export async function onPhones<T, R>(
    items: readonly T[],
    phone: NamedPhone,
    labelOf: (item: T) => string,
    work: (page: Page, item: T) => Promise<R>
): Promise<R[]> {
    const results: R[] = []
    const contexts: BrowserContext[] = []
    let next = 0
    let failed = false
    const lane = async (): Promise<void> => {
        let current: number | undefined
        try {
            const context = await phone.open()
            contexts.push(context)
            const page = await context.newPage()
            while (!failed && next < items.length) {
                const index = next
                next += 1
                current = index
                results[index] = await work(page, items[index] as T)
                current = undefined
            }
        } catch (error) {
            failed = true
            const where = current === undefined ? 'opening the phone' : labelOf(items[current] as T)
            throw labelled(where, error)
        }
    }
    try {
        const lanes = Array.from(
            { length: Math.min(PHONES_AT_ONCE, items.length) },
            (_, index) => index
        )
        await atOnce(lanes, (lane) => `${phone.name}, phone ${String(lane + 1)}`, lane)
    } finally {
        await Promise.all(contexts.map((context) => context.close()))
    }
    return results
}

/** Opens a phone with one page for `work`, and closes it at the end. */
export async function withPhone(
    width: number,
    mode: (typeof MODES)[number],
    work: (page: Page) => Promise<void>
): Promise<void> {
    const context = await phone(width, mode)
    try {
        await work(await context.newPage())
    } finally {
        await context.close()
    }
}

/** The findings of the rules on one page, each named with the page. */
export function pageFindings(name: string, path: string, findings: readonly string[]): string[] {
    return findings.map((finding) => `${name} (${path}): ${finding}`)
}

/**
 * Uses the board of a canvas as a phone does (issue 176, R95): chooses the
 * board, taps a card, and waits until the module of the board and the module
 * of the selection run, so that the watch of the hover listeners sees them.
 */
async function useBoard(page: Page): Promise<void> {
    await page.locator('label[for="cv-board"]').tap()
    await page.locator('[data-cv-picture]').scrollIntoViewIfNeeded()
    await page.locator('[data-cv-board][data-cv-live]').waitFor({ state: 'attached' })
    const card = await page.locator('[data-cv-picture] [data-cv-card]').first().boundingBox()
    if (card === null) throw new Error('no card on the board')
    await page.touchscreen.tap(card.x + card.width / 2, card.y + card.height / 2)
    await page
        .locator('[data-cv-card] > rect[stroke-opacity]')
        .first()
        .waitFor({ state: 'attached' })
}

/**
 * Opens the first folder of the folder tree (issue 205) and the first of its
 * folders, so that the rules see the rows of folders and of notes.
 */
async function useFolderTree(page: Page): Promise<void> {
    const first = page.locator('[data-folders-tree] > li[aria-expanded]').first()
    await first.locator(':scope > .folder-row').tap()
    await first.locator('[role="group"] .folder-note').first().waitFor()
    const inside = first.locator('[role="group"] li[aria-expanded]').first()
    if ((await inside.count()) > 0) await inside.locator(':scope > .folder-row').tap()
}

/** The pages of every page type, found from the home page and from the notes. */
async function pagesToCheck(
    page: Page
): Promise<{ name: string; path: string; status?: number; use?: (page: Page) => Promise<void> }[]> {
    const hrefOf = async (path: string, selector: string): Promise<string> => {
        await page.goto(path)
        const href = await page.locator(selector).first().getAttribute('href')
        if (href === null) throw new Error(`no ${selector} on ${path}`)
        return href
    }
    return [
        { name: 'home', path: '/' },
        { name: 'note with wide content', path: canonicalPath(WIDE) },
        { name: 'note with every kind of property', path: canonicalPath(PROPERTIES) },
        { name: 'long note with its outline', path: canonicalPath(BUDGET_SAMPLE.long) },
        { name: 'media note', path: canonicalPath(BUDGET_SAMPLE.media) },
        { name: 'hub note', path: canonicalPath(BUDGET_SAMPLE.hub) },
        {
            name: 'backlinks page',
            path: await hrefOf(canonicalPath(BUDGET_SAMPLE.hub), 'a[href^="/-/backlinks/"]')
        },
        { name: 'folder list', path: folderPath(LIST_FOLDER) },
        { name: 'type hub', path: await hrefOf(canonicalPath(WIDE), '[data-type-badge]') },
        {
            name: 'tag page',
            path: await hrefOf(canonicalPath(PROPERTIES), '[data-properties] a[href^="/-/tags/"]')
        },
        {
            name: 'tag page of a long tag',
            path: await hrefOf(
                canonicalPath(WIDE),
                '[data-properties] a[href^="/-/tags/"]:has-text("Rhododendron")'
            )
        },
        { name: 'tag page with a long nested tag', path: tagPagePath('garden', 1) },
        { name: 'notes with no type', path: otherNotesPath(1) },
        { name: 'library', path: LIBRARY_PATH },
        { name: 'recent list', path: recentPath('updated', 1) },
        // The parents of the lists (issue 236): the bar of the letters and the chips of the tags.
        { name: 'type index', path: TYPES_PATH },
        { name: 'tag index', path: TAGS_PATH },
        { name: 'page of a letter of the tag index', path: tagLetterPath('g') },
        { name: 'recent page', path: RECENT_PATH },
        // The hub of the canvases (issue 236): a list page of the canvases.
        { name: 'hub of the canvases', path: typeHubPath('canvas', 1) },
        { name: 'search', path: `${SEARCH_PATH}?q=garden` },
        { name: 'graph', path: GRAPH_PATH },
        // The folder tree (issue 205): its rows are 44 px high on a touch screen.
        { name: 'folder tree', path: FOLDERS_PATH, use: useFolderTree },
        // The page of a canvas (issue 165): a board wider than a phone.
        { name: 'canvas', path: canonicalPath(`${FIXTURE_CANVASES[0] ?? ''}.md`) },
        { name: 'canvas of the budget sample', path: canonicalPath(`${BUDGET_SAMPLE_CANVAS}.md`) },
        // The board in use: the module of the board and of the selection run (R95, issue 176).
        {
            name: 'canvas board in use',
            path: canonicalPath(`${FIXTURE_CANVASES[0] ?? ''}.md`),
            use: useBoard
        },
        { name: 'not found (404)', path: '/no/such/page' },
        { name: 'gone (410)', path: GONE, status: 410 }
    ]
}

type PageType = Awaited<ReturnType<typeof pagesToCheck>>[number]

let pageTypes: Promise<PageType[]> | undefined

/** The pages of every page type, found one time for the file, on a phone of their own. */
export function everyPageType(): Promise<PageType[]> {
    pageTypes ??= (async () => {
        const context = await phone(390, 'dark')
        try {
            return await pagesToCheck(await context.newPage())
        } finally {
            await context.close()
        }
    })()
    return pageTypes
}

/**
 * Marks the badge of each row of a canvas (its label "Canvas", issue 173),
 * so that a selector finds those rows; fails when no row has it.
 */
export async function markCanvasRows(page: Page, rows: string): Promise<void> {
    const marked = await page.evaluate((selector) => {
        let count = 0
        for (const row of document.querySelectorAll(selector)) {
            for (const badge of row.querySelectorAll('.badge')) {
                if (badge.textContent === 'Canvas') {
                    badge.setAttribute('data-canvas-row', '')
                    count += 1
                }
            }
        }
        return count
    }, rows)
    if (marked === 0) throw new Error(`no row of a canvas in ${rows}`)
}

export function describeFindings(findings: readonly MobileFinding[]): string[] {
    return findings.map((finding) => `${finding.rule}: ${finding.detail}`)
}

/** Opens a sheet of a note page on a phone from the More sheet of its header (issue 187). */
export async function openSheet(
    page: Page,
    name: 'outline' | 'properties' | 'graph'
): Promise<void> {
    await page.getByRole('button', { name: 'More actions' }).tap()
    await page.locator(`[data-sheet-button="${name}"]`).tap()
}

/** Opens every folding block and every sheet of a phone (issue 141), so that what it holds is checked too. */
export async function openFolds(page: Page): Promise<void> {
    await page.evaluate(() => {
        for (const fold of document.querySelectorAll('details')) fold.open = true
        for (const sheet of document.querySelectorAll('[data-sheet]')) {
            sheet.setAttribute('data-sheet-open', '')
        }
    })
}

/** Waits until no animation of the page runs, but the ones with no end (issue 153). */
export async function still(page: Page): Promise<void> {
    await page.waitForFunction(() =>
        document
            .getAnimations()
            .every(
                (animation) =>
                    animation.playState !== 'running' ||
                    animation.timeline !== document.timeline ||
                    animation.effect?.getComputedTiming().iterations === Infinity
            )
    )
}

/**
 * Opens a page as a visitor gets it and gives the status of its answer: for
 * a reader who accepts motion, it waits until the late style sheet of the
 * motion is there (issue 153), so the rules see it too; then until nothing
 * moves. It checks nothing itself: a test that expects a status asserts it.
 */
export async function visit(page: Page, path: string): Promise<number | undefined> {
    const response = await page.goto(path)
    await page.waitForFunction(
        () =>
            matchMedia('(prefers-reduced-motion: reduce)').matches ||
            document.querySelector<HTMLLinkElement>('link[data-motion]')?.sheet != null
    )
    await still(page)
    return response?.status()
}

export async function check(page: Page): Promise<string[]> {
    await still(page)
    const findings = await page.evaluate(MOBILE_RULES, page.viewportSize()?.width ?? 0)
    const listeners = await page.evaluate(() =>
        Reflect.get(window, 'hoverWatch') === true
            ? ((window as unknown as { hoverListeners?: string[] }).hoverListeners ?? [])
            : ['(the watch of the hover listeners is not installed)']
    )
    return [
        ...describeFindings(findings),
        ...listeners.map((type) => `hover: a listener of ${type}`)
    ]
}

export async function screenshot(page: Page, name: string, fullPage = true): Promise<void> {
    if (SCREENSHOTS === undefined || SCREENSHOTS === '') return
    await mkdir(SCREENSHOTS, { recursive: true })
    await page.screenshot({
        path: join(SCREENSHOTS, `${name.replace(/[^a-z0-9-]+/giu, '-')}.png`),
        fullPage
    })
}

/**
 * Every note page of one half of the build (the canonical paths in their
 * order, cut in two), at the smallest width: a form of Markdown that is wider
 * than a phone shows here. Two spec files take a half each, so that two
 * workers share the pass over every note page.
 */
export async function expectNoNotePageScrollsSideways(half: 'first' | 'second'): Promise<void> {
    const paths = await notePaths()
    expect(paths.length).toBeGreaterThan(50)
    const middle = Math.ceil(paths.length / 2)
    const mine = half === 'first' ? paths.slice(0, middle) : paths.slice(middle)
    const widePerNote = await onPhones(
        mine,
        namedPhone(320, 'dark'),
        (path) => path,
        async (page, path) => {
            await visit(page, path)
            await openFolds(page)
            const findings = (await page.evaluate(MOBILE_RULES, 320)).filter(
                (finding) => finding.rule === 'width'
            )
            return describeFindings(findings).map((text) => `${path}: ${text}`)
        }
    )
    expect(widePerNote.flat()).toEqual([])
}
