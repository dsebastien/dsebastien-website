// The sheets of a note page are on in a phone (issue 141, R111, issue 187): the
// buttons that open them are items of the More sheet, which has no box while it
// is closed, so the More button is the sign that the page shows its sheets:
// the style sheet shows it below the small breakpoint only.

/** True when the page shows the properties, the outline and the graph as sheets. */
export function phoneSheets(document: Document): boolean {
    return (document.querySelector<HTMLElement>('[data-more]')?.offsetWidth ?? 0) > 0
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
 * them (`data-sheet-open`); this module of the note page follows it. When a
 * sheet opens, an entry with a mark of this page goes into the history; when
 * the open sheet closes in any other way than Back (Close, Escape, its
 * summary, a focus that leaves it), the entry goes (`history.back()`), so the
 * history keeps no dead entry. Back away from the entry closes the sheet (its
 * block closes, and its script gives the focus back). A plain click on a link
 * of an open sheet opens it in place of the entry. The Close button of the
 * title bar of a sheet closes its block. A tablet and a desktop never open a
 * sheet, so nothing changes there.
 */
export function startSheetHistory(document: Document, options: SheetHistoryOptions = {}): void {
    const view = document.defaultView
    if (view === null) return
    const history = view.history
    const replace =
        options.replace ??
        ((href: string): void => {
            view.location.replace(href)
        })
    const mark = Math.random()
    const ours = (): boolean => (history.state as { sheet?: unknown } | null)?.sheet === mark
    const sheets = [...document.querySelectorAll<HTMLElement>('[data-sheet]')]
    const openSheet = (): HTMLElement | undefined =>
        sheets.find((sheet) => sheet.hasAttribute('data-sheet-open'))
    let shown = openSheet()
    const follow = new view.MutationObserver(() => {
        const now = openSheet()
        if (now !== undefined && shown === undefined && !ours()) {
            history.pushState({ sheet: mark }, '')
        } else if (now === undefined && shown !== undefined && ours()) {
            history.back()
        }
        shown = now
    })
    for (const sheet of sheets) {
        follow.observe(sheet, { attributeFilter: ['data-sheet-open'] })
        sheet.querySelector('[data-sheet-close]')?.addEventListener('click', () => {
            const fold = sheet.matches('details') ? sheet : sheet.querySelector('details')
            if (fold instanceof view.HTMLDetailsElement) fold.open = false
        })
    }
    view.addEventListener('popstate', () => {
        const open = openSheet()
        if (open === undefined || ours()) return
        shown = undefined
        const fold = open.matches('details') ? open : open.querySelector('details')
        if (fold instanceof view.HTMLDetailsElement) fold.open = false
    })
    document.addEventListener(
        'click',
        (event) => {
            const link =
                event.target instanceof view.Element ? event.target.closest('a[href]') : null
            const sheet = link?.closest('[data-sheet][data-sheet-open]')
            if (!(link instanceof view.HTMLAnchorElement) || sheet == null || !ours()) return
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return
            if (event.altKey || link.target !== '' || link.hasAttribute('download')) return
            event.preventDefault()
            history.replaceState(null, '')
            shown = undefined
            replace(link.href)
        },
        true
    )
}
