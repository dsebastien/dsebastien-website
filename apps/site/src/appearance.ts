// The Appearance panel of a phone (issue 138): below the small breakpoint,
// one button of the header replaces the select of the theme (DES-10) and the
// mode button (MODE-01), and opens a small panel with the theme and the mode,
// each a radio group. The choices of the panel go through the same functions
// as the select and the mode button (`designSwitchScript`,
// `modeSwitchScript`); this script only shows the button, and opens and
// closes the panel.

/**
 * The script of the panel, a part of the script of the switch of the mode
 * (`modeSwitchScript`), so that a page keeps its count of inline scripts. It
 * shows the button, hidden until it runs (CLS, R57; NAV-20). A click on the
 * button opens the panel and moves the focus to the current theme; a second
 * click, Escape anywhere in the page or a click outside closes it, and the
 * focus goes back to the button unless the click gave it to another control.
 * A focus that leaves the panel for another control closes it and stays
 * where it went, so the panel never covers it (WCAG 2.4.11). A screen that
 * becomes as wide as the small breakpoint of the header (`sm`, 40rem) hides
 * the button: the panel closes too.
 */
export const appearanceScript = `{
    const box = document.querySelector('[data-appearance]')
    const button = box?.querySelector('[data-appearance-button]')
    const panel = box?.querySelector('[data-appearance-panel]')
    if (box && button && panel) {
        const open = () => {
            panel.hidden = false
            button.setAttribute('aria-expanded', 'true')
            ;(panel.querySelector('input:checked') ?? panel.querySelector('input'))?.focus()
        }
        const close = (refocus = true) => {
            if (panel.hidden) return
            const inside = box.contains(document.activeElement) || document.activeElement === document.body
            panel.hidden = true
            button.setAttribute('aria-expanded', 'false')
            if (refocus && inside) button.focus({ preventScroll: true })
        }
        button.addEventListener('click', () => (panel.hidden ? open() : close()))
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && !panel.hidden) {
                event.preventDefault()
                if (!box.contains(document.activeElement)) button.focus()
                close()
            }
        })
        box.addEventListener('focusout', (event) => {
            const next = event.relatedTarget
            if (next !== null && !box.contains(next)) close(false)
        })
        matchMedia('(min-width: 40rem)').addEventListener('change', (event) => {
            if (event.matches) close(false)
        })
        document.addEventListener('click', (event) => {
            if (!box.contains(event.target)) close()
        })
        box.hidden = false
    }
}`
