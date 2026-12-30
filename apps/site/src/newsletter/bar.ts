// The rules of the newsletter bar (NEWS-01, decisions D51 and items 251 and
// 326), without the DOM: the bar shows after the reader scrolled half a screen
// and passed 30 percent of the note, never on a note that fits on the screen
// (issue 297), leaves before the footer comes into view, and stays closed after
// a signup or a dismissal. The memory is in the local storage of the browser,
// which is not a cookie; a blocked storage leaves the bar open and breaks
// nothing. It is the one memory of the newsletter (issue 200): a signup in
// any form, and "Don't show this again" of the bar or of the exit popup of
// the home page, close the bar and the popup alike.

/** The share of the note that the bottom of the screen must pass before the bar shows. */
export const SHOW_AFTER = 0.3

/** The share of a screen that the reader must scroll before the bar shows (issue 297): the text comes first. */
export const SCROLL_AFTER = 0.5

/** The key of the memory of the bar: `signed-up` or `dismissed`. */
export const NEWSLETTER_KEY = 'newsletter'

/** The key of "Don't show this again" of the current site (`ghost-subscribe.js`), on the same host. */
export const LEGACY_DISMISS_KEY = 'newsletter_never_show'

/** Where the page is, in pixels from the top of the document. */
export interface BarView {
    readonly scrollTop: number
    readonly viewportHeight: number
    /** The top and the height of the text of the note. */
    readonly noteTop: number
    readonly noteHeight: number
    /** The top of the footer of the page. */
    readonly footerTop: number
    /** The height of the bar: it leaves this far before the footer. */
    readonly barHeight: number
}

/**
 * The next state of the bar. `reached` stays true once the reader scrolled and
 * passed the share of the note; a note that ends on the first screen never
 * reaches it, as the form at its end is near. The bar then shows while the footer is more than one bar
 * away from the screen, or while the reader works in it.
 */
export function barStep(
    reached: boolean,
    view: BarView,
    state: { readonly closed: boolean; readonly focused: boolean }
): { reached: boolean; shown: boolean } {
    const bottom = view.scrollTop + view.viewportHeight
    const share = view.noteHeight <= 0 ? 1 : (bottom - view.noteTop) / view.noteHeight
    const scrolled = view.scrollTop >= view.viewportHeight * SCROLL_AFTER
    const longer = view.noteTop + view.noteHeight > view.viewportHeight
    const passed = reached || (share >= SHOW_AFTER && scrolled && longer)
    const nearFooter = bottom + view.barHeight >= view.footerTop
    return { reached: passed, shown: passed && !state.closed && (state.focused || !nearFooter) }
}

/** The local storage, when the browser gives it: none when it blocks it. */
export function storageOf(window: Window): Storage | undefined {
    try {
        return window.localStorage
    } catch {
        return undefined
    }
}

/** True when the reader signed up, or dismissed the bar or the exit popup before, on this browser. */
export function isClosed(storage: Storage): boolean {
    try {
        const value = storage.getItem(NEWSLETTER_KEY)
        return (
            value === 'signed-up' ||
            value === 'dismissed' ||
            storage.getItem(LEGACY_DISMISS_KEY) === 'true'
        )
    } catch {
        return false
    }
}

/** Remembers that the reader signed up, or dismissed the bar or the exit popup. It never throws. */
export function remember(storage: Storage, why: 'signed-up' | 'dismissed'): void {
    try {
        storage.setItem(NEWSLETTER_KEY, why)
    } catch {
        // A blocked storage: the bar closes for this page only.
    }
}
