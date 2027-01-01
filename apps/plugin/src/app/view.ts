import { FuzzySuggestModal, ItemView, Menu, Modal, Notice, Setting, setIcon } from 'obsidian'
import type { App, ViewStateResult, WorkspaceLeaf } from 'obsidian'
import {
    bulkScope,
    bulkText,
    filterRows,
    leavingLive,
    liveOnSite,
    pairByHand,
    previewOfGuard,
    rowsOf,
    setTicks,
    summaryOf,
    togglePairing,
    toggleRemoval,
    toggleRow,
    withProgress,
    toggleTechnical,
    setRemovals,
    progressMeter,
    progressStepText,
    progressText,
    lastKnownText,
    withheldCardsText,
    propertyLines,
    showsChanges
} from '../publishing/center.ts'
import type { Filter, NoteChanges, Row, RowGroup, ViewList } from '../publishing/center.ts'
import type { QueueLists } from '../publishing/queue.ts'
import { withContext } from '../publishing/line-diff.ts'
import type { DiffLine } from '../publishing/line-diff.ts'
import type { EditAction, EditEvent } from '../publishing/edits.ts'
import type { PublicationQueue } from '../publishing/queue.ts'
import { isCanvasFile } from '../publishing/canvas.ts'
import { isNeededProperty, isPropertyName } from '../publishing/configuration.ts'
import { foldedForm } from '../publishing/names.ts'
import { chipLabel, parsePropertyChip, sameChip, tagName, tagsOf } from '../publishing/chips.ts'
import type { Chip, ChipFacts } from '../publishing/chips.ts'
import {
    flatLines,
    folderKeepTitle,
    folderRemovalTitle,
    folderTickLeft,
    folderTickOf,
    folderTickText,
    folderTree,
    isRemovableRow,
    rowsOfFolder,
    shownRemovalTitle,
    tickFolder,
    treeLines
} from '../publishing/folder-tree.ts'
import type { FolderLine, FolderTree, NoteLine, TreeLine } from '../publishing/folder-tree.ts'
import {
    isNamePattern,
    matchesLetters,
    nameLettersOf,
    patternLettersOf
} from '../publishing/glob.ts'
import { sortByCodePoint } from '../publishing/order.ts'
import type { ProposalReview, StoreSettingReview, WithheldCards } from '../publishing/tool.ts'
import type { StoreSettingAction } from '../publishing/tool.ts'
import { TextSuggest } from './text-suggest.ts'
import { addCopyButton, NO_COPY, plainText } from './copy.ts'
import { destinationText } from './destination.ts'
import {
    addressOf,
    CHANGES_NOT_SHOWN,
    configurationChangeText,
    deployNotSetText,
    deployText,
    exclusionKind,
    exclusionTitle,
    listsAfterRunText,
    onlyDeployProgressChanged,
    onlyProgressChanged,
    refreshingText,
    REPORT_LINK,
    rowFolderTitle,
    runLineText,
    shownWarnings,
    sortedForView
} from './center.ts'
import type {
    CenterState,
    CheckProgress,
    DeploymentState,
    ExclusionAction,
    ExclusionReview,
    FolderChoice,
    StoreSettings,
    PublicationCenter,
    Report
} from './center.ts'
import { ROW_LABELS, SLOW, stepLine, WORKING } from '../publishing/progress-view.ts'
import { succeeded } from '../publishing/deploy.ts'
import type { Measures } from './measures.ts'
import { isolateName, isolateNames, shownTime, waysOut } from './messages.ts'
import { noteTarget } from './note-paths.ts'
import { loadListLayout, saveListLayout } from './settings.ts'
import type { LogGroup } from './log-history.ts'
import type { ListLayout } from './settings.ts'

// The view of the publication center (TOOL-20 to TOOL-22, TOOL-25, decision
// R67): a tab in the main area that shows the state of the controller and the
// rows of the model. It holds no rule of the publishing logic: every rule is
// behind SEAM-01 and SEAM-02, and the author checks this view by hand in a
// test vault (section 18.1 of the spec).

export const VIEW_TYPE = 'dsebastien-vault-publish-center'

/** The height of a row of the lists, in pixels: the virtual list needs one height (PERF-12). */
const ROW_HEIGHT = 30

/** The rows that the virtual list renders above and below the visible ones. */
const MARGIN_ROWS = 10

/** The wait after the last edit of a note whose changes are open, then a read (issue 213). */
export const CHANGES_REREAD_DELAY = 500

/** The unchanged lines that the changes of a note show around each change (issue 213). */
const CHANGES_CONTEXT = 3

/**
 * The changes of a note under its row (issue 213): read when it opens, again
 * after a check. `checked` is the queue of the check that the lists showed
 * when they were read: another queue is another check, so they are read again.
 */
type Unfolded =
    | {
          readonly kind: 'reading'
          readonly checked: PublicationQueue | undefined
          readonly shown?: NoteChanges
      }
    | {
          readonly kind: 'shown'
          readonly checked: PublicationQueue | undefined
          readonly changes: NoteChanges
      }
    | { readonly kind: 'failed'; readonly checked: PublicationQueue | undefined }

/** The changes that the fold shows: the ones read, or the earlier ones during a new read. */
function changesOf(unfolded: Unfolded): NoteChanges | undefined {
    return unfolded.kind === 'shown'
        ? unfolded.changes
        : unfolded.kind === 'reading'
          ? unfolded.shown
          : undefined
}

/** A line of the virtual list: a folder, a note, or a part of the changes of the note above it. */
type ListLine =
    | TreeLine
    | {
          readonly kind: 'changes'
          readonly path: string
          readonly part: number
          readonly parts: number
      }

/** The most lines of a section that is not virtual: the moves, the pairings, a list of a report. */
const SECTION_LINES = 200

/** The first paths of the confirmation of the removal of a folder (issue 235). */
const FIRST_PATHS = 8

const LISTS: readonly { list: ViewList; label: string }[] = [
    { list: 'new', label: 'New' },
    { list: 'changed', label: 'Changed' },
    // Shown only when it has a note: a narrow pane keeps its tabs (R108).
    { list: 'older', label: 'Older than published' },
    { list: 'toRemove', label: 'To remove' },
    { list: 'unchanged', label: 'Unchanged' }
]

/** What a row says next to its path. */
const GROUP_TEXT: Record<RowGroup, string> = {
    candidate: '',
    paired: 'paired',
    changed: '',
    technical: 'technical update',
    movedEdited: 'moved, its new text waits for a tick',
    older: 'another device published a newer text',
    forced: 'a guard excludes it: every publication removes it',
    unpublishedUnderGuard: 'unpublished, a guard excludes it: its entry leaves the store',
    unpublish: 'will be unpublished',
    missing: 'missing from this vault',
    unchanged: ''
}

/** The rows of a published note: the ones that the author can copy the address of or remove from the site. */
const PUBLISHED_GROUPS = new Set<RowGroup>([
    'changed',
    'technical',
    'movedEdited',
    'older',
    'forced',
    'unpublish',
    'missing',
    'unchanged'
])

/** The rows of a note or a canvas of the vault that the author can exclude (issues 164 and 225). */
const IGNORABLE_GROUPS: ReadonlySet<RowGroup> = new Set<RowGroup>([
    'candidate',
    'changed',
    'technical',
    'movedEdited',
    'older',
    'unpublish',
    'unchanged'
])

/** What the view says of the action of an edit of the guards (R69). */
const ACTION_TEXT: Record<EditAction, string> = {
    deny: 'Deny the folder',
    allow: 'Allow the folder',
    ignore: 'Ignore the note',
    unignore: 'Stop ignoring the note',
    noindex: 'Mark the folder noindex',
    index: 'Let the folder be indexed',
    topic: 'Show the tag as a topic of the home page',
    untopic: 'Stop showing the tag as a topic of the home page',
    raise: 'Move the topic of the home page one place up',
    pattern: 'Never publish the notes with this name pattern',
    unpattern: 'Publish the notes with this name pattern again',
    type: 'Never publish the note type',
    untype: 'Publish the note type again',
    thirdparty: 'Mark the notes of the note type as the content of other people',
    unthirdparty: 'Mark the notes of the note type as my own text',
    reserved: 'Mark the notes of the note type as all rights reserved',
    unreserved: 'Put the notes of the note type under my license again',
    hide: 'Hide the property on the site',
    show: 'Show the property on the site again'
}

/** What the view says of the action of an edit: `ignore` and `unignore` name a canvas or a note (issue 164). */
function actionText(action: EditAction, path: string): string {
    if (isCanvasFile(path) && action === 'ignore') {
        return 'Ignore the canvas'
    }
    if (isCanvasFile(path) && action === 'unignore') {
        return 'Stop ignoring the canvas'
    }
    return ACTION_TEXT[action]
}

/**
 * Writes one event of the edits of the guards: its action, its path in an
 * element of its own (isolated from the text around it), its state, the
 * notes that it takes off the site, and who asked for it.
 */
function eventLine(parent: HTMLElement, event: EditEvent): void {
    const name = (text: string): void => {
        parent.createSpan({ cls: 'vault-publish-name', text, attr: { dir: 'auto' } })
    }
    parent.appendText(`${actionText(event.action, event.path)} `)
    name(event.path)
    const removes = event.removes?.length ?? 0
    const affects = event.affects?.length ?? 0
    const leave =
        removes === 0
            ? ''
            : ` · ${removes.toLocaleString()} ${removes === 1 ? 'entry leaves' : 'entries leave'} the content store`
    const lose =
        affects === 0
            ? ''
            : ` · ${affects.toLocaleString()} published ${affects === 1 ? 'note loses' : 'notes lose'} an attachment`
    parent.appendText(` · ${event.state}${leave}${lose} · `)
    // The names of the face and of the device are isolated too: a
    // right-to-left mark in the name of a device never reorders the line.
    name(event.face)
    parent.appendText(', ')
    name(event.device)
    parent.appendText(`, ${shownTime(event.time)}`)
}

/** A text isolated from the text around it in an attribute (`isolateName`): an aria-label has no element of its own. */
function isolated(text: string): string {
    return isolateName(text)
}

/** What the view needs of the plugin. */
export interface ViewHost {
    readonly center: PublicationCenter
    readonly measures: Measures
    /** The moment of the command that opened the view, for PERF-01, or `undefined`. */
    takeOpenStart(): number | undefined
    /** Opens the settings tab of the plugin. */
    openSettings(): void
    /** Asks the author to confirm the removal of the lock of the device, then removes it. */
    confirmUnlock(): void
    /** Asks the author to confirm the state of the content store at this commit (R104), then seals it. */
    confirmState(head: string): void
}

/**
 * Writes "from → to" with each path in an element of its own, isolated from
 * the text around it: a right-to-left mark in a file name never reorders the
 * other name.
 */
function names(parent: HTMLElement, from: string, to: string): void {
    parent.createSpan({ cls: 'vault-publish-name', text: from, attr: { dir: 'auto' } })
    parent.appendText(' → ')
    parent.createSpan({ cls: 'vault-publish-name', text: to, attr: { dir: 'auto' } })
}

/**
 * Opens the dialog of a change of a setting of the content store with its
 * review, and changes it only on the confirmation (R114). The menus of a
 * folder use it too (issue 207): a review that failed opens no dialog, and
 * the error of the center says why.
 */
export function confirmSetting(
    app: App,
    center: PublicationCenter,
    reviewing: Promise<StoreSettingReview | undefined>
): void {
    void reviewing.then((review) => {
        if (review === undefined) {
            return
        }
        new ConfirmProposalModal(
            app,
            review,
            () => {
                void center.changeSetting(review)
            },
            center.state.queue,
            (name) => center.noteTypeDisplayName(name),
            // A close with no confirmation: the log says that nothing changed (issue 245).
            () => {
                center.reviewCancelled(review)
            }
        ).open()
    })
}

/**
 * Why a name cannot join the hidden properties (R218), in plain words, or
 * `undefined` when it can. The tool checks the same rules again before it
 * writes; `hidden` holds the folded forms of the list.
 */
function whyNotHidden(name: string, hidden: ReadonlySet<string>): string | undefined {
    if (name === '') {
        return 'Write the name of a property.'
    }
    if (name.startsWith(':') || name.endsWith(':')) {
        return 'Write the name without the colon at its start or its end.'
    }
    if (!isPropertyName(name)) {
        return 'This name has a character that does not show. Write it again by hand.'
    }
    if (isNeededProperty(name)) {
        return `The site needs the property "${isolated(name)}", so it cannot be hidden.`
    }
    return hidden.has(foldedForm(name))
        ? `The property "${isolated(name)}" is hidden already.`
        : undefined
}

/** The wait before the preview of a name pattern, in milliseconds (issue 262). */
const PATTERN_DELAY = 150

/** The tabs of the center, in their order: Publish is the main one and opens first. */
const PAGES = [
    { page: 'publish', label: 'Publish' },
    { page: 'log', label: 'Log' },
    { page: 'settings', label: 'Settings' }
] as const

type Page = (typeof PAGES)[number]['page']

function isPage(value: unknown): value is Page {
    return PAGES.some(({ page }) => page === value)
}

/**
 * The counts of the settings, with the names of their lists; `undefined`
 * when the settings are not read yet or every count is 0.
 */
function settingCounts(settings: StoreSettings | undefined): [string, number][] | undefined {
    if (settings === undefined) {
        return undefined
    }
    const counts: [string, number][] = [
        ['Never published', settings.denyList.length],
        ['Hidden properties', settings.privateProperties.length],
        ['Not indexed', settings.noindexFolders.length],
        ['Ignored canvases', settings.ignoredPaths.length]
    ]
    return counts.some(([, count]) => count > 0) ? counts : undefined
}

/**
 * One line of the changes of a note (issue 213): its mark (`+` added, `-`
 * removed, a space unchanged), then its text. A last line with no line break
 * says so.
 */
function diffLine(parent: HTMLElement, line: DiffLine): void {
    const mark = line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '
    const element = parent.createDiv({
        cls:
            line.kind === 'same'
                ? 'vault-publish-diff-line'
                : `vault-publish-diff-line is-${line.kind}`,
        text: `${mark} ${line.text}`
    })
    if (line.noEnd === true) {
        element.createSpan({
            cls: 'vault-publish-diff-no-end',
            text: ' (no line break at the end)'
        })
    }
}

/** The count of the views of the center that opened, for the ids of their tabs. */
let views = 0

export class PublicationCenterView extends ItemView {
    #list: ViewList = 'changed'
    #filter: Filter = { text: '', folder: '', chips: [] }
    #unsubscribe: (() => void) | undefined
    /** The end of the events of the notes, for the open changes (issue 213). */
    #unsubscribeNotes: (() => void) | undefined
    /** The waits after an edit of a note whose changes are open, by path. */
    readonly #rereads = new Map<string, number>()
    /** The state of the last full render: a change of the progress alone renders the header only (issue 149). */
    #rendered: CenterState | undefined
    /** The moment of the last change of a filter or of a tick, for PERF-07. */
    #changeStart: number | undefined
    #rows: Row[] = []
    #shown: Row[] = []
    /** The tree of folders of the shown rows (issue 235); `undefined` in the flat layout. */
    #tree: FolderTree | undefined
    /** The lines of the virtual list: the folders and notes of the tree, or flat rows. */
    #lines: ListLine[] = []
    /** The notes whose changes show under their rows (issue 213), by path. */
    readonly #unfolded = new Map<string, Unfolded>()
    /** The element of the changes of a note, drawn once, with its rows and its scroll. */
    readonly #changesDrawn = new WeakMap<
        Unfolded,
        { readonly element: HTMLElement; readonly rows: number; scrollTop: number }
    >()
    /** True when a row of the list has a check box: else the list has no column of boxes (Unchanged). */
    #hasBoxes = false
    /** A tree of folders or flat paths (issue 235), kept on the device. */
    #layout: ListLayout = 'tree'
    /** The folders that the author opened or closed, by list: the others keep their default. */
    readonly #toggled = new Map<ViewList, Set<string>>()
    /** True when a filter was set at the last render: a filter opens every folder. */
    #filtered = false
    /** What the last tick of a folder left, for the line under the filters (R132). */
    #folderNote: { readonly list: ViewList; readonly text: string } | undefined
    #frame = 0
    /** The frame that gives the changes of a note the rows of their height (issue 213). */
    #linesFrame = 0
    #renderFrame = 0
    /** The rows of the last queue and choices: a scroll and a filter do not compute them again. */
    #allRowsOf:
        | {
              queue: unknown
              choices: unknown
              removing: unknown
              failed: unknown
              publication: unknown
              rows: Record<ViewList, Row[]>
          }
        | undefined
    /** The sections that the author opened, by their names: a render keeps them open. */
    readonly #open = new Set<string>()
    /** The sections that showed one time: their default applies only then. */
    readonly #seen = new Set<string>()
    // The parts of the view, made one time in `onOpen`.
    #header!: HTMLElement
    #bar!: HTMLProgressElement
    /** The line of the refresh of the lists after a run, while it runs (issue 154). */
    #refreshLine: HTMLElement | undefined
    #message!: HTMLElement
    #publication!: HTMLElement
    #tabs!: HTMLElement
    #filters!: HTMLElement
    /** The filter chips (issue 248): the three fields, and the chips that are on, above the list. */
    #chips!: HTMLElement
    #chipList!: HTMLElement
    #cacheTimer = 0
    /** The facts of the notes for the chips, made again at each render: the cache can change. */
    readonly #chipFacts = new Map<string, ChipFacts | undefined>()
    /** The button of the folder filter that never publishes its folder (issue 207). */
    #denyFilter: HTMLButtonElement | undefined
    #summary!: HTMLElement
    #scroller!: HTMLElement
    #spacer!: HTMLElement
    #body!: HTMLElement
    #sections!: HTMLElement
    #footer!: HTMLElement
    #panels!: HTMLElement
    /**
     * What the panels showed at their last render: a render with the same
     * ones keeps them as they are, so a selection of their text stays
     * (issue 196).
     */
    #panelsOf: readonly unknown[] | undefined
    /** The panel of the Log tab. */
    #logPage!: HTMLElement
    /** The panel of the Settings tab. */
    #settingsPage!: HTMLElement
    /** The wait before the preview of a name pattern: a key restarts it. */
    #patternTimer = 0
    /** The wait before the question about the types of the new notes: a render restarts it (R176). */
    #typesTimer = 0
    /** The notes and canvases of the vault with the code points of their names, kept until the vault changes (issue 262). */
    #names: Map<string, readonly string[]> | undefined
    /** What the author typed in the field of the name patterns: it stays through a render (issue 262). */
    #patternDraft = ''
    /**
     * The card of the hidden properties (R218): the name that the author
     * types, the sentence at the field, and the one that shows when the typed
     * name is saved. They stay through a render. The last one is the list of
     * that render, each name in its folded form.
     */
    #propertyDraft = ''
    #propertyNote = ''
    #propertySaved = ''
    #propertiesDrawn: ReadonlySet<string> = new Set()
    /** The line of the counts of the settings in Publish: it opens the Settings tab. */
    #settingsLine!: HTMLElement
    /** What the Log tab showed at its last render: the same history keeps its text, so a selection stays. */
    #logOf: readonly unknown[] | undefined
    /** The head of the Log tab (Clear the log) and the list of its groups (issue 245). */
    #logHead: HTMLElement | undefined
    #logList: HTMLElement | undefined
    #clearLog: HTMLButtonElement | undefined
    /** The element of each group that shows, by its id, and what it showed: a group that did not change stays as it is. */
    readonly #shownGroups = new Map<number, { element: HTMLElement; of: readonly unknown[] }>()
    /** The tab that is open (issues 242 and 243). Obsidian keeps it with the state of the view. */
    #page: Page = 'publish'
    readonly #pageTabs = new Map<Page, HTMLElement>()
    readonly #pagePanels = new Map<Page, HTMLElement>()
    /** The ends of the ids of the tabs, so that two views never share one. */
    readonly #ids = String(++views)

    constructor(
        leaf: WorkspaceLeaf,
        private readonly host: ViewHost
    ) {
        super(leaf)
    }

    getViewType(): string {
        return VIEW_TYPE
    }

    getDisplayText(): string {
        return 'Publication center'
    }

    override getIcon(): string {
        return 'send'
    }

    /** The open tab goes with the state of the view: it stays when Obsidian restarts or the plugin reloads. */
    override getState(): Record<string, unknown> {
        return { ...super.getState(), tab: this.#page }
    }

    override async setState(state: unknown, result: ViewStateResult): Promise<void> {
        await super.setState(state, result)
        const tab =
            typeof state === 'object' && state !== null && 'tab' in state ? state.tab : undefined
        if (isPage(tab)) {
            this.#showPage(tab, false, false)
        }
    }

    /**
     * The tabs and their panels (WAI-ARIA tabs): the tab list on top, one
     * panel per tab. Returns the panel of Publish. Every panel stays
     * rendered, so a switch costs nothing and shows no half-drawn view.
     */
    #makeTabs(root: HTMLElement): HTMLElement {
        this.#pageTabs.clear()
        this.#pagePanels.clear()
        const list = root.createDiv({
            cls: 'vault-publish-pages',
            attr: { 'role': 'tablist', 'aria-label': 'Publication center' }
        })
        for (const { page, label } of PAGES) {
            const tab = list.createEl('button', {
                cls: 'vault-publish-page-tab',
                text: label,
                type: 'button',
                attr: {
                    'role': 'tab',
                    'id': `vault-publish-tab-${page}-${this.#ids}`,
                    'aria-controls': `vault-publish-panel-${page}-${this.#ids}`
                }
            })
            tab.addEventListener('click', () => {
                this.#showPage(page, true)
            })
            tab.addEventListener('keydown', (event) => {
                this.#tabKey(event, page)
            })
            this.#pageTabs.set(page, tab)
            this.#pagePanels.set(
                page,
                root.createDiv({
                    cls: `vault-publish-page vault-publish-page-${page}`,
                    attr: {
                        'role': 'tabpanel',
                        'id': `vault-publish-panel-${page}-${this.#ids}`,
                        'aria-labelledby': `vault-publish-tab-${page}-${this.#ids}`
                    }
                })
            )
        }
        this.#logPage = this.#pagePanels.get('log') ?? root
        this.#settingsPage = this.#pagePanels.get('settings') ?? root
        this.#logOf = undefined
        this.#showPage(this.#page, false, false)
        return this.#pagePanels.get('publish') ?? root
    }

    /** The arrow keys, Home and End of a tab: the tab that gets the focus opens (automatic activation). */
    #tabKey(event: KeyboardEvent, page: Page): void {
        const index = PAGES.findIndex((one) => one.page === page)
        const last = PAGES.length - 1
        const target =
            event.key === 'ArrowRight'
                ? (index + 1) % PAGES.length
                : event.key === 'ArrowLeft'
                  ? (index + last) % PAGES.length
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? last
                      : undefined
        const next = target === undefined ? undefined : PAGES[target]
        if (next !== undefined) {
            event.preventDefault()
            this.#showPage(next.page, true)
        }
    }

    /** Opens a tab. Only the open tab is in the order of the Tab key; the arrow keys reach the others. */
    #showPage(page: Page, focus: boolean, save = true): void {
        const changed = page !== this.#page
        this.#page = page
        for (const [name, tab] of this.#pageTabs) {
            const open = name === page
            tab.setAttribute('aria-selected', String(open))
            tab.setAttribute('tabindex', open ? '0' : '-1')
            tab.toggleClass('is-active', open)
            this.#pagePanels.get(name)?.toggleAttribute('hidden', !open)
        }
        if (focus) {
            this.#pageTabs.get(page)?.focus()
        }
        if (changed && save) {
            this.app.workspace.requestSaveLayout()
        }
    }

    override async onOpen(): Promise<void> {
        const root = this.contentEl
        root.empty()
        root.addClass('vault-publish-center')
        this.#layout = loadListLayout(this.app)
        // The author opened the center: what blocked is in front of him (issue 231).
        this.host.center.acknowledge()
        const publish = this.#makeTabs(root)
        this.#header = publish.createDiv({ cls: 'vault-publish-header' })
        // The bar of a check (issue 154): one element for the life of the
        // view, so a step with no total keeps its animation, and its place
        // stays when no check runs, so nothing moves when one starts or ends.
        this.#bar = publish.createEl('progress', {
            cls: 'vault-publish-bar',
            attr: { 'aria-label': 'Progress of the check' }
        })
        this.#message = publish.createDiv({ cls: 'vault-publish-message' })
        // "This publication", above the lists (issue 231).
        this.#publication = publish.createDiv({ cls: 'vault-publish-this-publication' })
        // The counts of the settings, in one line that opens their tab (issue 243).
        this.#settingsLine = publish.createDiv({ cls: 'vault-publish-settings-line-box' })
        this.#tabs = publish.createDiv({ cls: 'vault-publish-tabs', attr: { role: 'tablist' } })
        this.#filters = publish.createDiv({ cls: 'vault-publish-filters' })
        this.#makeFilters()
        this.registerEvent(
            this.app.metadataCache.on('changed', () => {
                this.#cacheChanged()
            })
        )
        // The names for the preview of a name pattern follow the files of the vault.
        const forgetNames = (): void => {
            this.#names = undefined
        }
        this.registerEvent(this.app.vault.on('create', forgetNames))
        this.registerEvent(this.app.vault.on('delete', forgetNames))
        this.registerEvent(this.app.vault.on('rename', forgetNames))
        this.#chips = publish.createDiv({ cls: 'vault-publish-filter-chips' })
        this.#makeChips()
        this.#summary = publish.createDiv({ cls: 'vault-publish-summary' })
        this.#scroller = publish.createDiv({ cls: 'vault-publish-scroller' })
        this.#spacer = this.#scroller.createDiv({ cls: 'vault-publish-spacer' })
        this.#body = this.#spacer.createDiv({ cls: 'vault-publish-rows' })
        this.registerDomEvent(this.#scroller, 'scroll', () => {
            this.#scheduleRows()
        })
        this.#sections = publish.createDiv({ cls: 'vault-publish-sections' })
        this.#footer = publish.createDiv({ cls: 'vault-publish-footer' })
        this.#panels = publish.createDiv({ cls: 'vault-publish-panels' })
        this.#panelsOf = undefined
        // One render per frame, however many changes of the state come in it.
        this.#unsubscribeNotes = this.host.center.onNoteChanged((path) => {
            this.#noteEdited(path)
        })
        this.#unsubscribe = this.host.center.subscribe(() => {
            cancelAnimationFrame(this.#renderFrame)
            this.#renderFrame = requestAnimationFrame(() => {
                // A new step or count of a check changes only its line
                // (issue 149): the lists stay as they are, so a long check
                // costs one small render at most 4 times per second.
                if (onlyProgressChanged(this.#rendered, this.host.center.state)) {
                    this.#renderHeader()
                } else if (onlyDeployProgressChanged(this.#rendered, this.host.center.state)) {
                    // A count of the deploy each second: its panel only.
                    this.#rendered = this.host.center.state
                    this.#renderPublication()
                } else {
                    this.#render()
                }
            })
        })
        // The time since the start of a check that runs, and of a refresh of
        // the lists after a run (issue 154), once per second.
        this.registerInterval(
            window.setInterval(() => {
                const { progress, refreshing } = this.host.center.state
                if (progress !== undefined) {
                    this.#renderHeader()
                }
                if (refreshing !== undefined && this.#refreshLine?.isConnected === true) {
                    this.#refreshLine.setText(refreshingText(refreshing, new Date()))
                }
            }, 1000)
        )
        // The lists show the last check at once, with its time (PERF-01). The
        // command that opens the view starts a new check: a view that
        // Obsidian restores at its start runs none (R67, PERF-06).
        this.#render()
        await Promise.resolve()
    }

    override async onClose(): Promise<void> {
        window.clearTimeout(this.#cacheTimer)
        window.clearTimeout(this.#patternTimer)
        window.clearTimeout(this.#typesTimer)
        this.#unsubscribe?.()
        this.#unsubscribeNotes?.()
        for (const timer of this.#rereads.values()) {
            window.clearTimeout(timer)
        }
        cancelAnimationFrame(this.#frame)
        cancelAnimationFrame(this.#linesFrame)
        cancelAnimationFrame(this.#renderFrame)
        await Promise.resolve()
    }

    /** Shows one note: its list, with a filter on its path. */
    showNote(path: string): void {
        const rows = this.#allRows()
        const found = LISTS.find(({ list }) => rows?.[list].some((row) => row.path === path))
        if (found !== undefined) {
            this.#list = found.list
        }
        this.#filter = { text: path, folder: '', chips: [] }
        this.#makeFilters()
        this.#render()
    }

    /**
     * Opens the Settings tab (issues 207 and 243): the deny list, the
     * noindex folders and the ignored paths. Before the first check, the
     * check that runs shows them.
     */
    showSettings(): void {
        this.#showPage('settings', true)
    }

    /** Opens the Log tab (issue 265): the report of the last run. */
    showLog(): void {
        this.#showPage('log', true)
    }

    #allRows(): Record<ViewList, Row[]> | undefined {
        const { center } = this.host
        const { queue, choices, removing, failedRemovals, publication } = center.state
        if (queue === undefined) {
            return undefined
        }
        const kept = this.#allRowsOf
        if (
            kept?.queue === queue &&
            kept.choices === choices &&
            kept.removing === removing &&
            kept.failed === failedRemovals &&
            kept.publication === publication
        ) {
            return kept.rows
        }
        // Every action of the author shows at once, with its mark (issue 224).
        const rows = withProgress(rowsOf(queue, choices), center.rowsInProgress())
        this.#allRowsOf = {
            queue,
            choices,
            removing,
            failed: failedRemovals,
            publication,
            rows
        }
        return rows
    }

    /** A section that keeps its open state between two renders. */
    #section(
        parent: HTMLElement,
        name: string,
        title: string,
        cls: string,
        openByDefault = false
    ): HTMLDetailsElement {
        const section = parent.createEl('details', { cls })
        if (!this.#seen.has(name)) {
            this.#seen.add(name)
            if (openByDefault) {
                this.#open.add(name)
            }
        }
        if (this.#open.has(name)) {
            section.setAttribute('open', '')
        }
        section.createEl('summary', { text: title })
        section.addEventListener('toggle', () => {
            if (section.open) {
                this.#open.add(name)
            } else {
                this.#open.delete(name)
            }
        })
        return section
    }

    /**
     * Opens a note of the scan by its Obsidian path, not as a link: `#` and
     * `^` in a file name are no part of a link. A twin opens nothing (issue
     * 114): Obsidian could open the other file.
     */
    #openNote(path: string, newLeaf: boolean): void {
        const target = noteTarget(path, this.host.center.state.obsidianNames)
        if (target.kind === 'twin') {
            new Notice(isolateNames(`Vault Publish: ${target.message}`))
            return
        }
        const file = this.app.vault.getFileByPath(target.path)
        if (file !== null) {
            void this.app.workspace.getLeaf(newLeaf).openFile(file)
        }
    }

    #changed(): void {
        this.#changeStart = performance.now()
    }

    /**
     * An edit of the tags or the properties of a note while a tag or property
     * chip is on: the list is made again, after a short wait for a burst of
     * events (issue 248).
     */
    #cacheChanged(): void {
        if (!this.#chipsOn().some((chip) => chip.kind !== 'type')) {
            return
        }
        window.clearTimeout(this.#cacheTimer)
        this.#cacheTimer = window.setTimeout(() => {
            this.#render()
        }, 250)
    }

    #makeFilters(): void {
        this.#filters.empty()
        const text = this.#filters.createEl('input', {
            type: 'search',
            placeholder: 'Filter by path',
            attr: { 'aria-label': 'Filter by path' },
            value: this.#filter.text
        })
        let timer = 0
        // The inputs are made again by `showNote` and Clear: a listener of the
        // element goes with it.
        text.addEventListener('input', () => {
            window.clearTimeout(timer)
            timer = window.setTimeout(() => {
                this.#changed()
                this.#filter = { ...this.#filter, text: text.value }
                this.#folderNote = undefined
                this.#render()
            }, 120)
        })
        const folder = this.#filters.createEl('input', {
            type: 'search',
            placeholder: 'Folder',
            attr: { 'aria-label': 'Filter by folder' },
            value: this.#filter.folder
        })
        const apply = (): void => {
            this.#changed()
            this.#filter = { ...this.#filter, folder: folder.value }
            this.#folderNote = undefined
            this.#render()
        }
        new TextSuggest(
            this.app,
            folder,
            () => this.app.vault.getAllFolders(false).map((one) => one.path),
            apply
        )
        folder.addEventListener('change', apply)
        const clear = this.#filters.createEl('button', { text: 'Clear' })
        clear.addEventListener('click', () => {
            this.#changed()
            this.#filter = { text: '', folder: '', chips: [] }
            this.#makeFilters()
            this.#render()
        })
        // The folder of the filter, never published with the same dialog (issue 207).
        this.#denyFilter = this.#filters.createEl('button', {
            text: 'Never publish this folder…',
            attr: { 'data-focus': 'deny filter' }
        })
        this.#denyFilter.addEventListener('click', () => {
            const choice = this.#filterChoice()
            if (choice !== undefined) {
                confirmSetting(this.app, this.host.center, this.host.center.reviewFolder(choice))
            }
        })
        this.#renderDenyFilter()
    }

    /** The three fields of the filter chips, made one time (issue 248): they wrap on a phone. */
    #makeChips(): void {
        this.#chips.empty()
        const inputs = this.#chips.createDiv({ cls: 'vault-publish-filter-chip-inputs' })
        const fields: readonly {
            kind: Chip['kind']
            label: string
            placeholder: string
            make: (text: string) => Chip | undefined
            suggestions: () => string[]
        }[] = [
            {
                kind: 'type',
                label: 'Filter by note type',
                placeholder: 'Note type',
                make: (text) => (text === '' ? undefined : { kind: 'type', value: text }),
                suggestions: () => this.host.center.noteTypeList().map((type) => type.displayName)
            },
            {
                kind: 'tag',
                label: 'Filter by tag',
                placeholder: 'Tag',
                make: (text) =>
                    tagName(text) === '' ? undefined : { kind: 'tag', value: tagName(text) },
                suggestions: () => this.#cacheNames('tags')
            },
            {
                kind: 'property',
                label: 'Filter by property',
                placeholder: 'Property or property = value',
                make: parsePropertyChip,
                suggestions: () => this.#cacheNames('properties')
            }
        ]
        for (const field of fields) {
            const list = inputs.createEl('datalist', {
                attr: {
                    id: `vault-publish-filter-chip-${field.kind}-${this.#ids}`
                }
            })
            const input = inputs.createEl('input', {
                type: 'text',
                placeholder: field.placeholder,
                attr: { 'aria-label': field.label, 'list': list.id }
            })
            // The choices are made when the author goes to the field: the lists can be long.
            const fill = (): void => {
                list.empty()
                for (const name of field.suggestions().slice(0, 300)) {
                    list.createEl('option', { attr: { value: name } })
                }
            }
            input.addEventListener('focus', () => {
                fill()
                // The types of the unpublished notes come from the Starter Kit.
                if (field.kind === 'type') {
                    void this.host.center.askNoteTypes(this.#rows.map((row) => row.path)).then(fill)
                }
            })
            input.addEventListener('change', () => {
                const chip = field.make(input.value.trim())
                input.value = ''
                if (chip !== undefined) {
                    this.#addChip(chip)
                }
            })
        }
        this.#chipList = this.#chips.createDiv({ cls: 'vault-publish-filter-chip-list' })
        this.#renderChips()
    }

    /** The tags, or the property keys, of the notes of the list, from the metadata cache: sorted, no file read. */
    #cacheNames(kind: 'tags' | 'properties'): string[] {
        const names = new Set<string>()
        // The cache can have changed since the last render.
        this.#chipFacts.clear()
        for (const row of this.#rows) {
            const facts = this.#factsOf(row.path)
            for (const name of kind === 'tags'
                ? (facts?.tags ?? [])
                : Object.keys(facts?.properties ?? {})) {
                names.add(name)
            }
        }
        return sortByCodePoint([...names])
    }

    /** The chips that are on. */
    #chipsOn(): readonly Chip[] {
        return this.#filter.chips ?? []
    }

    #addChip(chip: Chip): void {
        const chips = this.#chipsOn()
        if (chips.some((one) => sameChip(one, chip))) {
            return
        }
        this.#changed()
        this.#filter = { ...this.#filter, chips: [...chips, chip] }
        this.#folderNote = undefined
        this.#render()
    }

    /** The chips that are on, one button each: a click takes the chip away (issue 248). */
    #renderChips(): void {
        this.#chipList.empty()
        for (const chip of this.#chipsOn()) {
            const text = chipLabel(chip)
            const button = this.#chipList.createEl('button', {
                cls: `vault-publish-filter-chip vault-publish-filter-chip-${chip.kind}`,
                attr: {
                    'aria-label': `Remove the filter ${isolated(text)}`,
                    'title': 'Remove this filter'
                }
            })
            button.createSpan({ cls: 'vault-publish-name', text, attr: { dir: 'auto' } })
            button.createSpan({ cls: 'vault-publish-filter-chip-close', text: ' ×' })
            button.addEventListener('click', () => {
                this.#changed()
                this.#filter = {
                    ...this.#filter,
                    chips: this.#chipsOn().filter((one) => one !== chip)
                }
                this.#folderNote = undefined
                this.#render()
            })
        }
    }

    /**
     * What the chips know of a note (issue 248): its note type from the index
     * of facts, its tags and properties from the metadata cache of Obsidian.
     * No file is read.
     */
    #factsOf(path: string): ChipFacts | undefined {
        if (this.#chipFacts.has(path)) {
            return this.#chipFacts.get(path)
        }
        const file = this.app.vault.getFileByPath(path)
        const cache = file === null ? undefined : this.app.metadataCache.getFileCache(file)
        const type = this.host.center.noteTypeOf(path)
        const facts: ChipFacts | undefined =
            cache === undefined || cache === null
                ? type === undefined
                    ? undefined
                    : { type, tags: [], properties: {} }
                : {
                      ...(type === undefined ? {} : { type }),
                      tags: tagsOf(cache),
                      properties: cache.frontmatter ?? {}
                  }
        this.#chipFacts.set(path, facts)
        return facts
    }

    /** The deny that the folder filter offers: a folder of the vault that the deny list does not cover. */
    #filterChoice(): FolderChoice | undefined {
        return this.host.center.filterChoice(
            this.#filter.folder,
            (path) => this.app.vault.getFolderByPath(path) !== null
        )
    }

    /** Shows the button of the folder filter only when it can act, and disables it while another activity runs. */
    #renderDenyFilter(): void {
        const button = this.#denyFilter
        if (button === undefined) {
            return
        }
        const choice = this.#filterChoice()
        button.toggleClass('vault-publish-hidden', choice === undefined)
        button.disabled = choice?.enabled !== true
        button.setAttribute(
            'aria-label',
            choice === undefined
                ? 'Never publish this folder'
                : `Never publish the folder ${isolated(choice.folder)}`
        )
    }

    /** The key of the element that has the focus, so that a render can give it back. */
    #focused(): string | undefined {
        const active = this.contentEl.ownerDocument.activeElement
        return active instanceof HTMLElement && this.contentEl.contains(active)
            ? (active.getAttribute('data-focus') ?? undefined)
            : undefined
    }

    /**
     * Gives the focus back to the element of the key, when the render made it
     * again. It never scrolls (issue 238): a frame of the scroll draws the rows
     * again, and a scroll to the focused box would hold the list in place.
     */
    #refocus(key: string | undefined): void {
        if (key === undefined) {
            return
        }
        const found = [...this.contentEl.querySelectorAll('[data-focus]')].find(
            (element) => element.getAttribute('data-focus') === key
        )
        if (found instanceof HTMLElement) {
            found.focus({ preventScroll: true })
        }
    }

    #render(): void {
        const focused = this.#focused()
        this.#renderAll()
        this.#refocus(focused)
    }

    #renderAll(): void {
        const { center } = this.host
        const { state } = center
        this.#rendered = state
        const rows = this.#allRows()
        this.#renderHeader()
        this.#renderPublication()
        this.#message.empty()
        // The failure of a publication or a takedown stays until the author
        // closes it, also after the check that follows it (issue 106).
        if (state.failure !== undefined && state.failure !== state.error) {
            this.#message.createDiv({
                cls: 'vault-publish-error',
                text: `The last publication failed: ${isolateNames(state.failure)}`
            })
            const close = this.#message.createEl('button', { text: 'Close' })
            close.addEventListener('click', () => {
                center.closeFailure()
            })
        }
        // The note types are not ready (issue 219): a plain line with no
        // button, which goes when a check of the background succeeds.
        if (state.notReady !== undefined) {
            this.#message.createDiv({
                cls: 'vault-publish-info',
                text: isolateNames(state.notReady)
            })
        }
        if (state.error !== undefined) {
            this.#message.createDiv({ cls: 'vault-publish-error', text: isolateNames(state.error) })
            const ways = waysOut(state.error)
            if (ways.settings) {
                const open = this.#message.createEl('button', { text: 'Open the settings' })
                open.addEventListener('click', () => {
                    this.host.openSettings()
                })
            }
            if (ways.pull) {
                const pull = this.#message.createEl('button', { text: 'Pull' })
                pull.disabled = state.activity !== 'idle'
                pull.addEventListener('click', () => {
                    void center.pull()
                })
            }
            if (ways.unlock) {
                const unlock = this.#message.createEl('button', { text: 'Remove the lock…' })
                unlock.disabled = state.activity !== 'idle'
                unlock.addEventListener('click', () => {
                    this.host.confirmUnlock()
                })
            }
            const head = ways.confirmState ?? state.confirmHead
            if (head !== undefined) {
                const confirm = this.#message.createEl('button', {
                    text: 'Confirm this state…'
                })
                confirm.disabled = state.activity !== 'idle'
                confirm.addEventListener('click', () => {
                    this.host.confirmState(head)
                })
            }
            if (state.failure === state.error) {
                const close = this.#message.createEl('button', { text: 'Close' })
                close.addEventListener('click', () => {
                    center.closeFailure()
                })
            }
        }
        this.#tabs.empty()
        for (const { list, label } of LISTS) {
            const count = rows?.[list].length
            // The list of the older notes shows only when it has one (R108).
            if (list === 'older' && (count ?? 0) === 0 && this.#list !== 'older') {
                continue
            }
            const tab = this.#tabs.createEl('button', {
                cls: list === this.#list ? 'vault-publish-tab is-active' : 'vault-publish-tab',
                text: count === undefined ? label : `${label} ${count.toLocaleString()}`,
                attr: { 'role': 'tab', 'aria-selected': String(list === this.#list) }
            })
            tab.addEventListener('click', () => {
                this.#list = list
                this.#folderNote = undefined
                this.#scroller.scrollTop = 0
                this.#render()
            })
        }
        this.#renderDenyFilter()
        this.#rows = rows?.[this.#list] ?? []
        // A type chip needs the type of the unpublished notes too: the
        // Starter Kit gives it from memory, once per note (issue 248).
        if (this.#chipsOn().some((chip) => chip.kind === 'type')) {
            void this.host.center.askNoteTypes(this.#rows.map((row) => row.path))
        }
        this.#chipFacts.clear()
        this.#shown = filterRows(this.#rows, this.#filter, (path) => this.#factsOf(path))
        this.#renderChips()
        // A filter opens every folder, so a match shows; the folders that the
        // author opened or closed before take their default again.
        const filtered =
            this.#filter.text.trim() !== '' ||
            this.#filter.folder.trim() !== '' ||
            this.#chipsOn().length > 0
        if (filtered !== this.#filtered) {
            this.#filtered = filtered
            this.#toggled.clear()
        }
        this.#hasBoxes = this.#rows.some((row) => row.checkable)
        this.#tree = this.#layout === 'tree' ? folderTree(this.#shown) : undefined
        this.#renderSummary()
        this.#renderLines()
        this.#renderSections()
        this.#renderFooter()
        this.#renderPanels()
        // The settings show also when a check stopped before the lists, so
        // the author can correct a deny list entry (PUB-91).
        this.#renderSettingsLine()
        this.#renderSettings()
        this.#renderLog()
        if (rows !== undefined) {
            const opened = this.host.takeOpenStart()
            requestAnimationFrame(() => {
                if (opened !== undefined) {
                    this.host.measures.record('open', performance.now() - opened)
                }
                if (this.#changeStart !== undefined) {
                    this.host.measures.record('filter', performance.now() - this.#changeStart)
                    this.#changeStart = undefined
                }
            })
        }
    }

    #renderHeader(): void {
        const { center } = this.host
        const { state } = center
        this.#header.empty()
        const line = this.#header.createDiv({ cls: 'vault-publish-state' })
        const activity =
            state.activity === 'idle'
                ? state.checkedAt === undefined
                    ? 'Not checked yet'
                    : `Checked at ${shownTime(state.checkedAt, 'clock')}`
                : `${state.activity[0]?.toUpperCase() ?? ''}${state.activity.slice(1)}…`
        line.createSpan({ text: activity })
        // The last known lists of the stored state, marked, while the first
        // check of this load runs (issue 151, R121, PERF-01).
        if (state.listsAsOf !== undefined) {
            line.createSpan({
                cls: 'vault-publish-progress',
                text: ` · ${lastKnownText(shownTime(state.listsAsOf), state.activity === 'checking')}`
            })
        }
        // The step of the check that runs, also of the check at the end of a
        // run, with its count and its time (issue 149).
        const { progress } = state
        if (progress !== undefined) {
            line.createSpan({
                cls: 'vault-publish-progress',
                text: ` · ${progressText(progress, progress.startedAt, new Date())}`
            })
        }
        this.#renderBar(progress)
        // The deploy runs apart from the activities (issue 32): the view stays usable.
        if (state.deployment?.running === true) {
            line.createSpan({ cls: 'vault-publish-deploying', text: ' · Deploying the site…' })
        }
        // A removal whose deploy did not succeed says nothing (rule 23): the
        // next deploy removes its pages again by itself.
        // While a check runs, a new request joins it (issue 149): the button says so.
        const refresh = this.#header.createEl('button', {
            text: state.activity === 'checking' ? 'Checking…' : 'Refresh'
        })
        refresh.disabled = state.activity !== 'idle'
        refresh.addEventListener('click', () => {
            void center.check()
        })
        // A full check reads every file again, with no stored state (R121).
        const full = this.#header.createEl('button', { text: 'Full check' })
        full.disabled = state.activity !== 'idle'
        full.addEventListener('click', () => {
            void center.fullCheck()
        })
        const behind = state.queue?.behind ?? 0
        if (behind > 0) {
            const warning = this.#header.createDiv({ cls: 'vault-publish-behind' })
            warning.createSpan({
                text: `The copy of the content store is ${String(behind)} ${behind === 1 ? 'commit' : 'commits'} behind: another device published. Pull before you publish.`
            })
            const pull = warning.createEl('button', { text: 'Pull' })
            pull.disabled = state.activity !== 'idle'
            pull.addEventListener('click', () => {
                void center.pull()
            })
        }
    }

    /**
     * The bar of a check (issue 154): a value for a step with a total, none
     * for a step with no total. With no check, it keeps its place, hidden
     * from the eye and from a screen reader.
     */
    #renderBar(progress: CheckProgress | undefined): void {
        const bar = this.#bar
        const meter = progressMeter(progress)
        bar.toggleClass('is-idle', meter === undefined)
        bar.setAttribute('aria-hidden', String(meter === undefined))
        if (meter === undefined || meter === 'running') {
            bar.removeAttribute('value')
            bar.removeAttribute('max')
        } else {
            bar.max = meter.max
            bar.value = meter.value
        }
        // A screen reader reads the step and its count, not a bare percent.
        if (progress === undefined) {
            bar.removeAttribute('aria-valuetext')
        } else {
            bar.setAttribute('aria-valuetext', progressStepText(progress))
        }
    }

    #renderSummary(): void {
        this.#summary.empty()
        const { center } = this.host
        const { queue } = center.state
        const summary = summaryOf(this.#rows, this.#shown)
        this.#summary.createSpan({
            text: `Shown ${summary.shown.toLocaleString()} of ${summary.total.toLocaleString()} · Selected ${summary.selected.toLocaleString()}${summary.hidden > 0 ? ` (${summary.hidden.toLocaleString()} not shown)` : ''}`
        })
        // The removal marks of the list (issue 235): many notes of a folder at once.
        const removals = this.#rows.filter((row) => row.removal === true).length
        if (removals > 0) {
            this.#summary.createSpan({
                cls: 'vault-publish-to-remove',
                text: `To remove ${removals.toLocaleString()}`
            })
        }
        this.#renderLayoutSwitch()
        // What the last tick of a folder left (R132).
        if (this.#folderNote?.list === this.#list) {
            this.#summary.createSpan({ cls: 'vault-publish-bulk', text: this.#folderNote.text })
        }
        // No bulk tick on the older notes: each one is a choice of its own (R108).
        if (this.#list === 'older') {
            this.#summary.createEl('p', {
                cls: 'vault-publish-older',
                text: 'Older than the published version: each note has the text of an earlier publication, but for its dates. This vault may lag behind another device, and a publication would put an older text live. A publication takes a note of this list only when you tick it.'
            })
        }
        this.#renderShownRemoval()
        if (queue === undefined || this.#list === 'unchanged' || this.#list === 'older') {
            return
        }
        const paths = this.#shown.map((row) => row.path)
        for (const [label, ticked] of [
            ['Select shown', true],
            ['Unselect shown', false]
        ] as const) {
            const button = this.#summary.createEl('button', { text: label })
            button.addEventListener('click', () => {
                this.#changed()
                center.choose((current, choices) => setTicks(current, choices, paths, ticked))
            })
        }
        // The shown rows that a button leaves, and why (issue 154, R132).
        const note = bulkText(bulkScope(this.#rows, this.#shown))
        if (note !== undefined) {
            this.#summary.createSpan({ cls: 'vault-publish-bulk', text: note })
        }
        if (this.#list === 'changed' && queue.technicalUpdates.length > 0) {
            const line = this.#summary.createEl('label', { cls: 'vault-publish-technical' })
            const box = line.createEl('input', { type: 'checkbox' })
            box.checked = !center.state.choices.holdTechnical
            line.appendText(
                ` Technical updates: ${queue.technicalUpdates.length.toLocaleString()} notes (links or files changed, no edit)`
            )
            box.addEventListener('change', () => {
                this.#changed()
                center.choose((_queue, choices) => toggleTechnical(choices))
            })
        }
    }

    /**
     * "Remove shown from the site" (issue 248): on a filtered list, the
     * published notes that the filters show and that carry no removal mark
     * yet, with the confirmation of the removal of a folder (rule 19).
     */
    #renderShownRemoval(): void {
        if (!this.#filtered) {
            return
        }
        const paths = this.#shown
            .filter((row) => isRemovableRow(row) && row.removal !== true)
            .map((row) => row.path)
        if (paths.length === 0) {
            return
        }
        const button = this.#summary.createEl('button', {
            cls: 'mod-warning',
            text: shownRemovalTitle(paths.length),
            attr: { 'data-focus': 'remove shown' }
        })
        button.addEventListener('click', () => {
            confirmShownRemoval(this.app, this.host.center, paths)
        })
    }

    #scheduleRows(): void {
        cancelAnimationFrame(this.#frame)
        this.#frame = requestAnimationFrame(() => {
            const focused = this.#focused()
            this.#renderRows()
            this.#refocus(focused)
        })
    }

    /** The switch Tree | Flat of the lists (issue 235): the choice is kept on the device. */
    #renderLayoutSwitch(): void {
        const group = this.#summary.createDiv({
            cls: 'vault-publish-layout',
            attr: { 'role': 'group', 'aria-label': 'Show the lists as' }
        })
        for (const [layout, label] of [
            ['tree', 'Tree'],
            ['flat', 'Flat']
        ] as const) {
            const button = group.createEl('button', {
                cls: layout === this.#layout ? 'is-active' : '',
                text: label,
                attr: {
                    'aria-pressed': String(layout === this.#layout),
                    'data-focus': `layout\n${layout}`
                }
            })
            button.addEventListener('click', () => {
                if (this.#layout !== layout) {
                    this.#layout = layout
                    saveListLayout(this.app, layout)
                    this.#render()
                }
            })
        }
    }

    /** True when the folder of the list is open: its default, or the choice of the author. */
    #isOpen(folder: string): boolean {
        // The folders of Unchanged (about 20,000 notes) start closed, but under a filter.
        const byDefault = this.#list !== 'unchanged' || this.#filtered
        return byDefault !== (this.#toggled.get(this.#list)?.has(folder) ?? false)
    }

    /** Opens or closes a folder of the tree: the lines only, the tree stays. */
    #toggleFolder(folder: string, open?: boolean): void {
        if (open !== undefined && open === this.#isOpen(folder)) {
            return
        }
        let toggled = this.#toggled.get(this.#list)
        if (toggled === undefined) {
            toggled = new Set()
            this.#toggled.set(this.#list, toggled)
        }
        if (toggled.has(folder)) {
            toggled.delete(folder)
        } else {
            toggled.add(folder)
        }
        const focused = this.#focused()
        this.#renderLines()
        this.#refocus(focused)
    }

    /** The lines of the list, from the tree or the flat rows, and the visible ones. */
    #renderLines(): void {
        const tree = this.#tree
        const lines =
            tree === undefined
                ? flatLines(this.#shown)
                : treeLines(tree, (folder) => this.#isOpen(folder))
        this.#lines = this.#unfolded.size === 0 ? lines : this.#withChanges(lines)
        this.#spacer.style.height = `${String(this.#lines.length * ROW_HEIGHT)}px`
        this.#renderRows()
    }

    /** Renders the visible rows only (PERF-12): about 20,000 unchanged notes from the first day. */
    #renderRows(): void {
        const top = this.#scroller.scrollTop
        const height = this.#scroller.clientHeight || 600
        let first = Math.max(0, Math.floor(top / ROW_HEIGHT) - MARGIN_ROWS)
        // The changes of a note render whole, from their first part.
        const at = this.#lines[first]
        if (at?.kind === 'changes') {
            first -= at.part
        }
        const last = Math.min(
            this.#lines.length,
            Math.ceil((top + height) / ROW_HEIGHT) + MARGIN_ROWS
        )
        this.#body.empty()
        this.#body.style.transform = `translateY(${String(first * ROW_HEIGHT)}px)`
        if (this.#lines.length === 0) {
            this.#body.createDiv({
                cls: 'vault-publish-empty',
                text:
                    this.host.center.state.queue !== undefined
                        ? 'No note.'
                        : this.host.center.state.progress === undefined
                          ? 'No check yet.'
                          : 'The first check runs: the lists show when it ends.'
            })
            return
        }
        for (const line of this.#lines.slice(first, last)) {
            if (line.kind === 'folder') {
                this.#renderFolder(line)
            } else if (line.kind === 'note') {
                this.#renderRow(line)
            } else if (line.part === 0) {
                this.#renderChanges(line.path, line.parts)
            }
        }
    }

    /**
     * The lines with the changes of each open note under its row (issue 213):
     * as many lines of the list as their height. The changes of a note that
     * left the shown rows close, and the ones of an earlier check are read again.
     */
    #withChanges(lines: readonly TreeLine[]): ListLine[] {
        const { queue } = this.host.center.state
        const shown = new Set<string>()
        const all: ListLine[] = []
        for (const line of lines) {
            all.push(line)
            if (line.kind !== 'note' || !showsChanges(line.row)) {
                continue
            }
            const { path } = line.row
            let unfolded = this.#unfolded.get(path)
            if (unfolded === undefined) {
                continue
            }
            shown.add(path)
            if (unfolded.checked !== queue && unfolded.kind !== 'reading') {
                unfolded = this.#readChanges(path)
            }
            // The rows of its last draw, one before its first draw.
            const parts = this.#changesDrawn.get(unfolded)?.rows ?? 1
            for (let part = 0; part < parts; part += 1) {
                all.push({ kind: 'changes', path, part, parts })
            }
        }
        for (const path of [...this.#unfolded.keys()]) {
            if (!shown.has(path)) {
                this.#unfolded.delete(path)
            }
        }
        return all
    }

    /** Whether the row can show the changes of its note, and whether they show (issue 213). */
    #changesState(row: Row): 'none' | 'open' | 'closed' {
        return !showsChanges(row) ? 'none' : this.#unfolded.has(row.path) ? 'open' : 'closed'
    }

    /** Opens or closes the changes of a note under its row (issue 213). */
    #toggleChanges(path: string): void {
        if (this.#unfolded.has(path)) {
            this.#unfolded.delete(path)
        } else {
            this.#readChanges(path)
        }
        const focused = this.#focused()
        this.#renderLines()
        this.#refocus(focused)
    }

    /**
     * An event of a note (issue 213): its open changes are read again once
     * the edits pause, so they never show an old text of the vault.
     */
    #noteEdited(path: string): void {
        if (!this.#unfolded.has(path)) {
            return
        }
        window.clearTimeout(this.#rereads.get(path))
        this.#rereads.set(
            path,
            window.setTimeout(() => {
                this.#rereads.delete(path)
                if (this.#unfolded.has(path)) {
                    this.#readChanges(path)
                    const focused = this.#focused()
                    this.#renderLines()
                    this.#refocus(focused)
                }
            }, CHANGES_REREAD_DELAY)
        )
    }

    /** Reads the changes of a note from the controller, and shows them when they come. */
    #readChanges(path: string): Unfolded {
        const { center } = this.host
        const { queue } = center.state
        // The changes on screen stay until the new ones come.
        const before = this.#unfolded.get(path)
        const shown =
            before?.kind === 'shown'
                ? before.changes
                : before?.kind === 'reading'
                  ? before.shown
                  : undefined
        const reading: Unfolded =
            shown === undefined
                ? { kind: 'reading', checked: queue }
                : { kind: 'reading', checked: queue, shown }
        this.#unfolded.set(path, reading)
        const settle = (unfolded: Unfolded): void => {
            // Closed, or opened again, in the meantime.
            if (this.#unfolded.get(path) !== reading) {
                return
            }
            this.#unfolded.set(path, unfolded)
            const focused = this.#focused()
            this.#renderLines()
            this.#refocus(focused)
        }
        center.changesOf(path).then(
            (changes) => {
                settle({ kind: 'shown', checked: queue, changes })
            },
            () => {
                // The controller wrote the details to the console (rule 23).
                settle({ kind: 'failed', checked: queue })
            }
        )
        return reading
    }

    /**
     * The changes of a note under its row (issue 213): the properties per key,
     * then the text line by line, with a mark for each added and removed line,
     * so they differ without their color too. They scroll inside their place.
     * A render of the rows (each frame of a scroll) puts the same element
     * back, at its own scroll: a large change is drawn once.
     */
    #renderChanges(path: string, parts: number): void {
        const unfolded = this.#unfolded.get(path)
        if (unfolded === undefined) {
            return
        }
        const drawn = this.#changesDrawn.get(unfolded)
        if (drawn !== undefined) {
            this.#body.append(drawn.element)
            drawn.element.scrollTop = drawn.scrollTop
            return
        }
        const fold = this.#body.createDiv({
            cls: 'vault-publish-changes',
            attr: { 'data-changes': path, 'role': 'region', 'aria-label': `Changes of ${path}` }
        })
        this.#fillChanges(fold, path, unfolded)
        // The styles cap the height of the changes (`max-height`), and the
        // virtual list takes that height in whole rows.
        const rows = Math.max(1, Math.ceil(fold.offsetHeight / ROW_HEIGHT))
        fold.style.height = `${String(rows * ROW_HEIGHT)}px`
        const kept = { element: fold, rows, scrollTop: 0 }
        this.#changesDrawn.set(unfolded, kept)
        fold.addEventListener('scroll', () => {
            kept.scrollTop = fold.scrollTop
        })
        if (rows !== parts) {
            cancelAnimationFrame(this.#linesFrame)
            this.#linesFrame = requestAnimationFrame(() => {
                const focused = this.#focused()
                this.#renderLines()
                this.#refocus(focused)
            })
        }
    }

    /** The content of the changes of a note: its plain line, or its properties and its text. */
    #fillChanges(fold: HTMLElement, path: string, unfolded: Unfolded): void {
        const changes = changesOf(unfolded)
        if (unfolded.kind === 'failed') {
            fold.createDiv({ cls: 'vault-publish-changes-line', text: CHANGES_NOT_SHOWN })
            return
        }
        if (changes === undefined) {
            fold.createDiv({ cls: 'vault-publish-changes-line', text: 'Reading the changes\u2026' })
            return
        }
        if (changes.kind === 'same') {
            fold.createDiv({
                cls: 'vault-publish-changes-line',
                text: 'No change to show: only properties that are not compared changed.'
            })
            return
        }
        if (changes.kind === 'tooLarge') {
            fold.createDiv({
                cls: 'vault-publish-changes-line',
                text: 'The changes of this note are too large to show here.'
            })
            const open = fold.createEl('button', {
                text: 'Open the note',
                attr: { 'data-focus': `changes open\n${path}` }
            })
            open.addEventListener('click', () => {
                this.#openNote(path, false)
            })
            return
        }
        const { properties, body } = changes
        if (properties.kind === 'lines') {
            fold.createDiv({ cls: 'vault-publish-changes-heading', text: 'Properties' })
            for (const line of properties.lines) {
                diffLine(fold, line)
            }
        } else if (properties.keys.length > 0) {
            fold.createDiv({ cls: 'vault-publish-changes-heading', text: 'Properties' })
            for (const change of properties.keys) {
                for (const [kind, value] of [
                    ['removed', change.before],
                    ['added', change.after]
                ] as const) {
                    for (const text of value === undefined
                        ? []
                        : propertyLines(change.key, value)) {
                        diffLine(fold, { kind, text })
                    }
                }
            }
        }
        if (body.length === 0) {
            return
        }
        fold.createDiv({ cls: 'vault-publish-changes-heading', text: 'Text' })
        for (const line of withContext(body, CHANGES_CONTEXT)) {
            if (line.kind === 'skipped') {
                fold.createDiv({
                    cls: 'vault-publish-changes-skipped',
                    text: `${line.count.toLocaleString()} unchanged lines`
                })
            } else {
                diffLine(fold, line)
            }
        }
    }

    /** A line of a folder of the tree (issue 235): its fold, its tri-state box, its name, its counts and its menu. */
    #renderFolder(folder: FolderLine): void {
        const line = this.#body.createDiv({
            cls: 'vault-publish-row vault-publish-tree-row vault-publish-folder',
            attr: { 'data-folder': folder.path }
        })
        line.style.height = `${String(ROW_HEIGHT)}px`
        line.style.setProperty('--vault-publish-depth', String(folder.depth))
        if (folder.notes > 0 && folder.removals === folder.notes) {
            line.addClass('vault-publish-removal')
        }
        const fold = line.createSpan({
            cls: folder.open ? 'vault-publish-fold' : 'vault-publish-fold is-collapsed',
            attr: { 'aria-hidden': 'true' }
        })
        setIcon(fold, 'chevron-down')
        fold.addEventListener('click', () => {
            this.#toggleFolder(folder.path)
        })
        if (folder.check === undefined) {
            // A blank keeps the column of the boxes, in a list that has one.
            if (this.#hasBoxes) {
                line.createSpan({ cls: 'vault-publish-box' })
            }
        } else {
            const box = line.createEl('input', {
                type: 'checkbox',
                attr: {
                    'aria-label': `Select the folder ${isolated(folder.path)}`,
                    'data-focus': `folder box\n${folder.path}`
                }
            })
            box.checked = folder.check === 'all'
            box.indeterminate = folder.check === 'some'
            box.addEventListener('change', () => {
                this.#tickFolder(folder.path)
            })
        }
        const name = line.createSpan({
            cls: 'vault-publish-folder-name',
            text: folder.label,
            attr: {
                'dir': 'auto',
                'role': 'button',
                'tabindex': '0',
                'title': folder.path,
                'aria-expanded': String(folder.open),
                'data-focus': `folder\n${folder.path}`
            }
        })
        name.addEventListener('click', () => {
            this.#toggleFolder(folder.path)
        })
        name.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                this.#toggleFolder(folder.path)
            } else if (event.key === 'ArrowRight') {
                this.#toggleFolder(folder.path, true)
            } else if (event.key === 'ArrowLeft') {
                this.#toggleFolder(folder.path, false)
            }
        })
        if (folder.check !== undefined) {
            line.createSpan({
                cls: 'vault-publish-count',
                text: `${folder.ticked.toLocaleString()} / ${folder.boxes.toLocaleString()}`,
                attr: {
                    'aria-label': `${folder.ticked.toLocaleString()} of ${folder.boxes.toLocaleString()} selected`
                }
            })
        }
        if (folder.removals > 0) {
            line.createSpan({
                cls: 'vault-publish-count is-removal',
                text:
                    folder.removals === folder.notes
                        ? `${folder.removals.toLocaleString()} to remove`
                        : `${folder.removals.toLocaleString()} of ${folder.notes.toLocaleString()} to remove`
            })
        } else if (folder.check === undefined) {
            line.createSpan({
                cls: 'vault-publish-count',
                text: folder.notes.toLocaleString(),
                attr: {
                    'aria-label': `${folder.notes.toLocaleString()} ${folder.notes === 1 ? 'note' : 'notes'}`
                }
            })
        }
        const more = line.createEl('button', {
            cls: 'clickable-icon vault-publish-more',
            attr: {
                'aria-label': `Actions for the folder ${isolated(folder.path)}`,
                'data-focus': `folder more\n${folder.path}`
            }
        })
        setIcon(more, 'more-horizontal')
        line.addEventListener('contextmenu', (event) => {
            event.preventDefault()
            this.#folderMenuOf(folder).showAtMouseEvent(event)
        })
        more.addEventListener('click', (event) => {
            const menu = this.#folderMenuOf(folder)
            if (event.detail === 0) {
                const place = more.getBoundingClientRect()
                menu.showAtPosition({ x: place.left, y: place.bottom })
            } else {
                menu.showAtMouseEvent(event)
            }
        })
    }

    /** The shown rows of a folder of the tree, at any depth. */
    #rowsOfFolder(folder: string): Row[] {
        return this.#tree === undefined ? [] : rowsOfFolder(this.#tree, folder)
    }

    /**
     * A click on the box of a folder (issue 235): the tick of its shown rows,
     * by the rules of "Select shown" (R132), and the line that says what it
     * left. A tick stays per note: a note added to the folder later has none.
     */
    #tickFolder(folder: string): void {
        const rows = this.#rowsOfFolder(folder)
        const ticked = folderTickOf(rows)
        const text = folderTickText(isolated(folder), ticked, folderTickLeft(rows, ticked))
        this.#folderNote = text === undefined ? undefined : { list: this.#list, text }
        this.#changed()
        this.host.center.choose((queue, choices) => tickFolder(queue, choices, rows, ticked))
    }

    /** The menu of a folder of the tree (issue 235): open or close, remove the folder from the site, never publish it. */
    #folderMenuOf(folder: FolderLine): Menu {
        const { center } = this.host
        const menu = new Menu()
        menu.addItem((item) =>
            item
                .setTitle(folder.open ? 'Collapse' : 'Expand')
                .setIcon(folder.open ? 'chevrons-down-up' : 'chevrons-up-down')
                .onClick(() => {
                    this.#toggleFolder(folder.path)
                })
        )
        const published = this.#rowsOfFolder(folder.path).filter(isRemovableRow)
        const unmarked = published.filter((row) => row.removal !== true).map((row) => row.path)
        const marked = published.filter((row) => row.removal === true).map((row) => row.path)
        if (unmarked.length > 0 || marked.length > 0) {
            menu.addSeparator()
        }
        if (unmarked.length > 0) {
            menu.addItem((item) =>
                item
                    .setTitle(folderRemovalTitle(unmarked.length))
                    .setIcon('trash-2')
                    .setWarning(true)
                    .onClick(() => {
                        confirmFolderRemoval(this.app, center, folder.path, unmarked)
                    })
            )
        }
        if (marked.length > 0) {
            menu.addItem((item) =>
                item
                    .setTitle(folderKeepTitle(marked.length))
                    .setIcon('undo-2')
                    .onClick(() => {
                        this.#changed()
                        center.choose((queue, choices) =>
                            setRemovals(queue, choices, marked, false)
                        )
                    })
            )
        }
        // Never publish the folder, with the dialog of the settings (issue 207).
        const choice = center.folderChoice(folder.path)
        if (choice?.action === 'deny' && this.app.vault.getFolderByPath(folder.path) !== null) {
            menu.addSeparator()
            menu.addItem((item) =>
                item
                    .setTitle(rowFolderTitle(choice))
                    .setIcon('folder-x')
                    .setDisabled(!choice.enabled)
                    .onClick(() => {
                        confirmSetting(this.app, center, center.reviewFolder(choice))
                    })
            )
        }
        return menu
    }

    #renderRow(shown: NoteLine): void {
        const { row } = shown
        const { center } = this.host
        const inTree = this.#tree !== undefined
        const line = this.#body.createDiv({
            cls: inTree ? 'vault-publish-row vault-publish-tree-row' : 'vault-publish-row',
            attr: { 'data-path': row.path }
        })
        line.style.height = `${String(ROW_HEIGHT)}px`
        if (inTree) {
            // A note of the tree: its box under the box of its folder.
            line.style.setProperty('--vault-publish-depth', String(shown.depth))
            line.createSpan({ cls: 'vault-publish-fold', attr: { 'aria-hidden': 'true' } })
        }
        if (row.checkable) {
            const box = line.createEl('input', {
                type: 'checkbox',
                attr: { 'aria-label': `Select ${row.path}`, 'data-focus': `box\n${row.path}` }
            })
            box.checked = row.ticked
            box.disabled = row.locked
            box.addEventListener('change', () => {
                this.#changed()
                center.choose((queue, choices) => toggleRow(queue, choices, row.path))
            })
        } else if (this.#hasBoxes) {
            line.createSpan({ cls: 'vault-publish-box' })
        }
        const path = line.createEl('a', {
            cls: 'vault-publish-path',
            text: shown.label,
            attr: {
                'dir': 'auto',
                'tabindex': '0',
                'role': 'link',
                'data-focus': `path\n${row.path}`,
                // The full path, for the eye in a tree and for a screen reader.
                ...(inTree ? { 'title': row.path, 'aria-label': row.path } : {})
            }
        })
        const open = (newLeaf: boolean): void => {
            if (row.group !== 'missing') {
                this.#openNote(row.path, newLeaf)
            }
        }
        path.addEventListener('click', (event) => {
            open(event.ctrlKey || event.metaKey)
        })
        path.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                open(event.ctrlKey || event.metaKey)
            }
        })
        // A removal ticked from the menu (issue 224): its mark, in plain words.
        if (row.removal === true) {
            line.addClass('vault-publish-removal')
            const mark = line.createSpan({
                cls: 'vault-publish-removal-mark',
                attr: { 'aria-label': 'Removed from the site at the next Publish' }
            })
            setIcon(mark, 'trash-2')
        }
        // A note or a canvas that the author excluded (issue 225): the lock.
        if (center.isExcluded(row.path)) {
            line.addClass('vault-publish-excluded')
            const mark = line.createSpan({
                cls: 'vault-publish-excluded-mark',
                attr: {
                    'aria-label': `Never published: ${isCanvasFile(row.path) ? 'a canvas' : 'a note'} that you excluded`
                }
            })
            setIcon(mark, 'lock')
        }
        // The work of an action of the author runs: a small mark, with no message (issue 224).
        if (row.inProgress === true) {
            const mark = line.createSpan({
                cls: 'vault-publish-progress-mark',
                attr: { 'aria-label': 'In progress' }
            })
            setIcon(mark, 'loader')
        }
        // A note that the build cannot read (issue 224): a warning mark and its line.
        if (row.problem !== undefined) {
            const mark = line.createSpan({
                cls: 'vault-publish-problem-mark',
                attr: { 'aria-label': row.problem }
            })
            setIcon(mark, 'alert-triangle')
        }
        const note =
            row.problem !== undefined
                ? row.problem
                : row.removal === true
                  ? 'removed from the site at the next Publish'
                  : row.pairedWith !== undefined
                    ? `paired with ${row.pairedWith}`
                    : row.group === 'movedEdited' && isCanvasFile(row.path)
                      ? // A canvas taken off the ignored paths is held too (issue 164).
                        'moved or taken off the ignored paths, its new text waits for a tick'
                      : GROUP_TEXT[row.group]
        if (note !== '') {
            line.createSpan({ cls: 'vault-publish-note', text: note })
        }
        // The changes of the note since its publication (issue 213).
        const changes = this.#changesState(row)
        if (changes !== 'none') {
            const open = changes === 'open'
            const toggle = line.createEl('button', {
                cls: open
                    ? 'clickable-icon vault-publish-changes-toggle is-active'
                    : 'clickable-icon vault-publish-changes-toggle',
                attr: {
                    'aria-label': 'Show the changes',
                    'aria-expanded': String(open),
                    'data-focus': `changes\n${row.path}`
                }
            })
            setIcon(toggle, 'file-diff')
            toggle.addEventListener('click', () => {
                this.#toggleChanges(row.path)
            })
        }
        const more = line.createEl('button', {
            cls: 'clickable-icon vault-publish-more',
            attr: { 'aria-label': `Actions for ${row.path}`, 'data-focus': `more\n${row.path}` }
        })
        setIcon(more, 'more-horizontal')
        // A right click on the row opens the same menu (issue 207).
        line.addEventListener('contextmenu', (event) => {
            event.preventDefault()
            this.#menuOf(row).showAtMouseEvent(event)
        })
        more.addEventListener('click', (event) => {
            const menu = this.#menuOf(row)
            // A click from the keyboard has no position: the menu opens at its button.
            if (event.detail === 0) {
                const place = more.getBoundingClientRect()
                menu.showAtPosition({ x: place.left, y: place.bottom })
            } else {
                menu.showAtMouseEvent(event)
            }
        })
    }

    #menuOf(row: Row): Menu {
        const { center } = this.host
        const menu = new Menu()
        if (row.group !== 'missing' && row.group !== 'unpublishedUnderGuard') {
            menu.addItem((item) =>
                item
                    .setTitle(isCanvasFile(row.path) ? 'Open the canvas' : 'Open the note')
                    .setIcon('file-text')
                    .onClick(() => {
                        this.#openNote(row.path, false)
                    })
            )
        }
        const changes = this.#changesState(row)
        if (changes !== 'none') {
            menu.addItem((item) =>
                item
                    .setTitle(changes === 'open' ? 'Hide the changes' : 'Show the changes')
                    .setIcon('file-diff')
                    .onClick(() => {
                        this.#toggleChanges(row.path)
                    })
            )
        }
        if (PUBLISHED_GROUPS.has(row.group)) {
            menu.addItem((item) =>
                item
                    .setTitle('Copy the live address')
                    .setIcon('link')
                    .onClick(() => {
                        void navigator.clipboard.writeText(addressOf(row.path))
                        new Notice(`Copied ${addressOf(row.path)}`)
                    })
            )
        }
        if (row.group === 'unpublish') {
            menu.addItem((item) =>
                item
                    .setTitle('Keep it published')
                    .setIcon('eye')
                    .onClick(() => {
                        this.#changed()
                        center.choose((queue, choices) => toggleRow(queue, choices, row.path))
                    })
            )
        }
        // Never publish this note or canvas, or publish it again (issue 225).
        const excluded = center.isExcluded(row.path)
        if (excluded || IGNORABLE_GROUPS.has(row.group)) {
            const action = excluded ? 'unignore' : 'ignore'
            menu.addItem((item) =>
                item
                    .setTitle(exclusionTitle(action, [row.path]))
                    .setIcon(action === 'ignore' ? 'lock' : 'lock-open')
                    .setDisabled(center.state.activity !== 'idle')
                    .onClick(() => {
                        void confirmExclusion(this.app, center, action, [row.path])
                    })
            )
        }
        // Never publish the folder of the note, or a parent folder (issue 207):
        // the folders that the deny list covers already are not offered.
        const folders = center
            .denyChoices(row.path)
            .filter((choice) => this.app.vault.getFolderByPath(choice.folder) !== null)
        if (folders.length > 0) {
            menu.addSeparator()
            for (const choice of folders) {
                menu.addItem((item) =>
                    item
                        .setTitle(rowFolderTitle(choice))
                        .setIcon('folder-x')
                        .setDisabled(!choice.enabled)
                        .onClick(() => {
                            confirmSetting(this.app, center, center.reviewFolder(choice))
                        })
                )
            }
        }
        if (row.group === 'missing') {
            menu.addItem((item) =>
                item
                    .setTitle('Pair with a new note…')
                    .setIcon('link-2')
                    .onClick(() => {
                        const candidates = center.state.queue?.new ?? []
                        new PairModal(this.app, row.path, candidates, (to) => {
                            this.#changed()
                            center.choose((_queue, choices) => pairByHand(choices, row.path, to))
                        }).open()
                    })
            )
        }
        // One Publish for add, update and remove (issue 224): the removal is
        // a tick of the row, and a second click unticks it.
        if (PUBLISHED_GROUPS.has(row.group) || row.group === 'unpublishedUnderGuard') {
            menu.addSeparator()
            menu.addItem((item) =>
                item
                    .setTitle('Remove from the site')
                    .setIcon('trash-2')
                    .setChecked(row.removal === true)
                    .setWarning(row.removal !== true)
                    .onClick(() => {
                        this.#changed()
                        center.choose((queue, choices) => toggleRemoval(queue, choices, row.path))
                    })
            )
        }
        return menu
    }

    #renderSections(): void {
        this.#sections.empty()
        const { center } = this.host
        const { queue, choices } = center.state
        if (queue === undefined) {
            return
        }
        if (queue.renamed.length > 0) {
            const moves = this.#section(
                this.#sections,
                'moves',
                `Moves: ${queue.renamed.length.toLocaleString()} (every publication applies them, the old addresses redirect)`,
                'vault-publish-moves'
            )
            for (const move of queue.renamed.slice(0, SECTION_LINES)) {
                names(moves.createDiv(), move.from, move.to)
            }
            if (queue.renamed.length > SECTION_LINES) {
                moves.createDiv({
                    text: `and ${(queue.renamed.length - SECTION_LINES).toLocaleString()} more`
                })
            }
        }
        const key = (pairing: { from: string; to: string }): string =>
            `${pairing.from}\n${pairing.to}`
        const proposed = new Set(queue.pairings.map(key))
        const confirmed = new Set(choices.pair.map(key))
        const pairings = [
            ...queue.pairings,
            ...choices.pair.filter((one) => !proposed.has(key(one)))
        ]
        if (pairings.length > 0) {
            const box = this.#section(
                this.#sections,
                'pairings',
                `Pairings: ${pairings.length.toLocaleString()}. A published note is missing, and a new note has its text. Confirm, and the old address redirects to the new note.`,
                'vault-publish-pairings',
                true
            )
            for (const pairing of pairings.slice(0, SECTION_LINES)) {
                const line = box.createEl('label', { cls: 'vault-publish-pairing' })
                const confirm = line.createEl('input', { type: 'checkbox' })
                confirm.checked = confirmed.has(key(pairing))
                line.appendText(' ')
                names(line, pairing.from, pairing.to)
                if (!proposed.has(key(pairing))) {
                    line.appendText(' (by hand)')
                }
                confirm.addEventListener('change', () => {
                    this.#changed()
                    center.choose((_queue, current) => togglePairing(current, pairing))
                })
            }
            if (pairings.length > SECTION_LINES) {
                box.createDiv({
                    text: `and ${(pairings.length - SECTION_LINES).toLocaleString()} more: filter the list "To remove" and pair by hand`
                })
            }
        }
        this.#renderProposals(queue.proposals)
        const guarded = center.plan()?.guardedAttachments ?? []
        if (guarded.length > 0) {
            const box = this.#section(
                this.#sections,
                'guarded',
                `Notes that lose a file under a guard: ${guarded.length.toLocaleString()} (the next publication deletes the file, and the note shows it as missing)`,
                'vault-publish-moves',
                true
            )
            for (const path of guarded.slice(0, SECTION_LINES)) {
                box.createDiv({ cls: 'vault-publish-name', text: path, attr: { dir: 'auto' } })
            }
            if (guarded.length > SECTION_LINES) {
                box.createDiv({
                    text: `and ${(guarded.length - SECTION_LINES).toLocaleString()} more`
                })
            }
        }
        // A change of configuration.json that the edits do not show (issue 108).
        if (center.state.configurationChanged === true) {
            this.#section(
                this.#sections,
                'configuration',
                configurationChangeText(center.state.configurationFolders),
                'vault-publish-moves'
            )
        }
        const edits = center.plan()?.edits ?? []
        if (edits.length > 0) {
            const box = this.#section(
                this.#sections,
                'edits',
                `Edits of the guards since the last publication: ${edits.length.toLocaleString()} (the next publication shows them as published)`,
                'vault-publish-moves'
            )
            for (const event of edits.slice(0, SECTION_LINES)) {
                eventLine(box.createDiv({ cls: 'vault-publish-event' }), event)
            }
            if (edits.length > SECTION_LINES) {
                box.createDiv({
                    text: `and ${(edits.length - SECTION_LINES).toLocaleString()} more`
                })
            }
        }
    }

    /**
     * The open proposals of the edits of the guards (R69): only the author
     * confirms or rejects them, here. A proposal that takes notes off the
     * site opens a dialog that names them first.
     */
    #renderProposals(proposals: readonly EditEvent[]): void {
        if (proposals.length === 0) {
            return
        }
        const { center } = this.host
        const busy = center.state.activity !== 'idle'
        const box = this.#section(
            this.#sections,
            'proposals',
            `Proposals: ${proposals.length.toLocaleString()}. An agent asked for these edits of the guards, and only you decide.`,
            'vault-publish-moves vault-publish-proposals',
            true
        )
        for (const proposal of proposals.slice(0, SECTION_LINES)) {
            const line = box.createDiv({
                cls: 'vault-publish-proposal',
                attr: { 'data-proposal': proposal.id }
            })
            eventLine(line.createSpan({ cls: 'vault-publish-event' }), proposal)
            const actions = line.createSpan({ cls: 'vault-publish-proposal-actions' })
            const confirm = actions.createEl('button', {
                text: 'Confirm',
                attr: {
                    'aria-label': `Confirm: ${actionText(proposal.action, proposal.path)} ${isolated(proposal.path)}`,
                    'data-focus': `confirm\n${proposal.id}`
                }
            })
            confirm.disabled = busy
            confirm.addEventListener('click', () => {
                // Every confirmation opens a dialog, with the entries that the
                // edit takes away computed again now (rule 7).
                void center.reviewProposal(proposal).then((review) => {
                    if (review === undefined) {
                        return
                    }
                    new ConfirmProposalModal(
                        this.app,
                        review,
                        () => {
                            void center.confirmProposal(review)
                        },
                        center.state.queue,
                        undefined,
                        () => {
                            center.reviewCancelled(review)
                        }
                    ).open()
                })
            })
            const reject = actions.createEl('button', {
                text: 'Reject',
                attr: {
                    'aria-label': `Reject: ${actionText(proposal.action, proposal.path)} ${isolated(proposal.path)}`,
                    'data-focus': `reject\n${proposal.id}`
                }
            })
            reject.disabled = busy
            reject.addEventListener('click', () => {
                void center.rejectProposal(proposal)
            })
        }
        if (proposals.length > SECTION_LINES) {
            box.createDiv({
                text: `and ${(proposals.length - SECTION_LINES).toLocaleString()} more: decide these first`
            })
        }
    }

    /**
     * The settings of the content store (R114), in cards (issue 207, the look
     * that the author chose): a short title with a count chip per list, a
     * line of hint, then one card per list (the deny list, the noindex
     * folders, the ignored canvases), each with its count, its add button
     * and a line that says what it does, then its sorted rows. A row shows
     * the parent path dimmed and the last part bold: on a narrow pane the
     * parent is cut, never the last part. Every change opens a dialog that
     * says what it does, computed now.
     */
    /**
     * The counts of the settings in Publish (issue 243): one short line that
     * opens the Settings tab. It is not shown when every count is 0: there
     * is nothing to remind, and the tab is one click away.
     */
    #renderSettingsLine(): void {
        const { settings } = this.host.center.state
        this.#settingsLine.empty()
        const counts = settingCounts(settings)
        this.#settingsLine.toggleAttribute('hidden', counts === undefined)
        if (counts === undefined) {
            return
        }
        const line = this.#settingsLine.createEl('button', {
            cls: 'vault-publish-settings-line',
            text: counts.map(([label, count]) => `${label} ${String(count)}`).join(' · '),
            type: 'button',
            attr: {
                'aria-label': `Open the settings: ${counts
                    .map(([label, count]) => `${label} ${String(count)}`)
                    .join(', ')}`
            }
        })
        line.addEventListener('click', () => {
            this.#showPage('settings', true)
        })
    }

    /** The Settings tab (issue 243): the settings of the content store, each in its card (R114). */
    #renderSettings(): void {
        const { center } = this.host
        const { settings } = center.state
        this.#settingsPage.empty()
        if (settings === undefined) {
            this.#settingsPage.createDiv({
                cls: 'vault-publish-settings-hint',
                text: 'The settings show after the first check.'
            })
            return
        }
        const busy = center.state.activity !== 'idle'
        const box = this.#settingsPage.createDiv({ cls: 'vault-publish-settings' })
        box.createEl('p', {
            cls: 'vault-publish-settings-hint',
            text: 'Right-click a folder in the file explorer to never publish it.'
        })
        const folderPaths = (): string[] =>
            this.app.vault.getAllFolders(false).map((folder) => folder.path)
        const card = (options: {
            readonly title: string
            readonly text: string
            readonly paths: readonly string[]
            readonly remove: StoreSettingAction
            readonly add: StoreSettingAction
            readonly addText: string
            /** The title of the picker. */
            readonly pick: string
            /** The paths of the vault that the picker offers: folders, or canvases (issue 164). */
            readonly candidates: () => string[]
        }): void => {
            const { title, paths, remove, add } = options
            const element = box.createDiv({ cls: 'vault-publish-card' })
            const head = element.createDiv({ cls: 'vault-publish-card-head' })
            head.createSpan({ cls: 'vault-publish-card-title', text: title })
            head.createSpan({ cls: 'vault-publish-chip', text: paths.length.toLocaleString() })
            const adding = head.createEl('button', {
                cls: 'vault-publish-card-add',
                text: options.addText,
                attr: { 'data-focus': `${add}\n` }
            })
            adding.disabled = busy
            adding.addEventListener('click', () => {
                const listed = new Set(paths)
                const candidates = sortedForView(
                    options.candidates().filter((path) => !listed.has(path))
                )
                new FolderModal(this.app, options.pick, candidates, (path) => {
                    this.#changeSetting(add, path)
                }).open()
            })
            element.createDiv({ cls: 'vault-publish-card-text', text: options.text })
            if (paths.length === 0) {
                element.createDiv({ cls: 'vault-publish-card-empty', text: 'None.' })
            }
            // Sorted by path for the eye: the file keeps its order (issue 207).
            for (const path of sortedForView(paths)) {
                const row = element.createDiv({ cls: 'vault-publish-card-row' })
                const name = row.createSpan({
                    cls: 'vault-publish-card-path',
                    attr: { dir: 'auto', title: path }
                })
                const cut = path.lastIndexOf('/')
                if (cut > 0) {
                    name.createSpan({
                        cls: 'vault-publish-card-parent',
                        text: path.slice(0, cut + 1)
                    })
                }
                name.createSpan({ cls: 'vault-publish-card-leaf', text: path.slice(cut + 1) })
                const button = row.createEl('button', {
                    cls: 'clickable-icon vault-publish-card-remove',
                    attr: {
                        'aria-label': `Remove ${isolated(path)} from ${title}`,
                        'data-focus': `${remove}\n${path}`
                    }
                })
                setIcon(button, 'x')
                button.disabled = busy
                button.addEventListener('click', () => {
                    this.#changeSetting(remove, path)
                })
            }
        }
        card({
            title: 'Never published',
            text: 'The deny list: no note of these folders can be published.',
            paths: settings.denyList,
            remove: 'allow',
            add: 'deny',
            addText: '+ Add a folder',
            pick: 'Add a folder to the deny list…',
            candidates: folderPaths
        })
        this.#renderNamePatterns(box, settings.namePatterns, busy)
        // Before the note types: their cards have a row for each type, so what follows is far down.
        this.#renderHiddenProperties(box, settings.privateProperties, busy)
        this.#renderNoteTypes(box, settings.excludedNoteTypes, busy)
        this.#renderThirdParty(box, settings.thirdPartyNoteTypes, busy)
        this.#renderReserved(
            box,
            settings.allRightsReservedNoteTypes,
            settings.thirdPartyNoteTypes,
            busy
        )
        card({
            title: 'Not indexed',
            text: 'Their notes stay published; the next deploy asks search engines not to index them.',
            paths: settings.noindexFolders,
            remove: 'index',
            add: 'noindex',
            addText: '+ Add a folder',
            pick: 'Add a folder to the noindex folders…',
            candidates: folderPaths
        })
        // The guard of one canvas (R129, issue 164): a canvas of a folder of
        // the deny list is guarded already, so the picker leaves it out.
        const denied = settings.denyList.map((folder) => `${folder}/`)
        card({
            title: 'Ignored canvases',
            text: 'Never published; a published one leaves the site at the next publication.',
            paths: settings.ignoredPaths,
            remove: 'unignore',
            add: 'ignore',
            addText: '+ Add a canvas',
            pick: 'Add a canvas to the ignored paths…',
            candidates: () =>
                this.app.vault
                    .getFiles()
                    .map((file) => file.path)
                    .filter(
                        (path) =>
                            isCanvasFile(path) && !denied.some((folder) => path.startsWith(folder))
                    )
        })
        this.#renderTopics(box, settings.homeTopics, busy)
    }

    /** The notes and canvases of the vault with the code points of their names: built once, again after a change of the vault. */
    #vaultNames(): Map<string, readonly string[]> {
        if (this.#names === undefined) {
            const names = new Map<string, readonly string[]>()
            for (const file of this.app.vault.getFiles()) {
                const letters = nameLettersOf(file.path)
                if (letters !== undefined) {
                    names.set(file.path, letters)
                }
            }
            this.#names = names
        }
        return this.#names
    }

    /**
     * The name patterns (issue 262, R175), in a card of the Settings tab: the
     * patterns, and a field with its Add button. While the author types, the
     * card says how many notes and canvases the pattern matches and lists
     * their paths, the live ones first with a mark, at most 50, then "and N
     * more". Add saves the pattern at once when no published note leaves;
     * else it opens the review of the notes that leave. A remove asks for the
     * dialog: a removal of a pattern is always a proposal that the author
     * confirms.
     */
    #renderNamePatterns(box: HTMLElement, patterns: readonly string[], busy: boolean): void {
        const { center } = this.host
        const title = 'Name patterns'
        const element = box.createDiv({ cls: 'vault-publish-card vault-publish-patterns' })
        const head = element.createDiv({ cls: 'vault-publish-card-head' })
        head.createSpan({ cls: 'vault-publish-card-title', text: title })
        head.createSpan({ cls: 'vault-publish-chip', text: patterns.length.toLocaleString() })
        element.createDiv({
            cls: 'vault-publish-card-text',
            text: 'A note or a canvas whose name matches one of these patterns is never published, in any folder. A published one leaves the site at the next publication. The name is the name of the file, with no folder and no .md or .canvas. * stands for any characters, ? for one character, and the letter case counts.'
        })
        const composed = new Set(patterns.map((pattern) => pattern.normalize('NFC')))
        // A pattern that the list holds now is no draft any more.
        if (composed.has(this.#patternDraft.normalize('NFC'))) {
            this.#patternDraft = ''
        }
        const adding = element.createDiv({ cls: 'vault-publish-topic-add' })
        const input = adding.createEl('input', {
            type: 'text',
            placeholder: 'Draft *',
            attr: { 'aria-label': 'A name pattern', 'data-focus': 'pattern input' }
        })
        input.value = this.#patternDraft
        input.disabled = busy
        const button = adding.createEl('button', {
            cls: 'vault-publish-card-add',
            text: '+ Add a pattern',
            attr: { 'data-focus': 'pattern\n' }
        })
        const preview = element.createDiv({
            cls: 'vault-publish-pattern-preview',
            attr: { 'aria-live': 'polite' }
        })
        const note = (text: string): void => {
            preview.createDiv({ cls: 'vault-publish-card-text', text })
        }
        // The cheap part, at every render and every key: the state of the Add button and the
        // words about a pattern that cannot be added.
        const check = (): boolean => {
            const pattern = input.value
            const valid = pattern !== '' && isNamePattern(pattern)
            const listed = composed.has(pattern.normalize('NFC'))
            button.disabled = busy || !valid || listed
            if (pattern !== '' && !valid) {
                preview.empty()
                note('A pattern reads the name alone: leave out the folder.')
            } else if (valid && listed) {
                preview.empty()
                note('This pattern is on the list already.')
            }
            return valid && !listed
        }
        // The heavy part, once the author stops typing: the matches over the files of the vault.
        const show = (): void => {
            if (!check()) {
                if (input.value === '') {
                    preview.empty()
                }
                return
            }
            preview.empty()
            const pattern = patternLettersOf(input.value)
            const names = this.#vaultNames()
            const live =
                center.state.queue === undefined
                    ? new Set<string>()
                    : liveOnSite(center.state.queue)
            const found = previewOfGuard(
                names.keys(),
                (path) => {
                    const letters = names.get(path)
                    return letters !== undefined && matchesLetters(pattern, letters)
                },
                (path) => live.has(path)
            )
            note(
                found.total === 0
                    ? 'No note or canvas matches.'
                    : found.total === 1
                      ? '1 note or canvas matches:'
                      : `${found.total.toLocaleString()} notes and canvases match:`
            )
            const rows = preview.createDiv({ cls: 'vault-publish-moves vault-publish-dialog-list' })
            for (const { path, live: isLive } of found.shown) {
                const row = rows.createDiv({ cls: 'vault-publish-card-row' })
                row.createSpan({
                    cls: 'vault-publish-card-path',
                    text: path,
                    attr: { dir: 'auto', title: path }
                })
                if (isLive) {
                    row.createSpan({ cls: 'vault-publish-chip', text: 'live' })
                }
            }
            if (found.more > 0) {
                note(`and ${found.more.toLocaleString()} more`)
            }
        }
        input.addEventListener('input', () => {
            this.#patternDraft = input.value
            check()
            window.clearTimeout(this.#patternTimer)
            this.#patternTimer = window.setTimeout(show, PATTERN_DELAY)
        })
        const add = (): void => {
            if (!button.disabled) {
                confirmSetting(
                    this.app,
                    center,
                    center.reviewOrChangeSetting({ action: 'pattern', path: input.value })
                )
            }
        }
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                add()
            }
        })
        button.addEventListener('click', add)
        window.clearTimeout(this.#patternTimer)
        check()
        // A draft comes back with its preview only when the Settings tab shows: a hidden tab scans nothing.
        if (this.#patternDraft !== '' && !this.#settingsPage.hasAttribute('hidden')) {
            this.#patternTimer = window.setTimeout(show, PATTERN_DELAY)
        }
        if (patterns.length === 0) {
            element.createDiv({ cls: 'vault-publish-card-empty', text: 'None.' })
        }
        for (const pattern of sortedForView(patterns)) {
            const row = element.createDiv({ cls: 'vault-publish-card-row' })
            row.createSpan({
                cls: 'vault-publish-card-path',
                attr: { dir: 'auto', title: pattern }
            }).createSpan({ cls: 'vault-publish-card-leaf', text: pattern })
            const remove = row.createEl('button', {
                cls: 'clickable-icon vault-publish-card-remove',
                attr: {
                    'aria-label': `Remove ${isolated(pattern)} from ${title}`,
                    'data-focus': `unpattern\n${pattern}`
                }
            })
            setIcon(remove, 'x')
            remove.disabled = busy
            remove.addEventListener('click', () => {
                this.#changeSetting('unpattern', pattern)
            })
        }
    }

    /**
     * The note types (R176), in a card of the Settings tab, after the name
     * patterns: one row for each type that the notes of the last check have,
     * with its display name and its number of notes, the excluded ones
     * ticked, and a row for each listed type that no note has now, shown as
     * unknown. The counts come from the last check, with no new scan: the new
     * notes get their types in one question to the Starter Kit only while the
     * Settings tab shows, after a wait (the types of the other notes are in
     * the index of the check). A tick saves the type at once when no
     * published note leaves; else it opens the review of the published notes
     * that leave. An untick asks for the dialog, as a removal of a pattern.
     */
    #renderNoteTypes(box: HTMLElement, excluded: readonly string[], busy: boolean): void {
        const { center } = this.host
        const element = box.createDiv({ cls: 'vault-publish-card vault-publish-types' })
        const head = element.createDiv({ cls: 'vault-publish-card-head' })
        head.createSpan({ cls: 'vault-publish-card-title', text: 'Note types' })
        head.createSpan({ cls: 'vault-publish-chip', text: excluded.length.toLocaleString() })
        element.createDiv({
            cls: 'vault-publish-card-text',
            text: 'A note of a ticked type is never published. A published one leaves the site at the next publication. A note has the type that your Obsidian Starter Kit gives it now, and a note with no type can be published.'
        })
        const rows = this.#noteTypeRows(excluded)
        if (rows.length === 0) {
            element.createDiv({ cls: 'vault-publish-card-empty', text: 'No note type yet.' })
        }
        for (const { name, label, count, unknown } of rows) {
            const row = element.createDiv({ cls: 'vault-publish-card-row' })
            const ticked = excluded.includes(name)
            const tick = row.createEl('input', {
                type: 'checkbox',
                attr: { 'aria-label': `Never publish the notes of ${isolated(label)}` }
            })
            tick.checked = ticked
            tick.disabled = busy
            row.createSpan({
                cls: 'vault-publish-card-path',
                attr: { dir: 'auto', title: label }
            }).createSpan({ cls: 'vault-publish-card-leaf', text: label })
            row.createSpan({
                cls: 'vault-publish-chip',
                text: unknown ? 'no note of this type' : count.toLocaleString()
            })
            tick.addEventListener('change', () => {
                // The row shows the list after the change: the dialog can be cancelled.
                tick.checked = ticked
                if (ticked) {
                    this.#changeSetting('untype', name)
                } else {
                    confirmSetting(
                        this.app,
                        center,
                        center.reviewOrChangeSetting({ action: 'type', path: name })
                    )
                }
            })
        }
        window.clearTimeout(this.#typesTimer)
        const { queue } = center.state
        if (queue !== undefined && !this.#settingsPage.hasAttribute('hidden')) {
            this.#typesTimer = window.setTimeout(() => {
                void center.askNoteTypes(queue.new.filter((path) => !isCanvasFile(path)))
            }, PATTERN_DELAY)
        }
    }

    /**
     * The rows of the cards of the note types: one row for each type that the
     * notes of the last check have, with its display name and its count, and a
     * row for each listed type that no note has now, shown as unknown.
     */
    #noteTypeRows(
        listed: readonly string[]
    ): { name: string; label: string; count: number; unknown: boolean }[] {
        const counts = this.host.center.noteTypeCounts()
        const known = new Set(counts.map(({ type }) => type.name))
        return [
            ...counts.map(({ type, count }) => ({
                name: type.name,
                label: type.displayName,
                count,
                unknown: false
            })),
            ...listed
                .filter((name) => !known.has(name))
                .map((name) => ({ name, label: name, count: 0, unknown: true }))
        ]
    }

    /**
     * The content of other people (R179, issue 273), in a card of the Settings
     * tab, after the note types and built from the same rows: a tick means
     * that the notes of the type are not the text of the author, so the pages
     * of the site say that AI training is not allowed for them. It is no
     * guard: a tick or an untick is saved at once with no dialog, and it
     * changes the site at the next deploy.
     */
    #renderThirdParty(box: HTMLElement, listed: readonly string[], busy: boolean): void {
        const { center } = this.host
        this.#renderClassCard(box, {
            cls: 'vault-publish-third-party',
            title: 'Content of other people',
            text: 'Tick the note types whose notes are not your own text (quotes, poems, highlights, media). The site tells AI crawlers that they may search and read these pages but may not train on them. Every file attached to a note says the same. A change is saved at once and goes live at the next deploy.',
            listed,
            wins: [],
            busy,
            tickLabel: (label) => `The notes of ${isolated(label)} are not my own text`,
            change: (ticked, name) =>
                center.changeThirdParty(ticked ? 'unthirdparty' : 'thirdparty', name)
        })
    }

    /**
     * The note types of the text of the author that he does not license
     * (R182, issue 274), in a card of the Settings tab after the content of
     * other people, from the same rows and by the same rules. A type that the
     * card of the content of other people ticks too stays in that class: its
     * row says why, in plain words (business rule 23).
     */
    #renderReserved(
        box: HTMLElement,
        listed: readonly string[],
        thirdParty: readonly string[],
        busy: boolean
    ): void {
        const { center } = this.host
        this.#renderClassCard(box, {
            cls: 'vault-publish-reserved',
            title: 'All rights reserved',
            text: 'Tick the note types whose notes are your own text but not under your license (product documentation, transcripts). Their pages say "All rights reserved", and the site tells AI crawlers that they may search and read these pages but may not train on them. A change is saved at once and goes live at the next deploy.',
            listed,
            wins: thirdParty,
            busy,
            tickLabel: (label) => `The notes of ${isolated(label)} are all rights reserved`,
            change: (ticked, name) =>
                center.changeReserved(ticked ? 'unreserved' : 'reserved', name)
        })
    }

    /**
     * A card of the note types of a content class (R179, R182): the rows of
     * the note types, a tick for each, saved at once with no dialog. `wins`
     * are the types that the card of the content of other people ticks: a row
     * of such a type in another card says that the content of other people
     * wins.
     */
    #renderClassCard(
        box: HTMLElement,
        card: {
            readonly cls: string
            readonly title: string
            readonly text: string
            readonly listed: readonly string[]
            readonly wins: readonly string[]
            readonly busy: boolean
            readonly tickLabel: (label: string) => string
            readonly change: (ticked: boolean, name: string) => Promise<void>
        }
    ): void {
        const { listed, busy } = card
        const element = box.createDiv({ cls: `vault-publish-card ${card.cls}` })
        const head = element.createDiv({ cls: 'vault-publish-card-head' })
        head.createSpan({ cls: 'vault-publish-card-title', text: card.title })
        head.createSpan({ cls: 'vault-publish-chip', text: listed.length.toLocaleString() })
        element.createDiv({ cls: 'vault-publish-card-text', text: card.text })
        const rows = this.#noteTypeRows(listed)
        if (rows.length === 0) {
            element.createDiv({ cls: 'vault-publish-card-empty', text: 'No note type yet.' })
        }
        for (const { name, label, count, unknown } of rows) {
            const row = element.createDiv({ cls: 'vault-publish-card-row' })
            const ticked = listed.includes(name)
            const tick = row.createEl('input', {
                type: 'checkbox',
                attr: { 'aria-label': card.tickLabel(label) }
            })
            tick.checked = ticked
            tick.disabled = busy
            row.createSpan({
                cls: 'vault-publish-card-path',
                attr: { dir: 'auto', title: label }
            }).createSpan({ cls: 'vault-publish-card-leaf', text: label })
            row.createSpan({
                cls: 'vault-publish-chip',
                text: unknown ? 'no note of this type' : count.toLocaleString()
            })
            if (ticked && card.wins.includes(name)) {
                row.createSpan({
                    cls: 'vault-publish-card-why',
                    text: 'Also ticked in Content of other people, which wins: its pages say that the text is not yours.'
                })
            }
            tick.addEventListener('change', () => {
                // The row shows the list after the change.
                tick.checked = ticked
                void card.change(ticked, name)
            })
        }
    }

    /**
     * The hidden properties (R218), in a card of the Settings tab: the
     * properties that the site leaves out, each with a button to remove it,
     * and a field that completes the property names of the vault, with its Add
     * button. A name that cannot be hidden gets one sentence at the field, and
     * so does a saved name that no note has: it can be a slip of the pen, and
     * then it hides nothing. To hide a property is saved at once; to show it
     * again asks the author first, because the values are then on the site at
     * the next deploy.
     */
    #renderHiddenProperties(box: HTMLElement, names: readonly string[], busy: boolean): void {
        const { center } = this.host
        const title = 'Hidden properties'
        const element = box.createDiv({ cls: 'vault-publish-card vault-publish-properties' })
        const head = element.createDiv({ cls: 'vault-publish-card-head' })
        head.createSpan({ cls: 'vault-publish-card-title', text: title })
        head.createSpan({ cls: 'vault-publish-chip', text: names.length.toLocaleString() })
        element.createDiv({
            cls: 'vault-publish-card-text',
            text: 'These properties stay in the notes of your vault. The site leaves them out of the page, the Markdown file, the links, the lists and the search. The text of a note stays as it is: a table or a list in it can still show such a value. A change is saved at once, and the site follows at the next deploy: click Publish, also when this is the only change. If a deploy failed, click "Deploy again" in its report.'
        })
        const hidden = new Set(names.map(foldedForm))
        // A name that joined the list since the last render is no draft any
        // more. One that was on it before stays, with its sentence: it can be
        // the start of a longer name.
        const draft = foldedForm(this.#propertyDraft.trim())
        if (hidden.has(draft) && !this.#propertiesDrawn.has(draft)) {
            this.#propertyDraft = ''
            this.#propertyNote = this.#propertySaved
        }
        this.#propertiesDrawn = hidden
        const adding = element.createDiv({ cls: 'vault-publish-topic-add' })
        const input = adding.createEl('input', {
            type: 'text',
            placeholder: 'Property',
            attr: { 'aria-label': 'A property to hide', 'data-focus': 'property input' }
        })
        input.value = this.#propertyDraft
        input.disabled = busy
        const button = adding.createEl('button', {
            cls: 'vault-publish-card-add',
            text: '+ Add a property',
            attr: { 'data-focus': 'hide\n' }
        })
        button.disabled = busy
        const note = element.createDiv({
            cls: 'vault-publish-card-text vault-publish-property-note',
            text: this.#propertyNote,
            attr: { 'aria-live': 'polite' }
        })
        const say = (text: string): void => {
            this.#propertyNote = text
            this.#propertySaved = ''
            note.setText(text)
        }
        input.addEventListener('input', () => {
            this.#propertyDraft = input.value
            say('')
        })
        // The property names of the vault are read once, when the author types.
        let read: ReadonlyMap<string, string> | undefined
        const known = (): ReadonlyMap<string, string> => (read ??= this.#vaultProperties())
        const add = (): void => {
            if (button.disabled) {
                return
            }
            this.#propertyDraft = input.value
            const name = input.value.trim()
            const why = whyNotHidden(name, hidden)
            say(why ?? '')
            if (why === undefined) {
                this.#propertySaved = known().has(foldedForm(name))
                    ? ''
                    : `Saved. No note of your vault has the property "${isolated(name)}" now: check how it is written.`
                // Until the card is drawn again: a second click saves nothing twice.
                button.disabled = true
                void center.hideProperty(name)
            }
        }
        // The completion offers only the names that can be added. Enter takes its
        // first name, so none is open for a whole name that is refused: the
        // field then gets the Enter and says why.
        const offered = (): string[] => {
            const typed = input.value.trim()
            return typed !== '' && whyNotHidden(typed, hidden) !== undefined
                ? []
                : [...known().values()].filter((name) => whyNotHidden(name, hidden) === undefined)
        }
        new TextSuggest(this.app, input, offered, add)
        input.addEventListener('keydown', (event) => {
            // An open completion takes the Enter itself; an input method ends a letter with one.
            if (event.key === 'Enter' && !event.isComposing) {
                add()
            }
        })
        button.addEventListener('click', add)
        if (names.length === 0) {
            element.createDiv({
                cls: 'vault-publish-card-empty',
                text: 'Nothing is hidden: the site can show every property of a published note.'
            })
        }
        for (const name of sortedForView(names)) {
            const row = element.createDiv({ cls: 'vault-publish-card-row' })
            row.createSpan({
                cls: 'vault-publish-card-path',
                attr: { dir: 'auto', title: name }
            }).createSpan({ cls: 'vault-publish-card-leaf', text: name })
            const remove = row.createEl('button', {
                cls: 'clickable-icon vault-publish-card-remove',
                attr: {
                    'aria-label': `Remove ${isolated(name)} from ${title}`,
                    'data-focus': `show\n${name}`
                }
            })
            setIcon(remove, 'x')
            remove.disabled = busy
            remove.addEventListener('click', () => {
                say('')
                this.#changeSetting('show', name)
            })
        }
    }

    /**
     * The names of the properties of the vault, from the metadata cache of
     * Obsidian (no file is read), by their folded form: one name for each.
     */
    #vaultProperties(): Map<string, string> {
        const written = new Set<string>()
        for (const file of this.app.vault.getMarkdownFiles()) {
            const properties = this.app.metadataCache.getFileCache(file)?.frontmatter
            for (const name of Object.keys(properties ?? {})) {
                written.add(name)
            }
        }
        const names = new Map<string, string>()
        for (const name of written) {
            const folded = foldedForm(name)
            if (!names.has(folded)) {
                names.set(folded, name)
            }
        }
        return names
    }

    /**
     * The topics of the home page (R153), in a card of the Settings tab: the
     * tags in their order, the order of the home page, each with a button to
     * move it up, to move it down and to remove it, and a field that
     * completes the tags of the vault, with its Add button. A change publishes
     * nothing and takes nothing away, so it needs no dialog: it is saved at
     * once, as a change of the noindex folders, and the next publication puts
     * it on the site. A move down of a tag is a move up of the next one.
     */
    #renderTopics(box: HTMLElement, topics: readonly string[], busy: boolean): void {
        const { center } = this.host
        const title = 'Topics of the home page'
        const element = box.createDiv({ cls: 'vault-publish-card vault-publish-topics' })
        const head = element.createDiv({ cls: 'vault-publish-card-head' })
        head.createSpan({ cls: 'vault-publish-card-title', text: title })
        head.createSpan({ cls: 'vault-publish-chip', text: topics.length.toLocaleString() })
        element.createDiv({
            cls: 'vault-publish-card-text',
            text: 'Tags that the home page shows as its topics, in this order, each with its number of published notes. A tag with no published note does not show. With no tag, the home page shows the maps of content that most notes link to. The next publication puts a change on the site.'
        })
        const adding = element.createDiv({ cls: 'vault-publish-topic-add' })
        const input = adding.createEl('input', {
            type: 'text',
            placeholder: 'Tag',
            attr: { 'aria-label': 'A tag to show on the home page' }
        })
        input.disabled = busy
        const add = (): void => {
            const tag = tagName(input.value)
            if (tag !== '') {
                void center.changeHomeTopic('topic', tag)
            }
        }
        // The tags of the vault are read once, when the author types.
        let tags: readonly string[] | undefined
        new TextSuggest(this.app, input, () => (tags ??= this.#vaultTags(topics)), add)
        const button = adding.createEl('button', {
            cls: 'vault-publish-card-add',
            text: '+ Add a tag',
            attr: { 'data-focus': 'topic\n' }
        })
        button.disabled = busy
        button.addEventListener('click', add)
        if (topics.length === 0) {
            element.createDiv({ cls: 'vault-publish-card-empty', text: 'None.' })
        }
        // In the order of the home page, never sorted.
        topics.forEach((tag, at) => {
            const row = element.createDiv({ cls: 'vault-publish-card-row' })
            row.createSpan({
                cls: 'vault-publish-card-path',
                attr: { dir: 'auto', title: tag }
            }).createSpan({ cls: 'vault-publish-card-leaf', text: `#${tag}` })
            const next = topics[at + 1]
            const actions: readonly {
                icon: string
                label: string
                focus: string
                action: 'topic' | 'untopic' | 'raise'
                target: string | undefined
            }[] = [
                {
                    icon: 'arrow-up',
                    label: `Move ${isolated(tag)} up`,
                    focus: `raise\n${tag}`,
                    action: 'raise',
                    target: at > 0 ? tag : undefined
                },
                {
                    icon: 'arrow-down',
                    label: `Move ${isolated(tag)} down`,
                    focus: `lower\n${tag}`,
                    action: 'raise',
                    target: next
                },
                {
                    icon: 'x',
                    label: `Remove ${isolated(tag)} from ${title}`,
                    focus: `untopic\n${tag}`,
                    action: 'untopic',
                    target: tag
                }
            ]
            for (const { icon, label, focus, action, target } of actions) {
                const control = row.createEl('button', {
                    cls: 'clickable-icon vault-publish-card-remove',
                    attr: { 'aria-label': label, 'data-focus': focus }
                })
                setIcon(control, icon)
                control.disabled = busy || target === undefined
                control.addEventListener('click', () => {
                    if (target !== undefined) {
                        void center.changeHomeTopic(action, target)
                    }
                })
            }
        })
    }

    /**
     * The tags of the vault, from the metadata cache of Obsidian (no file is
     * read), with the parent levels of a nested tag, as its notes write it,
     * one time per folded form, without the tags with the folded form of a
     * topic: the ones that the list refuses (`foldedForm`, as the tool).
     */
    #vaultTags(topics: readonly string[]): string[] {
        const seen = new Set(topics.map(foldedForm))
        const tags: string[] = []
        for (const file of this.app.vault.getMarkdownFiles()) {
            for (const tag of tagsOf(this.app.metadataCache.getFileCache(file) ?? undefined)) {
                const levels = tag.split('/')
                for (let depth = 1; depth <= levels.length; depth += 1) {
                    const level = levels.slice(0, depth).join('/')
                    const folded = foldedForm(level)
                    if (!seen.has(folded)) {
                        seen.add(folded)
                        tags.push(level)
                    }
                }
            }
        }
        return tags
    }

    /** Opens the dialog of a change of a setting, with what it does now. */
    #changeSetting(action: StoreSettingAction, path: string): void {
        const { center } = this.host
        confirmSetting(this.app, center, center.reviewSetting({ action, path }))
    }

    #renderFooter(): void {
        this.#footer.empty()
        const { center } = this.host
        const { state } = center
        const counted = center.plan()
        const busy = state.activity !== 'idle'
        const label = center.label()
        const publish = this.#footer.createEl('button', {
            cls: 'mod-cta',
            text: label,
            attr: { 'data-focus': 'publish' }
        })
        // The last known lists of the stored state are never published (R121):
        // Publish waits for the end of the check of this load (issue 259).
        const lastKnown = state.listsAsOf !== undefined
        publish.disabled =
            busy ||
            lastKnown ||
            counted === undefined ||
            label === 'Nothing to publish' ||
            (state.queue?.behind ?? 0) > 0
        publish.addEventListener('click', () => {
            void center.publish(performance.now())
        })
        // Why Publish waits, while a check runs or when none runs (a check
        // postponed or failed); another activity has its busy line only.
        const waits =
            state.activity === 'checking'
                ? 'Publish waits for the end of the check.'
                : state.activity === 'idle'
                  ? 'Publish waits for a check of the notes: click Refresh.'
                  : undefined
        if (lastKnown && waits !== undefined) {
            this.#footer.createDiv({ cls: 'vault-publish-waits', text: waits })
        }
        // Where the click publishes, before the click (issue 154).
        const { destination } = state
        if (destination !== undefined) {
            this.#footer.createDiv({
                cls: 'vault-publish-destination',
                text: isolateNames(destinationText(destination))
            })
        }
        // Until the push nothing has left the vault; after it, Cancel stops
        // the deploy (issue 224).
        if (state.activity === 'publishing') {
            const cancel = this.#footer.createEl('button', {
                text: 'Cancel',
                attr: { 'data-focus': 'cancel' }
            })
            cancel.addEventListener('click', () => {
                center.cancel()
            })
        }
        if (busy) {
            this.#footer.createSpan({
                cls: 'vault-publish-busy',
                text: 'It runs in the background: you can close this tab and write.'
            })
        }
    }

    /**
     * The canvases of a plan (R129, D27): one line per canvas with withheld
     * cards, which names the notes of those cards, and one per canvas that
     * the plan holds, with its reason. In the view only: never in the run log.
     */
    #renderCanvases(
        parent: HTMLElement,
        withheld: readonly WithheldCards[],
        held: readonly { readonly path: string; readonly reason: string }[]
    ): void {
        const parts: [string, string[]][] = [
            [
                'Canvases with cards that will show "Not published" (publish their notes first, or accept it)',
                withheld.map(withheldCardsText)
            ],
            ['Canvases held, not published', held.map((one) => `"${one.path}": ${one.reason}`)]
        ]
        for (const [title, lines] of parts) {
            if (lines.length === 0) {
                continue
            }
            const part = parent.createEl('details', { attr: { open: '' } })
            part.createEl('summary', { text: `${title}: ${lines.length.toLocaleString()}` })
            for (const line of lines.slice(0, 500)) {
                part.createDiv({ cls: 'vault-publish-name', text: isolateNames(line) })
            }
            if (lines.length > 500) {
                part.createDiv({ text: `and ${String(lines.length - 500)} more` })
            }
        }
    }

    /**
     * "This publication" (issue 231): one row per ticked note with its state,
     * and under the rows the step that runs with its count and the time left,
     * with Stop. It stays until Close. Plain words only (rule 23).
     */
    #renderPublication(): void {
        this.#publication.empty()
        const { center } = this.host
        const { publication, deployment, deployProgress, stopNote } = center.state
        if (publication === undefined) {
            return
        }
        const panel = this.#publication.createDiv({ cls: 'vault-publish-panel' })
        const head = panel.createDiv({ cls: 'vault-publish-section-title' })
        head.createSpan({ text: 'This publication' })
        const close = head.createEl('button', { text: 'Close' })
        close.addEventListener('click', () => {
            center.closePublication()
        })
        const list = panel.createDiv({ cls: 'vault-publish-publication-rows' })
        for (const row of publication.rows.slice(0, 300)) {
            const line = list.createDiv({
                cls: `vault-publish-publication-row is-${row.state}`
            })
            line.createSpan({ cls: 'vault-publish-publication-state', text: ROW_LABELS[row.state] })
            line.createSpan({ text: ` ${isolateName(row.path)}` })
        }
        if (publication.rows.length > 300) {
            list.createDiv({ text: `And ${(publication.rows.length - 300).toLocaleString()} more` })
        }
        if (deployment?.running === true) {
            const step = panel.createDiv({ cls: 'vault-publish-publication-step' })
            step.createSpan({
                text: deployProgress === undefined ? WORKING : stepLine(deployProgress)
            })
            const stop = step.createEl('button', { text: 'Stop' })
            stop.disabled = deployProgress?.stopRequested === true
            stop.addEventListener('click', () => {
                center.stopDeploy()
            })
            if (deployProgress?.slow !== undefined) {
                panel.createDiv({ cls: 'vault-publish-info', text: SLOW })
            }
        }
        if (stopNote !== undefined) {
            panel.createDiv({ cls: 'vault-publish-info', text: stopNote })
        }
    }

    /**
     * Publish after a run (issue 265): one plain line with the counts and a
     * link to the report in the Log tab. The line goes at the next check.
     * The report itself, and the deploy report, are in the Log tab.
     */
    #renderPanels(): void {
        const { report, deployment, lastRun } = this.host.center.state
        // The line changes only when what it shows changes (issue 196).
        const shown = [report, deployment, lastRun]
        const before = this.#panelsOf
        if (before !== undefined && shown.every((one, index) => one === before[index])) {
            return
        }
        this.#panelsOf = shown
        this.#panels.empty()
        // Hidden while the group is the run before: a new run goes, or it ended with no report.
        const text =
            lastRun?.line === true && !lastRun.older
                ? runLineText({ report, deployment: lastRun.deploys ? deployment : undefined })
                : undefined
        if (text === undefined) {
            return
        }
        const line = this.#panels.createDiv({
            cls: 'vault-publish-run-line',
            attr: { role: 'status' }
        })
        line.createSpan({ text: `${isolateNames(text)} ` })
        const link = line.createEl('button', {
            cls: 'vault-publish-run-line-link',
            text: REPORT_LINK,
            type: 'button'
        })
        link.addEventListener('click', () => {
            this.#showPage('log', true)
        })
    }

    /**
     * The report of a run (PUB-43) in its group of the Log tab (issues 265
     * and 245). `live` is true when it is the report of the state: the
     * refresh of the lists after the run shows there while it runs.
     */
    #renderReport(parent: HTMLElement, report: Report, live: boolean): void {
        const { center } = this.host
        const panel = parent.createDiv({
            cls: 'vault-publish-panel vault-publish-report vault-publish-copyable'
        })
        // The place that this publication used (issue 154).
        if (report.kind === 'publication' && report.destination !== undefined) {
            panel.createDiv({
                cls: 'vault-publish-destination',
                text: isolateNames(destinationText(report.destination))
            })
        }
        if (report.kind === 'publication') {
            this.#renderCanvases(panel, report.withheldCards ?? [], report.heldCanvases ?? [])
        }
        const lines: [string, readonly string[]][] =
            report.kind === 'publication'
                ? [
                      // The ticked notes that could not go, in plain words (issue 223).
                      ['Not published', (report.leftOut ?? []).map(isolateNames)],
                      ['Removed', report.report.removed],
                      // The removals of the same click (issue 224).
                      ['Removed from the site', report.removals?.takenDown ?? []],
                      ['Forced removals', report.report.forcedRemoved],
                      [
                          'Attachments that left the site',
                          report.report.attachmentsRemoved.map((one) => one.path)
                      ],
                      ['Moved', report.report.moved.map((move) => `${move.from} → ${move.to}`)],
                      // Each skipped note with its reason (issue 154).
                      ...(
                          report.skipped ?? [
                              {
                                  reason: 'not in the plan that the agent published',
                                  paths: report.report.skipped
                              }
                          ]
                      ).map((group): [string, readonly string[]] => [
                          `Skipped, their live version stays (${group.reason})`,
                          group.paths
                      ]),
                      ['Failed', report.report.failed.map((one) => `${one.path}: ${one.reason}`)],
                      [
                          'Not indexed: the post on the main site is not verified',
                          report.report.originalsNotVerified.map(
                              (one) => `${one.path}: ${one.reason}`
                          )
                      ],
                      [
                          'Warnings',
                          report.report.warnings.map((one) => `${one.path}: ${one.message}`)
                      ]
                  ]
                : [
                      ['Removed from the site', report.report.takenDown],
                      [
                          'Warnings',
                          report.report.warnings.map((one) => `${one.path}: ${one.message}`)
                      ]
                  ]
        // The refresh of the frozen lists after the run (R84): a published
        // note that it wrote is a changed note for the next plan. Nothing
        // was published from these lists.
        const after = report.lists
        // While it runs: what it does, since when, and its time limit; at
        // its end, its result (issue 154).
        const { refreshing } = center.state
        if (live && after === undefined && refreshing !== undefined) {
            const line = panel.createDiv({ cls: 'vault-publish-refreshing' })
            this.#refreshLine = line.createSpan({ text: refreshingText(refreshing, new Date()) })
            // Its own Stop: the Stop of the deploy is there only while a
            // deploy runs (review of issue 231). The notes not reached stay
            // owed, and the next publication goes on from there.
            const stop = line.createEl('button', { text: 'Stop updating the lists' })
            stop.addEventListener('click', () => {
                center.stopRefresh()
            })
        }
        if (after !== undefined) {
            panel.createDiv({ cls: 'vault-publish-refreshing', text: listsAfterRunText(after) })
            lines.push(
                [
                    'Lists refreshed by the Dataview Serializer after the run (a published note among them waits for the next plan)',
                    after.listsRefreshed
                ],
                [
                    'Lists not refreshed after the run (they stay as they are in the note)',
                    after.refreshProblems.map((one) =>
                        one.path === '' ? one.message : `${one.path}: ${one.message}`
                    )
                ]
            )
        }
        if (report.addresses.length > 0) {
            const live = panel.createEl('details', { attr: { open: '' } })
            live.createEl('summary', {
                text: `Published, updated and moved: ${report.addresses.length.toLocaleString()} (live after the next build)`
            })
            for (const address of report.addresses.slice(0, 500)) {
                const line = live.createDiv()
                line.createEl('a', { text: address.path, href: address.url })
            }
        }
        for (const [title, items] of lines) {
            if (items.length === 0) {
                continue
            }
            const part = panel.createEl('details', { attr: { open: '' } })
            part.createEl('summary', { text: `${title}: ${items.length.toLocaleString()}` })
            for (const item of items.slice(0, 500)) {
                part.createDiv({ text: item })
            }
        }
    }

    /**
     * The deploy of an action (issue 32, PUB-42) in its group of the Log tab
     * (issue 245): while it runs, a line and its Stop; at its end the push,
     * the build and the deploy apart, live with the URL, the warnings, one
     * plain line of a failure, and the whole output of the deploy on demand,
     * while this load still holds it.
     */
    #renderDeployment(
        parent: HTMLElement,
        deployment: DeploymentState,
        output = deployment.running ? '' : deployment.output
    ): void {
        const { center } = this.host
        const panel = parent.createDiv({
            cls: 'vault-publish-panel vault-publish-deployment vault-publish-copyable'
        })
        const head = panel.createDiv({ cls: 'vault-publish-section-title' })
        if (deployment.running) {
            head.createSpan({ text: 'Deploy: it runs. You can go on working.' })
            const stop = head.createEl('button', { text: 'Stop the deploy' })
            stop.addEventListener('click', () => {
                center.stopDeploy()
            })
            return
        }
        const { report } = deployment
        head.createSpan({ text: 'Deploy report' })
        // A deploy that is not set on this device is a state, not a failure
        // (issue 154): what to set and where, in the style of information.
        const notSet = deployNotSetText(report)
        if (notSet !== undefined) {
            panel.createDiv({
                text: `Push: ${report.push === 'ok' ? 'done' : 'none (a deploy again)'}`
            })
            const info = panel.createDiv({ cls: 'vault-publish-info', text: notSet })
            const open = info.createEl('button', { text: 'Open the settings' })
            open.addEventListener('click', () => {
                this.host.openSettings()
            })
            this.#renderWarnings(panel, shownWarnings(report.warnings))
            return
        }
        const again = head.createEl('button', { text: 'Deploy again' })
        again.addEventListener('click', () => {
            void center.deploy()
        })
        const steps = panel.createDiv()
        steps.createDiv({
            text: `Push: ${report.push === 'ok' ? 'done' : 'none (a deploy again)'}`
        })
        steps.createDiv({ text: `Build: ${report.build}` })
        steps.createDiv({
            text: `Deploy: ${report.deploy} (${String(report.uploaded)} files uploaded, ${String(report.deleted)} deleted)`
        })
        const liveLine = steps.createDiv()
        if (report.live && report.url !== undefined) {
            liveLine.createSpan({ text: 'Live: ' })
            liveLine.createEl('a', { text: report.url, href: report.url })
        } else {
            liveLine.setText(
                report.deploy === 'ok'
                    ? 'Live: not yet (the site does not show the new version yet)'
                    : 'Live: no, the release before stays'
            )
        }
        // One plain line, never the error of the deploy (rule 23): the
        // console and the output of the deploy keep it.
        const problem = deployText(report)
        if (problem !== undefined) {
            panel.createDiv({
                cls: succeeded(report) ? 'vault-publish-info' : 'vault-publish-error',
                text: problem
            })
        }
        this.#renderWarnings(panel, shownWarnings(report.warnings))
        if (output !== '') {
            // On demand only: it can name the address of a removed note.
            const part = panel.createEl('details')
            part.createEl('summary', { text: 'Output of the deploy' })
            part.createEl('pre', { cls: 'vault-publish-output', text: output })
        }
    }

    #renderWarnings(panel: HTMLElement, warnings: readonly string[]): void {
        if (warnings.length === 0) {
            return
        }
        const part = panel.createEl('details', { attr: { open: '' } })
        part.createEl('summary', { text: `Warnings: ${warnings.length.toLocaleString()}` })
        for (const warning of warnings) {
            part.createDiv({ text: warning })
        }
    }

    /**
     * The Log tab (issues 242, 265 and 245): "Clear the log" on top, then one
     * group per action, newest first, with a rule between two groups. A group
     * that did not change keeps its element in its place, so a selection in
     * it stays while other groups come, change or go (issue 196).
     */
    #renderLog(): void {
        if (this.#logList?.isConnected !== true) {
            this.#logPage.empty()
            this.#shownGroups.clear()
            this.#logOf = undefined
            this.#logHead = this.#logPage.createDiv({ cls: 'vault-publish-log-head' })
            this.#clearLog = this.#logHead.createEl('button', {
                text: 'Clear the log',
                type: 'button'
            })
            const head = this.#logHead
            const clear = this.#clearLog
            clear.addEventListener('click', () => {
                this.#confirmInPlace(
                    head,
                    'Remove every group of the log? The groups of the actions that still run stay.',
                    'Clear the log',
                    () => {
                        this.host.center.clearLog()
                    },
                    clear
                )
            })
            this.#logList = this.#logPage.createDiv({ cls: 'vault-publish-log-groups' })
        }
        const { history, deployment, refreshing, report } = this.host.center.state
        const shown = [history, deployment, refreshing, report]
        const before = this.#logOf
        if (before !== undefined && shown.every((one, index) => one === before[index])) {
            return
        }
        this.#logOf = shown
        const list = this.#logList
        if (this.#clearLog !== undefined) {
            // Nothing to clear: no group, or only groups whose action runs.
            this.#clearLog.disabled = history.every((group) => group.running === true)
        }
        const wanted = [...history].reverse()
        const ids = new Set(wanted.map((group) => group.id))
        for (const [id, kept] of this.#shownGroups) {
            if (!ids.has(id)) {
                kept.element.remove()
                this.#shownGroups.delete(id)
            }
        }
        // The rules and the empty line are made again; the groups are not.
        for (const child of Array.from(list.children)) {
            if (child.tagName === 'HR' || child.classList.contains('vault-publish-log-empty')) {
                child.remove()
            }
        }
        if (wanted.length === 0) {
            list.createDiv({ cls: 'vault-publish-log-empty', text: 'Nothing ran yet.' })
            return
        }
        let cursor = list.firstElementChild
        for (const [index, group] of wanted.entries()) {
            // A group that runs shows the refresh and the deploy of now.
            const live = group.running === true
            const output =
                deployment?.running === false && deployment.report === group.deploy
                    ? deployment.output
                    : ''
            const of = [group, live ? refreshing : undefined, live ? report : undefined, output]
            const kept = this.#shownGroups.get(group.id)
            let element = kept?.element
            if (
                kept === undefined ||
                element === undefined ||
                !of.every((one, at) => one === kept.of[at])
            ) {
                const made = this.#renderLogGroup(list, group, live, output)
                kept?.element.replaceWith(made)
                if (cursor === kept?.element) {
                    cursor = made
                }
                element = made
                this.#shownGroups.set(group.id, { element, of })
            }
            if (element === cursor) {
                cursor = cursor.nextElementSibling
            } else {
                list.insertBefore(element, cursor)
            }
            if (index > 0) {
                list.insertBefore(list.ownerDocument.createElement('hr'), element)
            }
        }
    }

    /** One group of the Log tab: its title and time, Copy and Remove, its report, its deploy, its lines. */
    #renderLogGroup(
        list: HTMLElement,
        group: LogGroup,
        live: boolean,
        output: string
    ): HTMLElement {
        const element = list.ownerDocument.createElement('div')
        element.className = 'vault-publish-log-group vault-publish-copyable'
        const title = `${group.title}, ${shownTime(group.at)}`
        const head = element.createDiv({
            cls: 'vault-publish-section-title vault-publish-log-group-head'
        })
        head.createSpan({ cls: 'vault-publish-log-group-title', text: title })
        const actions = head.createDiv({ cls: 'vault-publish-panel-actions' })
        // The whole text of the group, as it shows (issue 196).
        addCopyButton(actions, { what: 'the group', text: () => plainText(element) })
        const remove = actions.createEl('button', {
            cls: 'vault-publish-log-remove',
            text: 'Remove',
            type: 'button',
            attr: { 'aria-label': `Remove the group "${title}" from the log` }
        })
        if (live) {
            // The group of an action that still runs cannot be removed.
            remove.disabled = true
            element.createDiv({ cls: 'vault-publish-info', text: 'It still runs.' })
        }
        remove.addEventListener('click', () => {
            this.#confirmInPlace(
                element,
                'Remove this group from the log?',
                'Remove',
                () => {
                    this.host.center.removeLogGroup(group.id)
                },
                remove,
                head
            )
        })
        if (group.report !== undefined) {
            // The refresh of the lists after a run shows in the group of the report of now.
            this.#renderReport(
                element,
                group.report,
                live && group.report === this.host.center.state.report
            )
        }
        if (group.deploying === true) {
            this.#renderDeployment(element, { running: true })
        } else if (group.deploy !== undefined) {
            this.#renderDeployment(
                element,
                { running: false, report: group.deploy, output },
                output
            )
        }
        if (group.lines.length > 0 || group.dropped !== undefined) {
            const lines = element.createDiv({ cls: 'vault-publish-log vault-publish-log-lines' })
            for (const line of group.lines) {
                lines.createDiv({
                    cls: 'vault-publish-log-line',
                    text: `${shownTime(line.time)} ${isolateNames(line.text)}`
                })
            }
            if (group.dropped !== undefined) {
                lines.createDiv({
                    cls: 'vault-publish-info',
                    text: `${group.dropped.toLocaleString()} more lines were not kept.`
                })
            }
        }
        return element
    }

    /**
     * A short confirmation in place (issue 245): a question, the button that
     * does it and Cancel, after `after` in `parent`. The focus goes to the
     * button; Cancel or Escape closes it with no change, and the focus goes
     * back to `back`.
     */
    #confirmInPlace(
        parent: HTMLElement,
        question: string,
        action: string,
        confirm: () => void,
        back: HTMLElement,
        after?: HTMLElement
    ): void {
        parent.querySelector(':scope > .vault-publish-log-confirm')?.remove()
        const box = parent.ownerDocument.createElement('div')
        box.className = 'vault-publish-log-confirm'
        box.setAttribute('role', 'group')
        box.setAttribute('aria-label', question)
        box.setAttribute(NO_COPY, '')
        if (after === undefined) {
            parent.append(box)
        } else {
            after.after(box)
        }
        box.createSpan({ text: question })
        const yes = box.createEl('button', { cls: 'mod-warning', text: action, type: 'button' })
        const no = box.createEl('button', { text: 'Cancel', type: 'button' })
        const close = (): void => {
            box.remove()
            back.focus()
        }
        yes.addEventListener('click', () => {
            box.remove()
            confirm()
            if (back.isConnected) {
                back.focus()
            } else {
                this.#clearLog?.focus()
            }
        })
        no.addEventListener('click', close)
        box.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                close()
            }
        })
        yes.focus()
    }
}

/**
 * The author excludes notes and canvases, or lets them be published again
 * (issue 225): from the file explorer, a tab, the row of a list, the command
 * of the open note and the dialog of the excluded ones. One review of the
 * whole batch, with no scan (issue 270, R174); when published notes leave the
 * site at the next publication, one confirmation lists them and the files
 * that leave with them, and Cancel changes nothing. The notes that are not
 * published get no dialog, and "Publish again" never does. The review of a
 * batch that failed opens no dialog, and the error of the center says why.
 */
export async function confirmExclusion(
    app: App,
    center: PublicationCenter,
    action: ExclusionAction,
    paths: readonly string[]
): Promise<void> {
    const review = await center.reviewExclusion(action, paths)
    if (review === undefined || review.paths.length === 0) {
        return
    }
    if (action === 'unignore' || review.published.length === 0) {
        await center.applyExclusion(review)
        return
    }
    await new Promise<void>((done) => {
        new ExclusionModal(
            app,
            review,
            () => {
                void center.applyExclusion(review).then(done)
            },
            () => {
                // The log says that nothing changed (issue 245).
                center.reviewCancelled(review)
                done()
            }
        ).open()
    })
}

/** The confirmation of the exclusion of notes, when published ones leave the site (issue 225). */
class ExclusionModal extends Modal {
    #confirmed = false

    constructor(
        app: App,
        private readonly review: ExclusionReview,
        private readonly confirm: () => void,
        private readonly cancelled: () => void
    ) {
        super(app)
    }

    override onOpen(): void {
        const { contentEl, review } = this
        const { published } = review
        const { paths, attachments } = review
        const count = paths.length.toLocaleString()
        const things = `${count} ${exclusionKind(paths)}`
        this.setTitle(`Never publish ${things}?`)
        const leaving = published.length.toLocaleString()
        contentEl.createEl('p', {
            text: `${published.length === 1 ? '1 of them is published' : `${leaving} of them are published`} and ${published.length === 1 ? 'leaves' : 'leave'} the site at the next publication. Nothing leaves before you click Publish.`
        })
        const list = contentEl.createDiv({ cls: 'vault-publish-moves vault-publish-dialog-list' })
        for (const path of published.slice(0, FIRST_PATHS)) {
            list.createDiv({ cls: 'vault-publish-name', text: path, attr: { dir: 'auto' } })
        }
        // Under the list that scrolls: it always shows.
        if (published.length > FIRST_PATHS) {
            contentEl.createDiv({
                cls: 'vault-publish-more-paths',
                text: `and ${(published.length - FIRST_PATHS).toLocaleString()} more`
            })
        }
        // The files that only they use leave with them (R88, issue 270).
        if (attachments.length > 0) {
            const files =
                attachments.length === 1 ? '1 file' : `${attachments.length.toLocaleString()} files`
            const users = published.length === 1 ? 'it uses' : 'they use'
            const leave = attachments.length === 1 ? 'leaves' : 'leave'
            contentEl.createEl('p', {
                text: `${files} that only ${users} ${leave} the site with ${published.length === 1 ? 'it' : 'them'}:`
            })
            const fileList = contentEl.createDiv({
                cls: 'vault-publish-moves vault-publish-dialog-list'
            })
            for (const path of attachments.slice(0, FIRST_PATHS)) {
                fileList.createDiv({ cls: 'vault-publish-name', text: path, attr: { dir: 'auto' } })
            }
            if (attachments.length > FIRST_PATHS) {
                contentEl.createDiv({
                    cls: 'vault-publish-more-paths',
                    text: `and ${(attachments.length - FIRST_PATHS).toLocaleString()} more`
                })
            }
        }
        const buttons = contentEl.createDiv({ cls: 'modal-button-container' })
        buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => {
            this.close()
        })
        const never = buttons.createEl('button', {
            cls: 'mod-warning',
            text: `Never publish ${things}`
        })
        never.addEventListener('click', () => {
            this.#confirmed = true
            this.close()
            this.confirm()
        })
    }

    override onClose(): void {
        this.contentEl.empty()
        if (!this.#confirmed) {
            this.cancelled()
        }
    }
}

/**
 * The dialog of the notes and canvases that are never published (issue 225),
 * as the one of the folders (issue 207): each one has "Publish again". It
 * lists at once from the reading that the menus use (`isExcluded` of the
 * controller): `notes` gives the notes of the vault that exclude themselves,
 * the controller the canvases. It runs no check. When the list cannot be
 * read, it says so; it never says "None." then.
 */
export class NeverPublishedModal extends Modal {
    constructor(
        app: App,
        private readonly center: PublicationCenter,
        private readonly notes: () => readonly string[]
    ) {
        super(app)
    }

    override onOpen(): void {
        this.setTitle('Notes and canvases that are never published')
        this.#render()
    }

    #render(): void {
        const { contentEl, center } = this
        contentEl.empty()
        contentEl.createEl('p', {
            text: 'Each one is excluded on its own. The folders that are never published are in the Settings tab of the publication center.'
        })
        const { settings } = center.state
        // The canvases come from the settings of the content store: without them the list is not complete.
        if (settings === undefined) {
            contentEl.createEl('p', {
                cls: 'vault-publish-empty',
                text: 'The list cannot be read now. Close this window and open it again in a moment.'
            })
            void center.knowSettings().then(() => {
                if (center.state.settings !== undefined) {
                    this.#render()
                }
            })
            return
        }
        const paths = sortByCodePoint([...new Set([...this.notes(), ...settings.ignoredPaths])])
        if (paths.length === 0) {
            contentEl.createEl('p', { cls: 'vault-publish-empty', text: 'None.' })
            return
        }
        const list = contentEl.createDiv({ cls: 'vault-publish-moves vault-publish-dialog-list' })
        for (const path of paths) {
            const line = list.createDiv({ cls: 'vault-publish-never-row' })
            line.createSpan({ cls: 'vault-publish-name', text: path, attr: { dir: 'auto' } })
            const again = line.createEl('button', {
                text: 'Publish again',
                attr: { 'aria-label': `Publish ${isolateName(path)} again` }
            })
            again.disabled = center.state.activity !== 'idle'
            again.addEventListener('click', () => {
                void confirmExclusion(this.app, center, 'unignore', [path]).then(() => {
                    this.#render()
                })
            })
        }
    }

    override onClose(): void {
        this.contentEl.empty()
    }
}

/**
 * The dialog of the confirmation of a proposal (R69, rule 7): the edit, what
 * opens for a looser edit, or the entries that would leave the content store,
 * computed again when the dialog opens, and one button. Escape and the close
 * button of the dialog cancel it.
 */
/**
 * Asks the author to confirm the removal of the published notes of a folder
 * (issue 235): the count and the first paths. Each note then gets a removal
 * mark of its own, as from the menu of its row; nothing leaves the site
 * before Publish (rule 19, ADR 0014). The menu of a folder of the lists and
 * of the file explorer use it.
 */
export function confirmFolderRemoval(
    app: App,
    center: PublicationCenter,
    folder: string,
    paths: readonly string[]
): void {
    new FolderRemovalModal(app, folder, sortByCodePoint(paths), () => {
        center.choose((queue, choices) => setRemovals(queue, choices, paths, true))
    }).open()
}

/**
 * The same confirmation for the published notes that a filtered list shows
 * (issue 248): no folder, the filters stand for it.
 */
export function confirmShownRemoval(
    app: App,
    center: PublicationCenter,
    paths: readonly string[]
): void {
    new FolderRemovalModal(app, undefined, sortByCodePoint(paths), () => {
        center.choose((queue, choices) => setRemovals(queue, choices, paths, true))
    }).open()
}

/** The confirmation of the removal of a folder from the site (issue 235). */
class FolderRemovalModal extends Modal {
    constructor(
        app: App,
        /** The folder, or `undefined` for the notes that a filtered list shows (issue 248). */
        private readonly folder: string | undefined,
        private readonly paths: readonly string[],
        private readonly confirm: () => void
    ) {
        super(app)
    }

    override onOpen(): void {
        const { contentEl, paths } = this
        const count = paths.length.toLocaleString()
        const notes = `${count} ${paths.length === 1 ? 'note' : 'notes'}`
        this.setTitle(`Remove ${notes} from the site?`)
        const published = paths.length === 1 ? '1 published note' : `${count} published notes`
        const first = contentEl.createEl('p')
        if (this.folder === undefined) {
            first.appendText(`The filters show ${published} that you can remove.`)
        } else {
            first.appendText('The folder ')
            first.createSpan({
                cls: 'vault-publish-name',
                text: this.folder,
                attr: { dir: 'auto' }
            })
            first.appendText(` holds ${published} that you can remove.`)
        }
        first.appendText(
            ` Each one gets a removal mark. Nothing leaves the site before you click Publish: the button then says "Remove ${count}".`
        )
        contentEl.createEl('p', {
            text:
                this.folder === undefined
                    ? 'A mark is for one note. To clear the marks, use the menu of a row.'
                    : 'A mark is for one note: a note that you add to this folder later gets no mark. To clear the marks, use the menu of the folder or of a row.'
        })
        const list = contentEl.createDiv({ cls: 'vault-publish-moves vault-publish-dialog-list' })
        for (const path of paths.slice(0, FIRST_PATHS)) {
            list.createDiv({ cls: 'vault-publish-name', text: path, attr: { dir: 'auto' } })
        }
        // Under the list that scrolls: it always shows, also on a phone.
        if (paths.length > FIRST_PATHS) {
            contentEl.createDiv({
                cls: 'vault-publish-more-paths',
                text: `and ${(paths.length - FIRST_PATHS).toLocaleString()} more`
            })
        }
        const buttons = contentEl.createDiv({ cls: 'modal-button-container' })
        const cancel = buttons.createEl('button', { text: 'Cancel' })
        cancel.addEventListener('click', () => {
            this.close()
        })
        const mark = buttons.createEl('button', {
            cls: 'mod-warning',
            text: `Mark ${notes} for removal`
        })
        mark.addEventListener('click', () => {
            this.close()
            this.confirm()
        })
    }

    override onClose(): void {
        this.contentEl.empty()
    }
}

export class ConfirmProposalModal extends Modal {
    constructor(
        app: App,
        /** The review of a proposal, or of a change of a setting of the content store (R114). */
        private readonly review: ProposalReview | StoreSettingReview,
        private readonly confirm: () => void,
        /** The lists of the last check: a name pattern asks the author about the published notes only (issue 262). */
        private readonly queue?: QueueLists,
        /** The display name of a note type, from its canonical name (R176). */
        private readonly typeName: (name: string) => string = (name) => name,
        /** A close with no confirmation (issue 245). */
        private readonly cancelled: () => void = () => undefined
    ) {
        super(app)
    }

    #confirmed = false

    /** A list of vault paths, in full, in a box that scrolls: each path isolated. */
    #paths(paths: readonly string[]): void {
        const list = this.contentEl.createDiv({
            cls: 'vault-publish-moves vault-publish-dialog-list'
        })
        for (const path of paths) {
            list.createDiv({ cls: 'vault-publish-name', text: path, attr: { dir: 'auto' } })
        }
    }

    override onOpen(): void {
        const { affects } = this.review
        const { contentEl } = this
        const action = 'proposal' in this.review ? this.review.proposal.action : this.review.action
        // An entry that is not live leaves with no question (issue 262): only the published ones are listed.
        const removes =
            action === 'pattern' || action === 'type'
                ? leavingLive(this.queue, this.review.removes)
                : this.review.removes
        if ('proposal' in this.review) {
            this.setTitle('Confirm this edit of the guards?')
            eventLine(contentEl.createEl('p'), this.review.proposal)
        } else if (action === 'type' || action === 'untype') {
            // A note type: plain words and the display name, no mention of the content store (rule 23).
            this.setTitle(
                action === 'type'
                    ? 'Never publish the notes of this type?'
                    : 'Publish the notes of this type again?'
            )
            const line = contentEl.createEl('p', { text: 'Note type ' })
            line.createSpan({
                cls: 'vault-publish-name',
                text: this.typeName(this.review.path),
                attr: { dir: 'auto' }
            })
        } else if (action === 'pattern' || action === 'unpattern') {
            // A name pattern: plain words, no mention of the content store (rule 23).
            this.setTitle(
                action === 'pattern'
                    ? 'Never publish the notes with this name pattern?'
                    : 'Publish the notes with this name pattern again?'
            )
            const line = contentEl.createEl('p', { text: 'Name pattern ' })
            line.createSpan({
                cls: 'vault-publish-name',
                text: this.review.path,
                attr: { dir: 'auto' }
            })
        } else if (action === 'show') {
            // A property: plain words, no mention of the content store (rule 23).
            this.setTitle('Show this property on the site?')
            const line = contentEl.createEl('p', { text: 'Property ' })
            line.createSpan({
                cls: 'vault-publish-name',
                text: this.review.path,
                attr: { dir: 'auto' }
            })
        } else {
            this.setTitle('Change this setting of the content store?')
            const line = contentEl.createEl('p', {
                text: `${actionText(action, this.review.path)} `
            })
            line.createSpan({
                cls: 'vault-publish-name',
                text: this.review.path,
                attr: { dir: 'auto' }
            })
            line.appendText('. The change is a commit of the copy of the content store, pushed.')
        }
        if (action === 'noindex' || action === 'index') {
            contentEl.createEl('p', {
                text: `This publishes nothing and takes nothing away: the next deploy ${action === 'noindex' ? 'marks the published notes of the folder noindex' : 'lets search engines index the published notes of the folder again, unless another signal says noindex'}.`
            })
        } else if (action === 'allow') {
            const { opens, candidates } = this.review
            contentEl.createEl('p', {
                text: `${candidates === 1 ? '1 note of this folder becomes a candidate' : `${candidates.toLocaleString()} notes of this folder become candidates`}: ${candidates === 1 ? 'it shows' : 'they show'} in the list New, and a new note is published only when a plan includes it.`
            })
            if (opens.length > 0) {
                contentEl.createEl('p', {
                    text: `${opens.length === 1 ? 'This published note links' : `These ${opens.length.toLocaleString()} published notes link`} to a file of the folder: the next update of ${opens.length === 1 ? 'it' : 'each'}, often a technical update that a plan without paths holds and an agent publishes alone, uploads that file and makes it public:`
                })
                this.#paths(opens)
                contentEl.createEl('p', {
                    text: 'When other published notes link to the folder when you confirm, nothing is applied: open this dialog again.'
                })
            }
            const { inside } = this.review
            if (inside.length > 0) {
                contentEl.createEl('p', {
                    text: `${inside.length === 1 ? 'This note of the folder is' : `These ${inside.length.toLocaleString()} notes of the folder are`} still published (a deny that no publication applied yet): after the allow, ${inside.length === 1 ? 'it stays' : 'they stay'} published, and ${inside.length === 1 ? 'its changes publish' : 'their changes publish'} as for every published note:`
                })
                this.#paths(inside)
            }
            // An include of such a candidate also uploads the file (issue 108).
            const { linkingCandidates } = this.review
            if (linkingCandidates.length > 0) {
                contentEl.createEl('p', {
                    text: `${linkingCandidates.length === 1 ? 'This candidate note links' : `These ${linkingCandidates.length.toLocaleString()} candidate notes link`} to a file of the folder: a plan that includes ${linkingCandidates.length === 1 ? 'it' : 'one of them'} also uploads that file and makes it public:`
                })
                this.#paths(linkingCandidates)
            }
        } else if (action === 'untype') {
            contentEl.createEl('p', {
                text: 'The notes of this type can be published again: they show in the list New, and a new note is published only when a plan includes it. Nothing is published now.'
            })
        } else if (action === 'show') {
            contentEl.createEl('p', {
                text: 'From the next deploy on, the site shows this property and its value on every published note that has it. The notes of your vault do not change.'
            })
        } else if (action === 'unpattern') {
            contentEl.createEl('p', {
                text: 'The notes and canvases with a name that matches it can be published again: they show in the list New, and a new note is published only when a plan includes it. Nothing is published now.'
            })
        } else if (action === 'unignore' && 'proposal' in this.review) {
            contentEl.createEl('p', {
                text: isCanvasFile(this.review.proposal.path)
                    ? 'The canvas is listed again, unticked: nothing of it is published until you tick it.'
                    : 'The note becomes a candidate: it shows in the list New. Nothing is published until a plan includes it.'
            })
        } else if (action === 'unignore') {
            // An unignore of a canvas from the settings (issue 164).
            const { candidates, inside } = this.review
            contentEl.createEl('p', {
                text:
                    inside.length > 0
                        ? 'The canvas is still published (an ignore that no publication applied yet): it stays published, and its edit waits in the list Changed, unticked, until you tick it.'
                        : candidates > 0
                          ? 'The canvas becomes a candidate: it shows in the list New, unticked. Nothing of it is published until you tick it.'
                          : 'The canvas is not in the vault, or a guard still excludes it: it is taken off the list only.'
            })
        } else if (removes.length === 0 && affects.length === 0) {
            contentEl.createEl('p', {
                text: 'No entry of the content store leaves with this edit now, and no published note loses an attachment.'
            })
        }
        if (removes.length > 0 && (action === 'pattern' || action === 'type')) {
            contentEl.createEl('p', {
                text: `${removes.length === 1 ? 'This published note or canvas leaves' : `These ${removes.length.toLocaleString()} published notes and canvases leave`} the site at the next publication, and no plan can keep ${removes.length === 1 ? 'it' : 'them'}:`
            })
            this.#paths(removes)
            contentEl.createEl('p', {
                text: 'When more notes would leave when you confirm, nothing is applied: open this dialog again.'
            })
        } else if (removes.length > 0) {
            contentEl.createEl('p', {
                text: `${removes.length === 1 ? 'This entry leaves' : `These ${removes.length.toLocaleString()} entries leave`} the content store at the next publication, as forced removals that no plan can hold. After the next build, the address of a published note answers 404, with no redirect, and the address of an unpublished note goes from 410 to 404:`
            })
            this.#paths(removes)
        }
        if (affects.length > 0) {
            contentEl.createEl('p', {
                text: `${affects.length === 1 ? 'This published note stays, but loses' : `These ${affects.length.toLocaleString()} published notes stay, but lose`} an attachment: the next publication deletes the file from the attachment storage, and the note shows it as missing:`
            })
            this.#paths(affects)
        }
        if ((removes.length > 0 && action !== 'pattern') || affects.length > 0) {
            contentEl.createEl('p', {
                text: 'When the edit would take other entries or attachments away when you confirm, nothing is applied: open this dialog again.'
            })
        }
        const taken = removes.length + affects.length
        new Setting(contentEl).addButton((button) => {
            button
                .setButtonText(
                    removes.length > 0 && action === 'pattern'
                        ? `Never publish: ${removes.length.toLocaleString()} ${removes.length === 1 ? 'note leaves' : 'notes leave'} the site`
                        : removes.length > 0
                          ? `Confirm: ${removes.length.toLocaleString()} ${removes.length === 1 ? 'entry leaves' : 'entries leave'}`
                          : affects.length > 0
                            ? `Confirm: ${affects.length.toLocaleString()} ${affects.length === 1 ? 'note loses' : 'notes lose'} an attachment`
                            : action === 'show'
                              ? 'Show it on the site'
                              : 'Confirm'
                )
                .setCta()
                .onClick(() => {
                    this.#confirmed = true
                    this.close()
                    this.confirm()
                })
            if (taken > 0) {
                button.setDestructive()
            }
        })
    }

    override onClose(): void {
        this.contentEl.empty()
        if (!this.#confirmed) {
            this.cancelled()
        }
    }
}

/** The choice of a folder of the vault for a setting of the content store (R114): no typed path. */
class FolderModal extends FuzzySuggestModal<string> {
    constructor(
        app: App,
        placeholder: string,
        private readonly folders: readonly string[],
        private readonly choose: (folder: string) => void
    ) {
        super(app)
        this.setPlaceholder(placeholder)
    }

    getItems(): string[] {
        return [...this.folders]
    }

    getItemText(item: string): string {
        return item
    }

    onChooseItem(item: string): void {
        this.choose(item)
    }
}

/** The choice of the new note of a pairing by hand (PUB-96). */
class PairModal extends FuzzySuggestModal<string> {
    constructor(
        app: App,
        from: string,
        private readonly candidates: readonly string[],
        private readonly choose: (to: string) => void
    ) {
        super(app)
        this.setPlaceholder(`The new note that is "${from}" now`)
    }

    getItems(): string[] {
        return [...this.candidates]
    }

    getItemText(item: string): string {
        return item
    }

    onChooseItem(item: string): void {
        this.choose(item)
    }
}
