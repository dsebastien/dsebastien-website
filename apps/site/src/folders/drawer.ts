import { mountFolderTree, type FolderTreeHere } from './folder-view.ts'
import type { DrawerHandle } from './loader.ts'
import { isPlainClick, panelHistory, type PanelHistory } from '../sheet-mode.ts'
import { PHONE_QUERY, PIN_KEY, PIN_OFF, PIN_ON, WIDE_QUERY } from './pin.ts'
import { createResizeHandle, type ResizeMeasure } from './resize.ts'

// The drawer of the folders (issue 211, slice 2, R147): the folder tree in
// one native dialog that slides in from the left over the page, with the
// filter on the names of the folders and a link to the folders page at its
// foot. It opens at the folder of the current page, with the folders of its
// path open and its note marked (`data-folders-folder` and `data-folders-note`
// of the button of the header). It closes with Escape, with a tap on the
// backdrop, with its close button and with a tap on a note, and the focus
// goes into it and back to its control. A phone shows no keyboard for it: the
// focus goes to the close button, not to the filter. Never a swipe from the
// edge.
//
// Its header has a button with a target icon that reveals the note of the
// current page again (issue 261), at every width: `folder-view.ts` opens the
// folders of its path, scrolls the tree to it and moves the focus to it. A page
// that is not in the tree has no such button.
//
// On a wide screen the drawer has a Pin button: a pinned drawer stands beside the text on every
// page, as a non-modal dialog. It is pinned by default (issue 255): an unpin keeps `PIN_OFF` on the
// device, and a pin keeps `PIN_ON`. The page keeps its place from the first paint (`pin.ts`, the
// style sheet), so nothing moves when the drawer shows. A pinned drawer has a handle on its right
// edge that resizes it (issue 292, R186, `resize.ts`); the overlay has none.
//
// The menu button of a phone opens the same drawer as the menu of the site
// (issue 301, R219): the pages of the site come first, then the folders. The
// HTML of the page holds these pages in the popover of the button
// (`SiteMenu.astro`), for a reader with no script; the drawer takes the element
// over, with its listeners. Every other control opens the folders alone.
//
// On a phone (below the small breakpoint) the overlay fills the screen (issue
// 253, `drawer.css`), and Back closes it: its opening adds an entry to the
// history, which Close and Escape remove, so the history keeps no dead entry;
// a tap on a note opens it in place of that entry.

/** The path of the folder list (`FOLDERS_DATA_PATH` of the resolver). */
export const FOLDERS_LIST = '/-/folders/data.json'

/** The path of the folders page (`FOLDERS_PATH` of the resolver). */
const FOLDERS_PAGE = '/-/folders'

const SVG = 'http://www.w3.org/2000/svg'

/** What the drawer reads of the media query of the wide screens. */
export interface DrawerWide {
    readonly matches: boolean
    addEventListener(type: 'change', listener: () => void): void
}

/** What the tests give in place of the site and the browser. */
export interface DrawerOptions {
    readonly load?: (path: string) => Promise<Response>
    readonly wide?: DrawerWide
    readonly phone?: { readonly matches: boolean }
    /** Opens an address in place of the current entry of the history. */
    readonly replace?: (href: string) => void
    /** Measures the screen for the handle of the pinned drawer (`resize.ts`). */
    readonly measure?: () => ResizeMeasure
}

function element<K extends keyof HTMLElementTagNameMap>(
    document: Document,
    tag: K,
    className: string,
    text?: string
): HTMLElementTagNameMap[K] {
    const made = document.createElement(tag)
    made.className = className
    if (text !== undefined) made.textContent = text
    return made
}

/** The target icon of the button that reveals the current page: three rings, in the text color. */
function targetIcon(document: Document): SVGSVGElement {
    const svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2')
    svg.setAttribute('aria-hidden', 'true')
    for (const r of ['10', '6', '2']) {
        const ring = document.createElementNS(SVG, 'circle')
        ring.setAttribute('cx', '12')
        ring.setAttribute('cy', '12')
        ring.setAttribute('r', r)
        svg.append(ring)
    }
    return svg
}

/** Makes the drawer of a page. Nothing shows until its first opening, or its showing when pinned. */
export function createDrawer(document: Document, options: DrawerOptions = {}): DrawerHandle {
    const view = document.defaultView
    const root = document.documentElement
    const wide: DrawerWide = options.wide ??
        view?.matchMedia(WIDE_QUERY) ?? { matches: false, addEventListener: () => undefined }
    const phone = options.phone ?? view?.matchMedia(PHONE_QUERY) ?? { matches: false }
    /** The entry of the drawer in the history of a phone (`panelHistory()` of `sheet-mode.ts`). */
    const entry: PanelHistory | undefined =
        view === null ? undefined : panelHistory(view, options.replace)
    /** The folders page has its own tree: no pin beside it. */
    const ownTree = root.hasAttribute('data-folders-page')
    const stored = (): Storage | null => {
        try {
            return view?.localStorage ?? null
        } catch {
            return null
        }
    }

    const source = document.querySelector<HTMLElement>('[data-folders-link]')
    const note = source?.dataset['foldersNote']
    /** The place of the current page; a page that is not in the tree has none. */
    const here: FolderTreeHere | undefined =
        note === undefined ? undefined : { folder: source?.dataset['foldersFolder'] ?? '', note }

    const dialog = element(document, 'dialog', 'folders-drawer')
    const panel = element(document, 'div', 'folders-panel')
    panel.id = 'folders-drawer-panel'
    const bar = element(document, 'div', 'folders-bar')
    const title = element(document, 'h2', 'folders-title')
    const reveal = element(document, 'button', 'button-quiet folders-reveal')
    reveal.type = 'button'
    reveal.setAttribute('data-folders-reveal', '')
    reveal.setAttribute('aria-label', 'Reveal the current page')
    reveal.title = 'Reveal the current page'
    reveal.hidden = here === undefined
    // Enabled when the tree is drawn (`mountFolderTree`): a click before that would do nothing.
    reveal.disabled = true
    reveal.append(targetIcon(document))
    const pin = element(document, 'button', 'button-quiet folders-pin', 'Pin')
    pin.type = 'button'
    pin.setAttribute('aria-pressed', 'false')
    pin.setAttribute('data-folders-pin', '')
    pin.title = 'Keep the folders open beside the text'
    pin.hidden = !wide.matches || ownTree
    const close = element(document, 'button', 'button-quiet folders-close', 'Close')
    close.type = 'button'
    close.setAttribute('data-folders-close', '')
    bar.append(title, reveal, pin, close)
    const body = element(document, 'div', 'folders-body')
    const ready = element(document, 'div', 'folders-ready')
    const label = element(document, 'label', 'sr-only', 'Filter the folders')
    const filter = element(document, 'input', 'field')
    filter.id = 'folders-drawer-filter'
    label.htmlFor = filter.id
    filter.type = 'search'
    filter.placeholder = 'Filter the folders'
    filter.setAttribute('enterkeyhint', 'search')
    filter.autocomplete = 'off'
    filter.spellcheck = false
    ready.append(label, filter)
    const status = element(document, 'p', 'folders-status')
    status.setAttribute('role', 'status')
    status.setAttribute('aria-live', 'polite')
    const tree = element(document, 'ul', 'folder-tree')
    tree.setAttribute('role', 'tree')
    tree.setAttribute('aria-label', 'Folder tree')
    body.append(status, tree)
    const foot = element(document, 'p', 'folders-foot')
    const more = element(document, 'a', 'link', 'Open the folders page')
    more.href = FOLDERS_PAGE
    foot.append(more)
    // A landmark with a name of its own: the dialog is "Folders", the tree "Folder tree".
    const nav = element(document, 'nav', 'folders-nav')
    nav.setAttribute('aria-label', 'Browse the folders')
    // The filter stays above the rows, which scroll to the note of the page (review of issue 253).
    nav.append(ready, body, foot)
    /** The menu of the site: the pages of the popover, then the name of the folders. */
    const pages = element(document, 'div', 'folders-menu')
    const head = element(document, 'div', 'folders-head')
    head.append(element(document, 'h3', 'section-title', 'Folders'))
    pages.append(head)
    panel.append(bar, pages, nav)
    /** Shows the pages of the site above the folders, or the folders alone. */
    const asMenu = (on: boolean): void => {
        const listed = document.querySelector('[data-site-menu] > [data-site-pages]')
        if (on && listed !== null) pages.prepend(listed)
        pages.hidden = !on
        dialog.toggleAttribute('data-menu', on)
        title.textContent = on ? 'Menu' : 'Folders'
        dialog.setAttribute('aria-label', title.textContent)
        close.setAttribute('aria-label', on ? 'Close the menu' : 'Close the folders')
        if (on) head.append(reveal)
        else pin.before(reveal)
    }
    const resizer = createResizeHandle(document, {
        storage: stored,
        ...(options.measure === undefined ? {} : { measure: options.measure })
    })
    resizer.element.setAttribute('aria-controls', panel.id)
    resizer.element.hidden = true
    dialog.append(panel, resizer.element)
    asMenu(false)

    /** The folder list is loaded, or loading: a failed load is tried again at the next showing. */
    let mounted = false
    /** The choice of the reader on this page, which the storage may not keep: it holds for this page. */
    let sessionChoice: boolean | undefined
    /** The element that gets the focus back when the overlay closes. */
    let opener: HTMLElement | null = null
    let overlay = false
    /** True while the drawer changes from the overlay to the pinned drawer and back: no close ends it. */
    let switching = false
    /** True while the overlay of a phone has its entry in the history. */
    let tracked = false

    const control = (): HTMLElement | null => document.querySelector('[data-folders-link]')
    /** Pinned unless the reader unpinned it. A storage that cannot be read pins nothing (`pin.ts`). */
    const readPin = (): boolean => {
        if (sessionChoice !== undefined) return sessionChoice
        try {
            const store = stored()
            return store !== null && store.getItem(PIN_KEY) !== PIN_OFF
        } catch {
            return false
        }
    }
    const shows = (target: HTMLElement | null | undefined): target is HTMLElement =>
        target?.isConnected === true && target.getClientRects().length > 0
    /** Where the focus goes when the overlay closes: never lost on the body of the page. */
    const placeForFocus = (): HTMLElement | null => {
        if (shows(opener)) return opener
        const more = document.querySelector<HTMLElement>('[data-more]')
        const menu = document.querySelector<HTMLElement>('[data-folders-menu]')
        for (const candidate of [control(), more, menu]) if (shows(candidate)) return candidate
        const main = document.querySelector<HTMLElement>('main')
        if (main === null) return null
        if (!main.hasAttribute('tabindex')) main.tabIndex = -1
        return main
    }
    const pinned = (): boolean => dialog.open && dialog.hasAttribute('data-pinned')

    /** Puts the drawer in the page and writes its tree, at the first showing. */
    const mount = (): void => {
        if (mounted) return
        mounted = true
        if (!dialog.isConnected) document.body.append(dialog)
        void mountFolderTree(
            document,
            { tree, ready, filter, status, reveal },
            {
                listPath: FOLDERS_LIST,
                ...(options.load === undefined ? {} : { load: options.load }),
                ...(here === undefined ? {} : { here })
            }
        ).then((loaded) => {
            if (!loaded) mounted = false
        })
    }

    /** Ends the overlay: the page scrolls again, the focus goes back, its history entry goes. */
    const ended = (): void => {
        if (!overlay || dialog.open) return
        overlay = false
        root.classList.remove('folders-open')
        placeForFocus()?.focus()
        opener = null
        if (tracked) entry?.closed()
        tracked = false
    }

    const closeOverlay = (): void => {
        if (!overlay || !dialog.open) return
        dialog.close()
        ended()
    }

    const markPin = (): void => {
        const on = pinned()
        pin.setAttribute('aria-pressed', String(on))
        // Only a pinned drawer can be resized: the overlay keeps its width.
        resizer.element.hidden = !on
        if (on) resizer.update()
    }

    /**
     * Shows the drawer beside the text, and turns an open overlay into it. It takes no focus
     * (issue 255): `show()` would run the focusing steps of a dialog and take the focus from the
     * page at each load, so the drawer is opened by its attribute. A focus that was in the
     * overlay stays in the drawer.
     */
    const showPinned = (): void => {
        mount()
        const focused = document.activeElement
        const keep = focused instanceof HTMLElement && dialog.contains(focused) ? focused : null
        if (dialog.open) {
            switching = true
            dialog.close()
            switching = false
            overlay = false
            root.classList.remove('folders-open')
            opener = null
            if (tracked) entry?.closed()
            tracked = false
        }
        asMenu(false)
        dialog.setAttribute('data-pinned', '')
        dialog.setAttribute('open', '')
        markPin()
        keep?.focus()
    }

    const hidePinned = (): void => {
        if (!pinned()) return
        switching = true
        dialog.close()
        switching = false
        dialog.removeAttribute('data-pinned')
        markPin()
    }

    pin.addEventListener('click', () => {
        if (pinned()) {
            sessionChoice = false
            try {
                stored()?.setItem(PIN_KEY, PIN_OFF)
            } catch {
                // The choice cannot be kept: the drawer still closes.
            }
            root.removeAttribute('data-folders-pinned')
            hidePinned()
            placeForFocus()?.focus()
            return
        }
        try {
            stored()?.setItem(PIN_KEY, PIN_ON)
        } catch {
            // The choice cannot be kept: it holds for this page.
        }
        sessionChoice = true
        root.setAttribute('data-folders-pinned', '')
        showPinned()
        pin.focus()
    })

    close.addEventListener('click', closeOverlay)
    let pressedBackdrop = false
    dialog.addEventListener('pointerdown', (event) => {
        pressedBackdrop = event.target === dialog
    })
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog && pressedBackdrop) {
            closeOverlay()
            return
        }
        // A tap on a note opens it: the overlay goes. On a phone the note takes the place of the
        // entry of the drawer in the history; elsewhere the link keeps its default.
        const link = event.target instanceof Element ? event.target.closest('a') : null
        if (link === null) return
        if (tracked && entry?.current() === true && isPlainClick(event, link)) {
            event.preventDefault()
            entry.leave(link.href)
            closeOverlay()
        } else if (link.matches('.folder-note')) closeOverlay()
    })
    dialog.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !overlay) return
        event.preventDefault()
        closeOverlay()
    })
    // The browser can close the dialog itself (the back gesture of a phone).
    dialog.addEventListener('close', () => {
        if (!switching) ended()
    })
    // Back on a phone: the entry of the drawer is gone, and the overlay with it.
    view?.addEventListener('popstate', () => {
        if (tracked && entry?.current() !== true) {
            tracked = false
            closeOverlay()
        }
    })

    // The width that shows follows the free space of the screen.
    view?.addEventListener('resize', () => {
        if (pinned()) resizer.update()
    })

    wide.addEventListener('change', () => {
        pin.hidden = !wide.matches || ownTree
        if (!wide.matches) hidePinned()
        // An open overlay becomes the pinned drawer: closed later, it would leave its place empty.
        else if (readPin() && !pinned() && !ownTree) showPinned()
    })

    return {
        open(from) {
            if (pinned()) {
                filter.focus()
                return
            }
            if (dialog.open) return
            asMenu(from?.hasAttribute('data-folders-menu') === true)
            mount()
            opener = from
            overlay = true
            root.classList.add('folders-open')
            dialog.removeAttribute('data-pinned')
            markPin()
            dialog.showModal()
            close.focus()
            if (phone.matches && entry !== undefined) {
                tracked = true
                entry.opened()
            }
        },
        showPinned
    }
}
