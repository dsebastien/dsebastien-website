import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright-core'
import { launchChrome } from '@dsebastien-website/testing'
import type { Choices, NO_CHOICES } from '../publishing/center.ts'
import type { PublicationQueue } from '../publishing/queue.ts'
import type { CenterState, PublicationCenter } from './center.ts'
import type { Measures } from './measures.ts'
import type { PublicationCenterView } from './view.ts'

// The scroll of a list of the publication center (issue 238), in the
// installed Chrome: a real layout, a real wheel and a real focus. The real
// view is bundled with Bun, with the stand-ins of `src/test-support` for the
// `obsidian` module and the Node modules, and runs on a fake controller with
// a long New list of invented notes in nested folders. After a tick, the box
// keeps the focus; each redraw gives the focus back to it, and that must
// never scroll the list: the list moves both ways under the wheel, reaches
// the top, and keeps its place when the state is drawn again.

const APP = fileURLToPath(new URL('.', import.meta.url))
const SUPPORT = fileURLToPath(new URL('../test-support/', import.meta.url))
const STYLES = fileURLToPath(new URL('../../styles.css', import.meta.url))
/**
 * The bundle and the page come from this origin, which the test serves
 * itself: an https address, so the page is secure and has `crypto.randomUUID`.
 */
const ORIGIN = 'https://notes.example'

/** What the page gets from the bundle: the view and what a test needs to make it. */
interface ViewModules {
    readonly PublicationCenterView: typeof PublicationCenterView
    readonly Measures: typeof Measures
    readonly NO_CHOICES: typeof NO_CHOICES
}

/** The window of the page, with the bundle and the fake controller. */
interface TestWindow {
    viewModules: ViewModules
    redraw: () => void
    /** The focused element before a redraw, to prove that the redraw made the rows again. */
    focusedBefore?: Element | null
}

/** The parts of the app of Obsidian that the view reads in these tests. */
interface FakeApp {
    readonly workspace: { requestSaveLayout(): void }
    readonly vault: {
        getFileByPath(path: string): null
        getFolderByPath(path: string): { path: string }
        getAllFolders(): never[]
        getFiles(): never[]
        on(): object
    }
    readonly metadataCache: { getFileCache(): undefined; on(): object }
    loadLocalStorage(key: string): null
    saveLocalStorage(key: string, data: unknown): void
}

/** A leaf of Obsidian: it gives the view its app. */
interface FakeLeaf {
    readonly app: FakeApp
}

/** The page: the view fills the window, as in a pane of Obsidian. */
const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><style>
body { margin: 0; font: 15px/1.4 sans-serif }
.workspace-leaf-content { height: 100vh; display: flex; flex-direction: column }
.view-content { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px; box-sizing: border-box }
</style></head><body>
<script type="module">import * as modules from '/view.js'; window.viewModules = modules</script>
</body></html>`

/** The entry of the bundle: a file that exists in memory only, next to the view. */
const ENTRY = `${APP}view-scroll-entry.ts`

let browser: Browser | undefined
let bundle = ''
let page: Page
/** The errors of the page of the test that runs. */
let pageErrors: string[] = []

beforeAll(async () => {
    const built = await Bun.build({
        entrypoints: [ENTRY],
        files: {
            [ENTRY]: [
                "export { PublicationCenterView } from './view.ts'",
                "export { Measures } from './measures.ts'",
                "export { NO_CHOICES } from '../publishing/center.ts'"
            ].join('\n')
        },
        target: 'browser',
        format: 'esm',
        // A module of Node names the system when it loads; a browser has no `process`.
        define: { 'process.platform': JSON.stringify('browser') },
        throw: true,
        plugins: [
            {
                name: 'stand-ins',
                setup(build) {
                    build.onResolve({ filter: /^obsidian$/u }, () => ({
                        path: `${SUPPORT}obsidian-in-chrome.ts`
                    }))
                    build.onResolve({ filter: /^node:/u }, () => ({
                        path: `${SUPPORT}node-in-chrome.ts`
                    }))
                }
            }
        ]
    })
    const [output] = built.outputs
    if (output === undefined) {
        throw new Error('the bundle of the view is empty')
    }
    bundle = await output.text()
    browser = await launchChrome()
}, 60_000)

afterAll(async () => {
    await browser?.close()
})

/**
 * Mounts the view in the page on a fake controller, and shows the New list.
 * It runs in the page: it uses nothing of this file but its argument.
 */
function mount(notes: readonly string[]): Promise<void> {
    const testWindow = window as unknown as TestWindow
    const {
        PublicationCenterView: View,
        Measures: MeasuresOf,
        NO_CHOICES: noChoices
    } = testWindow.viewModules
    const queueOf = (): PublicationQueue => ({
        behind: 0,
        changed: [],
        counts: { changed: 0, new: notes.length, toRemove: 0, unchanged: 0 },
        missing: [],
        movedEdited: [],
        new: [...notes],
        olderThanPublished: [],
        pairings: [],
        proposals: [],
        renamed: [],
        technicalUpdates: [],
        tooLarge: [],
        toRemove: [],
        unchanged: [],
        unpublished: [],
        unpublishedUnderGuard: []
    })
    const listeners = new Set<() => void>()
    const center = {
        state: {
            activity: 'idle',
            log: [],
            history: [],
            choices: noChoices,
            queue: queueOf(),
            checkedAt: new Date(Date.UTC(2031, 3, 1, 8, 0))
        } as CenterState,
        set(change: Partial<CenterState>): void {
            center.state = { ...center.state, ...change }
            for (const listener of listeners) {
                listener()
            }
        },
        subscribe(listener: () => void): () => void {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        acknowledge(): void {},
        // No note changes in these tests (issue 213).
        onNoteChanged: (): (() => void) => () => undefined,
        askNoteTypes: (): Promise<void> => Promise.resolve(),
        plan: (): undefined => undefined,
        label: (): string => 'Nothing to publish',
        rowsInProgress: () => ({ removing: new Set(), publishing: new Set(), failed: new Set() }),
        filterChoice: (): undefined => undefined,
        folderChoice: (folder: string) => ({ action: 'deny', folder, enabled: true }),
        noteTypeOf: (): undefined => undefined,
        noteTypeList: (): never[] => [],
        isExcluded: (): boolean => false,
        choose(change: (queue: PublicationQueue, choices: Choices) => Choices): void {
            const { queue } = center.state
            if (queue !== undefined) {
                center.set({ choices: change(queue, center.state.choices) })
            }
        }
    }
    // A check that ends again: a new state with the same lists.
    testWindow.redraw = () => {
        center.set({ queue: queueOf() })
    }
    const app: FakeApp = {
        workspace: { requestSaveLayout(): void {} },
        vault: {
            getFileByPath: (): null => null,
            getFolderByPath: (path: string) => ({ path }),
            getAllFolders: (): never[] => [],
            getFiles: (): never[] => [],
            on: () => ({})
        },
        metadataCache: { getFileCache: (): undefined => undefined, on: () => ({}) },
        loadLocalStorage: (): null => null,
        saveLocalStorage(): void {}
    }
    const leaf: FakeLeaf = { app }
    const view = new View(leaf as unknown as ConstructorParameters<typeof View>[0], {
        center: center as unknown as PublicationCenter,
        measures: new MeasuresOf(),
        takeOpenStart: () => undefined,
        openSettings: () => undefined,
        confirmUnlock: () => undefined,
        confirmState: () => undefined
    })
    return view.onOpen()
}

/** The invented New list: 12 folders of 3 subfolders of 4 notes, 144 notes. */
const NOTES = Array.from({ length: 12 }, (_, f) =>
    Array.from({ length: 3 }, (_, s) =>
        Array.from(
            { length: 4 },
            (_, n) => `Garden ${String(f)}/Bed ${String(s)}/Seedling ${[f, s, n].join('-')}.md`
        )
    )
).flat(2)

beforeEach(async () => {
    if (browser === undefined) {
        throw new Error('no browser')
    }
    page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
    pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.route(`${ORIGIN}/**`, (route) => {
        const { pathname } = new URL(route.request().url())
        return pathname === '/view.js'
            ? route.fulfill({ contentType: 'text/javascript', body: bundle })
            : route.fulfill({ contentType: 'text/html', body: PAGE })
    })
    await page.goto(`${ORIGIN}/`)
    await page.addStyleTag({ path: STYLES })
    await page.waitForFunction(() => 'viewModules' in window)
    await page.evaluate(mount, NOTES)
    await page.getByRole('tab', { name: /^New\b/u }).click()
    await settled()
    expect(pageErrors).toEqual([])
}, 30_000)

afterEach(async () => {
    await page.close()
    expect(pageErrors).toEqual([])
})

/** The scroll position of the list, in pixels. */
function scrollTop(): Promise<number> {
    return page.evaluate(
        () => document.querySelector('.vault-publish-scroller')?.scrollTop ?? Number.NaN
    )
}

/**
 * Waits until the list stops moving: the same position for three frames, in
 * at most FRAME_LIMIT frames. It fails at once when the page has no list.
 */
async function settled(): Promise<void> {
    await page.evaluate(async (limit) => {
        const scroller = document.querySelector('.vault-publish-scroller')
        if (scroller === null) {
            throw new Error('settled: the page shows no list')
        }
        const frame = (): Promise<unknown> => new Promise(requestAnimationFrame)
        let last = Number.NaN
        let same = 0
        for (let frames = 0; same < 3; frames++) {
            if (frames === limit) {
                throw new Error(`settled: the list still moves after ${String(limit)} frames`)
            }
            await frame()
            const top = scroller.scrollTop
            same = top === last ? same + 1 : 0
            last = top
        }
    }, FRAME_LIMIT)
}

/** The most frames that a wait for a still list takes, about 4 s at 60 frames a second. */
const FRAME_LIMIT = 240

/** Turns the wheel over the list, in steps of 100 px, and gives the position after each step. */
async function wheel(steps: number, deltaY: 100 | -100): Promise<number[]> {
    const box = await page.locator('.vault-publish-scroller').boundingBox()
    if (box === null) {
        throw new Error('the list is not shown')
    }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const positions: number[] = []
    for (let step = 0; step < steps; step++) {
        await page.mouse.wheel(0, deltaY)
        await settled()
        positions.push(await scrollTop())
    }
    return positions
}

/** The data-focus key of the element that has the focus, or `undefined`. */
function focused(): Promise<string | undefined> {
    return page.evaluate(() => document.activeElement?.getAttribute('data-focus') ?? undefined)
}

/**
 * Ticks, with the mouse, the box of the first note that shows at least two
 * lines under the top of the list: the click moves nothing, and the box keeps
 * the focus.
 */
async function tickANote(): Promise<void> {
    const point = await page.evaluate(() => {
        const scroller = document.querySelector('.vault-publish-scroller')
        const top = (scroller?.getBoundingClientRect().top ?? 0) + 60
        const boxes = document.querySelectorAll(
            '.vault-publish-row:not(.vault-publish-folder) input[type=checkbox]'
        )
        for (const box of boxes) {
            const rect = box.getBoundingClientRect()
            if (rect.top >= top) {
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
            }
        }
        return undefined
    })
    if (point === undefined) {
        throw new Error('no box of a note shows')
    }
    await page.mouse.click(point.x, point.y)
    await settled()
    expect(await focused()).toMatch(/^box\n/u)
}

/**
 * The moves of the list, step by step, from a position: each one is above
 * zero when the list went down, under zero when it went up, zero when it
 * stayed in place.
 */
function movesOf(start: number, positions: readonly number[]): number[] {
    return positions.map((position, step) => position - (positions[step - 1] ?? start))
}

/** True when the focused element is above the visible part of the list. */
function focusIsAboveTheList(): Promise<boolean> {
    return page.evaluate(() => {
        const scroller = document.querySelector('.vault-publish-scroller')
        const active = document.activeElement
        return (
            scroller !== null &&
            active !== null &&
            active.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top
        )
    })
}

describe('the scroll of a list of the publication center (issue 238)', () => {
    test('after a tick, the wheel moves the list down and up, to the top', async () => {
        const start = (await wheel(10, 100)).at(-1) ?? 0
        await tickANote()
        const ticked = await scrollTop()
        expect(ticked).toBe(start)
        const down = await wheel(5, 100)
        expect(movesOf(ticked, down).filter((move) => move <= 0)).toEqual([])
        const up = await wheel(30, -100)
        const top = up.indexOf(0)
        expect(top).toBeGreaterThan(0)
        const lastDown = down.at(-1) ?? 0
        expect(movesOf(lastDown, up.slice(0, top + 1)).filter((move) => move >= 0)).toEqual([])
    }, 30_000)

    test('after a tick, a redraw of the state keeps the place of the list', async () => {
        await wheel(6, 100)
        await tickANote()
        const ticked = await scrollTop()
        // The box leaves the top of the list, but it is still drawn and keeps the focus.
        const down = await wheel(3, 100)
        expect(movesOf(ticked, down).filter((move) => move <= 0)).toEqual([])
        expect(await focused()).toMatch(/^box\n/u)
        expect(await focusIsAboveTheList()).toBe(true)
        const before = await scrollTop()
        await page.evaluate(() => {
            const testWindow = window as unknown as TestWindow
            testWindow.focusedBefore = document.activeElement
            testWindow.redraw()
        })
        await settled()
        expect(await scrollTop()).toBe(before)
        // The redraw made the rows again: the focus is on a new box of the same note.
        expect(await focused()).toMatch(/^box\n/u)
        const redrawn = await page.evaluate(() => {
            const testWindow = window as unknown as TestWindow
            return (
                testWindow.focusedBefore instanceof HTMLElement &&
                !testWindow.focusedBefore.isConnected &&
                document.activeElement !== testWindow.focusedBefore
            )
        })
        expect(redrawn).toBe(true)
    }, 30_000)
})
