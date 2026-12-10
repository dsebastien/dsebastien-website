import { INSTALL_CHANGE, INSTALL_PROMPT } from './pwa/start.ts'

// The Appearance panel of a phone (issue 138): below the small breakpoint,
// one button of the header replaces the select of the theme (DES-10) and the
// mode button (MODE-01), and opens a small panel with the theme and the mode,
// each a radio group. The choices of the panel go through the same functions
// as the select and the mode button (`designSwitchScript`,
// `modeSwitchScript`); this script only shows the button, and opens and
// closes the panel.

/**
 * The script of the panel, a part of the script of the switch of the mode
 * (`modeSwitchScript`), in the shared script file (`page-script.ts`). It
 * shows the button, which keeps its place from the first paint, invisible
 * until it runs, so nothing moves when it shows (CLS, R57; NAV-20). A click on the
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
        box.classList.remove('invisible')
    }
}`

/**
 * True on an iPhone or an iPad outside the installed app: `appleMobile()` of
 * `pwa/install.ts`, as a text, since the build and the tests would each write
 * that function in another form. The tests of the item run both on the same
 * devices (`pwa/install.spec.ts`).
 */
const APPLE_MOBILE = `(window) =>
            (/\\b(?:iPhone|iPad|iPod)\\b/u.test(window.navigator.userAgent) ||
                (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1)) &&
            window.navigator.standalone !== true &&
            !window.matchMedia('(display-mode: standalone)').matches`

/**
 * The script of the item of the panel that installs the site (issue 109,
 * R118), a part of the script of the switch of the mode, as the panel. The
 * item shows only while the browser can install the site: the loader keeps
 * its event (`startPwa()` of `pwa/start.ts`) and says when the offer changes;
 * on iOS, which has no event, it shows the two steps of the Share menu at a
 * click. A click with the event runs its prompt, one time.
 */
export const installItemScript = `{
    const item = document.querySelector('[data-install]')
    const steps = item?.querySelector('[data-install-steps]')
    if (item && steps) {
        const key = Symbol.for(${JSON.stringify(INSTALL_PROMPT)})
        const apple = (${APPLE_MOBILE})(window)
        const show = () => {
            item.hidden = !window[key] && !apple
            if (item.hidden) steps.hidden = true
        }
        addEventListener(${JSON.stringify(INSTALL_CHANGE)}, show)
        item.querySelector('[data-install-button]')?.addEventListener('click', () => {
            const prompt = window[key]
            if (prompt) {
                window[key] = undefined
                dispatchEvent(new Event(${JSON.stringify(INSTALL_CHANGE)}))
                prompt.prompt().catch(() => {})
            } else if (apple) {
                steps.hidden = false
            }
        })
        show()
    }
}`
