// The reader mode of a note page (issue 4, decision R109): one control strips
// the page down to the title, the dates, the text, its images and the
// outline, and lets the reader set the font, the text size, the line height
// and the width of the column. It is a style switch on the same HTML: the
// attribute `data-reader` of the root and the attributes of the settings
// (`data-reader-font`, `data-reader-size`, `data-reader-leading`,
// `data-reader-width`), which `components.css` reads. The colors stay those
// of the theme and the mode. The mode and the settings are stored in the
// browser and hold on every note page: the head runs `readerHeadScript`
// before the first paint, so a page never shows the full layout first.

/** The key of the stored mode: `on` when the reader mode is on, nothing when it is off. */
export const READER_KEY = 'reader'

/** The key of the stored settings: a JSON object, read by `readerSettingsOf()`. */
export const READER_SETTINGS_KEY = 'reader-settings'

/** The key that turns the reader mode on and off. */
export const READER_SHORTCUT = 'r'

/** The fonts of the reader: the sans font of the site, or a serif font of the system (no download). */
export const READER_FONTS = [
    { name: 'sans', label: 'Sans' },
    { name: 'serif', label: 'Serif' }
] as const

export type ReaderFont = (typeof READER_FONTS)[number]['name']

/** The settings of the reader. */
export interface ReaderSettings {
    readonly family: ReaderFont
    /** The size of the text, in CSS pixels. */
    readonly size: number
    /** The line height, a factor of the size. */
    readonly leading: number
    /** The width of the column, in characters (`ch`). */
    readonly width: number
}

/** The setting that a step changes. */
export type ReaderStep = 'size' | 'leading' | 'width'

/** The values that each setting can take. */
export interface ReaderSteps {
    readonly family: readonly string[]
    readonly size: readonly number[]
    readonly leading: readonly number[]
    readonly width: readonly number[]
}

/** The steps of each setting; `components.css` has a rule for each one. */
export const READER_STEPS: ReaderSteps = {
    family: READER_FONTS.map((font) => font.name),
    size: [16, 18, 20, 22, 24],
    leading: [1.5, 1.75, 2, 2.25],
    width: [56, 64, 72, 80]
}

/** The settings with nothing stored: the look of the note page out of the reader mode. */
export const READER_DEFAULTS: ReaderSettings = {
    family: 'sans',
    size: 18,
    leading: 1.75,
    width: 72
}

/** The steps of the panel, in its order, with their names and the names of their two buttons. */
export const READER_STEP_CONTROLS = [
    { name: 'size', legend: 'Text size', unit: ' px', less: 'Smaller text', more: 'Larger text' },
    {
        name: 'leading',
        legend: 'Line height',
        unit: '',
        less: 'Less line height',
        more: 'More line height'
    },
    {
        name: 'width',
        legend: 'Column width',
        unit: ' characters',
        less: 'Narrower column',
        more: 'Wider column'
    }
] as const satisfies readonly {
    name: ReaderStep
    legend: string
    unit: string
    less: string
    more: string
}[]

/**
 * The settings of the reader from their stored text. Text that is not a JSON
 * object gives the defaults; a font that is not one of the steps gives the
 * default font; a finite number is first held in the range of the steps (a
 * huge value too), then takes the nearest step; any other value gives the
 * default of its setting.
 * The page runs this function as text (`toString()`), so it names nothing
 * outside its parameters.
 */
export function readerSettingsOf(
    stored: string | null,
    steps: ReaderSteps,
    defaults: ReaderSettings
): ReaderSettings {
    let value: unknown = null
    try {
        value = stored === null ? null : JSON.parse(stored)
    } catch {
        value = null
    }
    const field = (name: string): unknown =>
        typeof value === 'object' && value !== null && !Array.isArray(value)
            ? Reflect.get(value, name)
            : undefined
    const nearest = (name: ReaderStep): number => {
        const wanted = field(name)
        if (typeof wanted !== 'number' || !Number.isFinite(wanted)) return defaults[name]
        const held = Math.min(Math.max(wanted, Math.min(...steps[name])), Math.max(...steps[name]))
        return steps[name].reduce(
            (best, step) => (Math.abs(step - held) < Math.abs(best - held) ? step : best),
            defaults[name]
        )
    }
    const family = field('family')
    return {
        family:
            typeof family === 'string' && steps.family.includes(family)
                ? (family as ReaderFont)
                : defaults.family,
        size: nearest('size'),
        leading: nearest('leading'),
        width: nearest('width')
    }
}

/**
 * Shows the reader mode and its settings on a page: the attributes of the
 * root. It is the text of a function of the page (`(on, settings, page) =>
 * …`), as `SHOW_MODE`: the script of the head and the script of the controls
 * run the same text.
 */
export const SHOW_READER = `(on, settings, page) => {
        const root = page.documentElement
        if (on) root.dataset.reader = 'on'
        else delete root.dataset.reader
        root.dataset.readerFont = settings.family
        root.dataset.readerSize = String(settings.size)
        root.dataset.readerLeading = String(settings.leading)
        root.dataset.readerWidth = String(settings.width)
    }`

const SETTINGS_OF = `(stored) => (${readerSettingsOf.toString()})(stored, ${JSON.stringify(READER_STEPS)}, ${JSON.stringify(READER_DEFAULTS)})`

/**
 * The script of the head of a note page, before any style: it shows the
 * stored mode and settings. A storage that fails leaves the page as its HTML
 * gives it: the full layout.
 */
export const readerHeadScript = `{
    try {
        const settings = (${SETTINGS_OF})(localStorage.getItem(${JSON.stringify(READER_SETTINGS_KEY)}))
        ;(${SHOW_READER})(localStorage.getItem(${JSON.stringify(READER_KEY)}) === 'on', settings, document)
    } catch {}
}`

/**
 * The script of the controls of the reader mode of a note page, a part of
 * the shared script (`page-script.ts`), which runs when the page is parsed. Its controls keep their place from the first paint, invisible
 * (`invisible`) until it runs, so nothing moves when it shows them (CLS,
 * R57); a page with no script has no reader mode. Two toggles, one in the
 * title band and one in the header, which the style sheet shows only on a
 * phone in the reader mode, so a reader leaves it without scrolling back; it
 * marks their pressed state. A click on a toggle or the key `r` (not in a
 * field, with no Ctrl, Alt or Cmd) turns the mode on or off and stores it.
 * The focus that was on the toggle of the header or in the panel, which leave
 * with the mode, goes to the toggle of the title band. The button of the
 * settings, which the style sheet shows only in the reader mode, opens the
 * panel and moves the focus to the current font.
 * As the Appearance panel (issue 138): a second click, Escape or a click
 * outside closes the panel and gives the focus back to its button; a focus
 * that leaves it for another control closes it and stays there. A choice
 * shows at once and is stored; a step at the end of its range is
 * `aria-disabled`, so it keeps the focus. A page that the back and forward
 * cache restores, or a change in another tab, takes the stored state again.
 * It is one block, so it declares no global name.
 */
export const readerScript = `{
    const root = document.documentElement
    const toggles = [...document.querySelectorAll('[data-reader-toggle]')]
    const toggle = document.querySelector('[data-reader-toggle="band"]')
    const button = document.querySelector('[data-reader-settings]')
    const more = document.querySelector('[data-more]')
    const home = () => (!button?.offsetWidth && more?.offsetWidth ? more : button)
    const panel = document.querySelector('[data-reader-panel]')
    if (toggle && button && panel) {
        const steps = ${JSON.stringify(READER_STEPS)}
        const settingsOf = ${SETTINGS_OF}
        const show = ${SHOW_READER}
        const read = (key) => {
            try {
                return localStorage.getItem(key)
            } catch {
                return null
            }
        }
        const write = (key, value) => {
            try {
                if (value === null) localStorage.removeItem(key)
                else localStorage.setItem(key, value)
            } catch {}
        }
        let settings = settingsOf(read(${JSON.stringify(READER_SETTINGS_KEY)}))
        const isOn = () => root.dataset.reader === 'on'
        const inside = (element) => element !== null && (button.contains(element) || panel.contains(element))
        const mark = () => {
            for (const each of toggles) each.setAttribute('aria-pressed', String(isOn()))
            for (const choice of panel.querySelectorAll('[data-reader-font]')) {
                choice.checked = choice.value === settings.family
            }
            for (const group of panel.querySelectorAll('[data-reader-step]')) {
                const name = group.dataset.readerStep
                const index = steps[name].indexOf(settings[name])
                const output = group.querySelector('output')
                const text = String(settings[name]) + (output.dataset.readerUnit ?? '')
                if (output.textContent !== text) output.textContent = text
                for (const change of group.querySelectorAll('[data-reader-change]')) {
                    const next = index + Number(change.dataset.readerChange)
                    change.setAttribute('aria-disabled', String(next < 0 || next >= steps[name].length))
                }
            }
        }
        const open = () => {
            panel.hidden = false
            button.setAttribute('aria-expanded', 'true')
            ;(panel.querySelector('input:checked') ?? panel.querySelector('input'))?.focus()
        }
        const close = (refocus = true) => {
            if (panel.hidden) return
            const focused = inside(document.activeElement) || document.activeElement === document.body
            panel.hidden = true
            button.setAttribute('aria-expanded', 'false')
            if (refocus && focused) home().focus({ preventScroll: true })
        }
        const turn = (on) => {
            const focused = inside(document.activeElement) || (toggles.includes(document.activeElement) && document.activeElement !== toggle)
            show(on, settings, document)
            write(${JSON.stringify(READER_KEY)}, on ? 'on' : null)
            if (!on) close(false)
            mark()
            if (!on && focused) toggle.focus({ preventScroll: true })
        }
        const save = (next) => {
            settings = next
            write(${JSON.stringify(READER_SETTINGS_KEY)}, JSON.stringify(settings))
            show(isOn(), settings, document)
            mark()
        }
        const sync = () => {
            settings = settingsOf(read(${JSON.stringify(READER_SETTINGS_KEY)}))
            show(read(${JSON.stringify(READER_KEY)}) === 'on', settings, document)
            if (!isOn()) close(false)
            mark()
        }
        for (const each of toggles) each.addEventListener('click', () => turn(!isOn()))
        button.addEventListener('click', () => (panel.hidden ? open() : close()))
        for (const choice of panel.querySelectorAll('[data-reader-font]')) {
            choice.addEventListener('change', () => save({ ...settings, family: choice.value }))
        }
        for (const change of panel.querySelectorAll('[data-reader-change]')) {
            change.addEventListener('click', () => {
                const name = change.closest('[data-reader-step]').dataset.readerStep
                const next = steps[name][steps[name].indexOf(settings[name]) + Number(change.dataset.readerChange)]
                if (next !== undefined) save({ ...settings, [name]: next })
            })
        }
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && !panel.hidden) {
                event.preventDefault()
                if (!inside(document.activeElement)) home().focus({ preventScroll: true })
                close()
                return
            }
            if (event.key !== ${JSON.stringify(READER_SHORTCUT)} || event.ctrlKey || event.metaKey || event.altKey) return
            if (event.repeat || event.isComposing || event.defaultPrevented) return
            const field = event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
            if (field) return
            turn(!isOn())
        })
        for (const part of [button, panel]) {
            part.addEventListener('focusout', (event) => {
                if (event.relatedTarget !== null && !inside(event.relatedTarget)) close(false)
            })
        }
        document.addEventListener('click', (event) => {
            if (!inside(event.target)) close()
        })
        addEventListener('pageshow', (event) => {
            if (event.persisted) sync()
        })
        addEventListener('storage', (event) => {
            if (event.key === null || event.key.startsWith(${JSON.stringify(READER_KEY)})) sync()
        })
        mark()
        for (const control of [...toggles, button]) control.classList.remove('invisible')
    }
}`
