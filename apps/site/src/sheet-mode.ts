// The sheets of a note page are on in a phone (issue 141, R111, issue 187): the
// buttons that open them are items of the More sheet, which has no box while it
// is closed, so the More button is the sign that the page shows its sheets:
// the style sheet shows it below the small breakpoint only.

/** True when the page shows the properties, the outline and the graph as sheets. */
export function phoneSheets(document: Document): boolean {
    return (document.querySelector<HTMLElement>('[data-more]')?.offsetWidth ?? 0) > 0
}

/** The folding block of a sheet: the sheet itself, or a block in it. */
export function foldOf(sheet: Element): HTMLDetailsElement | null {
    return sheet.matches('details')
        ? (sheet as HTMLDetailsElement)
        : sheet.querySelector<HTMLDetailsElement>('details')
}

/**
 * True for a click that the browser would follow in this tab: the main button,
 * no key held, no other target, no download, and no listener that took it.
 */
export function isPlainClick(event: MouseEvent, link: HTMLAnchorElement): boolean {
    return (
        event.button === 0 &&
        !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) &&
        link.target === '' &&
        !link.hasAttribute('download') &&
        !event.defaultPrevented
    )
}

/** A new identity: random, so that no other load of the page has it. */
function newToken(): string {
    return globalThis.isSecureContext ? globalThis.crypto.randomUUID() : String(Math.random())
}

/**
 * The identity of this load of the page: a reload runs this module again. Not
 * `performance.timeOrigin`, which a fake clock of a test can change while the page runs.
 */
const LOAD = newToken()

/** The state of the entry that an open panel adds to the history (issue 253). */
interface PanelState {
    /** The identity of the panel history that added it. */
    readonly panel: string
    /** The load of the page that added it: a reload keeps the entry. */
    readonly load: string
}

function panelStateOf(view: Window): Partial<PanelState> | null {
    const state: unknown = view.history.state
    return typeof state === 'object' ? state : null
}

/**
 * Opens an address in place of the entry of an open panel of this page load,
 * as a link of the panel does (issue 253), so the history keeps no dead entry.
 * False, and nothing done, when no such entry is the current one.
 */
export function leavePanel(
    view: Window,
    href: string,
    replace: (href: string) => void = (target) => {
        view.location.replace(target)
    }
): boolean {
    const state = panelStateOf(view)
    if (typeof state?.panel !== 'string' || state.load !== LOAD) {
        return false
    }
    view.history.replaceState(null, '')
    replace(href)
    return true
}

/** The entry of the history of one kind of panel of a phone (issue 253). */
export interface PanelHistory {
    /** A panel opened: adds its entry, or keeps the current one when it is already its own. */
    opened(): void
    /** True while the entry of the panel is the current one. */
    current(): boolean
    /** A panel closed in another way than Back: its entry goes, so no dead entry stays. */
    closed(): void
    /** A plain click on a link of the open panel: opens it in place of the entry. */
    leave(href: string): void
}

/**
 * The entry of the history of a kind of panel of a phone (issue 253): the
 * sheets of a note page share one, the drawer of the folders has its own.
 * Opening a panel adds an entry, so Back closes it (the caller listens to
 * `popstate` and closes the panel when `current()` turns false); another
 * closing steps back over it. A reload on that entry keeps it (no browser can
 * remove an entry), with the state of the last load: the next opening takes
 * it instead of adding one, and its closing leaves it for the next opening, as
 * the entry before it belongs to the last load and a step back would load the
 * page again.
 */
export function panelHistory(view: Window, replace?: (href: string) => void): PanelHistory {
    const history = view.history
    const load = LOAD
    const token = newToken()
    /** True while the entry of the panel is one that the last load added. */
    let reused = false
    const current = (): boolean => {
        const state = panelStateOf(view)
        return state?.panel === token && state.load === load
    }
    return {
        opened() {
            if (current()) return
            const state = panelStateOf(view)
            const entry: PanelState = { panel: token, load }
            reused = typeof state?.panel === 'string' && state.load !== load
            if (reused) history.replaceState(entry, '')
            else history.pushState(entry, '')
        },
        current,
        closed() {
            if (current() && !reused) history.back()
        },
        leave(href) {
            if (current()) leavePanel(view, href, replace)
        }
    }
}

/** What the tests give in place of the browser. */
export interface SheetHistoryOptions {
    /** Opens an address in place of the current entry of the history. */
    replace?: (href: string) => void
}

/**
 * The history of the sheets of a phone (issue 253, R155): a sheet fills the
 * screen, and Back closes it. The script of the sheets (`note-sheets.ts`, a part
 * of the shared script, whose budget has no room for this) opens and closes
 * them (`data-sheet-open`); this module of the note page follows it, with one
 * `panelHistory()` for every sheet. When a sheet opens, its entry goes into
 * the history; when the open sheet closes in any other way than Back (Close,
 * Escape, its summary, a focus that leaves it), the entry goes, so the history
 * keeps no dead entry. Back away from the entry closes the sheet (its
 * block closes, and its script gives the focus back). A plain click on a link
 * of an open sheet opens it in place of the entry. The Close button of the
 * title bar of a sheet closes its block. A tablet and a desktop never open a
 * sheet, so nothing changes there.
 */
export function startSheetHistory(document: Document, options: SheetHistoryOptions = {}): void {
    const view = document.defaultView
    if (view === null) return
    const entry = panelHistory(view, options.replace)
    const sheets = [...document.querySelectorAll<HTMLElement>('[data-sheet]')]
    const openSheet = (): HTMLElement | undefined =>
        sheets.find((sheet) => sheet.hasAttribute('data-sheet-open'))
    let shown = openSheet()
    const close = (sheet: HTMLElement): void => {
        const fold = foldOf(sheet)
        if (fold !== null) fold.open = false
    }
    const follow = new view.MutationObserver(() => {
        const now = openSheet()
        if (now !== undefined && shown === undefined) entry.opened()
        else if (now === undefined && shown !== undefined) entry.closed()
        shown = now
    })
    for (const sheet of sheets) {
        follow.observe(sheet, { attributeFilter: ['data-sheet-open'] })
        sheet.querySelector('[data-sheet-close]')?.addEventListener('click', () => {
            close(sheet)
        })
    }
    view.addEventListener('popstate', () => {
        const open = openSheet()
        if (open !== undefined && !entry.current()) close(open)
    })
    document.addEventListener(
        'click',
        (event) => {
            const link =
                event.target instanceof view.Element ? event.target.closest('a[href]') : null
            if (!(link instanceof view.HTMLAnchorElement) || !entry.current()) return
            if (link.closest('[data-sheet][data-sheet-open]') === null) return
            if (!isPlainClick(event, link)) return
            event.preventDefault()
            entry.leave(link.href)
        },
        true
    )
}
