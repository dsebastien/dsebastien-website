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

/**
 * The key of the width of the pinned drawer that the reader chose: a whole number of rem
 * (issue 292, R186).
 */
export const WIDTH_KEY = 'folders-size'

/**
 * The attribute of a page whose drawer is pinned. The head gives it the stored width as its value
 * (`WIDTH_KEY`), before the first paint: the style sheet has one rule for each whole rem from
 * `WIDTH_MIN` to `WIDTH_MAX` that turns it into a length (`--folders-width` of
 * `components.css`), and clamps that to the free space of the screen (`--folders-drawer`). Any
 * other value (the text `null` of no stored width, the empty value of a pin) keeps the default.
 * Everything else reads its presence only.
 */
export const PIN_ATTRIBUTE = 'data-folders-pinned'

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
 * cannot be read pins nothing, as an unpin could not be kept. The mark holds the stored width as
 * it is (`PIN_ATTRIBUTE`, issue 292): the style sheet reads only the widths that a reader can
 * choose, so no stored width (`null`) and any other text keep the default. It is one expression,
 * so it declares no global name. It reads the storage as the pin does and writes the same
 * attribute, so it costs the HTML of every page almost nothing (the budget of `/-/recent`, R149).
 */
export const pinnedHeadScript = `try{localStorage.getItem(${JSON.stringify(PIN_KEY)})!==${JSON.stringify(PIN_OFF)}&&(document.documentElement.dataset.foldersPinned=localStorage.getItem(${JSON.stringify(WIDTH_KEY)}))}catch{}`
