import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import {
    BUDGET_SAMPLE,
    FIXTURE_NOTE_TYPES,
    FIXTURE_STORE_CATALOG,
    copyFixtureVault,
    launchChrome,
    makeContentStoreCopy,
    makeTestStores,
    writeBudgetSample,
    type TestStores
} from '@dsebastien-website/testing'
import { canonicalPath } from '@dsebastien-website/resolver'
import { fileNoteTypes, nodeDevice } from '../../plugin/src/publishing/node/device.ts'
import { plan, publish, status } from '../../plugin/src/publishing/tool.ts'
import { startServer, type Server } from '../server/serve.ts'

// The wide right rail of a note page (issue 158, R130): from 1440 px the
// right rail follows the screen, from 288 px at 1440 to 480 px from 1920; the
// text column keeps its 656 px and is centered on the page; the left column is
// as wide as the rail and the outline keeps its 208 px beside the text; the
// local graph grows with the rail. Nothing changes below 1440 px, and the
// reader mode keeps its layout. The rules are in the one style sheet of the
// page (R57), so they apply before the first paint. The page of the built
// fixture site in the installed Chrome, as a desktop with a mouse.
const SITE = fileURLToPath(new URL('..', import.meta.url))
/** A note with an outline and a local graph (the long note of the budget sample). */
const WITH_OUTLINE = BUDGET_SAMPLE.long
/** A note with properties and a local graph, but no outline. */
const WITHOUT_OUTLINE = '50 Field guide/Text/Properties.md'
const HEIGHT = 1000
/** The gap between two columns of a note page (2.5rem). */
const GAP = 40
/** The text column (41rem). */
const TEXT = 656
/** The outline (13rem). */
const OUTLINE = 208

/** The width of the right rail on a screen of this width (R130); 288 px below 1440. */
function railOf(width: number): number {
    if (width < 1440) return 288
    return Math.min(480, Math.max(288, 288 + (width - 1440) * 0.4))
}

/** The height of the picture of the local graph: 320 px, and 90 percent of the wide rail. */
function stageOf(width: number): number {
    return width < 1440 ? 320 : Math.max(320, railOf(width) * 0.9)
}

let stores: TestStores | undefined
let outDir: string | undefined
let server: Server | undefined
let browser: Browser | undefined
let exitCode = -1

// A page of Chrome, its graph and its full screen take more than the default 5 s.
setDefaultTimeout(60_000)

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
    const planned = await plan(device, { include: queue.new })
    await publish(device, planned.id, {
        time: '2031-05-01T00:00:00Z',
        device: 'wide-desk',
        face: 'command-line'
    })
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    outDir = await mkdtemp(join(cache, 'wide-rail-spec-'))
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

/** A desktop screen of this width with a mouse; `reader` turns the reader mode on before the page loads. */
async function desktop(width: number, reader = false): Promise<BrowserContext> {
    if (browser === undefined || server === undefined) {
        throw new Error('the site was not built or Chrome did not start')
    }
    const context = await browser.newContext({
        viewport: { width, height: HEIGHT },
        deviceScaleFactor: 1,
        colorScheme: 'dark',
        reducedMotion: 'no-preference',
        baseURL: server.url
    })
    if (reader) {
        await context.addInitScript(() => {
            localStorage.setItem('reader', 'on')
        })
    }
    return context
}

/** Opens a page as a visitor gets it, once the late style sheet of the motion is there and nothing moves. */
async function visit(page: Page, path: string): Promise<void> {
    await page.goto(path)
    await page.waitForFunction(
        () => document.querySelector<HTMLLinkElement>('link[data-motion]')?.sheet != null
    )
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

interface Box {
    left: number
    right: number
    width: number
}

interface Layout {
    /** The width of the page, without its scroll bar. */
    page: number
    /** The width of the content of the page: more than `page` when it scrolls sideways. */
    scroll: number
    /** The width of the screen, with the scroll bar (`100vw`). */
    screen: number
    layout: Box
    text: Box
    /** The right rail (`.note-properties`), or null when the page has none. */
    rail: Box | null
    /** The computed `display` of the right rail, or null when the page has none. */
    railDisplay: string | null
    outline: Box | null
}

/** The right rail of a measured page: it must be there. */
function railIn(layout: Layout): Box {
    expect(layout.rail).not.toBeNull()
    return layout.rail ?? { left: 0, right: 0, width: 0 }
}

async function layoutOf(page: Page): Promise<Layout> {
    return page.evaluate(() => {
        const box = (selector: string): Box | null => {
            const element = document.querySelector(selector)
            if (element === null) return null
            const rect = element.getBoundingClientRect()
            return { left: rect.left, right: rect.right, width: rect.width }
        }
        const must = (selector: string): Box => {
            const found = box(selector)
            if (found === null) throw new Error(`no ${selector}`)
            return found
        }
        const outline = document.querySelector('.note-outline')
        const rail = document.querySelector('.note-properties')
        return {
            page: document.documentElement.getBoundingClientRect().width,
            scroll: document.documentElement.scrollWidth,
            screen: window.innerWidth,
            layout: must('.note-layout'),
            text: must('.note-main'),
            rail: box('.note-properties'),
            railDisplay: rail === null ? null : getComputedStyle(rail).display,
            outline:
                outline === null || getComputedStyle(outline).display === 'none'
                    ? null
                    : must('.note-outline')
        }
    })
}

/** Opens the local graph and waits until its canvas has the size of its box. */
async function openGraph(
    page: Page
): Promise<{ stage: number; canvas: [number, number]; box: [number, number] }> {
    await page.locator('[data-local-graph] > summary').click()
    await page.waitForFunction(() => {
        const canvas = document.querySelector<HTMLCanvasElement>('[data-local-graph] canvas')
        if (canvas === null) return false
        const rect = canvas.getBoundingClientRect()
        return (
            rect.height > 0 &&
            canvas.width === Math.round(rect.width) &&
            canvas.height === Math.round(rect.height)
        )
    })
    return page.evaluate(() => {
        const stage = document.querySelector('[data-local-graph] .local-graph-stage')
        const canvas = document.querySelector<HTMLCanvasElement>('[data-local-graph] canvas')
        if (stage === null || canvas === null) throw new Error('no local graph')
        const rect = canvas.getBoundingClientRect()
        return {
            stage: stage.getBoundingClientRect().height,
            canvas: [canvas.width, canvas.height] as [number, number],
            box: [Math.round(rect.width), Math.round(rect.height)] as [number, number]
        }
    })
}

const NOTES = [
    { name: 'a note with an outline', file: WITH_OUTLINE, outline: true },
    { name: 'a note with no outline', file: WITHOUT_OUTLINE, outline: false }
] as const

describe('the wide right rail of a note page (issue 158, R130)', () => {
    test('the site builds and Chrome starts', () => {
        expect(exitCode).toBe(0)
        expect(browser).toBeDefined()
    })

    for (const note of NOTES) {
        test(`at 1280 px the layout of ${note.name} does not change`, async () => {
            const context = await desktop(1280)
            try {
                const page = await context.newPage()
                await visit(page, canonicalPath(note.file))
                const layout = await layoutOf(page)
                expect(layout.scroll).toBeLessThanOrEqual(layout.page)
                // The page of main: the width of the page, a padding of 24 px on each
                // side, then 208 + 40 + the text + 40 + 288.
                expect(layout.layout).toEqual({ left: 0, right: layout.page, width: layout.page })
                const rail = railIn(layout)
                expect(rail.width).toBe(288)
                expect(rail.right).toBe(layout.page - 24)
                expect(layout.text.left).toBe(24 + OUTLINE + GAP)
                expect(layout.text.width).toBe(layout.page - 48 - OUTLINE - 288 - 2 * GAP)
                if (note.outline) {
                    expect(layout.outline).toEqual({
                        left: 24,
                        right: 24 + OUTLINE,
                        width: OUTLINE
                    })
                } else {
                    expect(layout.outline).toBeNull()
                }
                const graph = await openGraph(page)
                expect(graph.stage).toBeCloseTo(stageOf(1280), 0)
                expect(graph.canvas).toEqual(graph.box)
            } finally {
                await context.close()
            }
        })

        for (const width of [1440, 1680, 1920, 2560]) {
            test(`at ${String(width)} px the rail of ${note.name} is ${String(railOf(width))} px and the text is centered`, async () => {
                const context = await desktop(width)
                try {
                    const page = await context.newPage()
                    await visit(page, canonicalPath(note.file))
                    const layout = await layoutOf(page)
                    expect(layout.scroll).toBeLessThanOrEqual(layout.page)
                    const rail = railIn(layout)
                    expect(rail.width).toBeCloseTo(railOf(layout.screen), 1)
                    expect(layout.text.width).toBe(TEXT)
                    const center = (layout.text.left + layout.text.right) / 2
                    expect(Math.abs(center - layout.page / 2)).toBeLessThanOrEqual(1)
                    expect(rail.left - layout.text.right).toBeCloseTo(GAP, 1)
                    if (note.outline) {
                        expect(layout.outline?.width).toBe(OUTLINE)
                        expect(layout.text.left - (layout.outline?.right ?? 0)).toBeCloseTo(GAP, 1)
                    } else {
                        expect(layout.outline).toBeNull()
                    }
                    const graph = await openGraph(page)
                    expect(graph.stage).toBeCloseTo(stageOf(layout.screen), 0)
                    expect(graph.canvas).toEqual(graph.box)
                } finally {
                    await context.close()
                }
            })
        }
    }

    test('at 1920 px the reader mode keeps the layout of main', async () => {
        const context = await desktop(1920, true)
        try {
            const page = await context.newPage()
            await visit(page, canonicalPath(WITH_OUTLINE))
            expect(await page.evaluate(() => document.documentElement.dataset['reader'])).toBe('on')
            const layout = await layoutOf(page)
            expect(layout.scroll).toBeLessThanOrEqual(layout.page)
            // The page of main: 1280 px wide and centered, the outline, then the text, with no right rail.
            const left = (layout.page - 1280) / 2
            expect(layout.layout).toEqual({ left, right: left + 1280, width: 1280 })
            expect(layout.outline).toEqual({
                left: left + 24,
                right: left + 24 + OUTLINE,
                width: OUTLINE
            })
            expect(layout.text.left).toBe(left + 24 + OUTLINE + GAP)
            expect(layout.text.right).toBe(left + 1280 - 24)
            // The right rail is in the page, and the reader mode hides it.
            expect(layout.rail).not.toBeNull()
            expect(layout.railDisplay).toBe('none')
        } finally {
            await context.close()
        }
    })

    test('at 1920 px the page does not move while it loads', async () => {
        const context = await desktop(1920)
        try {
            const page = await context.newPage()
            await context.addInitScript(() => {
                const shifts: number[] = []
                Reflect.set(window, 'layoutShifts', shifts)
                new PerformanceObserver((list) => {
                    for (const entry of list.getEntries()) {
                        const shift = entry as PerformanceEntry & {
                            value: number
                            hadRecentInput: boolean
                        }
                        if (!shift.hadRecentInput) shifts.push(shift.value)
                    }
                }).observe({ type: 'layout-shift', buffered: true })
            })
            await visit(page, canonicalPath(WITH_OUTLINE))
            await page.waitForLoadState('networkidle')
            const shifts: unknown = await page.evaluate(
                (): unknown => Reflect.get(window, 'layoutShifts') as unknown
            )
            // The watch of the init script ran: no list would read as no shift.
            expect(Array.isArray(shifts)).toBe(true)
            const values = Array.isArray(shifts) ? (shifts as unknown[]) : []
            expect(values.every((value) => typeof value === 'number')).toBe(true)
            const total = (values as number[]).reduce((sum, value) => sum + value, 0)
            expect(total).toBeLessThanOrEqual(0.02)
        } finally {
            await context.close()
        }
    })

    test('at 1920 px the maximized local graph still covers the screen', async () => {
        const context = await desktop(1920)
        try {
            const page = await context.newPage()
            await visit(page, canonicalPath(WITH_OUTLINE))
            await openGraph(page)
            await page.locator('[data-local-graph] [data-graph-fullscreen]').click()
            await page.waitForFunction(() => {
                const view = document.querySelector('[data-local-graph] .local-graph-view')
                return (
                    view !== null &&
                    (document.fullscreenElement === view ||
                        view.hasAttribute('data-graph-maximized'))
                )
            })
            await page.evaluate(
                () =>
                    new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
            )
            const cover = await page.evaluate(() => {
                const view = document.querySelector('[data-local-graph] .local-graph-view')
                const stage = view?.querySelector('.local-graph-stage')
                const rect = view?.getBoundingClientRect()
                return {
                    view: [rect?.left, rect?.top, rect?.width, rect?.height],
                    // The page beside its scroll bar, as on main.
                    screen: [
                        0,
                        0,
                        document.documentElement.getBoundingClientRect().width,
                        window.innerHeight
                    ],
                    stage: stage?.getBoundingClientRect().height ?? 0
                }
            })
            expect(cover.view).toEqual(cover.screen)
            expect(cover.stage).toBeGreaterThan(stageOf(1920))
        } finally {
            await context.close()
        }
    })
})
