// The loader of the local graph of a note page (issue 52, PAGE-06, R115).
// The block of the local graph is a `details` element, closed in the HTML:
// the list of the neighbors is in it, as links, with no script. The picture
// loads only when the block opens (from 1280 px a folding block of the right
// rail, on a phone a sheet that a button of the title band opens, R111), with
// one dynamic import, so the script of the note page stays within its budget
// (R57). The key `l` opens and closes the block, as `p` does the properties.

import { phoneSheets } from '../sheet-mode.ts'
import { LOCAL_GRAPH_SHORTCUT } from './shortcut.ts'

export { LOCAL_GRAPH_SHORTCUT }

const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** Starts the loader on a note page. */
export function startLocalGraph(
    document: Document,
    load: () => Promise<(block: HTMLElement) => unknown> = async () =>
        (await import('./local-graph.ts')).drawLocalGraph
): void {
    const block = document.querySelector<HTMLDetailsElement>('details[data-local-graph]')
    if (block === null) return
    let started = false
    const draw = (): void => {
        if (started || !block.open) return
        started = true
        // The picture draws after the block shows, so its canvas has a size.
        load().then(
            (drawGraph) => {
                document.defaultView?.requestAnimationFrame(() => {
                    drawGraph(block)
                })
            },
            () => {
                started = false
            }
        )
    }
    block.addEventListener('toggle', draw)
    draw()
    // The back and forward cache can restore an open block: it opens closed, as the properties.
    document.defaultView?.addEventListener('pageshow', (event) => {
        if (event.persisted) block.open = false
    })
    document.addEventListener('keydown', (event) => {
        if (event.key !== LOCAL_GRAPH_SHORTCUT || event.ctrlKey || event.metaKey || event.altKey) {
            return
        }
        if (event.repeat || event.defaultPrevented) return
        // The reader mode hides the local graph with the rail (R109): the key does nothing.
        if (document.documentElement.dataset['reader'] === 'on') return
        const target = event.target as Element | null
        if (target?.closest(FIELD)) return
        toggleLocalGraph(document)
    })
}

/**
 * Opens or closes the local graph: on a phone the button of its sheet, else
 * the folding block, which comes into view. The palette runs it too.
 */
export function toggleLocalGraph(document: Document): void {
    const sheet = document.querySelector<HTMLElement>('[data-sheet-button="graph"]')
    if (sheet !== null && phoneSheets(document)) {
        sheet.click()
        return
    }
    const block = document.querySelector<HTMLDetailsElement>('details[data-local-graph]')
    if (block === null) return
    block.open = !block.open
    if (block.open) block.scrollIntoView({ block: 'nearest' })
}
