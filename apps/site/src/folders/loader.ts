import { WIDE_QUERY } from './pin.ts'

// The loader of the folder drawer, on every page with scripts (issue 211,
// slice 2, R147). The Folders button of the header is a link to the folders
// page, so a page with no script still leads to the folder tree. This script
// makes it open the drawer on the same page. The drawer loads at its first
// opening, with one dynamic import: before it, a page holds this loader only
// (R57). On a wide screen the drawer is pinned by default (issue 255, R158), unless the reader
// unpinned it: this script starts its dynamic import as soon as it runs (a module script, once the
// page is parsed), and the drawer shows when its code and the folder list have arrived. Neither is
// in the HTML, so neither holds the first paint back. The head sets `data-folders-pinned` on the
// page before the first paint (`pinnedHeadScript`) unless the stored choice is `PIN_OFF`, and the
// style sheet keeps the place of the drawer on a wide screen only, so nothing moves when it shows
// (CLS). Below that width the attribute does nothing and the drawer loads at its first opening.
//
// The loader names nothing of the tree, so a test can check that a page
// loads nothing of it. The same attribute (`data-folders-link`) is the
// control that the More sheet of a phone and the palette click: a phone has
// no Folders button in its header. It has the menu button at the far left of
// its header instead (`data-folders-menu`, issue 252, R219), which opens a
// popover with the pages of the site (`SiteMenu.astro`) with no script. This
// script makes it open the same drawer, at the same note, which takes those
// pages over. A drawer that is not there after a second, or cannot load, never
// leaves the tap without an answer: the popover shows the pages.

/** What the loader needs of the drawer. */
export interface DrawerHandle {
    /** Opens the drawer as an overlay; `opener` gets the focus back at the end. */
    open(opener: HTMLElement | null): void
    /** Shows the pinned drawer beside the text. */
    showPinned(): void
}

/** What the loader reads of the media query of the wide screens. */
export interface WideQuery {
    readonly matches: boolean
    addEventListener(type: 'change', listener: () => void): void
}

/** The drawer module, loaded at the first opening. */
async function loadDrawer(): Promise<(document: Document) => DrawerHandle> {
    const module = await import('./drawer-bundle.ts')
    return module.createDrawer
}

/** How long a reader who taps the menu button waits for the drawer before the popover shows. */
const MENU_WAIT_MS = 1_000

/** What the tests give in place of the browser. */
export interface LoaderOptions {
    /** Gives the function that makes the drawer. */
    load?: () => Promise<(document: Document) => DrawerHandle>
    /** Opens an address when the drawer cannot load. */
    follow?: (href: string) => void
    wide?: WideQuery
}

/** Starts the loader on a page. */
export function startFoldersLoader(document: Document, options: LoaderOptions = {}): void {
    const link = document.querySelector<HTMLAnchorElement>('a[data-folders-link]')
    if (link === null) return
    const load = options.load ?? loadDrawer
    const follow =
        options.follow ??
        ((href: string): void => {
            document.location.assign(href)
        })
    let loading: Promise<DrawerHandle> | undefined
    const drawer = (): Promise<DrawerHandle> => {
        loading ??= load().then((create) => create(document))
        return loading
    }
    const menu = document.querySelector<HTMLElement>('[data-folders-menu]')
    /** The popover of the menu button: it holds the pages of the site until the drawer takes them. */
    const popover = document.querySelector<HTMLElement>('[data-site-menu]')
    /** The control of the last tap, until something shows for it. */
    let asked: HTMLElement | undefined
    /** The wait for the drawer, from the first tap on the menu button. */
    let waiting: ReturnType<typeof setTimeout> | undefined
    /** True when this control made the last tap and nothing showed for it yet; the caller then shows it. */
    const answers = (control: HTMLElement | null): boolean => {
        clearTimeout(waiting)
        waiting = undefined
        if (asked !== control) return false
        asked = undefined
        return true
    }
    /**
     * Shows the pages of the site, which the page holds, when the drawer comes late or not at all:
     * the next tap opens the drawer. A dialog that opened in the meantime stays alone: the popover
     * would cover it, and take no tap.
     */
    const showPages = (): void => {
        if (answers(menu) && document.querySelector('dialog[open]') === null) popover?.showPopover()
    }
    for (const control of menu === null ? [link] : [link, menu]) {
        control.setAttribute('aria-haspopup', 'dialog')
        control.addEventListener('click', (event) => {
            if (
                control === link &&
                (event.button !== 0 ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.shiftKey ||
                    event.altKey)
            ) {
                return
            }
            // A key on the menu button closes its popover, as with no script. The popover covers the
            // button: a tap on it began before the popover showed, and must not close it.
            if (control === menu && popover?.matches(':popover-open') === true) {
                if (event.detail > 0) event.preventDefault()
                return
            }
            event.preventDefault()
            // The Folders button of a phone is hidden: a click on it comes from the More sheet or
            // the palette, and the focus is on the control that opened them.
            const focused = document.activeElement
            const opener =
                control.getClientRects().length > 0 ? control : (focused as HTMLElement | null)
            asked = control
            if (control === menu) waiting ??= setTimeout(showPages, MENU_WAIT_MS)
            drawer().then(
                (made) => {
                    if (answers(control)) made.open(opener === document.body ? null : opener)
                },
                () => {
                    loading = undefined
                    if (control === menu) showPages()
                    else if (answers(link)) follow(link.href)
                }
            )
        })
    }
    const root = document.documentElement
    const wide = options.wide ?? document.defaultView?.matchMedia(WIDE_QUERY)
    // The folders page has its own tree: no pinned drawer beside it.
    if (wide === undefined || root.hasAttribute('data-folders-page')) return
    const showPinned = (): void => {
        if (!wide.matches || !root.hasAttribute('data-folders-pinned') || loading !== undefined) {
            return
        }
        drawer().then(
            (made) => {
                made.showPinned()
            },
            () => {
                // The place that the style sheet reserved stays empty: give it back to the text.
                loading = undefined
                root.removeAttribute('data-folders-pinned')
            }
        )
    }
    showPinned()
    // A window that widens later: a page that is pinned gets the drawer then.
    wide.addEventListener('change', showPinned)
}
