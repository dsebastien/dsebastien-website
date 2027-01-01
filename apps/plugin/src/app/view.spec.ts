import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { Window } from 'happy-dom'
import { NO_CHOICES } from '../publishing/center.ts'
import type { Choices, NoteChanges } from '../publishing/center.ts'
import type { PublicationQueue } from '../publishing/queue.ts'
import type { PublicationReport } from '../publishing/tool.ts'
import type { CenterState, PublicationCenter, Report } from './center.ts'
import { CHANGES_NOT_SHOWN } from './center.ts'
import { NOT_COPIED } from './copy.ts'
import { Measures } from './measures.ts'
import { LIST_LAYOUT_KEY } from './settings.ts'
import type {
    confirmExclusion as ConfirmExclusion,
    NeverPublishedModal as NeverModal,
    PublicationCenterView as View
} from './view.ts'
import type { ExclusionAction, ExclusionReview } from './center.ts'
import type { LogGroup } from './log-history.ts'

// The text of the report of a run (issue 196):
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

/** The notes that the view opened in Obsidian, in order. */
let openedNotes: string[] = []

class ItemView {
    readonly app = {
        workspace: {
            requestSaveLayout: () => {
                layoutSaves += 1
            },
            getLeaf: () => ({
                openFile: (file: { path: string }) => {
                    openedNotes.push(file.path)
                    return Promise.resolve()
                }
            })
        },
        metadataCache: {
            on: (name: string, handler: () => void) => {
                if (name === 'changed') {
                    cacheChanged.add(handler)
                }
                return { name, handler }
            },
            offref: (ref: { handler: () => void }) => {
                cacheChanged.delete(ref.handler)
            },
            getFileCache: (file: { path: string }) => {
                cacheLookups += 1
                return CHIP_CACHE.get(file.path)
            }
        },
        vault: {
            // Every way to read the text of a note: a filter never calls one (issue 248).
            read: () => countRead(),
            cachedRead: () => countRead(),
            readBinary: () => countRead(),
            getFileByPath: (path: string) => (CHIP_CACHE.has(path) ? { path } : null),
            getMarkdownFiles: () => [...CHIP_CACHE.keys()].map((path) => ({ path })),
            getAllFolders: () => [{ path: 'Garden' }, { path: 'Garden/Herbs' }, { path: 'Shed' }],
            on: () => ({}),
            getFiles: () => {
                vaultListings += 1
                return VAULT_FILES.map((path) => ({ path }))
            },
            getFolderByPath: (path: string) => ({ path })
        },
        loadLocalStorage: (key: string): unknown => localValues.get(key) ?? null,
        saveLocalStorage: (key: string, data: unknown): void => {
            localValues.set(key, data)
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
    registerEvent(): void {}
}

/** The files of the fake vault: the tests of the name patterns change them (issue 262). */
/** How many times the view listed the files of the fake vault. */
let vaultListings = 0

const VAULT_FILES = ['Garden/Plan.canvas', 'Garden/Alpha.md']

/** What the metadata cache of the fake Obsidian holds, by path: set by the tests of the filter chips. */
const CHIP_CACHE = new Map<
    string,
    { tags?: { tag: string }[]; frontmatter?: Record<string, unknown> }
>()
/** The lookups of the metadata cache, and the reads of a note, since the start of the test. */
/** What the Starter Kit would answer for notes that the index has no type for. */
const STARTER_KIT_TYPES = new Map<string, { name: string; displayName: string }>()
/** The listeners of the event "changed" of the metadata cache. */
const cacheChanged = new Set<() => void>()
const CHIP_TYPES = new Map<string, { name: string; displayName: string }>()
let cacheLookups = 0
let fileReads = 0

function countRead(): never {
    fileReads += 1
    throw new Error('a filter must read no file')
}

/** The local storage of Obsidian on this device: the layout of the lists (issue 235). */
const localValues = new Map<string, unknown>()

/** A class of `obsidian` that these tests never reach. */
class Unused {
    readonly stub = true
}

/** The completions of the fields of the view, as the view makes them. */
let suggests: InputSuggest[] = []

/** The base of a completion of a field: it keeps the field, and the test asks its suggestions. */
class InputSuggest {
    constructor(
        readonly app: unknown,
        readonly inputEl: HTMLInputElement
    ) {
        suggests.push(this)
    }
    close(): void {}
}

/** An item of a menu, as the view sets it. */
interface MenuItem {
    title: string
    warning: boolean
    disabled: boolean
    click: () => void
}

/** The last menu that the view showed. */
let shownMenu: MenuItem[] | undefined

/** A menu of Obsidian: the test reads its items and clicks one. */
class Menu {
    readonly items: MenuItem[] = []
    addItem(make: (item: unknown) => unknown): this {
        const made: MenuItem = {
            title: '',
            warning: false,
            disabled: false,
            click: () => undefined
        }
        const item = {
            setTitle: (title: string) => ((made.title = title), item),
            setIcon: () => item,
            setChecked: () => item,
            setSection: () => item,
            setWarning: (warning: boolean) => ((made.warning = warning), item),
            setDisabled: (disabled: boolean) => ((made.disabled = disabled), item),
            onClick: (click: () => void) => ((made.click = click), item)
        }
        make(item)
        this.items.push(made)
        return this
    }
    addSeparator(): this {
        return this
    }
    showAtMouseEvent(): void {
        shownMenu = this.items
    }
    showAtPosition(): void {
        shownMenu = this.items
    }
}

/** The dialog that the view opened last: its title and its content. */
let openedModal:
    | { readonly title: string; readonly contentEl: HTMLElement; readonly close: () => void }
    | undefined

/** A dialog of Obsidian: its content is an element of the page. */
class Modal {
    readonly contentEl: HTMLElement
    title = ''
    constructor(readonly app: unknown) {
        this.contentEl = document.createElement('div')
    }
    setTitle(title: string): this {
        this.title = title
        return this
    }
    open(): void {
        document.body.append(this.contentEl)
        ;(this as unknown as { onOpen: () => void }).onOpen()
        openedModal = {
            title: this.title,
            contentEl: this.contentEl,
            close: () => {
                this.close()
            }
        }
    }
    /** As in Obsidian: a close by a button, by Escape or by the cross calls `onClose`. */
    close(): void {
        this.contentEl.remove()
        openedModal = undefined
        ;(this as unknown as { onClose?: () => void }).onClose?.()
    }
}

/** The row of a dialog with a button: the buttons that the tests read are plain buttons. */
class Setting {
    constructor(private readonly element: HTMLElement) {}
    addButton(build: (button: Record<string, (...args: never[]) => unknown>) => void): this {
        const button = document.createElement('button')
        const api: Record<string, (...args: never[]) => unknown> = {
            setButtonText: (text: string) => {
                button.textContent = text
                return api
            },
            setCta: () => api,
            setDestructive: () => api,
            onClick: (handler: () => void) => {
                button.addEventListener('click', handler)
                return api
            }
        }
        build(api)
        this.element.append(button)
        return this
    }
}

let PublicationCenterView: typeof View
let confirmExclusion: typeof ConfirmExclusion
let NeverPublishedModal: typeof NeverModal
/** The wait of the view after an edit of a note whose changes are open (issue 213). */
let CHANGES_REREAD_DELAY: number

beforeAll(async () => {
    await mock.module('obsidian', () => ({
        AbstractInputSuggest: InputSuggest,
        FuzzySuggestModal: Unused,
        ItemView,
        Menu,
        Modal,
        Notice: Unused,
        Setting,
        setIcon: () => undefined
    }))
    ;({ PublicationCenterView, confirmExclusion, NeverPublishedModal, CHANGES_REREAD_DELAY } =
        await import('./view.ts'))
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
    openedNotes = []
    cacheLookups = 0
    fileReads = 0
    CHIP_CACHE.clear()
    suggests = []
    CHIP_TYPES.clear()
    cacheChanged.clear()
    STARTER_KIT_TYPES.clear()
    localValues.clear()
    shownMenu = undefined
    openedModal = undefined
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

/** A controller that holds a state: what the view reads to render. */
class FakeCenter {
    state: CenterState
    readonly #listeners = new Set<() => void>()
    constructor(state: Partial<CenterState>) {
        this.state = { activity: 'idle', log: [], history: [], choices: NO_CHOICES, ...state }
    }
    acknowledge(): void {}
    subscribe(listener: () => void): () => void {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }
    /** The plan and the label of the Publish button: nothing to publish by default. */
    counted: unknown = undefined
    labelText = 'Nothing to publish'
    plan(): unknown {
        return this.counted
    }
    label(): string {
        return this.labelText
    }
    rowsInProgress(): { removing: Set<string>; publishing: Set<string>; failed: Set<string> } {
        return { removing: new Set(), publishing: new Set(), failed: new Set() }
    }
    denyChoices(): never[] {
        return []
    }
    filterChoice(): undefined {
        return undefined
    }
    noteTypeOf(path: string): { name: string; displayName: string } | undefined {
        return CHIP_TYPES.get(path)
    }
    /** The questions to the Starter Kit: the types of unpublished notes arrive when they are asked. */
    readonly asked: string[][] = []
    askNoteTypes(paths: readonly string[]): Promise<void> {
        this.asked.push([...paths])
        let found = false
        for (const path of paths) {
            const type = STARTER_KIT_TYPES.get(path)
            if (type !== undefined && !CHIP_TYPES.has(path)) {
                CHIP_TYPES.set(path, type)
                found = true
            }
        }
        if (found) {
            this.set({})
        }
        return Promise.resolve()
    }
    noteTypeList(): { name: string; displayName: string }[] {
        return [...new Map([...CHIP_TYPES.values()].map((type) => [type.name, type])).values()]
    }
    folderChoice(folder: string): { action: 'deny'; folder: string; enabled: boolean } {
        return { action: 'deny', folder, enabled: true }
    }
    /** The choices of the author, as the controller changes them. */
    choose(change: (queue: PublicationQueue, choices: Choices) => Choices): void {
        const { queue } = this.state
        if (queue !== undefined) {
            this.set({ choices: change(queue, this.state.choices) })
        }
    }
    closeReport(): void {}
    /** The reviews whose dialog the author closed with no confirmation (issue 245). */
    readonly cancelled: unknown[] = []
    reviewCancelled(review: unknown): void {
        this.cancelled.push(review)
    }
    /** The groups of the log that the author removed, and the clears (issue 245). */
    readonly removed: number[] = []
    cleared = 0
    removeLogGroup(id: number): boolean {
        this.removed.push(id)
        return true
    }
    clearLog(): void {
        this.cleared += 1
    }
    /** The clicks on Stop of the refresh of the lists after a run. */
    refreshStops = 0
    stopRefresh(): boolean {
        this.refreshStops += 1
        return true
    }
    /** The clicks on Stop of a deploy. */
    stops = 0
    stopDeploy(): boolean {
        this.stops += 1
        return true
    }
    /** The changes of the topics of the home page, in order (R153). */
    readonly topics: { action: string; tag: string }[] = []
    changeHomeTopic(action: string, tag: string): Promise<void> {
        this.topics.push({ action, tag })
        return Promise.resolve()
    }
    /** The changes of the third-party note types, in order (R179). */
    readonly thirdParty: { action: string; name: string }[] = []
    changeThirdParty(action: string, name: string): Promise<void> {
        this.thirdParty.push({ action, name })
        return Promise.resolve()
    }
    /** The changes of the all-rights-reserved note types, in order (R182). */
    readonly reserved: { action: string; name: string }[] = []
    changeReserved(action: string, name: string): Promise<void> {
        this.reserved.push({ action, name })
        return Promise.resolve()
    }
    /** The properties that the author hides, in order (R218). */
    readonly hidden: string[] = []
    hideProperty(name: string): Promise<void> {
        this.hidden.push(name)
        return Promise.resolve()
    }
    /** The reviews that `reviewSetting` gives back for the dialog, by path: none by default. */
    readonly settingReviews = new Map<string, unknown>()
    /** The reviews that the author confirmed in a dialog, in order. */
    readonly changed: unknown[] = []
    changeSetting(review: unknown): Promise<void> {
        this.changed.push(review)
        return Promise.resolve()
    }
    /** The note types that the last check has, with their counts (R176). */
    typeCounts: { type: { name: string; displayName: string }; count: number }[] = []
    noteTypeCounts(): { type: { name: string; displayName: string }; count: number }[] {
        return this.typeCounts
    }
    noteTypeDisplayName(name: string): string {
        return this.typeCounts.find((one) => one.type.name === name)?.type.displayName ?? name
    }
    /** The requests of the name patterns that the author adds, in order (issue 262). */
    readonly patterns: { action: string; path: string }[] = []
    /** The review that the next add of a pattern gives back for the dialog, when something leaves. */
    patternReview: unknown = undefined
    reviewOrChangeSetting(request: { action: string; path: string }): Promise<unknown> {
        this.patterns.push(request)
        return Promise.resolve(this.patternReview)
    }
    /** The requests of the dialog of a change of a setting, in order. */
    readonly reviewed: { action: string; path: string }[] = []
    reviewSetting(request: { action: string; path: string }): Promise<unknown> {
        this.reviewed.push(request)
        return Promise.resolve(this.settingReviews.get(request.path))
    }
    /** The exclusions of notes that the dialogs asked: the review, then the apply (issue 225). */
    readonly excluded: { action: string; paths: readonly string[] }[] = []
    readonly applied: ExclusionReview[] = []
    /** The notes and canvases that a guard of the author excludes: the one reading of the controller (issue 225). */
    excludedPaths = new Set<string>()
    isExcluded(path: string): boolean {
        return this.excludedPaths.has(path)
    }
    knowSettings(): Promise<void> {
        return Promise.resolve()
    }
    /** The published notes that the next review reports, and the attachments that leave with them. */
    published: readonly string[] = []
    attachments: readonly string[] = []
    reviewExclusion(
        action: ExclusionAction,
        paths: readonly string[]
    ): Promise<ExclusionReview | undefined> {
        this.excluded.push({ action, paths })
        return Promise.resolve({
            action,
            paths,
            published: this.published,
            attachments: this.attachments
        })
    }
    applyExclusion(review: ExclusionReview): Promise<void> {
        this.applied.push(review)
        return Promise.resolve()
    }
    /** The listeners of the events of the notes (issue 213). */
    readonly noteListeners = new Set<(path: string) => void>()
    onNoteChanged(listener: (path: string) => void): () => void {
        this.noteListeners.add(listener)
        return () => this.noteListeners.delete(listener)
    }
    /** An event of a note, as Obsidian reports an edit. */
    edited(path: string): void {
        for (const listener of this.noteListeners) {
            listener(path)
        }
    }
    /** The changes of the notes that `changesOf` gives, or its failure (issue 213). */
    readonly changes = new Map<string, NoteChanges | Error>()
    /** The notes whose changes the view asked for, in order. */
    readonly changesAsked: string[] = []
    changesOf(path: string): Promise<NoteChanges> {
        this.changesAsked.push(path)
        const changes = this.changes.get(path)
        return changes === undefined || changes instanceof Error
            ? Promise.reject(changes ?? new Error(`no changes of ${path}`))
            : Promise.resolve(changes)
    }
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

/** The canonical form of a local time: the view shows it as it is, whatever the time zone of the machine. */
const localAt = (hours: number, minutes: number): string =>
    `${new Date(2031, 3, 1, hours, minutes).toISOString().slice(0, 19)}Z`

/** A group of the history of the Log tab (issue 245), at 10:<id> local time. */
function groupOf(id: number, change: Partial<LogGroup> = {}): LogGroup {
    return {
        id,
        at: localAt(10, id),
        kind: 'publication',
        by: 'author',
        title: 'Publication',
        lines: [],
        ...change
    }
}

describe('the copy of the report of a run (issue 196)', () => {
    test('the Copy button copies the exact text of the group with its report, then says so', async () => {
        await openView({ history: [groupOf(1, { report: REPORT })] })
        const button = one('.vault-publish-log-group button.vault-publish-copy')
        expect(button.textContent).toBe('Copy')
        button.click()
        await settled()
        expect(clipboard.written).toEqual([
            [
                'Publication, 2031-04-01 10:01',
                'Published, updated and moved: 1 (live after the next build)',
                'Garden/Alpha.md',
                'Removed: 1',
                'Old/Beta.md',
                'Warnings: 1',
                'Garden/Gamma.md: an image is missing'
            ].join('\n')
        ])
        expect(one('.vault-publish-log-group .vault-publish-copied').textContent).toBe(
            'Copied the group as text.'
        )
    })

    test('a clipboard that refuses gives a plain line, and its text goes to the console only', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await openView({ history: [groupOf(1, { report: REPORT })] })
            clipboard.refuse = true
            one('.vault-publish-log-group button.vault-publish-copy').click()
            await settled()
            const line = one('.vault-publish-log-group .vault-publish-copied').textContent
            expect(line).toBe(NOT_COPIED)
            expect(line).not.toContain('focused')
            expect(String(warn.mock.calls[0]?.[0])).toContain('Document is not focused.')
        } finally {
            warn.mockRestore()
        }
    })

    test('the button has a name for a screen reader, and its line is read', async () => {
        await openView({ history: [groupOf(1, { report: REPORT })] })
        const button = one('.vault-publish-log-group button.vault-publish-copy')
        // A real button: Enter and Space click it, and it is in the order of the Tab key.
        expect(button.tagName).toBe('BUTTON')
        expect(button.getAttribute('type')).toBe('button')
        expect(button.getAttribute('aria-label')).toBe('Copy the group as text')
        const line = one('.vault-publish-log-group .vault-publish-copied')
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
        await openView({ history: [groupOf(1, { report: REPORT })] })
        for (const panel of [one('.vault-publish-log-group'), one('.vault-publish-report')]) {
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

    test('a render with the same group keeps it as it is, so a selection stays', async () => {
        const first = groupOf(1, { report: REPORT })
        const { center } = await openView({ history: [first] })
        const before = one('.vault-publish-report')
        center.set({ checkedAt: new Date(0) })
        await nextFrame()
        expect(one('.vault-publish-report')).toBe(before)
        center.set({ history: [{ ...first, report: { ...REPORT, addresses: [] } }] })
        await nextFrame()
        expect(one('.vault-publish-report')).not.toBe(before)
    })
})

describe('the Dry run button leaves the center (issue 232, item 4b)', () => {
    test('the footer has the Publish button and no Dry run button', async () => {
        await openView({})
        const texts = Array.from(document.querySelectorAll('button')).map(
            (button) => button.textContent
        )
        expect(texts).toContain('Nothing to publish')
        expect(texts.filter((text) => /dry run/iu.test(text))).toEqual([])
        expect(document.querySelector('[data-focus="dry run"]')).toBeNull()
    })
})

describe('Publish and the last known lists (issue 259)', () => {
    /** A view with notes to publish and the last known lists of the stored state. */
    async function lastKnown(activity: CenterState['activity']): Promise<FakeCenter> {
        const { center } = await openView({
            activity,
            listsAsOf: new Date(2031, 3, 1, 15, 5),
            checkedAt: new Date(2031, 3, 1, 15, 5)
        })
        center.counted = { guardedAttachments: [], edits: [] }
        center.labelText = 'Publish 3 notes'
        center.set({})
        await nextFrame()
        return center
    }

    function publishButton(): HTMLButtonElement {
        const found = document.querySelector('button[data-focus="publish"]')
        if (!(found instanceof window.HTMLButtonElement)) {
            throw new Error('no Publish button')
        }
        return found
    }

    test('while the lists are the last known ones, Publish waits, and the footer says why', async () => {
        await lastKnown('idle')
        expect(publishButton().textContent).toBe('Publish 3 notes')
        expect(publishButton().disabled).toBe(true)
        expect(one('.vault-publish-waits').textContent).toBe(
            'Publish waits for a check of the notes: click Refresh.'
        )
        const refresh = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent === 'Refresh'
        )
        expect(refresh?.disabled).toBe(false)
    })

    for (const activity of ['pulling', 'unlocking', 'refreshing the lists'] as const) {
        test(`while ${activity}, the busy line says it, with no line for Publish`, async () => {
            await lastKnown(activity)
            expect(publishButton().disabled).toBe(true)
            expect(document.querySelector('.vault-publish-waits')).toBeNull()
            expect(one('.vault-publish-busy').textContent).toBe(
                'It runs in the background: you can close this tab and write.'
            )
        })
    }

    test('while the check of the last known lists runs, the footer says that Publish waits for its end', async () => {
        await lastKnown('checking')
        expect(publishButton().disabled).toBe(true)
        expect(one('.vault-publish-waits').textContent).toBe(
            'Publish waits for the end of the check.'
        )
    })

    test('when the check ends, Publish follows its other rules again, with no reload', async () => {
        const center = await lastKnown('checking')
        const { listsAsOf: _known, ...rest } = center.state
        center.state = { ...rest, activity: 'idle' }
        center.set({})
        await nextFrame()
        expect(publishButton().disabled).toBe(false)
        expect(document.querySelector('.vault-publish-waits')).toBeNull()
    })
})

describe('the dates and times of the center, whatever the locale (issue 259)', () => {
    const originals = (['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'] as const).map(
        (name) => [name, Object.getOwnPropertyDescriptor(Date.prototype, name)] as const
    )

    /** The system in `locale`: every call with no locale takes it. */
    function systemIn(locale: string): void {
        for (const [name, original] of originals) {
            const format: unknown = original?.value
            if (typeof format !== 'function') {
                throw new Error(`no Date.prototype.${name}`)
            }
            Object.defineProperty(Date.prototype, name, {
                ...original,
                value(
                    this: Date,
                    asked?: Intl.LocalesArgument,
                    options?: Intl.DateTimeFormatOptions
                ): string {
                    return String(Reflect.apply(format, this, [asked ?? locale, options]))
                }
            })
        }
    }

    afterEach(() => {
        for (const [name, original] of originals) {
            if (original !== undefined) {
                Object.defineProperty(Date.prototype, name, original)
            }
        }
    })

    // A local moment: the result never depends on the time zone of the machine.
    const moment = new Date(2031, 3, 1, 15, 5, 42)

    for (const locale of ['en-US', 'de-DE']) {
        test(`the header: the time of the check is HH:mm, the last known lists YYYY-MM-DD HH:mm (${locale})`, async () => {
            systemIn(locale)
            await openView({ checkedAt: moment, listsAsOf: moment })
            expect(one('.vault-publish-state').textContent).toBe(
                'Checked at 15:05 · Last known lists, as of 2031-04-01 15:05: check to publish'
            )
        })

        test(`the log: each line starts with YYYY-MM-DD HH:mm (${locale})`, async () => {
            systemIn(locale)
            const time = `${moment.toISOString().slice(0, 19)}Z`
            await openView({
                history: [
                    {
                        id: 1,
                        at: time,
                        kind: 'check',
                        by: 'author',
                        title: 'Check',
                        lines: [{ time, text: 'Check started' }]
                    }
                ]
            })
            expect(one('.vault-publish-page-log .vault-publish-log-line').textContent).toBe(
                '2031-04-01 15:05 Check started'
            )
        })
    }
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
        expect(tabs.map((tab) => tab.textContent)).toEqual(['Publish', 'Log', 'Settings'])
        expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual([
            'true',
            'false',
            'false'
        ])
        expect(one('.vault-publish-page-publish').hasAttribute('hidden')).toBe(false)
        expect(one('.vault-publish-page-log').hasAttribute('hidden')).toBe(true)
    })

    test('the tabs follow the pattern of tabs of the WAI-ARIA: names, links to their panels', async () => {
        await openView({ log: LOG })
        const list = one('[role="tablist"].vault-publish-pages')
        expect(list.getAttribute('aria-label')).toBe('Publication center')
        for (const [name, page] of [
            ['Publish', 'publish'],
            ['Log', 'log'],
            ['Settings', 'settings']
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
        expect(tabOf('Settings').getAttribute('tabindex')).toBe('-1')
        press(tabOf('Publish'), 'ArrowRight')
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        expect(document.activeElement).toBe(tabOf('Log'))
        expect(tabOf('Log').getAttribute('tabindex')).toBe('0')
        expect(tabOf('Publish').getAttribute('tabindex')).toBe('-1')
        press(tabOf('Log'), 'ArrowRight')
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
        // From the last tab, the right arrow goes round to the first, and the left arrow back.
        press(tabOf('Settings'), 'ArrowRight')
        expect(tabOf('Publish').getAttribute('aria-selected')).toBe('true')
        press(tabOf('Publish'), 'ArrowLeft')
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
        press(tabOf('Settings'), 'Home')
        expect(tabOf('Publish').getAttribute('aria-selected')).toBe('true')
        press(tabOf('Publish'), 'End')
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
        expect(document.activeElement).toBe(tabOf('Settings'))
        // Another key changes nothing.
        press(tabOf('Settings'), 'a')
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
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

/** Three finished actions: a check, a publication with its report and deploy, and an action of an agent. */
const HISTORY: LogGroup[] = [
    groupOf(1, {
        kind: 'check',
        title: 'Check',
        lines: [
            { time: localAt(10, 1), text: 'Check started' },
            { time: localAt(10, 2), text: 'Check done: 3 notes to publish' }
        ]
    }),
    groupOf(3, {
        report: REPORT,
        deploy: {
            push: 'ok',
            takedown: false,
            build: 'ok',
            deploy: 'ok',
            live: true,
            url: 'https://notes.example',
            uploaded: 1,
            deleted: 0,
            warnings: []
        },
        lines: [
            { time: localAt(10, 3), text: 'Publication started' },
            { time: localAt(10, 4), text: 'Publication done' }
        ]
    }),
    groupOf(5, {
        kind: 'other',
        by: 'agent',
        title: 'Plan, started by an agent',
        lines: [{ time: localAt(10, 5), text: 'Agent plan' }]
    })
]

/** The groups of the Log tab, newest first. */
function groups(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.vault-publish-page-log .vault-publish-log-group'))
}

function buttonIn(parent: ParentNode, text: string): HTMLButtonElement {
    const found = Array.from(parent.querySelectorAll('button')).find(
        (button) => button.textContent === text
    )
    if (!(found instanceof window.HTMLButtonElement)) {
        throw new Error(`no button ${text}`)
    }
    return found
}

describe('the Log tab: one group per action (issues 242 and 245)', () => {
    test('the groups show newest first, with a rule between two, each with its title, its time, its report and its lines', async () => {
        await openView({ history: HISTORY })
        const shown = groups()
        expect(
            shown.map((group) => group.querySelector('.vault-publish-log-group-title')?.textContent)
        ).toEqual([
            'Plan, started by an agent, 2031-04-01 10:05',
            'Publication, 2031-04-01 10:03',
            'Check, 2031-04-01 10:01'
        ])
        // A rule between two groups, none before the first or after the last.
        const list = one('.vault-publish-log-groups')
        expect(Array.from(list.children).map((child) => child.tagName)).toEqual([
            'DIV',
            'HR',
            'DIV',
            'HR',
            'DIV'
        ])
        const publication = shown[1]
        expect(publication?.querySelector('.vault-publish-report')).not.toBeNull()
        expect(publication?.querySelector('.vault-publish-deployment')?.textContent).toContain(
            'https://notes.example'
        )
        // The lines of one action in the order they came, after its report.
        expect(
            Array.from(publication?.querySelectorAll('.vault-publish-log-line') ?? []).map(
                (line) => line.textContent
            )
        ).toEqual(['2031-04-01 10:03 Publication started', '2031-04-01 10:04 Publication done'])
    })

    test('the Publish tab shows none of it', async () => {
        await openView({ history: HISTORY })
        const publish = one('.vault-publish-page-publish')
        expect(publish.textContent).not.toContain('Check done')
        expect(publish.querySelector('.vault-publish-log-group')).toBeNull()
    })

    test('an empty log says so in plain words, and Clear the log has nothing to clear', async () => {
        await openView({ history: [] })
        expect(one('.vault-publish-page-log').textContent).toContain('Nothing ran yet.')
        expect(buttonIn(one('.vault-publish-page-log'), 'Clear the log').disabled).toBe(true)
    })

    test('the Copy button of a group copies that group as it shows', async () => {
        await openView({ history: HISTORY })
        buttonIn(groups()[2] ?? document, 'Copy').click()
        await settled()
        expect(clipboard.written).toEqual([
            [
                'Check, 2031-04-01 10:01',
                '2031-04-01 10:01 Check started',
                '2031-04-01 10:02 Check done: 3 notes to publish'
            ].join('\n')
        ])
    })

    test('Remove asks a short confirmation in place, then removes that group only', async () => {
        const { center } = await openView({ history: HISTORY })
        const check = groups()[2]
        if (check === undefined) {
            throw new Error('no group')
        }
        const remove = buttonIn(check, 'Remove')
        expect(remove.getAttribute('aria-label')).toBe(
            'Remove the group "Check, 2031-04-01 10:01" from the log'
        )
        remove.click()
        const confirm = one('.vault-publish-log-group .vault-publish-log-confirm')
        expect(confirm.textContent).toContain('Remove this group from the log?')
        expect(document.activeElement).toBe(buttonIn(confirm, 'Remove'))
        // Cancel keeps it, and the focus goes back to Remove.
        buttonIn(confirm, 'Cancel').click()
        expect(document.querySelector('.vault-publish-log-confirm')).toBeNull()
        expect(document.activeElement).toBe(buttonIn(check, 'Remove'))
        expect(center.removed).toEqual([])
        buttonIn(check, 'Remove').click()
        buttonIn(one('.vault-publish-log-confirm'), 'Remove').click()
        expect(center.removed).toEqual([1])
    })

    test('Escape closes a confirmation with no change', async () => {
        const { center } = await openView({ history: HISTORY })
        buttonIn(groups()[0] ?? document, 'Remove').click()
        press(buttonIn(one('.vault-publish-log-confirm'), 'Remove'), 'Escape')
        expect(document.querySelector('.vault-publish-log-confirm')).toBeNull()
        expect(center.removed).toEqual([])
    })

    test('the group of an action that runs cannot be removed, and shows its deploy that runs with Stop', async () => {
        const { center } = await openView({
            history: [groupOf(1, { running: true, deploying: true })]
        })
        const group = groups()[0]
        if (group === undefined) {
            throw new Error('no group')
        }
        expect(buttonIn(group, 'Remove').disabled).toBe(true)
        expect(group.textContent).toContain('It still runs.')
        expect(group.textContent).toContain('Deploy: it runs. You can go on working.')
        buttonIn(group, 'Stop the deploy').click()
        expect(center.stops).toBe(1)
        // Only the groups that run stay: Clear has nothing to clear.
        expect(buttonIn(one('.vault-publish-page-log'), 'Clear the log').disabled).toBe(true)
    })

    test('Clear the log asks a short confirmation in place, then clears', async () => {
        const { center } = await openView({ history: HISTORY })
        const clear = buttonIn(one('.vault-publish-page-log'), 'Clear the log')
        clear.click()
        const confirm = one('.vault-publish-page-log .vault-publish-log-confirm')
        expect(confirm.textContent).toContain('Remove every group of the log?')
        buttonIn(confirm, 'Cancel').click()
        expect(center.cleared).toBe(0)
        expect(document.activeElement).toBe(
            buttonIn(one('.vault-publish-page-log'), 'Clear the log')
        )
        buttonIn(one('.vault-publish-page-log'), 'Clear the log').click()
        buttonIn(one('.vault-publish-page-log .vault-publish-log-confirm'), 'Clear the log').click()
        expect(center.cleared).toBe(1)
    })

    test('the refresh of the lists after a run shows in the group of the report of now, with its Stop', async () => {
        const { center } = await openView({
            report: REPORT,
            refreshing: { startedAt: new Date(), notes: 4, done: 1 },
            history: [
                groupOf(1, { report: { ...REPORT }, running: true }),
                groupOf(2, { report: REPORT, running: true })
            ]
        })
        const [now, other] = groups()
        expect(now?.textContent).toContain('Updating the lists in your notes: 1 of 4')
        expect(other?.textContent).not.toContain('Updating the lists')
        buttonIn(now ?? document, 'Stop updating the lists').click()
        expect(center.refreshStops).toBe(1)
    })

    test('the lines after the cap of a group are counted in one plain line', async () => {
        await openView({ history: [groupOf(1, { dropped: 12 })] })
        expect(groups()[0]?.textContent).toContain('12 more lines were not kept.')
    })

    test('a group that did not change keeps its text when other groups change, so a selection stays', async () => {
        const { center } = await openView({ history: HISTORY })
        const before = groups()[1]
        const shownBefore = Array.from(one('.vault-publish-log-groups').children)
        center.set({
            history: [
                ...HISTORY,
                groupOf(7, { lines: [{ time: localAt(10, 7), text: 'Check started' }] })
            ]
        })
        await nextFrame()
        expect(groups()[2]).toBe(before)
        center.set({ history: HISTORY.filter((group) => group.id !== 5) })
        await nextFrame()
        expect(groups()[0]).toBe(before)
        // The kept groups were never taken out of the page: none of them is new.
        for (const group of groups()) {
            expect(shownBefore).toContain(group)
        }
    })

    test('the text of the log can be selected: the styles of the center take back the selection', async () => {
        const obsidian = document.createElement('style')
        obsidian.textContent = 'body { user-select: none; -webkit-user-select: none; }'
        const plugin = document.createElement('style')
        plugin.textContent = await readFile(STYLES, 'utf8')
        document.head.append(obsidian, plugin)
        await openView({ history: HISTORY })
        const group = groups()[2]
        expect(window.getComputedStyle(group as never).userSelect).toBe('text')
        for (const element of Array.from(
            group?.querySelectorAll('.vault-publish-log-line') ?? []
        )) {
            expect(window.getComputedStyle(element as never).userSelect).not.toBe('none')
        }
    })

    test('the Log tab has no unread mark, and nothing moves in Publish, when a group arrives', async () => {
        const { center } = await openView({ history: HISTORY })
        const before = one('.vault-publish-page-publish').innerHTML
        center.set({ history: [...HISTORY, groupOf(7)] })
        await nextFrame()
        expect(tabOf('Log').textContent).toBe('Log')
        expect(tabOf('Log').querySelector('*')).toBeNull()
        expect(one('.vault-publish-page-publish').innerHTML).toBe(before)
        expect(groups().length).toBe(4)
    })

    test('the controls fit a narrow pane: the head of a group and the confirmation wrap', async () => {
        const css = await readFile(STYLES, 'utf8')
        expect(css).toMatch(/\.vault-publish-log-confirm\s*\{[^}]*flex-wrap:\s*wrap/u)
        expect(css).toMatch(/\.vault-publish-log-head\s*\{[^}]*flex-wrap:\s*wrap/u)
    })
})

const SETTINGS = {
    denyList: ['Shed/Private', 'Garden/Herbs'],
    noindexFolders: ['Garden/Seeds'],
    ignoredPaths: ['Garden/Plan.canvas'],
    homeTopics: [],
    namePatterns: [],
    excludedNoteTypes: [],
    thirdPartyNoteTypes: [],
    allRightsReservedNoteTypes: [],
    privateProperties: ['lent_to', 'pledged_via']
}

describe('the Settings tab and the count line (issue 243)', () => {
    test('the Publish tab has no settings section; one line holds the counts', async () => {
        await openView({ settings: SETTINGS })
        const publish = one('.vault-publish-page-publish')
        expect(publish.querySelector('.vault-publish-settings')).toBeNull()
        expect(publish.querySelector('.vault-publish-card')).toBeNull()
        expect(publish.textContent).not.toContain('Settings of the content store')
        expect(one('.vault-publish-settings-line').textContent).toBe(
            'Never published 2 · Hidden properties 2 · Not indexed 1 · Ignored canvases 1'
        )
        expect(one('.vault-publish-settings-line').closest('.vault-publish-page-publish')).toBe(
            publish
        )
    })

    test('the header has no button for the never published folders: the count line replaces it', async () => {
        await openView({ settings: SETTINGS })
        const header = one('.vault-publish-header')
        expect(header.textContent).not.toContain('Never published')
        expect(header.querySelector('[data-focus="show settings"]')).toBeNull()
        expect(header.querySelector('[aria-label*="never published"]')).toBeNull()
        one('.vault-publish-settings-line').click()
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
    })

    test('the count line is a button: a click, Enter and Space open the Settings tab', async () => {
        await openView({ settings: SETTINGS })
        const line = one('.vault-publish-settings-line')
        // A real button: Enter and Space click it, and it is in the order of the Tab key.
        expect(line.tagName).toBe('BUTTON')
        expect(line.getAttribute('type')).toBe('button')
        expect(line.getAttribute('aria-label')).toBe(
            'Open the settings: Never published 2, Hidden properties 2, Not indexed 1, Ignored canvases 1'
        )
        line.click()
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
        expect(one('.vault-publish-page-settings').hasAttribute('hidden')).toBe(false)
        expect(one('.vault-publish-page-publish').hasAttribute('hidden')).toBe(true)
    })

    test('with every count at 0, the line is not shown', async () => {
        await openView({
            settings: {
                denyList: [],
                noindexFolders: [],
                ignoredPaths: [],
                homeTopics: [],
                namePatterns: [],
                excludedNoteTypes: [],
                thirdPartyNoteTypes: [],
                allRightsReservedNoteTypes: [],
                privateProperties: []
            }
        })
        expect(document.querySelector('.vault-publish-settings-line')).toBeNull()
        // The settings are still in their tab, with their add buttons.
        expect(
            document.querySelectorAll('.vault-publish-page-settings .vault-publish-card-add').length
        ).toBe(6)
    })

    test('before the first check, with no settings read, there is no line', async () => {
        await openView({})
        expect(document.querySelector('.vault-publish-settings-line')).toBeNull()
    })

    test('the Settings tab shows each setting with its text, its folders and its actions', async () => {
        await openView({ settings: SETTINGS })
        const page = one('.vault-publish-page-settings')
        expect(page.querySelector('.vault-publish-settings-hint')?.textContent).toBe(
            'Right-click a folder in the file explorer to never publish it.'
        )
        const cards = Array.from(page.querySelectorAll('.vault-publish-card'))
        expect(
            cards.map((card) => card.querySelector('.vault-publish-card-title')?.textContent)
        ).toEqual([
            'Never published',
            'Name patterns',
            'Hidden properties',
            'Note types',
            'Content of other people',
            'All rights reserved',
            'Not indexed',
            'Ignored canvases',
            'Topics of the home page'
        ])
        expect(
            cards.map((card) => card.querySelector('.vault-publish-card-add')?.textContent)
        ).toEqual([
            '+ Add a folder',
            '+ Add a pattern',
            '+ Add a property',
            undefined,
            undefined,
            undefined,
            '+ Add a folder',
            '+ Add a canvas',
            '+ Add a tag'
        ])
        // The paths are sorted for the eye.
        expect(
            Array.from(cards[0]?.querySelectorAll('.vault-publish-card-path') ?? []).map(
                (path) => path.textContent
            )
        ).toEqual(['Garden/Herbs', 'Shed/Private'])
        const remove = page.querySelectorAll('.vault-publish-card-remove')
        // A deny, a noindex, a canvas and the two properties of the start.
        expect(remove.length).toBe(6)
        expect(remove[0]?.getAttribute('aria-label')).toContain('Garden/Herbs')
        expect(remove[0]?.getAttribute('aria-label')).toContain('Never published')
    })

    test('a remove button asks for the dialog of the change (R114): nothing changes before it', async () => {
        const { center } = await openView({ settings: SETTINGS })
        const first = one('.vault-publish-page-settings .vault-publish-card-remove')
        first.click()
        expect(center.reviewed).toEqual([{ action: 'allow', path: 'Garden/Herbs' }])
        expect(center.state.settings).toBe(SETTINGS)
    })

    test('the buttons wait while a run is in progress', async () => {
        await openView({ settings: SETTINGS, activity: 'publishing' })
        const buttons = Array.from(
            document.querySelectorAll<HTMLButtonElement>(
                '.vault-publish-page-settings .vault-publish-card button'
            )
        )
        expect(buttons.length).toBe(12)
        expect(buttons.every((button) => button.disabled)).toBe(true)
    })

    // R153: the topics of the home page, in the order of the page, with the
    // tags of the vault as completion; a change needs no dialog.
    test('the topics of the home page show in their order, and the buttons move, remove and add a tag at once', async () => {
        const { center } = await openView({
            settings: { ...SETTINGS, homeTopics: ['pond', 'garden/compost', 'reading'] }
        })
        const card = one('.vault-publish-page-settings .vault-publish-topics')
        expect(
            Array.from(card.querySelectorAll('.vault-publish-card-path')).map(
                (path) => path.textContent
            )
        ).toEqual(['#pond', '#garden/compost', '#reading'])
        const button = (label: string): HTMLButtonElement => {
            // The tag is isolated from the words around it in the label.
            const found = Array.from(card.querySelectorAll('button')).find(
                (one) => one.getAttribute('aria-label')?.replace(/[\u2066-\u2069]/gu, '') === label
            )
            if (!(found instanceof window.HTMLButtonElement)) {
                throw new Error(`no button ${label}`)
            }
            return found
        }
        // The first one cannot go up, the last one cannot go down.
        expect(button('Move pond up').disabled).toBe(true)
        expect(button('Move reading down').disabled).toBe(true)
        // Down is up for the next one.
        button('Move pond down').click()
        button('Move reading up').click()
        button('Remove garden/compost from Topics of the home page').click()
        const input = card.querySelector('input') as unknown as HTMLInputElement
        expect(input.getAttribute('aria-label')).toBe('A tag to show on the home page')
        input.value = '#Seed/Bank'
        card.querySelector<HTMLButtonElement>('.vault-publish-card-add')?.click()
        expect(center.topics).toEqual([
            { action: 'raise', tag: 'garden/compost' },
            { action: 'raise', tag: 'reading' },
            { action: 'untopic', tag: 'garden/compost' },
            { action: 'topic', tag: 'Seed/Bank' }
        ])
        // No dialog: a topic publishes nothing and takes nothing away.
        expect(center.reviewed).toEqual([])
        expect(openedModal).toBeUndefined()
    })

    test('the field of a topic completes the tags of the vault, with their parent levels, without the topics', async () => {
        const tags = (...names: string[]) => names.map((tag) => ({ tag }))
        CHIP_CACHE.set('Garden/Beds.md', {
            tags: tags('#garden/beds'),
            frontmatter: { tags: ['Pond'] }
        })
        CHIP_CACHE.set('Garden/Mint.md', { tags: tags('#Garden/Herbs', '#reading') })
        await openView({ settings: { ...SETTINGS, homeTopics: ['reading'] } })
        const field = suggests.find((suggest) =>
            suggest.inputEl.closest('.vault-publish-topics')
        ) as unknown as { getSuggestions(query: string): string[] } | undefined
        expect(field?.getSuggestions('')).toEqual(['garden', 'garden/beds', 'Garden/Herbs', 'Pond'])
        expect(field?.getSuggestions('HERB')).toEqual(['Garden/Herbs'])
        // No file is read: the metadata cache of Obsidian only.
        expect(fileReads).toBe(0)
    })

    // The list refuses a tag with the folded form of a topic (NFC, then small
    // letters), so the completion leaves out the same tags, and offers once a
    // tag that the notes write in two Unicode forms.
    test('the field of a topic leaves out the tags with the folded form of a topic', async () => {
        const tags = (...names: string[]) => names.map((tag) => ({ tag }))
        CHIP_CACHE.set('Garden/Beds.md', { tags: tags('#Café', '#Vélo') })
        CHIP_CACHE.set('Garden/Mint.md', { tags: tags('#Vélo') })
        await openView({ settings: { ...SETTINGS, homeTopics: ['café'] } })
        const field = suggests.find((suggest) =>
            suggest.inputEl.closest('.vault-publish-topics')
        ) as unknown as { getSuggestions(query: string): string[] } | undefined
        expect(field?.getSuggestions('')).toEqual(['Vélo'])
    })

    // R218, issue 6: the properties that the site leaves out.
    describe('the card of the hidden properties', () => {
        const card = (): HTMLElement => one('.vault-publish-properties')
        const plain = (text: string | null | undefined): string =>
            (text ?? '').replace(/[\u2066-\u2069]/gu, '')
        const names = (): (string | null)[] =>
            Array.from(card().querySelectorAll('.vault-publish-card-path')).map(
                (path) => path.textContent
            )
        const field = (): HTMLInputElement =>
            card().querySelector('input') as unknown as HTMLInputElement
        const write = (text: string): void => {
            field().value = text
            field().dispatchEvent(new window.Event('input') as unknown as Event)
        }
        const add = (): void => {
            card().querySelector<HTMLButtonElement>('.vault-publish-card-add')?.click()
        }
        const enter = (more: Record<string, unknown> = {}): void => {
            field().dispatchEvent(
                new window.KeyboardEvent('keydown', { key: 'Enter', ...more }) as unknown as Event
            )
        }
        const refusal = (): string => plain(one('.vault-publish-property-note').textContent)
        const completion = (query: string): string[] => {
            const found = suggests.findLast((suggest) =>
                suggest.inputEl.closest('.vault-publish-properties')
            ) as unknown as { getSuggestions(query: string): string[] }
            return found.getSuggestions(query)
        }

        test('says in plain words what the list does, what it does not do and when a change shows, and lists the names for the eye', async () => {
            await openView({
                settings: {
                    ...SETTINGS,
                    privateProperties: ['pledged_via', 'Shelf mark', 'lent_to']
                }
            })
            expect(card().querySelector('.vault-publish-card-title')?.textContent).toBe(
                'Hidden properties'
            )
            const text = card().querySelector('.vault-publish-card-text')?.textContent ?? ''
            expect(text).toContain('stay in the notes of your vault')
            // The rule is for the properties: a table that a query wrote into the text keeps its values.
            expect(text).toContain('The text of a note stays as it is')
            expect(text).toContain('click Publish, also when this is the only change')
            // The words of the button of the deploy report.
            expect(text).toContain('If a deploy failed, click "Deploy again" in its report')
            expect(text).not.toMatch(/content store|nowhere/u)
            expect(names()).toEqual(['lent_to', 'pledged_via', 'Shelf mark'])
            expect(card().querySelector('.vault-publish-chip')?.textContent).toBe('3')
            expect(field().getAttribute('aria-label')).toBe('A property to hide')
        })

        test('before the first change it shows the two properties of the start', async () => {
            await openView({ settings: SETTINGS })
            expect(names()).toEqual(['lent_to', 'pledged_via'])
            expect(card().querySelector('.vault-publish-card-empty')).toBeNull()
        })

        test('an empty list says that nothing is hidden', async () => {
            await openView({ settings: { ...SETTINGS, privateProperties: [] } })
            expect(names()).toEqual([])
            expect(card().querySelector('.vault-publish-card-empty')?.textContent).toBe(
                'Nothing is hidden: the site can show every property of a published note.'
            )
        })

        test('the button and Enter hide the property at once, with no spaces around its name and no dialog', async () => {
            const { center } = await openView({ settings: SETTINGS })
            write('  Shelf mark ')
            add()
            // Off until the card is drawn again: a second click saves nothing twice.
            expect(
                card().querySelector<HTMLButtonElement>('.vault-publish-card-add')?.disabled
            ).toBe(true)
            add()
            enter()
            center.set({})
            await nextFrame()
            write('price')
            // An Enter that ends the writing of a letter (an input method) is no Enter of the author.
            enter({ isComposing: true })
            expect(center.hidden).toEqual(['Shelf mark'])
            enter()
            expect(center.hidden).toEqual(['Shelf mark', 'price'])
            expect(center.reviewed).toEqual([])
            expect(openedModal).toBeUndefined()
            expect(refusal()).toBe('')
        })

        test.each([
            ['', 'Write the name of a property.'],
            ['   ', 'Write the name of a property.'],
            ['price:', 'Write the name without the colon at its start or its end.'],
            [
                'pri\u200Bce',
                'This name has a character that does not show. Write it again by hand.'
            ],
            [
                'price\u200E',
                'This name has a character that does not show. Write it again by hand.'
            ],
            ['TAGS', 'The site needs the property "TAGS", so it cannot be hidden.'],
            ['Lent_To', 'The property "Lent_To" is hidden already.']
        ])('refuses "%s" at the field with one sentence, and writes nothing', async (name, why) => {
            const { center } = await openView({ settings: SETTINGS })
            for (const press of [add, enter]) {
                write(name)
                expect(refusal()).toBe('')
                press()
                expect(refusal()).toBe(why)
            }
            expect(one('.vault-publish-property-note').getAttribute('aria-live')).toBe('polite')
            expect(center.hidden).toEqual([])
            // The next letter takes the sentence away.
            write(`${name}x`)
            expect(refusal()).toBe('')
        })

        // The text of an error of a run that reads like a command never reaches the author (rule 23).
        test('a name on the list that reads like a command gets the sentence of the card, and no run starts', async () => {
            const { center } = await openView({
                settings: { ...SETTINGS, privateProperties: ['git log', 'exit code'] }
            })
            for (const name of ['git log', 'Exit Code']) {
                write(name)
                add()
                expect(refusal()).toBe(`The property "${name}" is hidden already.`)
            }
            expect(center.hidden).toEqual([])
        })

        test('the typed name and the refusal stay through a render, and a name that is on the list now is no draft', async () => {
            const { center } = await openView({ settings: SETTINGS })
            write('title')
            add()
            center.set({ activity: 'idle' })
            await nextFrame()
            expect(field().value).toBe('title')
            expect(refusal()).toBe('The site needs the property "title", so it cannot be hidden.')
            write('Price')
            center.set({
                settings: { ...SETTINGS, privateProperties: ['lent_to', 'pledged_via', 'Price'] }
            })
            await nextFrame()
            expect(field().value).toBe('')
            expect(names()).toEqual(['lent_to', 'pledged_via', 'Price'])
        })

        // `lent_to` is on the list, and it is the start of `lent_to_since` too.
        test('a typed name that the list had before stays through a render, with its sentence', async () => {
            const { center } = await openView({ settings: SETTINGS })
            write('Lent_To')
            center.set({ activity: 'idle' })
            await nextFrame()
            expect(field().value).toBe('Lent_To')
            enter()
            const why = 'The property "Lent_To" is hidden already.'
            expect(refusal()).toBe(why)
            center.set({ activity: 'idle' })
            await nextFrame()
            expect(field().value).toBe('Lent_To')
            expect(refusal()).toBe(why)
        })

        test('a name that could not be saved stays in the field, never says that it is saved, and can be added again', async () => {
            const { center } = await openView({ settings: SETTINGS })
            write('shelf')
            add()
            center.set({ activity: 'idle' })
            await nextFrame()
            expect(field().value).toBe('shelf')
            expect(refusal()).toBe('')
            add()
            expect(center.hidden).toEqual(['shelf', 'shelf'])
        })

        test('a saved name that no note has says so at the field until the next key, and a name that a note has does not', async () => {
            CHIP_CACHE.set('Garden/Beds.md', { frontmatter: { Price: 4 } })
            const { center } = await openView({ settings: SETTINGS })
            const save = async (name: string): Promise<void> => {
                write(name)
                add()
                // Not before it is saved.
                expect(refusal()).toBe('')
                const list = center.state.settings?.privateProperties ?? []
                center.set({ settings: { ...SETTINGS, privateProperties: [...list, name] } })
                await nextFrame()
                expect(field().value).toBe('')
            }
            await save('price')
            expect(refusal()).toBe('')
            await save('lent to')
            const text =
                'Saved. No note of your vault has the property "lent to" now: check how it is written.'
            expect(refusal()).toBe(text)
            center.set({ activity: 'idle' })
            await nextFrame()
            expect(refusal()).toBe(text)
            write('s')
            expect(refusal()).toBe('')
            await save('lent-to')
            expect(refusal()).toContain('"lent-to"')
            card().querySelector<HTMLButtonElement>('.vault-publish-card-remove')?.click()
            expect(refusal()).toBe('')
            expect(fileReads).toBe(0)
        })

        test('a remove asks first in plain words, and only the confirmation changes the list', async () => {
            const { center } = await openView({ settings: SETTINGS })
            const review = {
                action: 'show',
                path: 'lent_to',
                removes: [],
                affects: [],
                opens: [],
                candidates: 0,
                inside: [],
                linkingCandidates: []
            }
            center.settingReviews.set('lent_to', review)
            const remove = (): HTMLButtonElement | undefined =>
                Array.from(card().querySelectorAll('button')).find(
                    (one) =>
                        plain(one.getAttribute('aria-label')) ===
                        'Remove lent_to from Hidden properties'
                )
            remove()?.click()
            await settled()
            expect(center.reviewed).toEqual([{ action: 'show', path: 'lent_to' }])
            expect(openedModal?.title).toBe('Show this property on the site?')
            const text = openedModal?.contentEl.textContent ?? ''
            expect(text).toContain('Property lent_to')
            expect(text).toContain(
                'From the next deploy on, the site shows this property and its value on every published note that has it.'
            )
            expect(text).toContain('The notes of your vault do not change.')
            expect(text).not.toContain('content store')
            // Closed with no confirmation: nothing changed, and the log says so.
            openedModal?.close()
            expect(center.changed).toEqual([])
            expect(center.cancelled).toEqual([review])

            remove()?.click()
            await settled()
            const confirm = openedModal?.contentEl.querySelector('button')
            expect(confirm?.textContent).toBe('Show it on the site')
            confirm?.click()
            expect(center.changed).toEqual([review])
        })

        test('nothing can be changed while the center works', async () => {
            await openView({ settings: SETTINGS, activity: 'checking' })
            const controls = [...card().querySelectorAll('button'), field()]
            expect(controls.length).toBe(4)
            expect(controls.every((control) => control.disabled)).toBe(true)
        })

        test('the field completes the property names of the vault, each one time, without the hidden ones and the ones that the site needs', async () => {
            CHIP_CACHE.set('Garden/Beds.md', {
                frontmatter: { Lent_To: 'Rowan', tags: ['bed'], Résumé: 'x', added_by: 'y', by: 1 }
            })
            CHIP_CACHE.set('Garden/Mint.md', {
                frontmatter: {
                    'Shelf mark': 'x',
                    're\u0301sume\u0301': 'x',
                    'Title': 'x',
                    'odd:': 'x'
                }
            })
            await openView({ settings: SETTINGS })
            expect(completion('')).toEqual(['added_by', 'by', 'Résumé', 'Shelf mark'])
            // The whole name goes first: Enter takes the first one.
            expect(completion('BY')).toEqual(['by', 'added_by'])
            // No file is read: the metadata cache of Obsidian only.
            expect(fileReads).toBe(0)
        })

        // Enter takes the first name of an open completion, so none is open for a name that is refused.
        test('the whole name of a property that cannot be hidden opens no completion, and Enter says why', async () => {
            CHIP_CACHE.set('Garden/Beds.md', {
                frontmatter: {
                    title: 'x',
                    original_title: 'x',
                    lent_to_since: 'x',
                    source_url: 'x'
                }
            })
            const { center } = await openView({ settings: SETTINGS })
            for (const [name, why] of [
                ['title', 'The site needs the property "title", so it cannot be hidden.'],
                ['URL ', 'The site needs the property "URL", so it cannot be hidden.'],
                ['LENT_TO', 'The property "LENT_TO" is hidden already.']
            ] as const) {
                write(name)
                expect(completion(name), name).toEqual([])
                enter()
                expect(refusal()).toBe(why)
            }
            // A part of a name, and a longer one, still get their completion.
            write('titl')
            expect(completion('titl')).toEqual(['original_title'])
            write('lent_to_')
            expect(completion('lent_to_')).toEqual(['lent_to_since'])
            expect(center.hidden).toEqual([])
        })

        test('a choice of the completion hides that property', async () => {
            const { center } = await openView({ settings: SETTINGS })
            const found = suggests.findLast((suggest) =>
                suggest.inputEl.closest('.vault-publish-properties')
            ) as unknown as { selectSuggestion(text: string): void }
            write('she')
            found.selectSuggestion('Shelf mark')
            expect(center.hidden).toEqual(['Shelf mark'])
        })
    })

    // R176: the note types, one row for each type that the last check has.
    describe('the card of the note types', () => {
        const rowsOf = (): HTMLElement[] =>
            Array.from(
                document.querySelectorAll<HTMLElement>(
                    '.vault-publish-types .vault-publish-card-row'
                )
            )
        const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 220))
        const TYPES = [
            { type: { name: 'books', displayName: 'Books' }, count: 12 },
            { type: { name: 'movies', displayName: 'Movies' }, count: 3 }
        ]

        /** Opens the view, then gives the center the types of the last check and renders again. */
        const open = async (state: Partial<CenterState>): Promise<{ center: FakeCenter }> => {
            const { center } = await openView(state)
            center.typeCounts = TYPES
            center.set({})
            await nextFrame()
            return { center }
        }

        test('has a row for each type with its display name and its count, the excluded ones ticked, and a listed type that no note has marked as such', async () => {
            await open({ settings: { ...SETTINGS, excludedNoteTypes: ['movies', 'gone'] } })
            expect(
                rowsOf().map((row) => [
                    row.querySelector('.vault-publish-card-leaf')?.textContent,
                    row.querySelector('.vault-publish-chip')?.textContent,
                    (row.querySelector('input') as HTMLInputElement).checked
                ])
            ).toEqual([
                ['Books', '12', false],
                ['Movies', '3', true],
                ['gone', 'no note of this type', true]
            ])
            expect(one('.vault-publish-types .vault-publish-chip').textContent).toBe('2')
        })

        test('a tick asks for the review of the type, an untick for the dialog of its removal, and the row stays as the list says', async () => {
            const { center } = await open({
                settings: { ...SETTINGS, excludedNoteTypes: ['movies'] }
            })
            const [books, movies] = rowsOf().map(
                (row) => row.querySelector('input') as HTMLInputElement
            ) as [HTMLInputElement, HTMLInputElement]
            books.checked = true
            books.dispatchEvent(new window.Event('change') as unknown as Event)
            movies.checked = false
            movies.dispatchEvent(new window.Event('change') as unknown as Event)
            expect(center.patterns).toEqual([{ action: 'type', path: 'books' }])
            expect(center.reviewed).toEqual([{ action: 'untype', path: 'movies' }])
            expect(books.checked).toBe(false)
            expect(movies.checked).toBe(true)
        })

        test('asks the Starter Kit for the types of the new notes only after a wait, while the Settings tab shows', async () => {
            const { center } = await open({
                settings: SETTINGS,
                queue: queueOf({ new: ['A.md', 'Board.canvas', 'B.md'] })
            })
            await quiet()
            // The tab is hidden: nothing is asked.
            expect(center.asked).toEqual([])
            tabOf('Settings').click()
            center.set({})
            await nextFrame()
            expect(center.asked).toEqual([])
            await quiet()
            expect(center.asked.at(-1)).toEqual(['A.md', 'B.md'])
        })
    })

    // R179, issue 273: the content of other people, from the rows of the note types.
    describe('the card of the content of other people', () => {
        const rowsOf = (): HTMLElement[] =>
            Array.from(
                document.querySelectorAll<HTMLElement>(
                    '.vault-publish-third-party .vault-publish-card-row'
                )
            )
        const TYPES = [
            { type: { name: 'books', displayName: 'Books' }, count: 12 },
            { type: { name: 'verses', displayName: 'Verses' }, count: 3 }
        ]
        const open = async (state: Partial<CenterState>): Promise<{ center: FakeCenter }> => {
            const { center } = await openView(state)
            center.typeCounts = TYPES
            center.set({})
            await nextFrame()
            return { center }
        }

        test('comes after the note types, says that the change is live at the next deploy, and has no add button', async () => {
            await open({ settings: SETTINGS })
            const card = one('.vault-publish-third-party')
            expect(card.previousElementSibling?.classList.contains('vault-publish-types')).toBe(
                true
            )
            expect(card.querySelector('.vault-publish-card-title')?.textContent).toBe(
                'Content of other people'
            )
            expect(card.querySelector('.vault-publish-card-text')?.textContent).toContain(
                'goes live at the next deploy'
            )
            expect(card.querySelector('.vault-publish-card-add')).toBeNull()
        })

        test('has the rows of the note types with the same counts, the listed ones ticked, and a listed type that no note has marked as such', async () => {
            await open({ settings: { ...SETTINGS, thirdPartyNoteTypes: ['verses', 'gone'] } })
            expect(
                rowsOf().map((row) => [
                    row.querySelector('.vault-publish-card-leaf')?.textContent,
                    row.querySelector('.vault-publish-chip')?.textContent,
                    (row.querySelector('input') as HTMLInputElement).checked
                ])
            ).toEqual([
                ['Books', '12', false],
                ['Verses', '3', true],
                ['gone', 'no note of this type', true]
            ])
            expect(one('.vault-publish-third-party .vault-publish-chip').textContent).toBe('2')
        })

        test('a tick adds the type and an untick removes it, each at once with no review and no dialog', async () => {
            const { center } = await open({
                settings: { ...SETTINGS, thirdPartyNoteTypes: ['verses'] }
            })
            const [books, verses] = rowsOf().map(
                (row) => row.querySelector('input') as HTMLInputElement
            ) as [HTMLInputElement, HTMLInputElement]
            books.checked = true
            books.dispatchEvent(new window.Event('change') as unknown as Event)
            verses.checked = false
            verses.dispatchEvent(new window.Event('change') as unknown as Event)
            expect(center.thirdParty).toEqual([
                { action: 'thirdparty', name: 'books' },
                { action: 'unthirdparty', name: 'verses' }
            ])
            // No guard: no proposal flow, no dialog of the other lists.
            expect(center.reviewed).toEqual([])
            expect(center.patterns).toEqual([])
            expect(openedModal).toBeUndefined()
            // The row shows the list as it is until the change is saved.
            expect(books.checked).toBe(false)
            expect(verses.checked).toBe(true)
        })
    })

    // R182, issue 274: the all-rights-reserved note types, from the same rows.
    describe('the card of the all-rights-reserved note types', () => {
        const rowsOf = (): HTMLElement[] =>
            Array.from(
                document.querySelectorAll<HTMLElement>(
                    '.vault-publish-reserved .vault-publish-card-row'
                )
            )
        const TYPES = [
            { type: { name: 'manuals', displayName: 'Manuals' }, count: 5 },
            { type: { name: 'verses', displayName: 'Verses' }, count: 3 }
        ]
        const open = async (state: Partial<CenterState>): Promise<{ center: FakeCenter }> => {
            const { center } = await openView(state)
            center.typeCounts = TYPES
            center.set({})
            await nextFrame()
            return { center }
        }

        test('comes after the content of other people, says that the change is live at the next deploy, and has no add button', async () => {
            await open({ settings: SETTINGS })
            const card = one('.vault-publish-reserved')
            expect(
                card.previousElementSibling?.classList.contains('vault-publish-third-party')
            ).toBe(true)
            expect(card.querySelector('.vault-publish-card-title')?.textContent).toBe(
                'All rights reserved'
            )
            expect(card.querySelector('.vault-publish-card-text')?.textContent).toContain(
                'goes live at the next deploy'
            )
            expect(card.querySelector('.vault-publish-card-add')).toBeNull()
        })

        test('ticks the listed types, and says in plain words why a type of the content of other people is not all rights reserved', async () => {
            await open({
                settings: {
                    ...SETTINGS,
                    thirdPartyNoteTypes: ['verses'],
                    allRightsReservedNoteTypes: ['manuals', 'verses']
                }
            })
            expect(
                rowsOf().map((row) => [
                    row.querySelector('.vault-publish-card-leaf')?.textContent,
                    row.querySelector('.vault-publish-chip')?.textContent,
                    (row.querySelector('input') as HTMLInputElement).checked,
                    row.querySelector('.vault-publish-card-why')?.textContent
                ])
            ).toEqual([
                ['Manuals', '5', true, undefined],
                [
                    'Verses',
                    '3',
                    true,
                    'Also ticked in Content of other people, which wins: its pages say that the text is not yours.'
                ]
            ])
            expect(one('.vault-publish-reserved .vault-publish-chip').textContent).toBe('2')
            // The card of the content of other people says nothing of it.
            expect(
                document.querySelector('.vault-publish-third-party .vault-publish-card-why')
            ).toBeNull()
        })

        test('a tick adds the type and an untick removes it, each at once with no review and no dialog', async () => {
            const { center } = await open({
                settings: { ...SETTINGS, allRightsReservedNoteTypes: ['verses'] }
            })
            const [manuals, verses] = rowsOf().map(
                (row) => row.querySelector('input') as HTMLInputElement
            ) as [HTMLInputElement, HTMLInputElement]
            manuals.checked = true
            manuals.dispatchEvent(new window.Event('change') as unknown as Event)
            verses.checked = false
            verses.dispatchEvent(new window.Event('change') as unknown as Event)
            expect(center.reserved).toEqual([
                { action: 'reserved', name: 'manuals' },
                { action: 'unreserved', name: 'verses' }
            ])
            expect(center.thirdParty).toEqual([])
            expect(center.reviewed).toEqual([])
            expect(openedModal).toBeUndefined()
            expect(manuals.checked).toBe(false)
            expect(verses.checked).toBe(true)
        })
    })

    // Issue 262, R175: the name patterns, with what the pattern matches while the author types.
    describe('the card of the name patterns', () => {
        const typed = (text: string): HTMLInputElement => {
            const input = one('.vault-publish-patterns input') as HTMLInputElement
            input.value = text
            input.dispatchEvent(new window.Event('input') as unknown as Event)
            return input
        }
        /** The end of the wait before the preview (150 ms). */
        const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 220))

        test('lists the matches while the author types: the count, the live ones first with a mark, at most 50, then and N more', async () => {
            const drafts = Array.from(
                { length: 60 },
                (_, at) => `Drafts/Draft ${String(at).padStart(2, '0')}.md`
            )
            VAULT_FILES.splice(
                0,
                VAULT_FILES.length,
                ...drafts,
                'Boards/Draft board.canvas',
                'Garden/Alpha.md'
            )
            try {
                await openView({
                    settings: { ...SETTINGS, namePatterns: ['Never *'] },
                    queue: queueOf({
                        unchanged: ['Drafts/Draft 59.md', 'Boards/Draft board.canvas']
                    })
                })
                expect(one('.vault-publish-pattern-preview').textContent).toBe('')
                typed('Draft *')
                await quiet()
                const preview = one('.vault-publish-pattern-preview')
                expect(preview.querySelector('.vault-publish-card-text')?.textContent).toBe(
                    '61 notes and canvases match:'
                )
                const rows = Array.from(preview.querySelectorAll('.vault-publish-card-row'))
                expect(rows.length).toBe(50)
                // The live ones first, each group in the order of the code points.
                expect(rows[0]?.querySelector('.vault-publish-card-path')?.textContent).toBe(
                    'Boards/Draft board.canvas'
                )
                expect(rows[0]?.querySelector('.vault-publish-chip')?.textContent).toBe('live')
                expect(rows[1]?.querySelector('.vault-publish-card-path')?.textContent).toBe(
                    'Drafts/Draft 59.md'
                )
                expect(rows[2]?.querySelector('.vault-publish-chip')).toBeNull()
                expect(preview.textContent).toContain('and 11 more')
                // A pattern that matches nothing says so.
                typed('Nothing *')
                await quiet()
                expect(one('.vault-publish-pattern-preview').textContent).toBe(
                    'No note or canvas matches.'
                )
            } finally {
                VAULT_FILES.splice(0, VAULT_FILES.length, 'Garden/Plan.canvas', 'Garden/Alpha.md')
            }
        })

        test('the preview waits until the author stops typing, and the names of the vault are listed once', async () => {
            await openView({ settings: SETTINGS })
            vaultListings = 0
            typed('A')
            typed('Al')
            typed('Alpha')
            // Nothing is scanned while the keys come.
            expect(vaultListings).toBe(0)
            expect(one('.vault-publish-pattern-preview').textContent).toBe('')
            await quiet()
            expect(vaultListings).toBe(1)
            expect(one('.vault-publish-pattern-preview').textContent).toContain(
                '1 note or canvas matches'
            )
            typed('Alph*')
            await quiet()
            // The names are kept: no second listing for another pattern.
            expect(vaultListings).toBe(1)
        })

        test('a render with the Settings tab hidden scans nothing, and a typed draft shows its preview when the tab shows', async () => {
            const { center } = await openView({ settings: SETTINGS })
            typed('Alp')
            await quiet()
            vaultListings = 0
            tabOf('Publish').click()
            center.set({ activity: 'idle' })
            await nextFrame()
            await quiet()
            expect(vaultListings).toBe(0)
        })

        test('a pattern with a slash, and a pattern that the list holds, say so and cannot be added', async () => {
            await openView({ settings: { ...SETTINGS, namePatterns: ['Never *'] } })
            const add = one('.vault-publish-patterns .vault-publish-card-add') as HTMLButtonElement
            expect(add.disabled).toBe(true)
            typed('Garden/Alpha')
            expect(one('.vault-publish-pattern-preview').textContent).toBe(
                'A pattern reads the name alone: leave out the folder.'
            )
            expect(add.disabled).toBe(true)
            typed('Never *')
            expect(one('.vault-publish-pattern-preview').textContent).toBe(
                'This pattern is on the list already.'
            )
            expect(add.disabled).toBe(true)
            typed('Alpha')
            expect(add.disabled).toBe(false)
        })

        test('Add and Enter ask the center to review the pattern, with no dialog of the view', async () => {
            const { center } = await openView({ settings: SETTINGS })
            const input = typed('Alpha')
            one('.vault-publish-patterns .vault-publish-card-add').click()
            input.dispatchEvent(
                new window.KeyboardEvent('keydown', { key: 'Enter' }) as unknown as Event
            )
            expect(center.patterns).toEqual([
                { action: 'pattern', path: 'Alpha' },
                { action: 'pattern', path: 'Alpha' }
            ])
            expect(openedModal).toBeUndefined()
        })

        test('the review dialog lists only the published notes that leave, and counts only them', async () => {
            const { center } = await openView({
                settings: SETTINGS,
                queue: queueOf({ unchanged: ['Drafts/Live.md'], toRemove: ['Drafts/Gone.md'] })
            })
            center.patternReview = {
                action: 'pattern',
                path: 'Draft*',
                removes: ['Drafts/Gone.md', 'Drafts/Live.md', 'Drafts/Unpublished.md'],
                affects: [],
                opens: [],
                candidates: 0,
                inside: [],
                linkingCandidates: []
            }
            typed('Draft*')
            one('.vault-publish-patterns .vault-publish-card-add').click()
            await settled()
            const dialog = openedModal?.contentEl
            expect(openedModal?.title).toBe('Never publish the notes with this name pattern?')
            expect(
                Array.from(dialog?.querySelectorAll('.vault-publish-name') ?? []).map(
                    (one) => one.textContent
                )
            ).toEqual(['Draft*', 'Drafts/Gone.md', 'Drafts/Live.md'])
            expect(dialog?.textContent).toContain('These 2 published notes and canvases leave')
            expect(dialog?.textContent).toContain('Never publish: 2 notes leave the site')
        })

        test('a review dialog that the author closes tells the controller, which logs that nothing changed (issue 245)', async () => {
            const { center } = await openView({
                settings: SETTINGS,
                queue: queueOf({ unchanged: ['Drafts/Live.md'] })
            })
            const review = {
                action: 'pattern',
                path: 'Draft*',
                removes: ['Drafts/Live.md'],
                affects: [],
                opens: [],
                candidates: 0,
                inside: [],
                linkingCandidates: []
            }
            center.patternReview = review
            typed('Draft*')
            one('.vault-publish-patterns .vault-publish-card-add').click()
            await settled()
            expect(center.cancelled).toEqual([])
            openedModal?.close()
            expect(center.cancelled).toEqual([review])
        })

        test('a remove asks for the review of the removal, and the typed text stays through a render', async () => {
            const { center } = await openView({
                settings: { ...SETTINGS, namePatterns: ['Never *', 'Old *'] }
            })
            const paths = Array.from(
                document.querySelectorAll('.vault-publish-patterns .vault-publish-card-path')
            ).map((path) => path.textContent)
            expect(paths).toEqual(['Never *', 'Old *'])
            typed('Alpha')
            center.set({ activity: 'idle' })
            await nextFrame()
            expect((one('.vault-publish-patterns input') as HTMLInputElement).value).toBe('Alpha')
            one('.vault-publish-patterns .vault-publish-card-remove').click()
            expect(center.reviewed).toEqual([{ action: 'unpattern', path: 'Never *' }])
        })
    })

    test('a change of the settings shows in the line and in the tab at the next frame, and keeps the tab', async () => {
        const { center } = await openView({ settings: SETTINGS })
        tabOf('Settings').click()
        center.set({
            settings: { ...SETTINGS, denyList: ['Garden/Herbs'], noindexFolders: [] }
        })
        await nextFrame()
        expect(one('.vault-publish-settings-line').textContent).toBe(
            'Never published 1 · Hidden properties 2 · Not indexed 0 · Ignored canvases 1'
        )
        expect(
            document.querySelectorAll('.vault-publish-page-settings .vault-publish-card-remove')
                .length
        ).toBe(4)
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
    })

    test('showSettings opens the Settings tab', async () => {
        const { view } = await openView({ settings: SETTINGS })
        view.showSettings()
        expect(tabOf('Settings').getAttribute('aria-selected')).toBe('true')
    })

    test('the Settings tab shows the settings also when a check stopped before the lists (PUB-91)', async () => {
        await openView({
            settings: SETTINGS,
            error: 'The deny list names a folder that does not exist.'
        })
        expect(
            document.querySelectorAll('.vault-publish-page-settings .vault-publish-card').length
        ).toBe(9)
    })
})

/** A queue as a check gives it, with every list that the view reads. */
function queueOf(lists: Partial<PublicationQueue>): PublicationQueue {
    const queue = {
        behind: 0,
        changed: [],
        missing: [],
        movedEdited: [],
        olderThanPublished: [],
        new: [],
        pairings: [],
        proposals: [],
        renamed: [],
        technicalUpdates: [],
        tooLarge: [],
        toRemove: [],
        unchanged: [],
        unpublished: [],
        unpublishedUnderGuard: [],
        ...lists
    }
    return {
        ...queue,
        counts: {
            changed: queue.changed.length,
            new: queue.new.length,
            toRemove: queue.toRemove.length,
            unchanged: queue.unchanged.length
        }
    }
}

const TREE_QUEUE = queueOf({
    new: [
        'Garden/Herbs/Basil.md',
        'Garden/Herbs/Mint.md',
        'Garden/Alpha.md',
        'Shed/Tools/Saws/Hand saw.md'
    ],
    changed: ['Garden/Edited.md', 'Garden/Moved.md', 'Garden/Linked.md'],
    movedEdited: ['Garden/Moved.md'],
    technicalUpdates: ['Garden/Linked.md'],
    unchanged: ['Barn/Hay.md', 'Barn/Straw.md', 'Barn/Loft/Old.md', 'Pond/Fish.md']
})

function listTab(name: string): HTMLElement {
    const found = Array.from(document.querySelectorAll('.vault-publish-tab')).find((tab) =>
        tab.textContent.startsWith(name)
    )
    if (!(found instanceof window.HTMLElement)) {
        throw new Error(`no list ${name}`)
    }
    return found
}

/** The rows of the list as text: a folder with its mark and its count, a note with its name. */
function shownLines(): string[] {
    return Array.from(document.querySelectorAll('.vault-publish-rows .vault-publish-row')).map(
        (row) => {
            const name =
                row.querySelector('.vault-publish-folder-name, .vault-publish-path')?.textContent ??
                ''
            if (row.classList.contains('vault-publish-folder')) {
                const open = row
                    .querySelector('.vault-publish-folder-name')
                    ?.getAttribute('aria-expanded')
                const counts = Array.from(row.querySelectorAll('.vault-publish-count')).map(
                    (one) => one.textContent
                )
                return `${open === 'true' ? 'v' : '>'} ${name} [${counts.join('|')}]`
            }
            return `  ${name}`
        }
    )
}

function folderRow(path: string): HTMLElement {
    return one(`.vault-publish-folder[data-folder="${path}"]`)
}

describe('the tree of folders of the lists (issue 235)', () => {
    test('every list shows a tree by default; the folders of New are open, a chain is one row', async () => {
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        expect(shownLines()).toEqual([
            'v Garden [0 / 3]',
            'v Herbs [0 / 2]',
            '  Basil',
            '  Mint',
            '  Alpha',
            'v Shed / Tools / Saws [0 / 1]',
            '  Hand saw'
        ])
        // A note keeps its full path for the eye and a screen reader.
        const basil = one(
            '.vault-publish-row[data-path="Garden/Herbs/Basil.md"] .vault-publish-path'
        )
        expect(basil.getAttribute('title')).toBe('Garden/Herbs/Basil.md')
        // A small indent per level.
        expect(folderRow('Garden/Herbs').style.getPropertyValue('--vault-publish-depth')).toBe('1')
    })

    test('the folders of Unchanged start closed; a click on a name opens it, the keyboard too', async () => {
        await openView({ queue: TREE_QUEUE })
        listTab('Unchanged').click()
        expect(shownLines()).toEqual(['> Barn [3]', '> Pond [1]'])
        // A list with no check box has no column of boxes: the names start after the fold.
        expect(folderRow('Barn').querySelector('input')).toBeNull()
        expect(document.querySelector('.vault-publish-rows .vault-publish-box')).toBeNull()
        one('.vault-publish-folder[data-folder="Barn"] .vault-publish-folder-name').click()
        expect(shownLines()).toEqual(['v Barn [3]', '> Loft [1]', '  Hay', '  Straw', '> Pond [1]'])
        press(
            one('.vault-publish-folder[data-folder="Barn/Loft"] .vault-publish-folder-name'),
            'ArrowRight'
        )
        expect(shownLines()).toContain('  Old')
        press(one('.vault-publish-folder[data-folder="Barn"] .vault-publish-folder-name'), 'Enter')
        expect(shownLines()).toEqual(['> Barn [3]', '> Pond [1]'])
    })

    test('a filter opens every folder, so a match shows', async () => {
        const { view } = await openView({ queue: TREE_QUEUE })
        view.showNote('Barn/Loft/Old.md')
        expect(shownLines()).toEqual(['v Barn / Loft [1]', '  Old'])
    })

    test('a folder has a tri-state box with "ticked / total"; its tick follows the rules of Select shown', async () => {
        const { center } = await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        const box = (path: string): HTMLInputElement =>
            folderRow(path).querySelector('input') as unknown as HTMLInputElement
        one('.vault-publish-row[data-path="Garden/Herbs/Basil.md"] input').click()
        await nextFrame()
        expect(box('Garden').indeterminate).toBe(true)
        expect(box('Garden').checked).toBe(false)
        expect(box('Garden').getAttribute('aria-label')).toBe(
            'Select the folder \u2068Garden\u2069'
        )
        expect(shownLines()[0]).toBe('v Garden [1 / 3]')
        box('Garden').click()
        await nextFrame()
        expect([...center.state.choices.include].sort()).toEqual([
            'Garden/Alpha.md',
            'Garden/Herbs/Basil.md',
            'Garden/Herbs/Mint.md'
        ])
        expect(box('Garden').checked).toBe(true)
        expect(box('Garden').indeterminate).toBe(false)
        // A second click unticks the folder; Shed keeps its state.
        box('Garden').click()
        await nextFrame()
        expect(center.state.choices.include).toEqual([])
    })

    test('the line under the filters says what the tick of a folder left', async () => {
        const { center } = await openView({ queue: TREE_QUEUE })
        listTab('Changed').click()
        const box = (): HTMLInputElement =>
            folderRow('Garden').querySelector('input') as unknown as HTMLInputElement
        // The changed note is ticked by default: the tick ticks nothing more, so it unticks.
        box().click()
        await nextFrame()
        expect(center.state.choices.hold).toEqual(['Garden/Edited.md'])
        // The technical updates follow their one line: the untick of a folder leaves them.
        expect(center.state.choices.holdTechnical).toBe(false)
        expect(one('.vault-publish-summary .vault-publish-bulk').textContent).toContain(
            'The untick of the folder \u2068Garden\u2069 leaves 1 technical update'
        )
        box().click()
        await nextFrame()
        expect(center.state.choices.hold).toEqual([])
        expect(center.state.choices.include).toEqual([])
        expect(one('.vault-publish-summary .vault-publish-bulk').textContent).toContain(
            'leaves 1 note that needs a tick of its own'
        )
    })

    test('in To remove, the tick of a folder and Select shown tick the notes missing from this vault (issue 267)', async () => {
        const gone = ['Attic/Gone.md', 'Attic/Lost.md', 'Cellar/Away.md']
        const { center } = await openView({ queue: queueOf({ toRemove: gone, missing: gone }) })
        listTab('To remove').click()
        // Nothing is ticked before the author acts (rule 19).
        expect(center.state.choices.unpublish).toEqual([])
        folderRow('Attic').querySelector<HTMLElement>('input')?.click()
        await nextFrame()
        expect([...center.state.choices.unpublish].sort()).toEqual([
            'Attic/Gone.md',
            'Attic/Lost.md'
        ])
        expect(one('.vault-publish-summary').textContent).not.toContain('tick of')
        Array.from(document.querySelectorAll<HTMLElement>('.vault-publish-summary button'))
            .find((button) => button.textContent === 'Select shown')
            ?.click()
        await nextFrame()
        expect([...center.state.choices.unpublish].sort()).toEqual([...gone].sort())
        expect(one('.vault-publish-summary').textContent).not.toContain('tick of')
    })

    test('the menu of a folder of published notes removes the whole folder, after a confirmation; nothing leaves before Publish', async () => {
        const { center } = await openView({ queue: TREE_QUEUE })
        listTab('Unchanged').click()
        one('.vault-publish-folder[data-folder="Barn"] .vault-publish-more').click()
        const titles = shownMenu?.map((item) => item.title)
        expect(titles).toContain('Remove this folder from the site (3 notes)…')
        expect(titles).toContain('Never publish the folder \u2068Barn\u2069…')
        shownMenu?.find((item) => item.title.startsWith('Remove this folder'))?.click()
        // The confirmation: the count and the first paths, and nothing marked yet.
        expect(openedModal?.title).toBe('Remove 3 notes from the site?')
        const dialog = openedModal?.contentEl
        expect(dialog?.textContent).toContain('Nothing leaves the site before you click Publish')
        expect(
            Array.from(
                dialog?.querySelectorAll('.vault-publish-dialog-list .vault-publish-name') ?? []
            ).map((line) => line.textContent)
        ).toEqual(['Barn/Hay.md', 'Barn/Loft/Old.md', 'Barn/Straw.md'])
        expect(center.state.choices.takeDown ?? []).toEqual([])
        const mark = Array.from(dialog?.querySelectorAll('button') ?? []).find(
            (button) => button.textContent === 'Mark 3 notes for removal'
        )
        mark?.click()
        await nextFrame()
        expect([...(center.state.choices.takeDown ?? [])].sort()).toEqual([
            'Barn/Hay.md',
            'Barn/Loft/Old.md',
            'Barn/Straw.md'
        ])
        expect(shownLines()[0]).toBe('> Barn [3 to remove]')
        expect(one('.vault-publish-summary').textContent).toContain('To remove 3')
        // The undo of the folder takes every mark away again.
        one('.vault-publish-folder[data-folder="Barn"] .vault-publish-more').click()
        expect(shownMenu?.map((item) => item.title)).toContain(
            'Keep this folder on the site (3 notes)'
        )
        shownMenu?.find((item) => item.title.startsWith('Keep this folder'))?.click()
        await nextFrame()
        expect(center.state.choices.takeDown).toEqual([])
    })

    test('the menu of a folder of new notes has no removal', async () => {
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        one('.vault-publish-folder[data-folder="Garden"] .vault-publish-more').click()
        expect(shownMenu?.some((item) => item.title.startsWith('Remove'))).toBe(false)
        expect(shownMenu?.map((item) => item.title)).toContain('Collapse')
    })

    test('the switch Tree | Flat keeps the flat lists, and the choice is kept on the device', async () => {
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        const flat = Array.from(document.querySelectorAll('.vault-publish-layout button')).find(
            (button) => button.textContent === 'Flat'
        ) as HTMLElement
        expect(flat.getAttribute('aria-pressed')).toBe('false')
        flat.click()
        expect(shownLines()).toEqual([
            '  Garden/Herbs/Basil.md',
            '  Garden/Herbs/Mint.md',
            '  Garden/Alpha.md',
            '  Shed/Tools/Saws/Hand saw.md'
        ])
        expect(localValues.get(LIST_LAYOUT_KEY)).toBe('flat')
        document.body.replaceChildren()
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        expect(document.querySelector('.vault-publish-folder')).toBeNull()
    })

    test('the check box column keeps its width on a narrow pane (a phone)', async () => {
        const plugin = document.createElement('style')
        plugin.textContent = await readFile(STYLES, 'utf8')
        document.head.append(plugin)
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        expect(window.getComputedStyle(one('.vault-publish-fold') as never).flexShrink).toBe('0')
        const box = one('.vault-publish-row[data-path="Garden/Alpha.md"] input')
        expect(window.getComputedStyle(box as never).flexShrink).toBe('0')
        // In the flat Unchanged, with no box at all, every path starts at the same place.
        Array.from(document.querySelectorAll<HTMLElement>('.vault-publish-layout button'))
            .find((button) => button.textContent === 'Flat')
            ?.click()
        listTab('Unchanged').click()
        expect(document.querySelectorAll('.vault-publish-rows .vault-publish-row').length).toBe(4)
        expect(document.querySelector('.vault-publish-rows .vault-publish-box')).toBeNull()
    })

    test('the confirmation of a large folder says how many more notes it marks, under the list of paths', async () => {
        const many = Array.from({ length: 11 }, (_, index) => `Barn/Note ${String(index + 10)}.md`)
        await openView({ queue: queueOf({ unchanged: many }) })
        listTab('Unchanged').click()
        one('.vault-publish-folder[data-folder="Barn"] .vault-publish-more').click()
        shownMenu?.find((item) => item.title.startsWith('Remove this folder'))?.click()
        const dialog = openedModal?.contentEl
        const list = dialog?.querySelector('.vault-publish-dialog-list')
        expect(list?.querySelectorAll('.vault-publish-name').length).toBe(8)
        // Outside the list that scrolls, so it always shows, also on a phone.
        const more = dialog?.querySelector('.vault-publish-more-paths')
        expect(more?.textContent).toBe('and 3 more')
        expect(list?.contains(more ?? null)).toBe(false)
        expect(list?.nextElementSibling).toBe(more)
    })
})

describe('the filter chips of the lists (issue 248)', () => {
    const ARTICLES = { name: 'articles', displayName: 'Articles' }
    const MAPS = { name: 'maps', displayName: 'Maps' }

    /** Invented facts for the notes of TREE_QUEUE. */
    function describeNotes(): void {
        const tags = (...names: string[]): { tag: string }[] => names.map((tag) => ({ tag }))
        CHIP_CACHE.set('Garden/Herbs/Basil.md', {
            tags: tags('#herbs'),
            frontmatter: { status: 'draft' }
        })
        CHIP_CACHE.set('Garden/Herbs/Mint.md', {
            tags: tags('#herbs/mint'),
            frontmatter: { status: 'done' }
        })
        CHIP_CACHE.set('Garden/Alpha.md', {
            tags: tags('#garden'),
            frontmatter: { status: 'draft', kind: ['plant', 'tool'] }
        })
        CHIP_CACHE.set('Garden/Edited.md', { tags: tags('#garden'), frontmatter: {} })
        CHIP_CACHE.set('Garden/Linked.md', { tags: tags('#garden'), frontmatter: {} })
        CHIP_CACHE.set('Barn/Hay.md', { frontmatter: { status: 'draft', tags: ['farm'] } })
        CHIP_CACHE.set('Barn/Straw.md', { frontmatter: { status: 'done', tags: ['farm/old'] } })
        CHIP_CACHE.set('Barn/Loft/Old.md', { frontmatter: { status: 'draft' } })
        CHIP_TYPES.set('Barn/Hay.md', ARTICLES)
        CHIP_TYPES.set('Barn/Straw.md', ARTICLES)
        CHIP_TYPES.set('Barn/Loft/Old.md', MAPS)
    }

    function chipInput(label: string): HTMLInputElement {
        return one(
            `.vault-publish-filter-chips input[aria-label="${label}"]`
        ) as unknown as HTMLInputElement
    }

    /** Types in one of the three fields and commits, as the author does. */
    function addChip(kind: 'type' | 'tag' | 'property', text: string): void {
        const input = chipInput(
            { type: 'Filter by note type', tag: 'Filter by tag', property: 'Filter by property' }[
                kind
            ]
        )
        input.value = text
        input.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event)
    }

    function chipLabels(): string[] {
        return Array.from(
            document.querySelectorAll('.vault-publish-filter-chip-list .vault-publish-filter-chip')
        ).map((chip) => chip.textContent.replace(/\s*×$/u, ''))
    }

    test('a note type chip shows the published notes of that type; a note with no type is hidden', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        listTab('Unchanged').click()
        addChip('type', 'articles')
        await nextFrame()
        expect(chipLabels()).toEqual(['Type: articles'])
        expect(shownLines()).toEqual(['v Barn [2]', '  Hay', '  Straw'])
        expect(one('.vault-publish-summary').textContent).toContain('Shown 2 of 4')
    })

    test('a tag chip also shows the nested tags, from the tags of the text and of the property', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        addChip('tag', '#herbs')
        await nextFrame()
        expect(shownLines()).toEqual(['v Garden / Herbs [0 / 2]', '  Basil', '  Mint'])
        listTab('Unchanged').click()
        expect(shownLines()).toEqual([])
        document
            .querySelector('.vault-publish-filter-chip')
            ?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event)
        addChip('tag', 'farm')
        await nextFrame()
        expect(shownLines()).toEqual(['v Barn [2]', '  Hay', '  Straw'])
    })

    test('a property chip is a key alone, or a key and a value, in a value or in a list', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        addChip('property', 'status = draft')
        await nextFrame()
        expect(chipLabels()).toEqual(['Property: status = draft'])
        expect(shownLines()).toEqual(['v Garden [0 / 2]', 'v Herbs [0 / 1]', '  Basil', '  Alpha'])
        document.querySelector<HTMLElement>('.vault-publish-filter-chip')?.click()
        addChip('property', 'kind = tool')
        await nextFrame()
        expect(shownLines()).toEqual(['v Garden [0 / 1]', '  Alpha'])
        document.querySelector<HTMLElement>('.vault-publish-filter-chip')?.click()
        addChip('property', 'kind')
        await nextFrame()
        expect(shownLines()).toEqual(['v Garden [0 / 1]', '  Alpha'])
    })

    test('chips of different kinds must all match, chips of one kind match any of them', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        listTab('Unchanged').click()
        addChip('type', 'articles')
        addChip('type', 'maps')
        await nextFrame()
        // OR inside the kind.
        expect(shownLines()).toEqual(['v Barn [3]', 'v Loft [1]', '  Old', '  Hay', '  Straw'])
        addChip('property', 'status = draft')
        await nextFrame()
        // AND across the kinds.
        expect(chipLabels()).toEqual(['Type: articles', 'Type: maps', 'Property: status = draft'])
        expect(shownLines()).toEqual(['v Barn [2]', 'v Loft [1]', '  Old', '  Hay'])
        addChip('tag', 'nothing')
        await nextFrame()
        expect(shownLines()).toEqual([])
    })

    test('the chips stay above the list on every list, work with the path and folder filters, and Clear takes them away', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        addChip('tag', 'garden')
        await nextFrame()
        const chips = one('.vault-publish-filter-chips')
        const summary = one('.vault-publish-summary')
        expect(chips.compareDocumentPosition(summary) & 4).toBe(4)
        listTab('Changed').click()
        expect(chipLabels()).toEqual(['Tag: #garden'])
        expect(shownLines()).toEqual(['v Garden [2 / 2]', '  Edited', '  Linked'])
        // The path filter works with the chips.
        const path = one('.vault-publish-filters input[aria-label="Filter by path"]')
        ;(path as unknown as HTMLInputElement).value = 'linked'
        path.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(shownLines()).toEqual(['v Garden [1 / 1]', '  Linked'])
        Array.from(document.querySelectorAll<HTMLElement>('.vault-publish-filters button'))
            .find((button) => button.textContent === 'Clear')
            ?.click()
        expect(chipLabels()).toEqual([])
    })

    test('the chips are empty after a restart: nothing of them is kept on the device', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        addChip('type', 'articles')
        addChip('tag', 'garden')
        await nextFrame()
        expect(chipLabels()).toEqual(['Type: articles', 'Tag: #garden'])
        expect(localValues.size).toBe(0)
        expect(layoutSaves).toBe(0)
        document.body.replaceChildren()
        await openView({ queue: TREE_QUEUE })
        expect(chipLabels()).toEqual([])
        expect(document.querySelector('.vault-publish-filter-chips')).not.toBeNull()
    })

    test('a click on a chip takes it away; the same chip is added once', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        addChip('tag', 'garden')
        addChip('tag', '#Garden')
        addChip('tag', '  ')
        expect(chipLabels()).toEqual(['Tag: #garden'])
        const chip = one('.vault-publish-filter-chip')
        expect(chip.getAttribute('aria-label')).toBe('Remove the filter ⁨Tag: #garden⁩')
        chip.click()
        expect(chipLabels()).toEqual([])
    })

    test('Select shown and the tick of a folder act on the notes that the chips show, with the same rules', async () => {
        describeNotes()
        const { center } = await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        addChip('tag', 'herbs')
        await nextFrame()
        const button = (label: string): HTMLElement =>
            Array.from(
                document.querySelectorAll<HTMLElement>('.vault-publish-summary button')
            ).find((one) => one.textContent === label) as HTMLElement
        button('Select shown').click()
        await nextFrame()
        expect([...center.state.choices.include].sort()).toEqual([
            'Garden/Herbs/Basil.md',
            'Garden/Herbs/Mint.md'
        ])
        button('Unselect shown').click()
        await nextFrame()
        expect(center.state.choices.include).toEqual([])
        // The folder tick takes the shown notes of the folder only.
        document.querySelector<HTMLElement>('.vault-publish-filter-chip')?.click()
        addChip('property', 'status = draft')
        await nextFrame()
        folderRow('Garden').querySelector<HTMLElement>('input')?.click()
        await nextFrame()
        expect([...center.state.choices.include].sort()).toEqual([
            'Garden/Alpha.md',
            'Garden/Herbs/Basil.md'
        ])
        // On Changed the same rules hold: the untick leaves what the chips hide.
        listTab('Changed').click()
        document.querySelector<HTMLElement>('.vault-publish-filter-chip')?.click()
        addChip('tag', 'garden')
        await nextFrame()
        button('Unselect shown').click()
        await nextFrame()
        expect(center.state.choices.hold).toEqual(['Garden/Edited.md'])
    })

    test('"Remove shown from the site" opens the confirmation of the folder removal, on the published notes that the chips show', async () => {
        describeNotes()
        const { center } = await openView({ queue: TREE_QUEUE })
        const removal = (): HTMLElement | undefined =>
            Array.from(
                document.querySelectorAll<HTMLElement>('.vault-publish-summary button')
            ).find((one) => one.textContent.startsWith('Remove shown'))
        listTab('Unchanged').click()
        // No filter: the whole list is not a thing to remove with one click.
        expect(removal()).toBeUndefined()
        addChip('type', 'articles')
        await nextFrame()
        expect(removal()?.textContent).toBe('Remove shown from the site (2 notes)…')
        removal()?.click()
        expect(openedModal?.title).toBe('Remove 2 notes from the site?')
        const dialog = openedModal?.contentEl
        expect(dialog?.textContent).toContain('Nothing leaves the site before you click Publish')
        expect(
            Array.from(
                dialog?.querySelectorAll('.vault-publish-dialog-list .vault-publish-name') ?? []
            ).map((line) => line.textContent)
        ).toEqual(['Barn/Hay.md', 'Barn/Straw.md'])
        expect(center.state.choices.takeDown ?? []).toEqual([])
        Array.from(dialog?.querySelectorAll('button') ?? [])
            .find((one) => one.textContent === 'Mark 2 notes for removal')
            ?.click()
        await nextFrame()
        expect([...(center.state.choices.takeDown ?? [])].sort()).toEqual([
            'Barn/Hay.md',
            'Barn/Straw.md'
        ])
        // The notes that are marked are not offered again.
        expect(removal()).toBeUndefined()
        // A list of new notes has no removal.
        listTab('New').click()
        expect(removal()).toBeUndefined()
    })

    test('a type chip on New asks the Starter Kit for the unpublished notes and shows the new notes of that type (issue 248)', async () => {
        describeNotes()
        STARTER_KIT_TYPES.set('Garden/Herbs/Basil.md', ARTICLES)
        STARTER_KIT_TYPES.set('Garden/Alpha.md', ARTICLES)
        STARTER_KIT_TYPES.set('Garden/Herbs/Mint.md', MAPS)
        const { center } = await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        expect(center.asked).toEqual([])
        addChip('type', 'articles')
        await nextFrame()
        expect(center.asked[0]).toEqual([
            'Garden/Herbs/Basil.md',
            'Garden/Herbs/Mint.md',
            'Garden/Alpha.md',
            'Shed/Tools/Saws/Hand saw.md'
        ])
        expect(shownLines()).toEqual(['v Garden [0 / 2]', 'v Herbs [0 / 1]', '  Basil', '  Alpha'])
        expect(fileReads).toBe(0)
        expect(document.querySelector('.vault-publish-error')).toBeNull()
    })

    test('the suggestions of the Type field hold the types of unpublished notes too', async () => {
        describeNotes()
        STARTER_KIT_TYPES.set('Garden/Herbs/Mint.md', { name: 'recipes', displayName: 'Recipes' })
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        chipInput('Filter by note type').dispatchEvent(
            new window.Event('focus', { bubbles: true }) as unknown as Event
        )
        await nextFrame()
        const options = (): string[] =>
            Array.from(
                document.querySelectorAll('.vault-publish-filter-chip-inputs datalist')[0]
                    ?.children ?? []
            ).map((option) => option.getAttribute('value') ?? '')
        expect(options()).toEqual(['Articles', 'Maps', 'Recipes'])
    })

    test('without the Starter Kit a type chip uses the published types only, with no message', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        addChip('type', 'articles')
        await nextFrame()
        expect(shownLines()).toEqual([])
        expect(document.querySelector('.vault-publish-error')).toBeNull()
        expect(document.querySelector('.vault-publish-info')).toBeNull()
    })

    test('a tag or property edit while a chip is on refreshes the list and the suggestions', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        addChip('property', 'status = draft')
        await nextFrame()
        expect(shownLines()).toEqual(['v Garden [0 / 2]', 'v Herbs [0 / 1]', '  Basil', '  Alpha'])
        // Mint is edited in Obsidian: its status is now draft.
        CHIP_CACHE.set('Garden/Herbs/Mint.md', { frontmatter: { status: 'draft' } })
        for (const listener of cacheChanged) {
            listener()
        }
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(shownLines()).toEqual([
            'v Garden [0 / 3]',
            'v Herbs [0 / 2]',
            '  Basil',
            '  Mint',
            '  Alpha'
        ])
        // The suggestions read the cache again.
        CHIP_CACHE.set('Garden/Alpha.md', { frontmatter: { mood: 'calm' } })
        chipInput('Filter by property').dispatchEvent(
            new window.Event('focus', { bubbles: true }) as unknown as Event
        )
        const options = Array.from(
            document.querySelectorAll('.vault-publish-filter-chip-inputs datalist')[2]?.children ??
                []
        ).map((option) => option.getAttribute('value'))
        expect(options).toContain('mood')
    })

    test('the path filter and the chips are both empty when the center view is closed and opened again', async () => {
        describeNotes()
        const first = await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        addChip('tag', 'herbs')
        const path = chipInput('Filter by tag').ownerDocument.querySelector(
            '.vault-publish-filters input[aria-label="Filter by path"]'
        ) as unknown as HTMLInputElement
        path.value = 'basil'
        path.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(chipLabels()).toEqual(['Tag: #herbs'])
        expect(shownLines()).toEqual(['v Garden / Herbs [0 / 1]', '  Basil'])
        await first.view.onClose()
        document.body.replaceChildren()
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        expect(chipLabels()).toEqual([])
        expect(
            (
                document.querySelector(
                    '.vault-publish-filters input[aria-label="Filter by path"]'
                ) as unknown as HTMLInputElement
            ).value
        ).toBe('')
        expect(shownLines()).toHaveLength(7)
    })

    test('a filter reads no file: the facts come from the metadata cache and the index of facts', async () => {
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        for (const name of ['New', 'Changed', 'Unchanged']) {
            listTab(name).click()
            addChip('type', 'articles')
            addChip('tag', 'garden')
            addChip('property', 'status = draft')
            await nextFrame()
        }
        expect(cacheLookups).toBeGreaterThan(0)
        expect(fileReads).toBe(0)
    })

    test('the chips wrap on a narrow pane (a phone)', async () => {
        const plugin = document.createElement('style')
        plugin.textContent = await readFile(STYLES, 'utf8')
        document.head.append(plugin)
        describeNotes()
        await openView({ queue: TREE_QUEUE })
        addChip('tag', 'garden')
        const style = (selector: string): CSSStyleDeclaration =>
            window.getComputedStyle(one(selector) as never) as unknown as CSSStyleDeclaration
        expect(style('.vault-publish-filter-chips').flexWrap).toBe('wrap')
        expect(style('.vault-publish-filter-chip-list').flexWrap).toBe('wrap')
        expect(style('.vault-publish-filter-chip-inputs').flexWrap).toBe('wrap')
    })

    test('a note that the cache does not know matches no chip, and no message shows (rule 23)', async () => {
        await openView({ queue: TREE_QUEUE })
        listTab('New').click()
        addChip('tag', 'garden')
        await nextFrame()
        expect(shownLines()).toEqual([])
        expect(document.querySelector('.vault-publish-error')).toBeNull()
    })
})

describe('the confirmation of a state that the tool did not seal (rules 21 and 23)', () => {
    test('a plain line with no commit still has the button of the confirmation, for the commit of the state', async () => {
        const head = 'a1'.repeat(20)
        const center = new FakeCenter({
            error: 'The site holds changes that this vault did not publish or confirm.',
            confirmHead: head
        })
        const asked: string[] = []
        const view = new PublicationCenterView({} as never, {
            ...hostOf(center),
            confirmState: (confirmed) => {
                asked.push(confirmed)
            }
        })
        await view.onOpen()

        const button = [...document.querySelectorAll('button')].find(
            (one) => one.textContent === 'Confirm this state…'
        )
        button?.click()

        expect(button).toBeDefined()
        expect(asked).toEqual([head])
    })
})

describe('never publish a note or a canvas (issue 225)', () => {
    const openMenu = (path: string): void => {
        const found = document.querySelector(`.vault-publish-row[data-path="${path}"]`)
        const more = found?.querySelector<HTMLElement>('.vault-publish-more')
        if (more === null || more === undefined) {
            throw new Error(`no row ${path}: ${shownLines().join(' | ')}`)
        }
        more.click()
    }
    const buttonOf = (text: string): HTMLElement | undefined =>
        Array.from(openedModal?.contentEl.querySelectorAll<HTMLElement>('button') ?? []).find(
            (button) => button.textContent === text
        )

    test('the menu of a new note excludes it at once, with no dialog, as the menu of a canvas does', async () => {
        const queue = queueOf({ new: ['Garden/Alpha.md', 'Boards/One.canvas'] })
        const { center } = await openView({ queue })
        listTab('New').click()

        openMenu('Garden/Alpha.md')
        shownMenu?.find((item) => item.title === 'Never publish this note')?.click()
        await settled()
        openMenu('Boards/One.canvas')
        shownMenu?.find((item) => item.title === 'Never publish this canvas')?.click()
        await settled()

        expect(center.excluded).toEqual([
            { action: 'ignore', paths: ['Garden/Alpha.md'] },
            { action: 'ignore', paths: ['Boards/One.canvas'] }
        ])
        expect(openedModal).toBeUndefined()
        expect(center.applied.map((one) => one.paths[0])).toEqual([
            'Garden/Alpha.md',
            'Boards/One.canvas'
        ])
    })

    test('a published note shows its review first: it leaves at the next publication, and Cancel changes nothing', async () => {
        const queue = queueOf({ unchanged: ['Barn/Hay.md'] })
        const { center } = await openView({ queue })
        center.published = ['Barn/Hay.md']
        listTab('Unchanged').click()
        one('.vault-publish-folder[data-folder="Barn"] .vault-publish-folder-name').click()

        openMenu('Barn/Hay.md')
        shownMenu?.find((item) => item.title === 'Never publish this note')?.click()
        await settled()

        expect(openedModal?.title).toBe('Never publish 1 note?')
        expect(openedModal?.contentEl.textContent).toContain(
            'leaves the site at the next publication. Nothing leaves before you click Publish.'
        )
        expect(openedModal?.contentEl.textContent).toContain('Barn/Hay.md')
        buttonOf('Cancel')?.click()
        await settled()
        expect(center.applied).toEqual([])
        // The log says that the author cancelled it and that nothing changed (issue 245).
        expect(center.cancelled).toHaveLength(1)

        openMenu('Barn/Hay.md')
        shownMenu?.find((item) => item.title === 'Never publish this note')?.click()
        await settled()
        buttonOf('Never publish 1 note')?.click()
        await settled()
        expect(center.applied).toHaveLength(1)
        expect(center.cancelled).toHaveLength(1)
    })

    test('a batch lists only the published notes, a few first and "and N more", with one confirmation', async () => {
        const center = new FakeCenter({ queue: queueOf({}) })
        const published = Array.from(
            { length: 10 },
            (_, index) => `Garden/Note ${String(index)}.md`
        )
        center.published = published
        const paths = [...published, 'Garden/New one.md']

        const done = confirmExclusion(
            {} as never,
            center as unknown as PublicationCenter,
            'ignore',
            paths
        )
        await settled()

        expect(openedModal?.title).toBe('Never publish 11 notes?')
        const lines = Array.from(
            openedModal?.contentEl.querySelectorAll(
                '.vault-publish-dialog-list .vault-publish-name'
            ) ?? []
        ).map((line) => line.textContent)
        expect(lines).toEqual(published.slice(0, 8))
        expect(openedModal?.contentEl.textContent).toContain('and 2 more')
        expect(openedModal?.contentEl.textContent).toContain('10 of them are published')
        expect(center.applied).toEqual([])
        buttonOf('Never publish 11 notes')?.click()
        await done
        expect(center.applied).toHaveLength(1)
    })

    test('the review of a published note names the attachments that leave the site with it (issue 270)', async () => {
        const center = new FakeCenter({ queue: queueOf({}) })
        center.published = ['Barn/Hay.md']
        center.attachments = ['Attachments/hay.png', 'Attachments/barn.pdf']

        const done = confirmExclusion(
            {} as never,
            center as unknown as PublicationCenter,
            'ignore',
            ['Barn/Hay.md']
        )
        await settled()

        expect(openedModal?.title).toBe('Never publish 1 note?')
        const text = openedModal?.contentEl.textContent ?? ''
        expect(text).toContain('Barn/Hay.md')
        expect(text).toContain('2 files that only it uses leave the site with it')
        expect(text).toContain('Attachments/hay.png')
        expect(text).toContain('Attachments/barn.pdf')
        buttonOf('Never publish 1 note')?.click()
        await done
        expect(center.applied).toHaveLength(1)
    })

    test('"Publish again" removes the property at once, with no dialog, also for a published note (issue 270)', async () => {
        const center = new FakeCenter({ queue: queueOf({}) })
        center.published = ['Garden/Gone.md']

        await confirmExclusion({} as never, center as unknown as PublicationCenter, 'unignore', [
            'Garden/Gone.md'
        ])

        expect(openedModal).toBeUndefined()
        expect(center.applied.map((one) => one.paths)).toEqual([['Garden/Gone.md']])
    })

    test('an excluded note shows the lock, and its menu publishes it again', async () => {
        const queue = queueOf({ toRemove: ['Garden/Gone.md'] })
        const { center } = await openView({ queue })
        center.excludedPaths.add('Garden/Gone.md')
        center.set({})
        listTab('To remove').click()

        const row = one('.vault-publish-row[data-path="Garden/Gone.md"]')
        expect(row.querySelector('.vault-publish-excluded-mark')).not.toBeNull()
        openMenu('Garden/Gone.md')
        shownMenu?.find((item) => item.title === 'Publish this note again')?.click()
        await settled()

        expect(center.excluded).toEqual([{ action: 'unignore', paths: ['Garden/Gone.md'] }])
    })

    test('the dialog of the never published notes lists them at once, with plain words and Publish again', async () => {
        const center = new FakeCenter({
            settings: {
                denyList: [],
                noindexFolders: [],
                ignoredPaths: ['Boards/One.canvas'],
                homeTopics: [],
                namePatterns: [],
                excludedNoteTypes: [],
                thirdPartyNoteTypes: [],
                allRightsReservedNoteTypes: [],
                privateProperties: ['lent_to', 'pledged_via']
            }
        })

        new NeverPublishedModal({} as never, center as unknown as PublicationCenter, () => [
            'Garden/Gone.md'
        ]).open()

        expect(openedModal?.title).toBe('Notes and canvases that are never published')
        const names = Array.from(
            openedModal?.contentEl.querySelectorAll('.vault-publish-name') ?? []
        )
        expect(names.map((name) => name.textContent)).toEqual([
            'Boards/One.canvas',
            'Garden/Gone.md'
        ])
        // No term of the guards in the dialog (rule 23).
        const text = openedModal?.contentEl.textContent ?? ''
        for (const term of ['ignored paths', 'deny list', 'publish_ignore']) {
            expect(text).not.toContain(term)
        }
        buttonOf('Publish again')?.click()
        await settled()
        expect(center.excluded).toEqual([{ action: 'unignore', paths: ['Boards/One.canvas'] }])
    })

    test('the dialog never says None when the list could not be read', () => {
        const center = new FakeCenter({})

        new NeverPublishedModal(
            {} as never,
            center as unknown as PublicationCenter,
            () => []
        ).open()

        const text = openedModal?.contentEl.textContent ?? ''
        expect(text).not.toContain('None.')
        expect(text).toContain('cannot be read now')
    })

    test('the dialog says None when nothing is excluded and the list was read', () => {
        const center = new FakeCenter({
            settings: {
                denyList: [],
                noindexFolders: [],
                ignoredPaths: [],
                homeTopics: [],
                namePatterns: [],
                excludedNoteTypes: [],
                thirdPartyNoteTypes: [],
                allRightsReservedNoteTypes: [],
                privateProperties: ['lent_to', 'pledged_via']
            }
        })

        new NeverPublishedModal(
            {} as never,
            center as unknown as PublicationCenter,
            () => []
        ).open()

        expect(openedModal?.contentEl.textContent).toContain('None.')
    })
})

// The changes of a note in its row (issue 213): a toggle button on the rows of
// a published note whose text differs, the same item in the row menu, and a
// fold under the row that reads the published text only when it opens.
describe('the changes of a note in its row (issue 213)', () => {
    const QUEUE = queueOf({
        new: ['Garden/Fresh.md'],
        changed: [
            'Garden/Edited.md',
            'Garden/Linked.md',
            'Garden/Moved.md',
            'Garden/Lagging.md',
            'Garden/Plan.canvas'
        ],
        movedEdited: ['Garden/Moved.md'],
        technicalUpdates: ['Garden/Linked.md'],
        olderThanPublished: ['Garden/Lagging.md'],
        renamed: [{ from: 'Garden/Old place.md', to: 'Garden/Moved.md' }],
        toRemove: ['Garden/Gone.md'],
        unchanged: ['Garden/Same.md']
    })
    const CHANGES: NoteChanges = {
        kind: 'changes',
        properties: {
            kind: 'keys',
            keys: [
                { key: 'status', kind: 'changed', before: 'draft', after: 'published' },
                { key: 'rating', kind: 'added', after: '4' }
            ]
        },
        body: [
            { kind: 'same', text: '# Frost' },
            { kind: 'removed', text: 'In April.' },
            { kind: 'added', text: 'In May.' }
        ]
    }
    const rowOf = (path: string): HTMLElement => one(`.vault-publish-row[data-path="${path}"]`)
    const toggleOf = (path: string): HTMLElement | null =>
        rowOf(path).querySelector<HTMLElement>('.vault-publish-changes-toggle')
    const foldText = (): string[] =>
        Array.from(
            document.querySelectorAll(
                '.vault-publish-changes .vault-publish-changes-line, .vault-publish-changes .vault-publish-diff-line, .vault-publish-changes .vault-publish-changes-heading'
            )
        ).map((line) => line.textContent)

    test('a toggle button on a changed, a moved and edited and an older note only, closed, with no read', async () => {
        const { center } = await openView({ queue: QUEUE })
        listTab('Changed').click()
        expect(toggleOf('Garden/Edited.md')?.getAttribute('aria-expanded')).toBe('false')
        expect(toggleOf('Garden/Edited.md')?.getAttribute('aria-label')).toBe('Show the changes')
        expect(toggleOf('Garden/Moved.md')).not.toBeNull()
        expect(toggleOf('Garden/Linked.md')).toBeNull()
        expect(toggleOf('Garden/Plan.canvas')).toBeNull()
        listTab('Older than published').click()
        expect(toggleOf('Garden/Lagging.md')).not.toBeNull()
        for (const [list, path] of [
            ['New', 'Garden/Fresh.md'],
            ['To remove', 'Garden/Gone.md']
        ] as const) {
            listTab(list).click()
            expect(toggleOf(path)).toBeNull()
        }
        // The lists stay as fast as before: no published text is read.
        expect(center.changesAsked).toEqual([])
    })

    test('a click unfolds the changes under the row, a second click folds them', async () => {
        const { center } = await openView({ queue: QUEUE })
        center.changes.set('Garden/Edited.md', CHANGES)
        listTab('Changed').click()

        toggleOf('Garden/Edited.md')?.click()
        expect(toggleOf('Garden/Edited.md')?.getAttribute('aria-expanded')).toBe('true')
        expect(foldText()).toEqual(['Reading the changes\u2026'])
        await settled()

        expect(center.changesAsked).toEqual(['Garden/Edited.md'])
        // Under its row, before the next row.
        const fold = one('.vault-publish-changes')
        expect(fold.previousElementSibling?.getAttribute('data-path')).toBe('Garden/Edited.md')
        expect(fold.classList.contains('vault-publish-row')).toBe(false)
        // Added and removed lines have a mark of their own, not a color only.
        expect(foldText()).toEqual([
            'Properties',
            '- status: draft',
            '+ status: published',
            '+ rating: 4',
            'Text',
            '  # Frost',
            '- In April.',
            '+ In May.'
        ])
        expect(fold.querySelectorAll('.vault-publish-diff-line.is-added').length).toBe(3)
        expect(fold.querySelectorAll('.vault-publish-diff-line.is-removed').length).toBe(2)
        // The other rows keep their place in the list.
        expect(shownLines()).toContain('  Moved')
        // A render of the rows puts the same drawn changes back, with no read.
        center.set({})
        await nextFrame()
        expect(one('.vault-publish-changes')).toBe(fold)
        expect(center.changesAsked).toEqual(['Garden/Edited.md'])
        // A new check reads them again.
        center.set({ queue: { ...QUEUE } })
        await nextFrame()
        await settled()
        expect(center.changesAsked).toEqual(['Garden/Edited.md', 'Garden/Edited.md'])
        expect(foldText()).toContain('+ In May.')

        toggleOf('Garden/Edited.md')?.click()
        expect(document.querySelector('.vault-publish-changes')).toBeNull()
        expect(toggleOf('Garden/Edited.md')?.getAttribute('aria-expanded')).toBe('false')
    })

    test('an edit of the note reads its open changes again, after a short wait, and shows the old ones meanwhile', async () => {
        const { center } = await openView({ queue: QUEUE })
        center.changes.set('Garden/Edited.md', CHANGES)
        listTab('Changed').click()
        toggleOf('Garden/Edited.md')?.click()
        await settled()
        const edited: NoteChanges = {
            kind: 'changes',
            properties: { kind: 'keys', keys: [] },
            body: [{ kind: 'added', text: 'In June.' }]
        }
        center.changes.set('Garden/Edited.md', edited)
        // A burst of events, and an event of another note.
        center.edited('Garden/Edited.md')
        center.edited('Garden/Edited.md')
        center.edited('Garden/Other.md')
        await settled()
        expect(center.changesAsked).toEqual(['Garden/Edited.md'])
        expect(foldText()).toContain('+ In May.')
        await new Promise((resolve) => setTimeout(resolve, CHANGES_REREAD_DELAY + 50))
        await settled()
        expect(center.changesAsked).toEqual(['Garden/Edited.md', 'Garden/Edited.md'])
        expect(foldText()).toEqual(['Text', '+ In June.'])
        // A closed fold hears of no edit.
        toggleOf('Garden/Edited.md')?.click()
        center.edited('Garden/Edited.md')
        await new Promise((resolve) => setTimeout(resolve, CHANGES_REREAD_DELAY + 50))
        expect(center.changesAsked).toHaveLength(2)
    })

    test('a fold closes when its row leaves the list, and stays closed when it comes back', async () => {
        const { center } = await openView({ queue: QUEUE })
        center.changes.set('Garden/Edited.md', CHANGES)
        listTab('Changed').click()
        toggleOf('Garden/Edited.md')?.click()
        await settled()
        expect(document.querySelector('.vault-publish-changes')).not.toBeNull()
        center.set({ queue: queueOf({ unchanged: ['Garden/Edited.md'] }) })
        await nextFrame()
        expect(document.querySelector('.vault-publish-changes')).toBeNull()
        center.set({ queue: QUEUE })
        await nextFrame()
        expect(toggleOf('Garden/Edited.md')?.getAttribute('aria-expanded')).toBe('false')
        expect(document.querySelector('.vault-publish-changes')).toBeNull()
    })

    test('the row menu has the same item', async () => {
        const { center } = await openView({ queue: QUEUE })
        center.changes.set('Garden/Lagging.md', CHANGES)
        listTab('Older than published').click()
        rowOf('Garden/Lagging.md').querySelector<HTMLElement>('.vault-publish-more')?.click()
        shownMenu?.find((item) => item.title === 'Show the changes')?.click()
        await settled()
        expect(center.changesAsked).toEqual(['Garden/Lagging.md'])
        expect(toggleOf('Garden/Lagging.md')?.getAttribute('aria-expanded')).toBe('true')
        rowOf('Garden/Lagging.md').querySelector<HTMLElement>('.vault-publish-more')?.click()
        expect(shownMenu?.map((item) => item.title)).toContain('Hide the changes')
        // Not in the menu of a new note.
        listTab('New').click()
        rowOf('Garden/Fresh.md').querySelector<HTMLElement>('.vault-publish-more')?.click()
        expect(shownMenu?.some((item) => item.title.endsWith('the changes'))).toBe(false)
    })

    test('a change over the limit says so in one plain line and opens the note', async () => {
        CHIP_CACHE.set('Garden/Edited.md', {})
        const { center } = await openView({ queue: QUEUE })
        center.changes.set('Garden/Edited.md', { kind: 'tooLarge' })
        listTab('Changed').click()
        toggleOf('Garden/Edited.md')?.click()
        await settled()
        expect(foldText()).toEqual(['The changes of this note are too large to show here.'])
        const open = one('.vault-publish-changes button')
        expect(open.textContent).toBe('Open the note')
        open.click()
        expect(openedNotes).toEqual(['Garden/Edited.md'])
    })

    test('properties that change as lines, and a last line with no line break, in plain words', async () => {
        const { center } = await openView({ queue: QUEUE })
        center.changes.set('Garden/Edited.md', {
            kind: 'changes',
            properties: {
                kind: 'lines',
                lines: [
                    { kind: 'same', text: '---' },
                    { kind: 'removed', text: 'title: A' },
                    { kind: 'added', text: 'title: A  ' },
                    { kind: 'same', text: '---' }
                ]
            },
            body: [
                { kind: 'removed', text: 'End.', noEnd: true },
                { kind: 'added', text: 'End.' }
            ]
        })
        listTab('Changed').click()
        toggleOf('Garden/Edited.md')?.click()
        await settled()
        expect(foldText()).toEqual([
            'Properties',
            '  ---',
            '- title: A',
            '+ title: A  ',
            '  ---',
            'Text',
            '- End. (no line break at the end)',
            '+ End.'
        ])
    })

    test('no change to show, and a failure, each in one plain line', async () => {
        const { center } = await openView({ queue: QUEUE })
        center.changes.set('Garden/Edited.md', { kind: 'same' })
        center.changes.set('Garden/Moved.md', new Error(CHANGES_NOT_SHOWN))
        listTab('Changed').click()
        toggleOf('Garden/Edited.md')?.click()
        await settled()
        expect(foldText()).toEqual([
            'No change to show: only properties that are not compared changed.'
        ])
        toggleOf('Garden/Edited.md')?.click()
        toggleOf('Garden/Moved.md')?.click()
        await settled()
        expect(foldText()).toEqual([CHANGES_NOT_SHOWN])
    })
})

const LAST = { at: '2026-12-17T10:22:00Z', line: true, older: false, deploys: true }

describe('the report of the last run in the Log tab (issue 265)', () => {
    const LEFT_OUT: Report = {
        ...REPORT,
        kind: 'publication',
        leftOut: ['Garden/Delta.md is not ready', 'Garden/Echo.md is not ready']
    }

    const FAILED_DEPLOY = {
        push: 'ok',
        takedown: false,
        build: 'failed',
        deploy: 'skipped',
        live: false,
        uploaded: 0,
        deleted: 0,
        warnings: [],
        error: 'exit code 1: secret detail'
    } as const

    test('Publish keeps one plain line with the counts and no report, and the Log tab has the report', async () => {
        await openView({
            report: REPORT,
            lastRun: { at: '2026-12-17T10:22:00Z', line: true, older: false, deploys: true },
            history: [groupOf(1, { report: REPORT })]
        })
        const publish = one('.vault-publish-page-publish')
        const line = one('.vault-publish-page-publish .vault-publish-run-line')
        expect(line.textContent).toBe('Published 1 note, removed 1. See the report in the Log tab.')
        expect(publish.querySelector('.vault-publish-report')).toBeNull()
        const log = one('.vault-publish-page-log')
        expect(log.querySelector('.vault-publish-report')).not.toBeNull()
        expect(log.textContent).toContain('Garden/Alpha.md')
        expect(log.textContent).toContain('Garden/Gamma.md: an image is missing')
    })

    test('the link opens the Log tab, and the center stays on Publish until then', async () => {
        await openView({ report: REPORT, lastRun: LAST })
        expect(tabOf('Publish').getAttribute('aria-selected')).toBe('true')
        const link = one('.vault-publish-run-line-link')
        expect(link.tagName).toBe('BUTTON')
        expect(link.textContent).toBe('See the report in the Log tab.')
        link.click()
        expect(tabOf('Log').getAttribute('aria-selected')).toBe('true')
        expect(one('.vault-publish-page-log').hasAttribute('hidden')).toBe(false)
    })

    test('the line goes at the next check, the report stays in the Log tab', async () => {
        const { center } = await openView({
            report: REPORT,
            lastRun: LAST,
            history: [groupOf(1, { report: REPORT })]
        })
        center.set({ lastRun: { ...LAST, line: false } })
        await nextFrame()
        expect(document.querySelector('.vault-publish-run-line')).toBeNull()
        expect(one('.vault-publish-page-log').querySelector('.vault-publish-report')).not.toBeNull()
    })

    test('the line says that notes were left out, and the Log tab lists them under "Not published"', async () => {
        await openView({
            report: LEFT_OUT,
            lastRun: LAST,
            history: [groupOf(1, { report: LEFT_OUT })]
        })
        expect(one('.vault-publish-run-line').textContent).toBe(
            'Published 1 note, removed 1. 2 notes were not published. See the report in the Log tab.'
        )
        const log = one('.vault-publish-page-log').textContent
        expect(log).toContain('Not published: 2')
        expect(log).toContain('Garden/Delta.md is not ready')
    })

    test('the group has a title with its time, the live addresses as links, and the copy button', async () => {
        await openView({ history: [groupOf(1, { report: REPORT })] })
        const title = one('.vault-publish-log-group .vault-publish-log-group-title').textContent
        expect(title).toMatch(/^Publication, 2031-04-01 /u)
        const link = one('.vault-publish-log-group .vault-publish-report a')
        expect(link.getAttribute('href')).toBe('https://notes.example/Garden/Alpha')
        expect(one('.vault-publish-log-group button.vault-publish-copy')).toBeDefined()
    })

    test('a takedown shows in the same place, with its own title and line', async () => {
        const takedown: Report = {
            kind: 'takedown',
            report: { takenDown: ['Garden/Alpha.md'], warnings: [] } as never,
            addresses: []
        }
        await openView({
            report: takedown,
            lastRun: { at: '2026-12-17T11:00:00Z', line: true, older: false, deploys: true },
            history: [
                groupOf(1, { kind: 'takedown', title: 'Removal from the site', report: takedown })
            ]
        })
        expect(one('.vault-publish-run-line').textContent).toBe(
            'Removed 1 note from the site. See the report in the Log tab.'
        )
        expect(one('.vault-publish-log-group .vault-publish-log-group-title').textContent).toMatch(
            /^Removal from the site, /u
        )
        expect(one('.vault-publish-log-group').textContent).toContain('Removed from the site: 1')
    })

    test('a deploy with no publication is the group, with a copy button', async () => {
        const report = {
            push: 'skipped',
            takedown: false,
            build: 'ok',
            deploy: 'ok',
            uploaded: 3,
            deleted: 0,
            live: true,
            url: 'https://notes.example',
            warnings: []
        } as const
        await openView({
            deployment: { running: false, report, output: '' },
            lastRun: { at: '2026-12-17T12:00:00Z', line: true, older: false, deploys: true },
            history: [groupOf(1, { kind: 'deploy', title: 'Deploy of the site', deploy: report })]
        })
        expect(one('.vault-publish-run-line').textContent).toBe(
            'The site is live (https://notes.example). See the report in the Log tab.'
        )
        const group = one('.vault-publish-log-group')
        expect(group.querySelector('.vault-publish-log-group-title')?.textContent).toMatch(
            /^Deploy of the site, /u
        )
        expect(group.querySelector('button.vault-publish-copy')).not.toBeNull()
        expect(group.querySelector('a')?.getAttribute('href')).toBe('https://notes.example')
    })

    test('a new run adds its group above, and the group of the run before stays as it is', async () => {
        const first = groupOf(1, { report: REPORT })
        const { center } = await openView({ history: [first] })
        const before = one('.vault-publish-log-group .vault-publish-report')
        center.set({ checkedAt: new Date(0) })
        await nextFrame()
        expect(one('.vault-publish-log-group .vault-publish-report')).toBe(before)
        center.set({
            history: [
                first,
                groupOf(2, { report: { ...LEFT_OUT, report: { ...NO_REPORT }, addresses: [] } })
            ]
        })
        await nextFrame()
        const reports = document.querySelectorAll('.vault-publish-log-group .vault-publish-report')
        expect(reports.length).toBe(2)
        expect(reports[0]?.textContent).toContain('Garden/Delta.md')
        expect(reports[1]).toBe(before)
    })

    test('the line is hidden while the group is the run before: during a new run, and after a run with no report', async () => {
        const older = { ...LAST, older: true }
        await openView({ report: REPORT, lastRun: older, activity: 'publishing' })
        expect(document.querySelector('.vault-publish-run-line')).toBeNull()
        document.body.replaceChildren()
        await openView({ report: REPORT, lastRun: older, error: 'The publication failed.' })
        expect(document.querySelector('.vault-publish-run-line')).toBeNull()
        document.body.replaceChildren()
        const { center } = await openView({ report: REPORT, lastRun: older })
        center.set({ lastRun: LAST })
        await nextFrame()
        expect(one('.vault-publish-run-line').textContent).toContain('Published 1 note')
    })

    test('a deploy of an earlier run is in neither the line nor the group', async () => {
        const deployment = {
            running: false,
            report: {
                push: 'ok',
                takedown: false,
                build: 'ok',
                deploy: 'ok',
                live: true,
                url: 'https://notes.example',
                uploaded: 1,
                deleted: 0,
                warnings: []
            },
            output: ''
        } as never
        await openView({
            report: REPORT,
            deployment,
            lastRun: { ...LAST, deploys: false },
            history: [groupOf(1, { report: REPORT })]
        })
        expect(one('.vault-publish-run-line').textContent).not.toContain('live')
        expect(document.querySelector('.vault-publish-deployment')).toBeNull()
    })

    test('the line shows the deploy that failed, and the group keeps its report and its deploy in plain words', async () => {
        await openView({
            report: REPORT,
            deployment: { running: false, report: FAILED_DEPLOY, output: '' },
            lastRun: LAST,
            history: [groupOf(1, { report: REPORT, deploy: FAILED_DEPLOY })]
        })
        const line = one('.vault-publish-run-line').textContent
        expect(line).toContain('The site was not updated.')
        expect(line).toContain('Deploy again')
        expect(line).not.toContain('secret detail')
        const group = one('.vault-publish-log-group')
        expect(group.querySelector('.vault-publish-report')).not.toBeNull()
        expect(group.querySelector('.vault-publish-deployment')).not.toBeNull()
        expect(group.textContent).not.toContain('secret detail')
    })

    test('the output of a deploy shows only in the group of that deploy, while this load keeps it', async () => {
        const report = { ...FAILED_DEPLOY }
        await openView({
            deployment: { running: false, report, output: 'Building the site' },
            history: [groupOf(1, { deploy: { ...FAILED_DEPLOY } }), groupOf(2, { deploy: report })]
        })
        const [newest, older] = groups()
        expect(newest?.textContent).toContain('Output of the deploy')
        expect(older?.textContent).not.toContain('Output of the deploy')
    })

    test('the link of the line has a focus ring of its own', async () => {
        const css = await readFile(STYLES, 'utf8')
        expect(css).toContain('.vault-publish-run-line-link:focus-visible')
    })
})
