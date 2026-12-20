// What the drawer of the folders keeps on the device and what the page reserves for it (issue 211,
// slice 2, and issues 255 and 292). A module of its own: the head of every page runs
// `pinnedHeadScript` (`mode.ts`), and the loader and the drawer read the same names.

/**
 * The key of the stored choice to pin the drawer. On a wide screen the drawer is pinned by default
 * (issue 255): the key holds `PIN_OFF` for a reader who unpinned it, and `PIN_ON` for a reader who
 * pinned it again (or before the default). A missing key is no choice: the drawer is pinned.
 */
export const PIN_KEY = 'folders-pinned'

/** The value of `PIN_KEY` that a reader who unpinned the drawer keeps on the device. */
export const PIN_OFF = 'off'

/** The value of `PIN_KEY` that a reader who pinned the drawer keeps on the device. */
export const PIN_ON = '1'

/**
 * The smallest width of a screen, in rem, where the drawer stands beside the text, pinned by
 * default (issues 211 and 255): the page keeps its text column and the rails of its note layout
 * (41 rem between two rails of 18 rem, with their gaps and the padding of the page) next to a
 * drawer of 18 rem.
 */
export const WIDE_WIDTH = 104

/**
 * The widths where the drawer stands beside the text (`WIDE_WIDTH`). The style sheet repeats this
 * width (a rule of `components.css`), and a spec compares them.
 */
export const WIDE_QUERY = `(width >= ${String(WIDE_WIDTH)}rem)`

/** The key of the width of the pinned drawer that the reader chose, in rem (issue 292, R186). */
export const WIDTH_KEY = 'folders-width'

/**
 * The custom property of the page that holds the chosen width (`WIDTH_KEY`). The style sheet
 * clamps it to the free space of the screen (`--folders-drawer` of `components.css`).
 */
export const WIDTH_PROPERTY = '--folders-width'

/** The width of the pinned drawer that no reader chose, in rem. */
export const WIDTH_DEFAULT = 18

/** The smallest width of the pinned drawer, in rem. */
export const WIDTH_MIN = 14

/**
 * The largest width of the pinned drawer, in rem, on a screen with room for it: the drawer gets
 * the free space only (`widthLimits()` of `resize.ts`).
 */
export const WIDTH_MAX = 32

/**
 * The widths of a phone, below the small breakpoint (`sm`, 40 rem), where the
 * drawer fills the screen and Back closes it (issue 253).
 */
export const PHONE_QUERY = '(width < 40rem)'

/**
 * The script of the head: shows the pin before the first paint, as the mode and the theme. It
 * marks the page unless the reader unpinned the drawer, at every width. The style sheet reserves
 * the place only on a wide screen, and the loader shows the drawer only there. A storage that
 * cannot be read pins nothing, as an unpin could not be kept. It also gives the page the width
 * that the reader chose (issue 292), when it is a number of rem between `WIDTH_MIN` and
 * `WIDTH_MAX`; else the style sheet keeps the default. It is one expression, so it declares no
 * global name.
 */
export const pinnedHeadScript = `try{localStorage.getItem(${JSON.stringify(PIN_KEY)})!==${JSON.stringify(PIN_OFF)}&&(document.documentElement.dataset.foldersPinned=''),(w=>w>=${String(WIDTH_MIN)}&&w<=${String(WIDTH_MAX)}&&document.documentElement.style.setProperty(${JSON.stringify(WIDTH_PROPERTY)},w+'rem'))(+localStorage.getItem(${JSON.stringify(WIDTH_KEY)}))}catch{}`
