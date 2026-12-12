import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, BrowserContext, Page, Route } from 'playwright-core'
import {
    BUDGET_SAMPLE,
    BUDGET_SAMPLE_CANVAS,
    FIXTURE_CANVASES,
    FIXTURE_NOTE_TYPES,
    FIXTURE_STORE_CATALOG,
    copyFixtureVault,
    launchChrome,
    makeContentStoreCopy,
    makeTestStores,
    writeBudgetSample,
    type TestStores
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
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../plugin/src/publishing/tool.ts'
import { startServer, type Server } from '../server/serve.ts'
import { MOBILE_RULES, type MobileFinding } from './mobile-rules.ts'

// The mobile rules of the site (issue 91, PAGE-07, DES-11, R95): every page
// type of the built fixture site, in the installed Chrome, as a phone with a
// touch screen at 320, 390 and 768 px wide, in both modes. The rules
// themselves run in the page (`mobile-rules.ts`): no sideways scroll, every
// control 44 px at least, no action that needs a hover, the viewport, the text
// fields. The fixture vault holds the wide content (`Wide content.md`: a long
// word, a wide table, a long line of code, a wide image) and the budget sample
// (a long outline, a hub with a page of backlinks). Set MOBILE_SCREENSHOTS to
// a folder outside the clone to keep a screenshot of each page.
const SITE = fileURLToPath(new URL('..', import.meta.url))
const WIDE = '50 Field guide/Text/Wide content.md'
const PROPERTIES = '50 Field guide/Text/Properties.md'
/** A note with neighbors in its local graph. */
const GRAPH_NOTE = '10 Garden/Rain barrel.md'
/** A folder with no folder note: the site shows a list (URL-16). */
const LIST_FOLDER = '50 Field guide/Text'
const WIDTHS = [320, 390, 768] as const
const MODES = ['dark', 'light'] as const
/** The height of a phone screen, and of what is left of it when its keyboard is open. */
const SCREEN_HEIGHT = 740
const KEYBOARD_HEIGHT = 420
const SCREENSHOTS = process.env['MOBILE_SCREENSHOTS']
/** The path of a page that the test answers with the gone page (410). */
const GONE = '/-/gone-in-this-test'

let stores: TestStores | undefined
let outDir: string | undefined
let server: Server | undefined
let browser: Browser | undefined
let exitCode = -1
let gonePage = ''
/** The canonical path of every note page of the build. */
const notePaths: string[] = []

beforeAll(async () => {
    stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    await writeBudgetSample(vault)
    const contentStore = await makeContentStoreCopy(stores)
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore,
        attachmentStorage: stores.attachmentStorage
    })
    const queue = await status(device)
    // The canvases by their paths: the queue lists no canvas (issue 164).
    const planned = await plan(device, {
        include: [...queue.new, ...FIXTURE_CANVASES, BUDGET_SAMPLE_CANVAS]
    })
    await publish(device, planned.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'phone-shed',
        face: 'command-line'
    })
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'mobile-page-spec-'))
    const dist = join(outDir, 'dist')
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', dist], {
        cwd: SITE,
        env: {
            ...process.env,
            CONTENT_STORE: contentStore,
            STORE_CATALOG: FIXTURE_STORE_CATALOG,
            STORE_CATALOG_COPY: join(outDir, 'store-catalog.json')
        },
        stdout: 'ignore',
        stderr: 'inherit'
    })
    exitCode = await child.exited
    if (exitCode !== 0) return
    for (const file of await readdir(join(dist, '-', 'note'))) {
        const html = await Bun.file(join(dist, '-', 'note', file)).text()
        const canonical = /<link rel="canonical" href="https:\/\/[^/]+([^"]+)"/u.exec(html)?.[1]
        if (canonical !== undefined) notePaths.push(canonical)
    }
    notePaths.sort()
    gonePage = await Bun.file(join(dist, '410.html')).text()
    server = await startServer({ dist, port: 0, attachments: stores.attachmentStorage })
    browser = await launchChrome()
}, 600_000)

afterAll(async () => {
    await browser?.close()
    await server?.stop()
    if (outDir !== undefined) {
        await rm(outDir, { recursive: true, force: true })
    }
    await stores?.remove()
})

/**
 * A phone of this width in this mode: a touch screen, a coarse pointer, no
 * hover. Its reader accepts motion, as a visitor does by default (issue
 * 153); `reduced` gives a reader who asks for less.
 */
async function phone(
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
interface NamedPhone {
    name: string
    open: () => Promise<BrowserContext>
}

/** A phone of this width and mode, named for a failure. */
function namedPhone(width: number, mode: (typeof MODES)[number], reduced = false): NamedPhone {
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
async function atOnce<T>(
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
async function onPhones<T, R>(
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
async function withPhone(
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
function pageFindings(name: string, path: string, findings: readonly string[]): string[] {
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
): Promise<{ name: string; path: string; use?: (page: Page) => Promise<void> }[]> {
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
        { name: 'gone (410)', path: GONE }
    ]
}

type PageType = Awaited<ReturnType<typeof pagesToCheck>>[number]

let pageTypes: Promise<PageType[]> | undefined

/** The pages of every page type, found one time for the file, on a phone of their own. */
function everyPageType(): Promise<PageType[]> {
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
async function markCanvasRows(page: Page, rows: string): Promise<void> {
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

function describeFindings(findings: readonly MobileFinding[]): string[] {
    return findings.map((finding) => `${finding.rule}: ${finding.detail}`)
}

/** Opens every folding block and every sheet of a phone (issue 141), so that what it holds is checked too. */
/** Opens a sheet of a note page on a phone from the More sheet of its header (issue 187). */
async function openSheet(page: Page, name: 'outline' | 'properties' | 'graph'): Promise<void> {
    await page.getByRole('button', { name: 'More actions' }).tap()
    await page.locator(`[data-sheet-button="${name}"]`).tap()
}

async function openFolds(page: Page): Promise<void> {
    await page.evaluate(() => {
        for (const fold of document.querySelectorAll('details')) fold.open = true
        for (const sheet of document.querySelectorAll('[data-sheet]')) {
            sheet.setAttribute('data-sheet-open', '')
        }
    })
}

/** Waits until no animation of the page runs, but the ones with no end (issue 153). */
async function still(page: Page): Promise<void> {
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
 * Opens a page as a visitor gets it: for a reader who accepts motion, once
 * the late style sheet of the motion is there (issue 153), so the rules see
 * it too; then once nothing moves.
 */
async function visit(page: Page, path: string): Promise<void> {
    if (path === GONE) await visitGone(page)
    else await page.goto(path)
    await page.waitForFunction(
        () =>
            matchMedia('(prefers-reduced-motion: reduce)').matches ||
            document.querySelector<HTMLLinkElement>('link[data-motion]')?.sheet != null
    )
    await still(page)
}

/**
 * Opens the gone page (410), which the server of the test does not have:
 * the service workers of the site are removed first, so none answers the
 * visit with the "not found" page of the server; a route of the context
 * answers it with the gone page and is removed after the visit, because a
 * route turns the cache of Chrome off for its context; the visit fails
 * unless its answer has the status 410.
 */
async function visitGone(page: Page): Promise<void> {
    if (server === undefined) throw new Error('the site was not built')
    const context = page.context()
    const cdp = await context.newCDPSession(page)
    try {
        await cdp.send('Storage.clearDataForOrigin', {
            origin: server.url,
            storageTypes: 'service_workers'
        })
    } finally {
        await cdp.detach()
    }
    const answer = (route: Route): Promise<void> =>
        route.fulfill({ status: 410, contentType: 'text/html', body: gonePage })
    await context.route(`**${GONE}`, answer)
    try {
        const response = await page.goto(GONE)
        expect(response?.status(), 'the answer of the gone page').toBe(410)
    } finally {
        await context.unroute(`**${GONE}`, answer)
    }
}

async function check(page: Page): Promise<string[]> {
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

async function screenshot(page: Page, name: string, fullPage = true): Promise<void> {
    if (SCREENSHOTS === undefined || SCREENSHOTS === '') return
    await mkdir(SCREENSHOTS, { recursive: true })
    await page.screenshot({
        path: join(SCREENSHOTS, `${name.replace(/[^a-z0-9-]+/giu, '-')}.png`),
        fullPage
    })
}

describe('the mobile rules (issue 91)', () => {
    test('the site builds and Chrome starts', () => {
        expect(exitCode).toBe(0)
        expect(browser).toBeDefined()
    })

    for (const mode of MODES) {
        for (const width of WIDTHS) {
            test(`every page type passes at ${String(width)} px in the ${mode} mode`, async () => {
                const findingsPerPage = await onPhones(
                    await everyPageType(),
                    namedPhone(width, mode),
                    ({ path }) => path,
                    async (page, { name, path, use }) => {
                        await visit(page, path)
                        await use?.(page)
                        expect(
                            await page.evaluate(() => document.documentElement.dataset['theme'])
                        ).toBe(mode)
                        await openFolds(page)
                        const findings = pageFindings(name, path, await check(page))
                        await screenshot(page, `${String(width)}-${mode}-${name}`)
                        return findings
                    }
                )
                expect(findingsPerPage.flat()).toEqual([])
            }, 300_000)
        }
    }

    // Issue 153 (R127): the tests above run as a visitor gets the site, with
    // the motion and its late style sheet. A reader who asks for less motion
    // gets no late style sheet: one pass for that reader.
    test('every page type passes at 390 px for a reader who asks for less motion', async () => {
        const findingsPerPage = await onPhones(
            await everyPageType(),
            namedPhone(390, 'dark', true),
            ({ path }) => path,
            async (page, { name, path, use }) => {
                await visit(page, path)
                await use?.(page)
                expect(await page.locator('link[data-motion]').count(), name).toBe(0)
                await openFolds(page)
                return pageFindings(name, path, await check(page))
            }
        )
        expect(findingsPerPage.flat()).toEqual([])
    }, 300_000)

    // Issue 227: the list view of the list pages and of the type index (issue
    // 236) on a phone, in both modes: the rules pass (the two buttons of the
    // switch are 44 px high on a touch screen), and the meta line of a row is
    // under its title.
    for (const mode of MODES) {
        test(`the list view of the list pages passes at 320 and 390 px in the ${mode} mode`, async () => {
            const failures: string[] = []
            // A page of the tag index (issue 236) lists tags, not notes; the
            // type index has the switch too.
            const lists = (await everyPageType()).filter(({ path }) =>
                /^\/-\/(types$|(types|tags|other|recent)\/(?!letter\/))/u.test(path)
            )
            for (const width of [320, 390]) {
                // Checked at each width, as when each width found its own lists.
                expect(lists.map(({ path }) => path)).toContain(TYPES_PATH)
                expect(lists.length).toBeGreaterThanOrEqual(6)
                const listPhone: NamedPhone = {
                    name: `${String(width)} px, ${mode}, list view`,
                    open: async () => {
                        const context = await phone(width, mode)
                        try {
                            await context.addInitScript(() => {
                                localStorage.setItem('list-view', 'list')
                            })
                        } catch (error) {
                            await context.close()
                            throw error
                        }
                        return context
                    }
                }
                const findingsPerList = await onPhones(
                    lists,
                    listPhone,
                    ({ path }) => path,
                    async (page, { name, path }) => {
                        await visit(page, path)
                        const where = `${name} (${path}) at ${String(width)} px`
                        const shown = await page.evaluate(() => {
                            const rows = [...document.querySelectorAll('[data-listed-note]')]
                            return {
                                view: document.documentElement.dataset['listView'],
                                display: getComputedStyle(
                                    document.querySelector('[data-list]') ?? document.body
                                ).display,
                                buttons: [
                                    ...document.querySelectorAll('[data-list-view-choice]')
                                ].map((button) => button.getBoundingClientRect().height),
                                under: rows.every((row) => {
                                    const title = row.firstElementChild
                                    const meta = row.lastElementChild
                                    if (title === null || meta === null || title === meta) {
                                        return true
                                    }
                                    return (
                                        meta.getBoundingClientRect().top >=
                                        title.getBoundingClientRect().bottom - 1
                                    )
                                })
                            }
                        })
                        expect(shown.view, where).toBe('list')
                        expect(shown.display, where).toBe('block')
                        expect(shown.buttons, where).toHaveLength(2)
                        for (const height of shown.buttons) {
                            expect(height, where).toBeGreaterThanOrEqual(44)
                        }
                        expect(shown.under, where).toBe(true)
                        const findings = (await check(page)).map(
                            (finding) => `${where}: ${finding}`
                        )
                        await screenshot(page, `${String(width)}-${mode}-list-view-${name}`)
                        return findings
                    }
                )
                failures.push(...findingsPerList.flat())
            }
            expect(failures).toEqual([])
        }, 300_000)
    }

    // The guard of the hover (R95, issue 153): a media block about the pointer
    // that the screen does not match does not count, any other block does. A
    // laptop with a touch screen matches `(hover: hover)` and has a coarse
    // pointer too: Chrome cannot show one, so its media queries are given.
    test('a hover rule for a mouse fails on a laptop with a touch screen, unless it leaves out a coarse pointer', async () => {
        if (browser === undefined) throw new Error('Chrome did not start')
        const screens: Record<string, Record<string, boolean>> = {
            'touch phone': { hover: false, pointer: false, coarse: true },
            'touch laptop': { hover: true, pointer: true, coarse: true },
            'mouse desktop': { hover: true, pointer: true, coarse: false }
        }
        const cases = {
            'hover alone': '(hover: hover)',
            'with no coarse pointer': '(hover: hover) and (not (any-pointer: coarse))'
        }
        const found: Record<string, string> = {}
        const context = await browser.newContext({ viewport: { width: 1024, height: 700 } })
        try {
            const page = await context.newPage()
            for (const [screen, media] of Object.entries(screens)) {
                for (const [name, query] of Object.entries(cases)) {
                    await page.setContent(
                        `<style>@media ${query} { .card:hover { translate: 0 -2px; } }</style><a class="card" href="#x">Card</a>`
                    )
                    // The media queries of the screen, in place of the ones of Chrome.
                    await page.evaluate((features) => {
                        const term = (text: string): boolean => {
                            const not = /^\(not (.+)\)$/u.exec(text)
                            if (not !== null) return !term(not[1] ?? '')
                            if (text === '(hover: hover)') return features['hover'] === true
                            if (text === '(pointer: fine)') return features['pointer'] === true
                            if (text === '(any-pointer: coarse)') return features['coarse'] === true
                            return false
                        }
                        Object.assign(window, {
                            matchMedia: (query: string) => ({
                                matches: query.split(' and ').every((part) => term(part.trim()))
                            })
                        })
                    }, media)
                    const hovers = (await page.evaluate(MOBILE_RULES, 1024)).filter(
                        (finding) => finding.rule === 'hover'
                    )
                    found[`${screen}, ${name}`] = hovers.length === 0 ? 'passes' : 'fails'
                }
            }
        } finally {
            await context.close()
        }
        expect(found).toEqual({
            'touch phone, hover alone': 'passes',
            'touch phone, with no coarse pointer': 'passes',
            'touch laptop, hover alone': 'fails',
            'touch laptop, with no coarse pointer': 'passes',
            // A mouse sees the lift: the guard counts what applies on the screen.
            'mouse desktop, hover alone': 'fails',
            'mouse desktop, with no coarse pointer': 'fails'
        })
    })

    // Issue 236: a link of the breadcrumb is as wide as its text and grows its
    // target to 44 px with a pseudo-element of its own. The rule measures both.
    test('a control that grows its target with its own pseudo-element has the size of both', async () => {
        if (browser === undefined) throw new Error('Chrome did not start')
        const found: Record<string, string[]> = {}
        const context = await browser.newContext({ viewport: { width: 390, height: 700 } })
        try {
            const page = await context.newPage()
            for (const size of [44, 40]) {
                await page.setContent(
                    `<style>a { position: relative; display: flex; width: 20px; height: 44px; }
                    a::after { content: ''; position: absolute; inset-block: 0; left: 50%;
                    translate: -50% 0; width: max(100%, ${String(size)}px); }</style>
                    <p><a href="#x">Go</a></p>`
                )
                found[`${String(size)} px`] = describeFindings(
                    (await page.evaluate(MOBILE_RULES, 390)).filter(
                        (finding) => finding.rule === 'target'
                    )
                )
            }
        } finally {
            await context.close()
        }
        expect(found).toEqual({
            '44 px': [],
            '40 px': ['target: <a> "Go" is 40 by 44 px']
        })
    })

    // Issue 153 (R127): with the motion, the title of a note page is as wide
    // as its text; a title of one long word must still break in the column.
    // The title of a built note page takes such a word in the page.
    test('a title of one long word stays in the column at 320 px', async () => {
        for (const reduced of [false, true]) {
            const context = await phone(320, 'dark', reduced)
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(WIDE))
                await page.evaluate(() => {
                    const title = document.querySelector('h1[data-note-title]')
                    if (title === null) throw new Error('no title')
                    title.textContent =
                        'Greenhousewateringcanrotationscheduleforthewholesummer_andthecompostbins'
                })
                const findings = (await page.evaluate(MOBILE_RULES, 320)).filter(
                    (finding) => finding.rule === 'width'
                )
                expect(describeFindings(findings), reduced ? 'less motion' : 'motion').toEqual([])
                expect(
                    await page.evaluate(
                        () =>
                            document.querySelector('h1[data-note-title]')?.getBoundingClientRect()
                                .width ?? 0
                    )
                ).toBeLessThanOrEqual(320)
            } finally {
                await context.close()
            }
        }
    }, 60_000)

    // Issue 185: the title of a note in a card or a row of a list is one long
    // word with no break point. Each list takes such a word in each of its
    // titles, with and without motion: the page must not scroll sideways, and
    // the first title must stay whole inside its list (not cut, not hidden).
    test('a list title of one long word does not make a phone page scroll sideways', async () => {
        const word = 'Greenhousewateringcanrotationscheduleforthewholesummerandcompostbins'
        const listed = '[data-listed-note] > span:first-child'
        const hrefOf = async (page: Page, from: string, selector: string): Promise<string> => {
            await page.goto(from)
            return (await page.locator(selector).first().getAttribute('href')) ?? ''
        }
        const lists: {
            name: string
            path: (page: Page) => Promise<string> | string
            titles: string
            open?: (page: Page) => Promise<void>
        }[] = [
            {
                name: 'folder cards',
                path: () => folderPath('50 Field guide'),
                titles: 'main section ul.grid > li > a'
            },
            {
                name: 'folder rows',
                path: () => folderPath(LIST_FOLDER),
                titles: 'main section ul.card > li > a'
            },
            {
                name: 'type hub',
                path: (page) => hrefOf(page, canonicalPath(WIDE), '[data-type-badge]'),
                titles: listed
            },
            { name: 'tag page', path: () => tagPagePath('garden', 1), titles: listed },
            { name: 'other', path: () => otherNotesPath(1), titles: listed },
            { name: 'recent', path: () => recentPath('updated', 1), titles: listed },
            // Issue 173: a canvas in a list, beside its badge.
            {
                name: 'recent canvas',
                path: () => recentPath('added', 1),
                titles: '[data-listed-note]:has([data-canvas-badge]) > span:first-child'
            },
            {
                name: 'folder canvas row',
                path: () => folderPath('50 Field guide'),
                titles: 'main section ul.card > li > a:has([data-canvas-badge]) > span:first-child'
            },
            {
                name: 'backlinks',
                path: (page) =>
                    hrefOf(page, canonicalPath(BUDGET_SAMPLE.hub), 'a[href^="/-/backlinks/"]'),
                titles: '[data-backlink] > a'
            },
            {
                name: 'search',
                path: () => `${SEARCH_PATH}?q=garden`,
                titles: '.search-result-link',
                open: async (page) => {
                    await page.waitForSelector('.search-result')
                }
            },
            { name: 'home recent', path: () => '/', titles: '[data-recent] ol > li > a' },
            {
                name: 'related notes',
                path: () => canonicalPath(BUDGET_SAMPLE.hub),
                titles: '[data-related-note] > a > span:first-child'
            },
            {
                name: 'local graph',
                path: () => canonicalPath(GRAPH_NOTE),
                titles: '[data-graph-neighbors] a',
                open: async (page) => {
                    await openSheet(page, 'graph')
                    await page.locator('[data-local-graph][data-graph-ready]').waitFor()
                }
            },
            {
                name: 'palette',
                path: () => canonicalPath(WIDE),
                titles: '.palette-option-title',
                open: async (page) => {
                    await page.locator('[data-palette]').first().tap()
                    const field = page.getByRole('dialog').getByRole('combobox')
                    await field.waitFor()
                    await field.fill('gar')
                    // The full text answers after the titles and draws every row again.
                    await page.locator('.palette-list[aria-busy="false"]').waitFor()
                    await page.getByRole('dialog').getByRole('option').first().waitFor()
                }
            },
            // Issue 173: a canvas in the results of the search page and of the
            // palette, with its label "Canvas" beside its title.
            {
                name: 'search canvas',
                path: () => `${SEARCH_PATH}?q=garden+board`,
                titles: '.search-result:has(.badge[data-canvas-row]) .search-result-link',
                open: async (page) => {
                    await page.waitForSelector('.search-result')
                    await markCanvasRows(page, '.search-result')
                }
            },
            {
                name: 'palette canvas',
                path: () => canonicalPath(WIDE),
                titles: '.palette-option:has(.badge[data-canvas-row]) .palette-option-title',
                open: async (page) => {
                    await page.locator('[data-palette]').first().tap()
                    const field = page.getByRole('dialog').getByRole('combobox')
                    await field.waitFor()
                    await field.fill('garden board')
                    await page.locator('.palette-list[aria-busy="false"]').waitFor()
                    await page.getByRole('dialog').getByRole('option').first().waitFor()
                    await markCanvasRows(page, '.palette-option')
                }
            }
        ]
        const wide: string[] = []
        for (const width of [320, 360, 390]) {
            for (const reduced of [false, true]) {
                const problemsPerList = await onPhones(
                    lists,
                    namedPhone(width, 'dark', reduced),
                    ({ name }) => name,
                    async (page, list) => {
                        const problems: string[] = []
                        const label = `${list.name} at ${String(width)} px${reduced ? ', less motion' : ''}`
                        await visit(page, await list.path(page))
                        await list.open?.(page)
                        const count = await page.evaluate(
                            ([selector, text]) => {
                                const found = document.querySelectorAll(selector)
                                for (const title of found) title.textContent = text
                                return found.length
                            },
                            [list.titles, word] as const
                        )
                        await still(page)
                        expect(count, label).toBeGreaterThan(0)
                        const cut = await page.evaluate(
                            ([selector, text]) => {
                                const first = document.querySelector<HTMLElement>(selector)
                                const box = first?.closest('ul, ol, [role="listbox"]')
                                if (first == null || box == null) return ['no title in a list']
                                const problems: string[] = []
                                // The page did not draw the list again with its real titles.
                                if (first.textContent !== text)
                                    problems.push('it lost the long word')
                                // The text itself stays inside the list.
                                const range = document.createRange()
                                range.selectNodeContents(first)
                                const words = range.getBoundingClientRect()
                                const edges = box.getBoundingClientRect()
                                if (words.left < edges.left - 1 || words.right > edges.right + 1) {
                                    problems.push(
                                        `its text spans ${String(Math.round(words.width))} px in a list of ${String(Math.round(edges.width))} px`
                                    )
                                }
                                // Nothing from the title up to its list cuts or hides it.
                                for (
                                    let node: HTMLElement | null = first;
                                    node !== null;
                                    node = node === box ? null : node.parentElement
                                ) {
                                    const style = getComputedStyle(node)
                                    const checked =
                                        node === first
                                            ? style.display !== 'inline'
                                            : style.overflowX !== 'visible'
                                    if (checked && node.scrollWidth > node.clientWidth + 1) {
                                        problems.push(
                                            `<${node.tagName.toLowerCase()}> holds ${String(node.scrollWidth)} px in ${String(node.clientWidth)} px`
                                        )
                                    }
                                }
                                return problems
                            },
                            [list.titles, word] as const
                        )
                        problems.push(...cut.map((text) => `${label}: the first title: ${text}`))
                        const findings = (await page.evaluate(MOBILE_RULES, width)).filter(
                            (finding) => finding.rule === 'width'
                        )
                        problems.push(
                            ...describeFindings(findings).map((text) => `${label}: ${text}`)
                        )
                        expect(
                            await page.evaluate(
                                (selector) => document.querySelector(selector)?.textContent,
                                list.titles
                            ),
                            `${label}: the first title still holds the long word`
                        ).toBe(word)
                        return problems
                    }
                )
                wide.push(...problemsPerList.flat())
            }
        }
        expect(wide).toEqual([])
    }, 600_000)

    // Every note page of the fixture site, at the smallest width: a form of
    // Markdown that is wider than a phone shows here.
    test('no note page scrolls sideways at 320 px', async () => {
        expect(notePaths.length).toBeGreaterThan(50)
        const widePerNote = await onPhones(
            notePaths,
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
    }, 600_000)

    test('the command palette passes, also with the keyboard open', async () => {
        await atOnce(
            WIDTHS,
            (width) => `${String(width)} px, dark`,
            (width) =>
                withPhone(width, 'dark', async (page) => {
                    await visit(page, canonicalPath(WIDE))
                    await page.locator('[data-palette]').first().tap()
                    const field = page.getByRole('dialog').getByRole('combobox')
                    await field.waitFor()
                    await field.fill('gar')
                    await page.getByRole('dialog').getByRole('option').first().waitFor()
                    expect(await check(page)).toEqual([])
                    await screenshot(page, `${String(width)}-palette`, false)
                    // The keyboard of a phone takes the bottom of the screen; with
                    // `interactive-widget=resizes-content`, the page gets the rest.
                    await page.setViewportSize({ width, height: KEYBOARD_HEIGHT })
                    const box = await field.boundingBox()
                    expect(box).not.toBeNull()
                    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0)
                    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(KEYBOARD_HEIGHT)
                    expect(await check(page)).toEqual([])
                })
        )
    }, 300_000)

    // Story 8 (PAGE-04): on a screen without the left rail, a bar under the
    // header names the current section; a tap on it opens the outline.
    test('a long note shows the current section in a bar under the header', async () => {
        await atOnce(
            WIDTHS,
            (width) => `${String(width)} px, dark`,
            (width) =>
                withPhone(width, 'dark', async (page) => {
                    await visit(page, canonicalPath(BUDGET_SAMPLE.long))
                    const bar = page.locator('[data-section-bar]')
                    expect(await bar.isVisible()).toBe(false)
                    // The bar comes before the parts of the note in the order of the keyboard.
                    expect(
                        await page.evaluate(() => {
                            const button = document.querySelector('[data-section-bar]')
                            const layout = document.querySelector('.note-layout')
                            return (
                                button !== null &&
                                layout !== null &&
                                (button.compareDocumentPosition(layout) &
                                    Node.DOCUMENT_POSITION_FOLLOWING) !==
                                    0
                            )
                        })
                    ).toBe(true)
                    // A link of the outline leads to a heading that neither the
                    // header nor the bar hides.
                    // On a phone the outline is a sheet that an item of the More sheet opens (issues 141 and 187).
                    const fold = page.locator('[data-outline="fold"]')
                    if (width < 640) await openSheet(page, 'outline')
                    else await fold.locator('summary').tap()
                    const link = fold.locator('a[href^="#"]').nth(3)
                    const text = (await link.textContent())?.trim() ?? ''
                    const id = decodeURIComponent((await link.getAttribute('href'))?.slice(1) ?? '')
                    await link.tap()
                    await page.waitForFunction(
                        (wanted) =>
                            document
                                .querySelector('[data-section-bar]')
                                ?.textContent.includes(wanted),
                        text
                    )
                    expect(await bar.isVisible()).toBe(true)
                    const barBox = await bar.boundingBox()
                    const heading = await page.locator(`[id="${id}"]`).boundingBox()
                    expect(barBox?.height ?? 0).toBeGreaterThanOrEqual(44)
                    expect(heading?.y ?? 0).toBeGreaterThanOrEqual(
                        (barBox?.y ?? 0) + (barBox?.height ?? 0)
                    )
                    expect(await check(page)).toEqual([])
                    await screenshot(page, `${String(width)}-section-bar`, false)
                    // A tap on the bar opens the outline and shows it: the sheet on a phone.
                    await page.evaluate(() => {
                        const outline = document.querySelector('[data-outline="fold"]')
                        if (outline instanceof HTMLDetailsElement) outline.open = false
                    })
                    await bar.tap()
                    expect(
                        await fold.evaluate((element) => (element as HTMLDetailsElement).open)
                    ).toBe(true)
                    await page.waitForFunction(() => {
                        const outline = document.querySelector('[data-outline="fold"]')
                        const top = outline?.getBoundingClientRect().top ?? -1
                        return top >= 0 && top < innerHeight
                    })
                    // Back at the top of the page, the bar goes away.
                    await page.evaluate(() => {
                        scrollTo({ top: 0, behavior: 'instant' })
                    })
                    await page.waitForFunction(
                        () =>
                            document.querySelector<HTMLElement>('[data-section-bar]')?.hidden ===
                            true
                    )
                })
        )
    }, 300_000)

    // Issue 240: on a note page the strip of the header shows the reading
    // progress, the part of the text above the bottom of the screen in its full
    // color. Other pages, and a reader who asks for less motion, keep the strip
    // as it was; the header keeps its height.
    test('the strip of the header shows the reading progress of a note page only', async () => {
        const read = async (page: Page, at: 'top' | 'middle' | 'end'): Promise<ReadingProgress> => {
            await page.evaluate((where) => {
                const text = document.querySelector('article[data-note-body]')
                if (text === null) throw new Error('no text of a note')
                const box = text.getBoundingClientRect()
                const top = scrollY + box.top
                const tops = {
                    top: 0,
                    middle: top + box.height / 2 - innerHeight,
                    end: document.documentElement.scrollHeight
                }
                scrollTo({ top: tops[where], behavior: 'instant' })
            }, at)
            await page.evaluate(
                () =>
                    new Promise((done) => {
                        requestAnimationFrame(() => requestAnimationFrame(done))
                    })
            )
            return page.evaluate(READING_PROGRESS)
        }
        const home = await phone(390, 'dark')
        let height: number
        try {
            const page = await home.newPage()
            await visit(page, '/')
            const progress = await page.evaluate(READING_PROGRESS)
            expect(progress.read).toBeNull()
            height = progress.header
            expect(height).toBeGreaterThan(0)
            for (const path of [folderPath(LIST_FOLDER), tagPagePath('garden', 1), GRAPH_PATH]) {
                await visit(page, path)
                expect((await page.evaluate(READING_PROGRESS)).read, path).toBeNull()
            }
        } finally {
            await home.close()
        }
        for (const mode of MODES) {
            const context = await phone(390, mode)
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(BUDGET_SAMPLE.long))
                const top = await read(page, 'top')
                const middle = await read(page, 'middle')
                const end = await read(page, 'end')
                expect(top.read ?? -1, mode).toBeGreaterThanOrEqual(0)
                expect(top.read ?? 1, mode).toBeLessThan(0.25)
                expect(middle.read ?? 0, mode).toBeCloseTo(0.5, 1)
                expect(end.read, mode).toBe(1)
                for (const at of [top, middle, end]) expect(at.header, mode).toBe(height)
                expect(await check(page)).toEqual([])
            } finally {
                await context.close()
            }
        }
        const reduced = await phone(390, 'dark', true)
        try {
            const page = await reduced.newPage()
            await visit(page, canonicalPath(BUDGET_SAMPLE.long))
            expect((await read(page, 'middle')).read).toBeNull()
        } finally {
            await reduced.close()
        }
    }, 300_000)

    // The newsletter bar (NEWS-01) is hidden when the page loads: the rules
    // run again once it shows, after 30 percent of the note.
    test('the newsletter bar passes once it shows', async () => {
        const phones = WIDTHS.flatMap((width) => MODES.map((mode) => ({ width, mode })))
        await atOnce(
            phones,
            ({ width, mode }) => `${String(width)} px, ${mode}`,
            ({ width, mode }) =>
                withPhone(width, mode, async (page) => {
                    await visit(page, canonicalPath(BUDGET_SAMPLE.long))
                    await page.evaluate(() => {
                        const note = document.querySelector('[data-note-body]')
                        if (note === null) throw new Error('no note body')
                        const box = note.getBoundingClientRect()
                        const top = box.top + scrollY + box.height * 0.5 - innerHeight
                        scrollTo({ top, behavior: 'instant' })
                    })
                    await page.locator('[data-newsletter]').waitFor({ state: 'visible' })
                    expect(await check(page), `${String(width)} px, ${mode}`).toEqual([])
                })
        )
    }, 60_000)

    test('the bar goes away when the screen becomes wide', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            await visit(page, canonicalPath(BUDGET_SAMPLE.long))
            const bar = page.locator('[data-section-bar]')
            await page.evaluate(() => {
                scrollTo({ top: 3000, behavior: 'instant' })
            })
            await bar.waitFor({ state: 'visible' })
            await page.setViewportSize({ width: 1280, height: 800 })
            await bar.waitFor({ state: 'hidden' })
            expect(await page.locator('[data-outline="rail"]').isVisible()).toBe(true)
        } finally {
            await context.close()
        }
    }, 120_000)

    // Issue 100, points 3 and 13: on a phone the controls of the header (the
    // Appearance button of issue 138, the search link) are 44 px high, as the
    // rows of the results; they stay on one line with the site name, which
    // gives way with an ellipsis, and nothing goes past the edge. With a mouse
    // on a wide screen the switch of the theme, the switch of the mode and the
    // search link are 36 px, the look of the mockups.
    test('the header keeps its controls whole on one line at 320 and 390 px', async () => {
        for (const width of [320, 390]) {
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                for (const path of ['/', canonicalPath(WIDE), `${SEARCH_PATH}?q=garden`]) {
                    await visit(page, path)
                    await page.locator('[data-appearance-button]').waitFor()
                    const header = await page.evaluate(HEADER_BOXES)
                    const where = `${path} at ${String(width)} px`
                    expect(
                        header.controls.map((control) => control.name),
                        where
                    ).toEqual(['appearance', 'graph', 'search'])
                    expect(header.row.height, where).toBe(64)
                    for (const control of header.controls) {
                        expect(control.height, `${where}: ${control.name}`).toBeGreaterThanOrEqual(
                            44
                        )
                        expect(control.width, `${where}: ${control.name}`).toBeGreaterThanOrEqual(
                            44
                        )
                        expect(control.top, `${where}: ${control.name}`).toBeGreaterThanOrEqual(0)
                        expect(control.bottom, `${where}: ${control.name}`).toBeLessThanOrEqual(64)
                        expect(control.right, `${where}: ${control.name}`).toBeLessThanOrEqual(
                            width
                        )
                    }
                    // No control covers the next one.
                    for (const [index, control] of header.controls.entries()) {
                        const before = header.controls[index - 1]
                        if (before === undefined) continue
                        expect(control.left, `${where}: ${control.name}`).toBeGreaterThanOrEqual(
                            before.right
                        )
                    }
                    expect(header.name.text, where).toBe('Sébastien’s Notes')
                    expect(header.name.right, where).toBeLessThanOrEqual(
                        header.controls[0]?.left ?? 0
                    )
                    expect(header.name.lines, where).toBe(1)
                    expect(header.pageWidth, where).toBeLessThanOrEqual(width)
                }
            } finally {
                await context.close()
            }
        }
    }, 120_000)

    // Issue 138: on a phone the mode button is hidden, and the command of the
    // palette that clicks it still switches the mode.
    test('the palette switches the mode on a phone, where the mode button is hidden', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            await visit(page, '/')
            await page.locator('[data-appearance-button]').waitFor()
            expect(await page.locator('[data-mode-switch]').isVisible()).toBe(false)
            await page.locator('[data-search-link]').click()
            const field = page.locator('dialog[open] input')
            await field.waitFor()
            await field.fill('>light')
            await page.getByRole('option', { name: /Switch to the light mode/u }).waitFor()
            await field.press('Enter')
            await page.locator('dialog[open]').waitFor({ state: 'hidden' })
            await page.waitForFunction(() => document.documentElement.dataset['theme'] === 'light')
            expect(
                await page.evaluate(() => [
                    document.documentElement.dataset['theme'],
                    localStorage.getItem('mode'),
                    document.querySelector<HTMLInputElement>('[data-mode-choice][value="light"]')
                        ?.checked
                ])
            ).toEqual(['light', 'light', true])
        } finally {
            await context.close()
        }
    }, 60_000)

    test('the header keeps its controls at 36 px with a mouse on a wide screen', async () => {
        if (browser === undefined || server === undefined) {
            throw new Error('the site was not built or Chrome did not start')
        }
        const context = await browser.newContext({
            viewport: { width: 1280, height: 800 },
            colorScheme: 'dark',
            baseURL: server.url
        })
        try {
            const page = await context.newPage()
            await visit(page, '/')
            await page.locator('[data-design-switch]:not(.invisible)').waitFor()
            await page.locator('[data-mode-switch]:not(.invisible)').waitFor()
            const header = await page.evaluate(HEADER_BOXES)
            expect(header.controls.map((control) => [control.name, control.height])).toEqual([
                ['theme', 36],
                ['mode', 36],
                ['folders', 36],
                ['graph', 36],
                ['search', 36]
            ])
        } finally {
            await context.close()
        }
    }, 60_000)

    // Issue 138: the panel opens under the header, inside the screen, with the
    // focus on the current theme; a choice shows at once; Escape and a tap
    // outside close it and give the focus back to the button.
    // Issue 52 (R115): the global graph on a phone, as good as on a desktop.
    test('the graph fills a phone under the header and the breadcrumb, pinches, pans, and shows a card on a tap', async () => {
        for (const [width, height] of [
            [390, SCREEN_HEIGHT],
            [SCREEN_HEIGHT, 390]
        ] as const) {
            const where = `${String(width)} x ${String(height)}`
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                await page.setViewportSize({ width, height })
                await visit(page, GRAPH_PATH)
                await page.locator('[data-graph-ready]').waitFor({ state: 'attached' })
                expect(await check(page), where).toEqual([])
                const canvas = page.locator('[data-graph-canvas]')
                const box = await canvas.boundingBox()
                const bar = await page.locator('.graph-bar').boundingBox()
                expect(Math.round(box?.width ?? 0), where).toBe(width)
                const header = await page.locator('header').first().boundingBox()
                // The row of the breadcrumb (NAV-08, issue 204) is under the header, and
                // the picture right under it.
                const trail = await page.locator('.graph-breadcrumb').boundingBox()
                expect(Math.round(trail?.y ?? 0), where).toBe(
                    Math.round((header?.y ?? 0) + (header?.height ?? 0))
                )
                expect(Math.round(box?.y ?? 0), where).toBe(
                    Math.round((trail?.y ?? 0) + (trail?.height ?? 0))
                )
                // The bar is under the picture, in the screen: it covers nothing of the graph.
                expect((box?.y ?? 0) + (box?.height ?? 0), where).toBeLessThanOrEqual(
                    (bar?.y ?? 0) + 1
                )
                expect((bar?.y ?? 0) + (bar?.height ?? 0), where).toBeLessThanOrEqual(height + 1)
                expect(
                    await canvas.evaluate((element) => getComputedStyle(element).touchAction),
                    where
                ).toBe('none')
                // Two fingers move apart: the graph zooms in, and the page does not move.
                const zoom = async (): Promise<number> =>
                    Number(await canvas.getAttribute('data-graph-zoom'))
                const before = await zoom()
                const session = await context.newCDPSession(page)
                const middle = {
                    x: (box?.x ?? 0) + (box?.width ?? 0) / 2,
                    y: (box?.y ?? 0) + (box?.height ?? 0) / 2
                }
                const touch = async (
                    type: 'touchStart' | 'touchMove' | 'touchEnd',
                    spread: number
                ): Promise<void> => {
                    await session.send('Input.dispatchTouchEvent', {
                        type,
                        touchPoints:
                            type === 'touchEnd'
                                ? []
                                : [
                                      { x: middle.x - spread, y: middle.y, id: 1 },
                                      { x: middle.x + spread, y: middle.y, id: 2 }
                                  ]
                    })
                }
                await touch('touchStart', 20)
                for (const spread of [40, 60, 80, 100]) await touch('touchMove', spread)
                await touch('touchEnd', 0)
                await page.waitForTimeout(100)
                expect(await zoom(), where).toBeGreaterThan(before * 2)
                expect(await page.evaluate(() => scrollY), where).toBe(0)
                // A tap on a node shows its card: the search puts the note in the middle.
                await page.locator('[data-graph-search]').fill('Rain barrel')
                // The list of the answers pops (issue 153): a tap waits until it is still, or
                // Playwright, which finds the answer moving, scrolls the page to tap it.
                await page.locator('.graph-answer').first().waitFor()
                await still(page)
                await page.locator('.graph-answer').first().tap()
                expect(await page.evaluate(() => scrollY), where).toBe(0)
                // The camera flies to the note: the canvas is marked until the frame that ends it.
                await page.waitForFunction(
                    () =>
                        !document
                            .querySelector('[data-graph-canvas]')
                            ?.hasAttribute('data-graph-moving')
                )
                await still(page)
                await page.locator('[data-graph-card-close]').tap()
                // The focus goes back to the element that had it: the search field.
                expect(
                    await page.evaluate(() =>
                        document.activeElement?.hasAttribute('data-graph-search')
                    ),
                    where
                ).toBe(true)
                await page.locator('[data-graph-card]').waitFor({ state: 'hidden' })
                await page.waitForFunction(
                    () =>
                        !document
                            .querySelector('[data-graph-canvas]')
                            ?.hasAttribute('data-graph-moving')
                )
                expect(await page.evaluate(() => scrollY), where).toBe(0)
                await page.touchscreen.tap(middle.x, middle.y)
                await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
                expect(await page.locator('[data-graph-card-link]').textContent(), where).toBe(
                    'Rain barrel'
                )
                // The filters open over the picture, above the bar, within the screen.
                await page.locator('[data-graph-filters] > summary').tap()
                const panel = await page.locator('.graph-filter-panel').boundingBox()
                expect(panel?.x ?? -1, where).toBeGreaterThanOrEqual(0)
                expect((panel?.x ?? 0) + (panel?.width ?? 0), where).toBeLessThanOrEqual(width)
                expect(panel?.y ?? -1, where).toBeGreaterThanOrEqual(64)
                expect(await check(page), where).toEqual([])
                await screenshot(page, `graph-${String(width)}x${String(height)}`, false)
                // A tap outside closes the panel, and so does Escape.
                const filters = page.locator('[data-graph-filters]')
                await page.locator('[data-graph-status]').tap()
                expect(await filters.getAttribute('open'), where).toBeNull()
                await page.locator('[data-graph-filters] > summary').tap()
                expect(await filters.getAttribute('open'), where).toBe('')
                await page.keyboard.press('Escape')
                expect(await filters.getAttribute('open'), where).toBeNull()
            } finally {
                await context.close()
            }
        }
    }, 120_000)

    // Issue 52: a graph opened on a note shows its card; closing it gives the
    // focus to the canvas, never to the search field (a phone would open its keyboard).
    test('the card of a graph opened on a note gives the focus back to the canvas', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            await visit(
                page,
                `${GRAPH_PATH}?note=${encodeURIComponent(canonicalPath('10 Garden/Rain barrel.md'))}`
            )
            await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
            await page.locator('[data-graph-card-close]').tap()
            await page.locator('[data-graph-card]').waitFor({ state: 'hidden' })
            expect(
                await page.evaluate(() => document.activeElement?.hasAttribute('data-graph-canvas'))
            ).toBe(true)
        } finally {
            await context.close()
        }
    }, 60_000)

    // Issue 206: a tap on a node shows its card and opens nothing; a double tap opens its note.
    test('a double tap on a node of the graph opens its note', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            const note = canonicalPath('10 Garden/Rain barrel.md')
            await visit(page, `${GRAPH_PATH}?note=${encodeURIComponent(note)}`)
            await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
            await page.locator('[data-graph-card-close]').tap()
            await page.locator('[data-graph-card]').waitFor({ state: 'hidden' })
            await page.waitForFunction(
                () =>
                    !document
                        .querySelector('[data-graph-canvas]')
                        ?.hasAttribute('data-graph-moving')
            )
            const box = await page.locator('[data-graph-canvas]').boundingBox()
            const x = (box?.x ?? 0) + (box?.width ?? 0) / 2
            const y = (box?.y ?? 0) + (box?.height ?? 0) / 2
            const graph = page.url()
            await page.touchscreen.tap(x, y)
            await page.locator('[data-graph-card]').waitFor({ state: 'visible' })
            await page.waitForTimeout(700)
            expect(page.url()).toBe(graph)
            await page.touchscreen.tap(x, y)
            await page.touchscreen.tap(x, y)
            await page.waitForURL((url) => url.pathname === note)
        } finally {
            await context.close()
        }
    }, 60_000)

    // Issue 52: only the graph covers the safe areas, and pads its edges.
    test('only the graph page covers the safe areas of a phone', async () => {
        const context = await phone(390, 'dark')
        try {
            const page = await context.newPage()
            const viewportOf = async (path: string): Promise<string | null> => {
                await visit(page, path)
                return page.locator('meta[name="viewport"]').getAttribute('content')
            }
            expect(await viewportOf(GRAPH_PATH)).toContain('viewport-fit=cover')
            expect(await page.locator('html[data-safe-areas]').count()).toBe(1)
            for (const path of ['/', canonicalPath(WIDE), SEARCH_PATH]) {
                expect(await viewportOf(path), path).not.toContain('viewport-fit')
                expect(await page.locator('html[data-safe-areas]').count(), path).toBe(0)
            }
        } finally {
            await context.close()
        }
    }, 60_000)

    test('the local graph of a note is a sheet on a phone, with its picture and its list under it', async () => {
        for (const mode of MODES) {
            const context = await phone(390, mode)
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(GRAPH_NOTE))
                await openSheet(page, 'graph')
                const sheet = page.locator('[data-local-graph]')
                await page.locator('[data-local-graph][data-graph-ready]').waitFor()
                expect(await sheet.evaluate((element) => getComputedStyle(element).position)).toBe(
                    'fixed'
                )
                const canvas = await sheet.locator('canvas').boundingBox()
                const list = await sheet.locator('[data-graph-neighbors]').boundingBox()
                expect(canvas?.height ?? 0).toBeGreaterThan(100)
                expect(list?.y ?? 0).toBeGreaterThanOrEqual(
                    (canvas?.y ?? 0) + (canvas?.height ?? 0) - 1
                )
                expect(await check(page), mode).toEqual([])
                await screenshot(page, `local-graph-${mode}`, false)
                await page.keyboard.press('Escape')
                await sheet.waitFor({ state: 'hidden' })
            } finally {
                await context.close()
            }
        }
    }, 120_000)

    test('the Appearance panel of a phone opens, chooses and closes', async () => {
        for (const width of [320, 390]) {
            const context = await phone(width, 'dark')
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(WIDE))
                const button = page.getByRole('button', { name: 'Appearance' })
                await button.waitFor()
                const where = `${String(width)} px`
                const focused = (): Promise<string | null | undefined> =>
                    page.evaluate(() =>
                        document.activeElement?.hasAttribute('data-appearance-button')
                            ? 'button'
                            : document.activeElement?.getAttribute('value')
                    )
                expect(await button.getAttribute('aria-expanded'), where).toBe('false')
                await button.click()
                const panel = page.locator('[data-appearance-panel]')
                await panel.waitFor({ state: 'visible' })
                // The panel pops (issue 153): it is measured once it is still.
                await still(page)
                expect(await button.getAttribute('aria-expanded'), where).toBe('true')
                expect(await focused(), where).toBe('aurora')
                const box = await panel.boundingBox()
                expect(box?.x ?? -1, where).toBeGreaterThanOrEqual(0)
                expect((box?.x ?? 0) + (box?.width ?? 0), where).toBeLessThanOrEqual(width)
                expect(box?.y ?? 0, where).toBeGreaterThanOrEqual(64)
                for (const name of ['Aurora', 'Signal', 'Dark', 'Light']) {
                    const row = page.locator('.appearance-choice', { hasText: name })
                    const height = (await row.boundingBox())?.height ?? 0
                    expect(height, `${where}: ${name}`).toBeGreaterThanOrEqual(44)
                }
                await page.getByRole('radio', { name: 'Signal' }).click()
                await page.waitForFunction(
                    () => document.documentElement.dataset['design'] === 'signal'
                )
                await page.getByRole('radio', { name: 'Light' }).click()
                // With the motion, a change shows at the end of its reveal (issue 153).
                await page.waitForFunction(
                    () => document.documentElement.dataset['theme'] === 'light'
                )
                expect(
                    await page.evaluate(() => [
                        document.documentElement.dataset['design'],
                        document.documentElement.dataset['theme'],
                        localStorage.getItem('design'),
                        localStorage.getItem('mode')
                    ]),
                    where
                ).toEqual(['signal', 'light', 'signal', 'light'])
                await page.keyboard.press('Escape')
                await panel.waitFor({ state: 'hidden' })
                expect(await button.getAttribute('aria-expanded'), where).toBe('false')
                expect(await focused(), where).toBe('button')
                await button.click()
                await panel.waitFor({ state: 'visible' })
                await page.mouse.click(10, 300)
                await panel.waitFor({ state: 'hidden' })
                expect(await focused(), where).toBe('button')
                const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth)
                expect(pageWidth, where).toBeLessThanOrEqual(width)
            } finally {
                await context.close()
            }
        }
    }, 120_000)
})

interface ReadingProgress {
    /** The share of the strip in its full color, from 0 to 1; null when the strip shows no progress. */
    read: number | null
    /** The height of the header. */
    header: number
}

/**
 * The reading progress of the strip of the header (issue 240): its muted part
 * is the pseudo-element before the header, scaled down from the right as the
 * reader goes through the text.
 */
function READING_PROGRESS(): ReadingProgress {
    const header = document.querySelector('.site-header')
    if (header === null) throw new Error('the page has no header')
    const muted = getComputedStyle(header, '::before')
    const height = header.getBoundingClientRect().height
    if (muted.content === 'none' || muted.content === 'normal')
        return { read: null, header: height }
    const scale = muted.scale === 'none' ? 1 : parseFloat(muted.scale)
    return { read: Math.round((1 - scale) * 1000) / 1000, header: height }
}

/** The boxes of the header of the page: its row, the site name, and each shown control. */
function HEADER_BOXES(): {
    row: { height: number }
    name: { text: string; right: number; lines: number }
    controls: {
        name: string
        top: number
        bottom: number
        left: number
        right: number
        width: number
        height: number
    }[]
    pageWidth: number
} {
    const header = document.querySelector('.site-header')
    const row = header?.firstElementChild
    const name = row?.querySelector('a[href="/"] .display')
    if (!(row instanceof HTMLElement) || !(name instanceof HTMLElement)) {
        throw new Error('the header has no row or no site name')
    }
    const named: [string, string][] = [
        ['appearance', '[data-appearance-button]'],
        ['theme', '[data-design-switch]'],
        ['mode', '[data-mode-switch]'],
        // The links to the folder tree (issue 205) and to the graph.
        ['folders', '[data-folders-link]'],
        ['graph', '[data-graph-link]'],
        ['search', '[data-search-link]']
    ]
    const controls = []
    for (const [label, selector] of named) {
        const control = row.querySelector(selector)
        // A control that its script did not show yet, or that the size of the screen hides.
        if (!(control instanceof HTMLElement) || !control.checkVisibility()) continue
        const box = control.getBoundingClientRect()
        controls.push({
            name: label,
            top: box.top,
            bottom: box.bottom,
            left: box.left,
            right: box.right,
            width: box.width,
            height: box.height
        })
    }
    const box = name.getBoundingClientRect()
    const lineHeight = parseFloat(getComputedStyle(name).lineHeight)
    return {
        row: { height: row.getBoundingClientRect().height },
        name: {
            text: name.textContent.trim(),
            right: box.right,
            lines: Math.round(box.height / lineHeight)
        },
        controls,
        pageWidth: document.documentElement.scrollWidth
    }
}
