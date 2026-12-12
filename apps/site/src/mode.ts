// The mode of a page (MODE-01 of the spec): dark or light. A stored choice of
// the reader wins, then the mode of the system, and dark when the system
// states none. The page runs `modeScript` in its head, before any style, so
// it never shows the wrong mode first.

import { appearanceScript, installItemScript } from './appearance.ts'
import { designScript, designSwitchScript } from './designs.ts'
import { pinnedHeadScript } from './folders/pin.ts'
import { listViewHeadScript } from './list-view.ts'

/** The key of the stored choice of the reader. */
export const MODE_KEY = 'mode'

export type Mode = 'dark' | 'light'

/**
 * The mode of a page.
 *
 * @param stored the stored choice, or `null` when there is none
 * @param prefersLight true when the system asks for a light mode
 */
export function modeOf(stored: string | null, prefersLight: boolean): Mode {
    if (stored === 'dark' || stored === 'light') {
        return stored
    }
    return prefersLight ? 'light' : 'dark'
}

/**
 * The media query of the color of the bar of the browser of each mode
 * (`theme-color`, issue 133), before a script runs: the mode of the system,
 * and dark when the system states none, as `modeOf()`.
 */
export const BAR_MEDIA: Readonly<Record<Mode, string>> = {
    dark: 'not all and (prefers-color-scheme: light)',
    light: '(prefers-color-scheme: light)'
}

/**
 * Shows a mode on a page: its attribute, and the color of the bar of the
 * browser of that mode, also when the reader chose a mode that is not the
 * one of the system. Each `theme-color` element names its mode in
 * `data-mode`; the head holds them before its script. It is the text of a
 * function of the page (`(mode, page) => …`), not a function of this module:
 * the build and the tests would each write a function in another form, and
 * the tests compare the scripts of the built pages with these texts.
 */
export const SHOW_MODE = `(mode, page) => {
        page.documentElement.dataset.theme = mode
        for (const meta of page.querySelectorAll('meta[name="theme-color"]')) {
            meta.setAttribute('media', meta.dataset.mode === mode ? 'all' : 'not all')
        }
    }`

/**
 * The script of the head: the same functions, run with the globals of the
 * page. It also shows the stored theme (`designScript`) and the stored view
 * of a list page (`listViewHeadScript`, issue 227), and the stored pin of the
 * drawer of the folders (`pinnedHeadScript`, issue 211), so that a page keeps
 * its count of inline scripts.
 */
export const modeScript = `{
    let stored = null
    try {
        stored = localStorage.getItem(${JSON.stringify(MODE_KEY)})
    } catch {}
    ;(${SHOW_MODE})(
        (${modeOf.toString()})(stored, matchMedia('(prefers-color-scheme: light)').matches),
        document
    )
    ;${designScript}
    ;${listViewHeadScript}
    ;${pinnedHeadScript}
}`

/**
 * The script of the controls of the mode, a part of the shared script
 * (`page-script.ts`), which runs when the page is parsed: it shows
 * the mode button of a tablet and a desktop and the mode of the Appearance
 * panel of a phone (issue 138). Its function `choose` is the one way to
 * change the mode: the button, the radio group of the panel and the command
 * of the palette (which clicks the button) all go through it. It shows the
 * mode, stores the choice, and marks it in every control. Without a stored
 * choice the page follows a change of the mode of the system. The script
 * also holds the script of the theme (`designSwitchScript`) and of the panel
 * (`appearanceScript`). It is one block, so it declares no global name.
 */
export const modeSwitchScript = `{
    const root = document.documentElement
    const key = ${JSON.stringify(MODE_KEY)}
    const show = (mode) => (${SHOW_MODE})(mode, document)
    const current = () => (root.dataset.theme === 'light' ? 'light' : 'dark')
    const label = (mode) => (mode === 'dark' ? 'Switch to the light mode' : 'Switch to the dark mode')
    const buttons = document.querySelectorAll('[data-mode-switch]')
    const choices = document.querySelectorAll('[data-mode-choice]')
    const mark = (mode) => {
        for (const button of buttons) button.setAttribute('aria-label', label(mode))
        for (const choice of choices) choice.checked = choice.value === mode
    }
    const choose = (mode) => {
        show(mode)
        try {
            localStorage.setItem(key, mode)
        } catch {}
        mark(mode)
    }
    show(current())
    mark(current())
    for (const button of buttons) {
        button.classList.remove('invisible')
        button.addEventListener('click', () => choose(current() === 'dark' ? 'light' : 'dark'))
    }
    for (const choice of choices) {
        choice.addEventListener('change', () => choose(choice.value))
    }
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', (event) => {
        let stored = null
        try {
            stored = localStorage.getItem(key)
        } catch {}
        if (stored === null) {
            show(event.matches ? 'light' : 'dark')
            mark(current())
        }
    })
    ;${designSwitchScript}
    ;${appearanceScript}
    ;${installItemScript}
}`
