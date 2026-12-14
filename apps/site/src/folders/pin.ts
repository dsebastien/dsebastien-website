// What the drawer of the folders keeps on the device and what the page
// reserves for it (issue 211, slice 2). A module of its own: the head of every
// page runs `pinnedHeadScript` (`mode.ts`), and the loader and the drawer read
// the same names.

/** The key of the stored choice to pin the drawer. */
export const PIN_KEY = 'folders-pinned'

/**
 * The widths where the drawer can stand beside the text (issue 211): the page
 * keeps its text column and the rails of its note layout (41 rem between two
 * rails of 18 rem, with their gaps and the padding of the page) next to a
 * drawer of 18 rem. The style sheet repeats this width (a rule of
 * `components.css`); a spec compares them.
 */
export const WIDE_QUERY = '(width >= 104rem)'

/**
 * The widths of a phone, below the small breakpoint (`sm`, 40 rem), where the
 * drawer fills the screen and Back closes it (issue 253).
 */
export const PHONE_QUERY = '(width < 40rem)'

/**
 * The script of the head: shows the stored pin before the first paint, as the
 * mode and the theme. It is one expression, so it declares no global name.
 */
export const pinnedHeadScript = `try{localStorage.getItem(${JSON.stringify(PIN_KEY)})&&(document.documentElement.dataset.foldersPinned='')}catch{}`
