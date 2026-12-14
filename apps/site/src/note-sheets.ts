// The sheets of a note page on a phone (issue 141, R111). Below the small
// breakpoint (`sm`, 40rem), the properties panel and the outline leave the
// column above the text: items of the More sheet of the note header (issue
// 187) open each of them as a sheet over the page. The style sheet decides this from the first
// paint, with the media feature `scripting`: without a script, or in a
// browser that does not know the feature, the buttons stay hidden and the
// two folding blocks stay above the text, as on a tablet. So nothing moves
// when this script runs (CLS, R57).
//
// A sheet is the folding block itself (`data-sheet`), open, fixed over the
// page. It keeps no state: every page loads with both closed. A click on
// its button opens it and moves the focus to its summary; a second click,
// its summary, Escape, a press outside (`pointerdown`: iOS Safari sends no
// click on plain text), a link of the sheet or a focus that leaves it closes
// it, and the focus goes back to the button (with no scroll) unless it went
// to another control; a button in the More sheet, which is closed by then,
// gives it to the More button. A screen as wide as the breakpoint and the reader mode,
// when it turns on (the key `r`, the palette), close it too; the reader mode
// gives a focus that was in the sheet to its toggle, as it can hide the button.
// A sheet fills the screen, and Back closes it (issue 253): the module of the
// note page does that, and the Close button of its title bar
// (`startSheetHistory()` of `sheet-mode.ts`), as this script has no room for it.

/**
 * The script of the sheets, the part `note-sheets` of the shared script
 * file (`page-script.ts`, issue 232). The bar of the current section (`sectionBarScript`) clicks the
 * button of the outline on a phone: a click on the bar is not a click outside.
 *
 * `open` reads the box of the summary before its focus: WebKit refuses the
 * focus of an element that has no box yet, and it brings the style up to date
 * before a focus only for an element that has one. After a blur (the palette
 * that closes, then runs this command), the summary of a sheet that this task
 * shows has none. No comment goes inside the string: the shared file is
 * not minified, and its bytes count in its budget (R141).
 */
export const noteSheetsScript = `{
    const wide = matchMedia('(min-width: 40rem)')
    const bar = document.querySelector('[data-section-bar]')
    for (const button of document.querySelectorAll('[data-sheet-button]')) {
        const sheet = document.getElementById(button.getAttribute('aria-controls'))
        const fold = sheet?.matches('details') ? sheet : sheet?.querySelector('details')
        if (!sheet || !fold) continue
        const summary = fold.querySelector('summary')
        const home = button.closest('[popover]') ? document.querySelector('[data-more]') : button
        const openers = button.dataset.sheetButton === 'outline' && bar ? [button, bar] : [button]
        const inside = (element) => element instanceof Node && (sheet.contains(element) || openers.some((each) => each.contains(element)))
        const isOpen = () => sheet.hasAttribute('data-sheet-open')
        const open = () => {
            sheet.setAttribute('data-sheet-open', '')
            fold.open = true
            button.setAttribute('aria-expanded', 'true')
            summary.getClientRects()
            summary.focus({ preventScroll: true })
        }
        const close = (refocus = true) => {
            if (!isOpen()) return
            const focused = inside(document.activeElement) || document.activeElement === document.body
            sheet.removeAttribute('data-sheet-open')
            fold.open = false
            button.setAttribute('aria-expanded', 'false')
            if (refocus && focused) home?.focus({ preventScroll: true })
        }
        button.addEventListener('click', () => (isOpen() ? close() : open()))
        fold.addEventListener('toggle', () => {
            if (!fold.open) close()
        })
        sheet.addEventListener('click', (event) => {
            if (event.target.closest?.('a[href]')) close(false)
        })
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && isOpen()) {
                event.preventDefault()
                if (!inside(document.activeElement)) home?.focus({ preventScroll: true })
                close()
            }
        })
        sheet.addEventListener('focusout', (event) => {
            if (event.relatedTarget !== null && !inside(event.relatedTarget)) close(false)
        })
        document.addEventListener('pointerdown', (event) => {
            if (!inside(event.target)) close()
        })
        new MutationObserver(() => {
            if (document.documentElement.dataset.reader !== 'on' || !isOpen()) return
            const focused = sheet.contains(document.activeElement)
            close(false)
            if (focused) document.querySelector('[data-reader-toggle="band"]')?.focus({ preventScroll: true })
        }).observe(document.documentElement, { attributeFilter: ['data-reader'] })
        wide.addEventListener('change', (event) => {
            if (event.matches) close(false)
        })
        addEventListener('pageshow', (event) => {
            if (event.persisted) close(false)
        })
    }
}`
