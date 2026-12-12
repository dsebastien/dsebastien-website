import { WIDE_QUERY } from './pin.ts'

// The loader of the folder drawer, on every page with scripts (issue 211,
// slice 2, R138). The Folders button of the header is a link to the folders
// page, so a page with no script still leads to the folder tree. This script
// makes it open the drawer on the same page. The drawer loads at its first
// opening, with one dynamic import: before it, a page holds this loader only
// (R57). A reader who pinned the drawer on a wide screen loads it with the
// page, and only that reader: the head sets `data-folders-pinned` on the page
// before the first paint (`pinnedHeadScript`), and the style sheet keeps the
// place of the drawer, so nothing moves when it shows (CLS).
//
// The loader names nothing of the tree, so a test can check that a page
// loads nothing of it. The same attribute (`data-folders-link`) is the
// control that the More sheet of a phone and the palette click: a phone has
// no Folders button in its header.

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
}

/** The drawer module, loaded at the first opening. */
async function loadDrawer(): Promise<(document: Document) => DrawerHandle> {
    const module = await import('./drawer-bundle.ts')
    return module.createDrawer
}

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
    link.setAttribute('aria-haspopup', 'dialog')
    link.addEventListener('click', (event) => {
        if (
            event.button !== 0 ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey
        ) {
            return
        }
        event.preventDefault()
        // The button of a phone is hidden: a click on it comes from the More sheet or the
        // palette, and the focus is on the control that opened them.
        const focused = document.activeElement
        const opener = link.getClientRects().length > 0 ? link : (focused as HTMLElement | null)
        drawer().then(
            (made) => {
                made.open(opener === document.body ? null : opener)
            },
            () => {
                loading = undefined
                follow(link.href)
            }
        )
    })
    const wide = options.wide ?? document.defaultView?.matchMedia(WIDE_QUERY)
    if (wide?.matches === true && document.documentElement.hasAttribute('data-folders-pinned')) {
        drawer().then(
            (made) => {
                made.showPinned()
            },
            () => {
                loading = undefined
            }
        )
    }
}
