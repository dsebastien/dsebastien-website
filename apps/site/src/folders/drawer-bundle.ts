import tree from '../styles/folders-page.css?inline'
import { createDrawer as drawerOf, type DrawerOptions } from './drawer.ts'
import style from './drawer.css?inline'
import type { DrawerHandle } from './loader.ts'

// What the loader imports at the first opening of the drawer (issue 211,
// R138): the drawer, the rows of the tree and the style of both, which no
// page loads before (R57). The style is text of this module, put into the
// page at the first opening: a style sheet that a script imports would be
// linked by every page.

let styled = false

/** Makes the drawer of a page, and gives the page its style one time. */
export function createDrawer(document: Document, options?: DrawerOptions): DrawerHandle {
    if (!styled) {
        // A constructed style sheet: the Content Security Policy of the page
        // (SEC-01) refuses a `style` element that a script writes.
        const sheets = [tree, style].map((text) => {
            const sheet = new CSSStyleSheet()
            sheet.replaceSync(text)
            return sheet
        })
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...sheets]
        styled = true
    }
    return drawerOf(document, options)
}
