// The themes that a reader can choose (DES-10, decision R107): each one is a
// set of token values only (DES-02), with a dark and a light mode
// (`styles/themes/<name>.css`). Aurora is the default theme: the HTML and the
// CSS show it with no script and with no stored choice. A page shows another
// theme with the attribute `data-design` of its root. A name that is not a
// theme (`knowii` and `marker`, the themes of the prototype of issue 116, are
// gone) counts as no choice, so the page shows Aurora.

/** The key of the stored choice of a theme. */
export const DESIGN_KEY = 'design'

/** The query parameter that chooses a theme: `?design=signal` (and stores it). */
export const DESIGN_PARAMETER = 'design'

/** The themes, the default theme first. */
export const DESIGNS = [
    { name: 'aurora', label: 'Aurora' },
    { name: 'signal', label: 'Signal' }
] as const

export type Design = (typeof DESIGNS)[number]['name']

/** The theme of a page with no choice. */
export const DEFAULT_DESIGN: Design = 'aurora'

const NAMES: readonly string[] = DESIGNS.map((design) => design.name)

/**
 * The theme of a page: the query parameter wins, then the stored choice,
 * then the default theme. An unknown name counts as none.
 */
export function designOf(asked: string | null, stored: string | null): Design {
    for (const name of [asked, stored]) {
        if (name !== null && NAMES.includes(name)) {
            return name as Design
        }
    }
    return DEFAULT_DESIGN
}

/**
 * Shows a theme on a page: the default theme is the page with no attribute,
 * as the HTML and the CSS give it; another theme is the attribute
 * `data-design` of the root. It is the text of a function of the page
 * (`(design, page) => …`), as `SHOW_MODE`: the script of the head and the
 * script of the switches run the same text.
 */
export const SHOW_DESIGN = `(design, page) => {
        if (design === ${JSON.stringify(DEFAULT_DESIGN)}) delete page.documentElement.dataset.design
        else page.documentElement.dataset.design = design
    }`

/**
 * The script of the head, before any style: a part of the script of the
 * mode (`modeScript`), so that a page keeps its count of inline scripts. It
 * shows the theme of `designOf()`, and stores a theme that the query asks
 * for.
 */
export const designScript = `{
    const names = ${JSON.stringify(NAMES)}
    const fallback = ${JSON.stringify(DEFAULT_DESIGN)}
    try {
        const asked = new URLSearchParams(location.search).get(${JSON.stringify(DESIGN_PARAMETER)})
        const stored = localStorage.getItem(${JSON.stringify(DESIGN_KEY)})
        if (asked !== null && names.includes(asked)) localStorage.setItem(${JSON.stringify(DESIGN_KEY)}, asked)
        const design = [asked, stored].find((name) => name !== null && names.includes(name)) ?? fallback
        ;(${SHOW_DESIGN})(design, document)
    } catch {}
}`

/**
 * The script of the controls of the theme, at the end of the body, a part of
 * the script of the switch of the mode (`modeSwitchScript`). Its function
 * `choose` is the one way to change the theme: the select of a tablet and a
 * desktop, the radio group of the Appearance panel of a phone (issue 138) and
 * the commands of the palette (which pick a choice of the panel) all go
 * through it. It shows the theme, stores it, and marks it in every control.
 * The script of the mode is not run again: a theme keeps the mode.
 */
export const designSwitchScript = `{
    const root = document.documentElement
    const selects = document.querySelectorAll('[data-design-switch]')
    const choices = document.querySelectorAll('[data-design-choice]')
    const mark = (design) => {
        for (const select of selects) select.value = design
        for (const choice of choices) choice.checked = choice.value === design
    }
    const choose = (design) => {
        ;(${SHOW_DESIGN})(design, document)
        try {
            localStorage.setItem(${JSON.stringify(DESIGN_KEY)}, design)
        } catch {}
        mark(design)
    }
    mark(root.dataset.design ?? ${JSON.stringify(DEFAULT_DESIGN)})
    for (const select of selects) {
        select.classList.remove('invisible')
        select.addEventListener('change', () => choose(select.value))
    }
    for (const choice of choices) {
        choice.addEventListener('change', () => choose(choice.value))
    }
}`
