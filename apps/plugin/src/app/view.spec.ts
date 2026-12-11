import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { Window } from 'happy-dom'
import { NO_CHOICES } from '../publishing/center.ts'
import type { PublicationPlan } from '../publishing/plan.ts'
import type { PublicationReport, StoredPlan } from '../publishing/tool.ts'
import type { CenterState, PublicationCenter, Report } from './center.ts'
import { NOT_COPIED } from './copy.ts'
import { Measures } from './measures.ts'
import type { PublicationCenterView as View } from './view.ts'

// The text of the report of a run and of the plan of a dry run (issue 196):
// a Copy button copies the text that the view shows, as plain text, and a
// line says that it is copied or why not; the text can be selected with the
// mouse and copied with Ctrl+C. The view runs in a DOM of happy-dom, with a
// stand-in for the `obsidian` module and for its helpers of the DOM
// (`createDiv`, `empty`…), and a fake controller that holds a state. The
// names are invented.

const STYLES = new URL('../../styles.css', import.meta.url)

let window: Window
let document: Document

/** The options of the helpers of Obsidian that the view uses. */
interface DomInfo {
    readonly cls?: string | readonly string[]
    readonly text?: string
    readonly attr?: Readonly<Record<string, string | number | boolean | null>>
    readonly href?: string
    readonly type?: string
    readonly value?: string
    readonly placeholder?: string
    readonly title?: string
}

/** The helpers that Obsidian adds to every element, on the elements of happy-dom. */
function addObsidianHelpers(prototype: object): void {
    function createEl(
        this: HTMLElement,
        tag: string,
        info?: DomInfo | string,
        callback?: (element: HTMLElement) => void
    ): HTMLElement {
        const element = this.ownerDocument.createElement(tag)
        const options: DomInfo = typeof info === 'string' ? { cls: info } : (info ?? {})
        if (options.cls !== undefined) {
            element.className =
                typeof options.cls === 'string' ? options.cls : options.cls.join(' ')
        }
        if (options.text !== undefined) {
            element.textContent = options.text
        }
        for (const [name, value] of Object.entries(options.attr ?? {})) {
            if (value !== null && value !== false) {
                element.setAttribute(name, String(value))
            }
        }
        for (const name of ['href', 'type', 'value', 'placeholder', 'title'] as const) {
            const value = options[name]
            if (value !== undefined) {
                element.setAttribute(name, value)
            }
        }
        this.append(element)
        callback?.(element)
        return element
    }
    const helpers: Record<string, unknown> = {
        createEl,
        createDiv(this: HTMLElement, info?: DomInfo | string) {
            return createEl.call(this, 'div', info)
        },
        createSpan(this: HTMLElement, info?: DomInfo | string) {
            return createEl.call(this, 'span', info)
        },
        empty(this: HTMLElement) {
            this.replaceChildren()
        },
        setText(this: HTMLElement, text: string) {
            this.textContent = text
        },
        appendText(this: HTMLElement, text: string) {
            this.append(text)
        },
        addClass(this: HTMLElement, ...names: string[]) {
            this.classList.add(...names)
        },
        removeClass(this: HTMLElement, ...names: string[]) {
            this.classList.remove(...names)
        },
        toggleClass(this: HTMLElement, name: string, on: boolean) {
            this.classList.toggle(name, on)
        },
        hasClass(this: HTMLElement, name: string) {
            return this.classList.contains(name)
        },
        setAttr(this: HTMLElement, name: string, value: string) {
            this.setAttribute(name, value)
        }
    }
    for (const [name, value] of Object.entries(helpers)) {
        Object.defineProperty(prototype, name, { value, configurable: true, writable: true })
    }
}

/** How many times the view asked Obsidian to save its layout (where the open tab is kept). */
let layoutSaves = 0

class ItemView {
    readonly app = {
        workspace: {
            requestSaveLayout: () => {
                layoutSaves += 1
            }
        }
    }
    readonly contentEl: HTMLElement
    constructor(readonly leaf: unknown) {
        this.contentEl = document.createElement('div')
        document.body.append(this.contentEl)
    }
    getState(): Record<string, unknown> {
        return {}
    }
    setState(): Promise<void> {
        return Promise.resolve()
    }
    registerDomEvent(element: HTMLElement, type: string, listener: () => void): void {
        element.addEventListener(type, listener)
    }
    registerInterval(id: number): number {
        return id
    }
}

/** A class of `obsidian` that these tests never reach. */
class Unused {
    readonly stub = true
}

let PublicationCenterView: typeof View

beforeAll(async () => {
    await mock.module('obsidian', () => ({
        AbstractInputSuggest: Unused,
        FuzzySuggestModal: Unused,
        ItemView,
        Menu: Unused,
        Modal: Unused,
        Notice: Unused,
        Setting: Unused,
        setIcon: () => undefined
    }))
    ;({ PublicationCenterView } = await import('./view.ts'))
})

/** What a test writes into the clipboard, and whether the clipboard refuses. */
interface FakeClipboard {
    readonly written: string[]
    refuse: boolean
    writeText(text: string): Promise<void>
}

let clipboard: FakeClipboard

beforeEach(() => {
    layoutSaves = 0
    window = new Window({ url: 'https://vault.example/' })
    document = window.document as unknown as Document
    const globals = globalThis as Record<string, unknown>
    const own = window as unknown as Record<string, unknown>
    for (const name of [
        'window',
        'document',
        'Node',
        'Element',
        'HTMLElement',
        'requestAnimationFrame',
        'cancelAnimationFrame'
    ]) {
        globals[name] = name === 'window' ? window : own[name]
    }
    addObsidianHelpers(window.HTMLElement.prototype)
    clipboard = {
        written: [],
        refuse: false,
        writeText(text: string): Promise<void> {
            if (this.refuse) {
                return Promise.reject(new Error('Document is not focused.'))
            }
            this.written.push(text)
            return Promise.resolve()
        }
    }
    Object.defineProperty(window.navigator, 'clipboard', { value: clipboard, configurable: true })
})

afterEach(async () => {
    await window.happyDOM.close()
})

const NO_PLAN: PublicationPlan = {
    edits: [],
    forcedRemove: [],
    guardedAttachments: [],
    move: [],
    publish: [],
    update: [],
    remove: []
}

const NO_REPORT: PublicationReport = {
    attachmentsDeleted: [],
    attachmentsRemoved: [],
    attachmentsUploaded: [],
    failed: [],
    forcedRemoved: [],
    moved: [],
    originalsNotVerified: [],
    propertyRemoved: [],
    propertySet: [],
    published: [],
    removed: [],
    skipped: [],
    updated: [],
    warnings: []
}

const REPORT: Report = {
    kind: 'publication',
    report: {
        ...NO_REPORT,
        published: ['Garden/Alpha.md'],
        removed: ['Old/Beta.md'],
        warnings: [{ path: 'Garden/Gamma.md', message: 'an image is missing' }]
    },
    addresses: [{ path: 'Garden/Alpha.md', url: 'https://notes.example/Garden/Alpha' }]
}

const DRY_RUN: StoredPlan = {
    id: 'plan-1',
    plan: { ...NO_PLAN, publish: ['Garden/Alpha.md'], update: ['Garden/Gamma.md'] },
    attachmentsRemoved: [],
    offline: false,
    listsNotRefreshed: [],
    listsNotRefreshedReasons: [],
    liveQueries: [],
    tooLarge: [],
    withheldCards: [],
    heldCanvases: [],
    configurationChanged: false,
    listsRefreshed: [],
    refreshProblems: []
}

/** A controller that holds a state: what the view reads to render. */
class FakeCenter {
    state: CenterState
    readonly #listeners = new Set<() => void>()
    constructor(state: Partial<CenterState>) {
        this.state = { activity: 'idle', log: [], choices: NO_CHOICES, ...state }
    }
    acknowledge(): void {}
    subscribe(listener: () => void): () => void {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }
    plan(): undefined {
        return undefined
    }
    label(): string {
        return 'Nothing to publish'
    }
    rowsInProgress(): { removing: Set<string>; publishing: Set<string>; failed: Set<string> } {
        return { removing: new Set(), publishing: new Set(), failed: new Set() }
    }
    filterChoice(): undefined {
        return undefined
    }
    closeReport(): void {}
    /** A new state, as the controller sets one: the view renders at the next frame. */
    set(change: Partial<CenterState>): void {
        this.state = { ...this.state, ...change }
        for (const listener of this.#listeners) {
            listener()
        }
    }
}

function hostOf(center: FakeCenter): ConstructorParameters<typeof View>[1] {
    return {
        center: center as unknown as PublicationCenter,
        measures: new Measures(),
        takeOpenStart: () => undefined,
        openSettings: () => undefined,
        confirmUnlock: () => undefined,
        confirmState: () => undefined
    }
}

async function openView(state: Partial<CenterState>): Promise<{ view: View; center: FakeCenter }> {
    const center = new FakeCenter(state)
    const view = new PublicationCenterView({} as never, hostOf(center))
    await view.onOpen()
    return { view, center }
}

function one(selector: string): HTMLElement {
    const found = document.querySelector(selector)
    if (!(found instanceof window.HTMLElement)) {
        throw new Error(`no element ${selector}`)
    }
    return found
}

/** The end of the work that a click started: the write of the clipboard and its line. */
async function settled(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
}

/** The next frame of the window: the render of a change of the state. */
async function nextFrame(): Promise<void> {
    await new Promise((resolve) => window.requestAnimationFrame(resolve))
}

describe('the copy of the report of a run (issue 196)', () => {
    test('the Copy button copies the exact text of the report, then says so', async () => {
        await openView({ report: REPORT })
        const button = one('.vault-publish-report button.vault-publish-copy')
        expect(button.textContent).toBe('Copy')
        button.click()
        await settled()
        expect(clipboard.written).toEqual([
            [
                'Publication report',
                'Published, updated and moved: 1 (live after the next build)',
                'Garden/Alpha.md',
                'Removed: 1',
                'Old/Beta.md',
                'Warnings: 1',
                'Garden/Gamma.md: an image is missing'
            ].join('\n')
        ])
        expect(one('.vault-publish-report .vault-publish-copied').textContent).toBe(
            'Copied the report as text.'
        )
    })

    test('a clipboard that refuses gives a plain line, and its text goes to the console only', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await openView({ report: REPORT })
            clipboard.refuse = true
            one('.vault-publish-report button.vault-publish-copy').click()
            await settled()
            const line = one('.vault-publish-report .vault-publish-copied').textContent
            expect(line).toBe(NOT_COPIED)
            expect(line).not.toContain('focused')
            expect(String(warn.mock.calls[0]?.[0])).toContain('Document is not focused.')
        } finally {
            warn.mockRestore()
        }
    })

    test('the button has a name for a screen reader, and its line is read', async () => {
        await openView({ report: REPORT })
        const button = one('.vault-publish-report button.vault-publish-copy')
        // A real button: Enter and Space click it, and it is in the order of the Tab key.
        expect(button.tagName).toBe('BUTTON')
        expect(button.getAttribute('type')).toBe('button')
        expect(button.getAttribute('aria-label')).toBe('Copy the report as text')
        const line = one('.vault-publish-report .vault-publish-copied')
        expect(line.getAttribute('role')).toBe('status')
        expect(line.getAttribute('aria-live')).toBe('polite')
    })

    test('the text of the report can be selected: the styles of the center take back the selection of Obsidian', async () => {
        // Obsidian makes the text of its interface unselectable on its body.
        const obsidian = document.createElement('style')
        obsidian.textContent = 'body { user-select: none; -webkit-user-select: none; }'
        const plugin = document.createElement('style')
        plugin.textContent = await readFile(STYLES, 'utf8')
        document.head.append(obsidian, plugin)
        await openView({ report: REPORT, dryRun: DRY_RUN })
        for (const selector of ['.vault-publish-report', '.vault-publish-dry-run']) {
            const panel = one(selector)
            expect(window.getComputedStyle(panel as never).userSelect).toBe('text')
            for (const element of Array.from(panel.querySelectorAll('*'))) {
                if (element.tagName !== 'BUTTON') {
                    expect(window.getComputedStyle(element as never).userSelect).not.toBe('none')
                }
            }
        }
    })

    test('no style of the center blocks a selection, but on its buttons', async () => {
        const css = await readFile(STYLES, 'utf8')
        for (const [, selector] of css.matchAll(/([^{}]+)\{[^}]*user-select:\s*none/gu)) {
            for (const one of (selector ?? '').split(',')) {
                expect(one.trim()).toMatch(/ button$/u)
            }
        }
    })

    test('a render with the same report keeps it as it is, so a selection stays', async () => {
        const { center } = await openView({ report: REPORT })
        const before = one('.vault-publish-report')
        center.set({ checkedAt: new Date(0) })
        await nextFrame()
        expect(one('.vault-publish-report')).toBe(before)
        center.set({ report: { ...REPORT, addresses: [] } })
        await nextFrame()
        expect(one('.vault-publish-report')).not.toBe(before)
    })
})

describe('the copy of the plan of a dry run (issue 196)', () => {
    test('the Copy button copies the whole plan, its closed parts included', async () => {
        await openView({ dryRun: DRY_RUN })
        one('.vault-publish-dry-run button.vault-publish-copy').click()
        await settled()
        expect(clipboard.written).toEqual([
            [
                'Dry run: Publish: 1 new, 1 update. Nothing was published.',
                'New: 1',
                'Garden/Alpha.md',
                'Updates: 1',
                'Garden/Gamma.md'
            ].join('\n')
        ])
        expect(one('.vault-publish-dry-run .vault-publish-copied').textContent).toBe(
            'Copied the plan as text.'
        )
        expect(
            one('.vault-publish-dry-run button.vault-publish-copy').getAttribute('aria-label')
        ).toBe('Copy the plan as text')
    })
})

const LOG = [
    { time: '10:00', text: 'Check started' },
    { time: '10:01', text: 'Check done: 3 notes to publish' },
    { time: '10:02', text: 'Publication done' }
]

/** A key of the keyboard on an element: it bubbles, as in the window of Obsidian. */
function press(target: Element, key: string): void {
    target.dispatchEvent(
        new window.KeyboardEvent('keydown', { key, bubbles: true }) as unknown as Event
    )
}

function tabOf(name: string): HTMLElement {
    const found = Array.from(document.querySelectorAll('[role="tab"].vault-publish-page-tab')).find(
        (tab) => tab.textContent === name
    )
    if (!(found instanceof window.HTMLElement)) {
        throw new Error(`no tab ${name}`)
    }
    return found
}

describe('the tabs of the publication center (issues 242 and 243)', () => {
    test('the tabs are Publish, then Log; Publish is selected and shown by default', async () => {
        await openView({ log: LOG })
        const tabs = Array.from(document.querySelectorAll('.vault-publish-page-tab'))
        expect(tabs.map((tab) => tab.textContent)).toEqual(['Publish', 'Log'])
        expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false'])
        expect(one('.vault-publish-page-publish').hasAttribute('hidden')).toBe(false)
        expect(one('.vault-publish-page-log').hasAttribute('hidden')).toBe(true)
    })

    test('the tabs follow the pattern of tabs of the WAI-ARIA: names, links to their panels', async () => {
        await openView({ log: LOG })
        const list = one('[role="tablist"].vault-publish-pages')
        expect(list.getAttribute('aria-label')).toBe('Publication center')
        for (const [name, page] of [
            ['Publish', 'publish'],
            ['Log', 'log']
        ] as const) {
            const tab = tabOf(name)
            const panel = one(`.vault-publish-page-${page}`)
            expect(panel.getAttribute('role')).toBe('tabpanel')
            expect(tab.getAttribute('aria-controls')).toBe(panel.id)
            expect(panel.getAttribute('aria-labelledby')).toBe(tab.id)
            expect(tab.tagName).toBe('BUTTON')
        }
    })

    test('a click on a tab shows its panel and hides the others', async () => {
        await openView({ log: LOG })
        tabOf('Log').click()
        expect(one('.vault-publish-page-publish').hasAttribute('hidden')).toBe(true)
        expect(one('.vault-publish-page-log').hasAttribute('hidden')).toBe(false)
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        expect(tabOf('Publish').getAttribute('aria-selected')).toBe('false')
    })

    test('the arrow keys, Home and End move between the tabs; only the selected tab is in the Tab order', async () => {
        await openView({ log: LOG })
        expect(tabOf('Publish').getAttribute('tabindex')).toBe('0')
        expect(tabOf('Log').getAttribute('tabindex')).toBe('-1')
        press(tabOf('Publish'), 'ArrowRight')
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        expect(document.activeElement).toBe(tabOf('Log'))
        expect(tabOf('Log').getAttribute('tabindex')).toBe('0')
        expect(tabOf('Publish').getAttribute('tabindex')).toBe('-1')
        // From the last tab, the right arrow goes round to the first.
        press(tabOf('Log'), 'ArrowRight')
        expect(tabOf('Publish').getAttribute('aria-selected')).toBe('true')
        press(tabOf('Publish'), 'ArrowLeft')
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        press(tabOf('Log'), 'Home')
        expect(tabOf('Publish').getAttribute('aria-selected')).toBe('true')
        press(tabOf('Publish'), 'End')
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        expect(document.activeElement).toBe(tabOf('Log'))
    })

    test('a tab shows the same after a redraw of the view', async () => {
        const { center } = await openView({ log: LOG })
        tabOf('Log').click()
        center.set({ checkedAt: new Date(0) })
        await nextFrame()
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        expect(one('.vault-publish-page-log').hasAttribute('hidden')).toBe(false)
    })

    test('the open tab is part of the state that Obsidian keeps, and comes back after a reload', async () => {
        const first = await openView({ log: LOG })
        expect(first.view.getState()).toMatchObject({ tab: 'publish' })
        const saves = layoutSaves
        tabOf('Log').click()
        expect(layoutSaves).toBe(saves + 1)
        const kept = first.view.getState()
        expect(kept).toMatchObject({ tab: 'log' })
        document.body.replaceChildren()
        // The state comes back before the view opens, or after it.
        const before = new PublicationCenterView({} as never, hostOf(new FakeCenter({ log: LOG })))
        await before.setState(kept, {} as never)
        await before.onOpen()
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        document.body.replaceChildren()
        const after = await openView({ log: LOG })
        await after.view.setState(kept, {} as never)
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        expect(one('.vault-publish-page-log').hasAttribute('hidden')).toBe(false)
        // A state that no tab knows keeps the main tab.
        document.body.replaceChildren()
        const odd = await openView({ log: LOG })
        await odd.view.setState({ tab: 'elsewhere' }, {} as never)
        expect(tabOf('Publish').getAttribute('aria-selected')).toBe('true')
    })
})

describe('the Log tab (issue 242)', () => {
    test('the Publish tab has no run log; the Log tab lists the lines newest first, with their time', async () => {
        await openView({ log: LOG })
        const publish = one('.vault-publish-page-publish')
        for (const line of LOG) {
            expect(publish.textContent).not.toContain(line.text)
        }
        expect(publish.textContent).not.toContain('Run log')
        const lines = Array.from(
            document.querySelectorAll('.vault-publish-page-log .vault-publish-log-line')
        )
        expect(lines.map((line) => line.textContent)).toEqual([
            '10:02 Publication done',
            '10:01 Check done: 3 notes to publish',
            '10:00 Check started'
        ])
    })

    test('an empty log says so in plain words', async () => {
        await openView({ log: [] })
        expect(one('.vault-publish-page-log').textContent).toContain('Nothing ran yet.')
    })

    test('the Copy button copies the lines as they show, then says so', async () => {
        await openView({ log: LOG })
        one('.vault-publish-page-log button.vault-publish-copy').click()
        await settled()
        expect(clipboard.written).toEqual([
            [
                '10:02 Publication done',
                '10:01 Check done: 3 notes to publish',
                '10:00 Check started'
            ].join('\n')
        ])
        expect(one('.vault-publish-page-log .vault-publish-copied').textContent).toBe(
            'Copied the run log as text.'
        )
        expect(
            one('.vault-publish-page-log button.vault-publish-copy').getAttribute('aria-label')
        ).toBe('Copy the run log as text')
    })

    test('the text of the log can be selected: the styles of the center take back the selection', async () => {
        const obsidian = document.createElement('style')
        obsidian.textContent = 'body { user-select: none; -webkit-user-select: none; }'
        const plugin = document.createElement('style')
        plugin.textContent = await readFile(STYLES, 'utf8')
        document.head.append(obsidian, plugin)
        await openView({ log: LOG })
        const panel = one('.vault-publish-page-log .vault-publish-log')
        expect(window.getComputedStyle(panel as never).userSelect).toBe('text')
        for (const element of Array.from(panel.querySelectorAll('.vault-publish-log-line'))) {
            expect(window.getComputedStyle(element as never).userSelect).not.toBe('none')
        }
    })

    test('the Log tab has no unread mark when a line arrives', async () => {
        const { center } = await openView({ log: LOG })
        center.set({ log: [...LOG, { time: '10:03', text: 'Check started' }] })
        await nextFrame()
        expect(tabOf('Log').textContent).toBe('Log')
        expect(tabOf('Log').querySelector('*')).toBeNull()
    })

    test('a line that arrives changes nothing in the Publish tab', async () => {
        const { center } = await openView({ log: LOG })
        const before = one('.vault-publish-page-publish').innerHTML
        center.set({ log: [...LOG, { time: '10:03', text: 'Check started' }] })
        await nextFrame()
        expect(one('.vault-publish-page-publish').innerHTML).toBe(before)
        expect(document.querySelectorAll('.vault-publish-log-line').length).toBe(4)
    })

    test('a render with the same log keeps its text as it is, so a selection stays', async () => {
        const { center } = await openView({ log: LOG })
        const before = one('.vault-publish-page-log .vault-publish-log-line')
        center.set({ checkedAt: new Date(0) })
        await nextFrame()
        expect(one('.vault-publish-page-log .vault-publish-log-line')).toBe(before)
    })
})
