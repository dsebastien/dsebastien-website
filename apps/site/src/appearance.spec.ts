import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { DESIGN_KEY } from './designs.ts'
import { MODE_KEY, modeSwitchScript } from './mode.ts'

// The controls of the theme and the mode in the header (DES-10, MODE-01,
// issue 138): the select and the mode button of a tablet and a desktop, and
// the Appearance panel of a phone. One script runs them all: a choice in one
// control shows on the page, is stored under the same key, and shows in
// every other control. A DOM test: the markup holds the attributes of the
// header, and the script runs as the page runs it.

const HEADER = `
    <header class="site-header">
        <a href="/">Site</a>
        <div class="invisible" data-appearance>
            <button type="button" aria-label="Appearance" aria-expanded="false"
                aria-controls="appearance-panel" data-appearance-button>A</button>
            <div id="appearance-panel" data-appearance-panel hidden>
                <fieldset><legend>Theme</legend>
                    <label><input type="radio" name="appearance-design" value="aurora" data-design-choice> Aurora</label>
                    <label><input type="radio" name="appearance-design" value="signal" data-design-choice> Signal</label>
                </fieldset>
                <fieldset><legend>Mode</legend>
                    <label><input type="radio" name="appearance-mode" value="dark" data-mode-choice> Dark</label>
                    <label><input type="radio" name="appearance-mode" value="light" data-mode-choice> Light</label>
                </fieldset>
            </div>
        </div>
        <select aria-label="Theme" class="invisible" data-design-switch>
            <option value="aurora">Aurora</option><option value="signal">Signal</option>
        </select>
        <button type="button" class="invisible" data-mode-switch aria-label="Switch the mode">M</button>
        <a href="/-/search" data-search-link>Search</a>
    </header>
    <main><p id="text">Text</p></main>`

let window: Window
let document: Document

/** Opens a page with the header, a stored choice, and runs the script of the switches. */
function load(stored: Record<string, string> = {}, theme = 'dark'): void {
    for (const [key, value] of Object.entries(stored)) window.localStorage.setItem(key, value)
    document.documentElement.dataset['theme'] = theme
    if (stored[DESIGN_KEY] === 'signal') document.documentElement.dataset['design'] = 'signal'
    document.body.innerHTML = HEADER
    ;(window as unknown as { eval(code: string): void }).eval(modeSwitchScript)
}

function one(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector)
    if (element === null) throw new Error(`no ${selector}`)
    return element
}

function choice(value: string): HTMLInputElement {
    return one(`input[value="${value}"]`) as HTMLInputElement
}

function checked(): string[] {
    return [...document.querySelectorAll<HTMLInputElement>('input:checked')].map(
        (input) => input.value
    )
}

function key(name: string): void {
    const target = document.activeElement ?? document.body
    target.dispatchEvent(
        new window.KeyboardEvent('keydown', {
            key: name,
            bubbles: true,
            cancelable: true
        }) as unknown as Event
    )
}

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/', width: 390, height: 844 })
    document = window.document as unknown as Document
})

afterEach(async () => {
    await window.happyDOM.close()
})

describe('the controls of the theme and the mode show with their script', () => {
    test('every control shows, with the current choice marked', () => {
        load({ [DESIGN_KEY]: 'signal' }, 'light')
        // They kept their place, invisible, until the script ran (R57).
        expect(one('[data-appearance]').classList.contains('invisible')).toBe(false)
        expect(one('[data-design-switch]').classList.contains('invisible')).toBe(false)
        expect(one('[data-mode-switch]').classList.contains('invisible')).toBe(false)
        expect(one('[data-appearance-panel]').hidden).toBe(true)
        expect((one('[data-design-switch]') as HTMLSelectElement).value).toBe('signal')
        expect(checked()).toEqual(['signal', 'light'])
    })
})

describe('one choice, every control', () => {
    test('a theme of the panel shows, is stored and shows in the select', () => {
        load()
        choice('signal').click()
        expect(document.documentElement.dataset['design']).toBe('signal')
        expect(window.localStorage.getItem(DESIGN_KEY)).toBe('signal')
        expect((one('[data-design-switch]') as HTMLSelectElement).value).toBe('signal')

        choice('aurora').click()
        // The default theme is the page with no attribute (DES-10).
        expect(document.documentElement.dataset['design']).toBeUndefined()
        expect(window.localStorage.getItem(DESIGN_KEY)).toBe('aurora')
    })

    test('a theme of the select shows in the panel', () => {
        load()
        const select = one('[data-design-switch]') as HTMLSelectElement
        select.value = 'signal'
        select.dispatchEvent(new window.Event('change') as unknown as Event)
        expect(document.documentElement.dataset['design']).toBe('signal')
        expect(checked()).toEqual(['signal', 'dark'])
    })

    test('a mode of the panel shows, is stored and names the next mode on the button', () => {
        load()
        choice('light').click()
        expect(document.documentElement.dataset['theme']).toBe('light')
        expect(window.localStorage.getItem(MODE_KEY)).toBe('light')
        expect(one('[data-mode-switch]').getAttribute('aria-label')).toBe('Switch to the dark mode')
    })

    test('the mode button shows its mode in the panel', () => {
        load()
        one('[data-mode-switch]').click()
        expect(document.documentElement.dataset['theme']).toBe('light')
        expect(window.localStorage.getItem(MODE_KEY)).toBe('light')
        expect(checked()).toEqual(['aurora', 'light'])
    })
})

describe('the Appearance panel (issue 138)', () => {
    test('opens with the focus on the current theme, and says that it is open', () => {
        load()
        const button = one('[data-appearance-button]')
        button.click()
        expect(one('[data-appearance-panel]').hidden).toBe(false)
        expect(button.getAttribute('aria-expanded')).toBe('true')
        expect(document.activeElement).toBe(choice('aurora'))
    })

    test('Escape closes it and gives the focus back to the button', () => {
        load()
        const button = one('[data-appearance-button]')
        button.click()
        key('Escape')
        expect(one('[data-appearance-panel]').hidden).toBe(true)
        expect(button.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(button)
    })

    test('a click outside closes it and gives the focus back; a click inside does not', () => {
        load()
        const button = one('[data-appearance-button]')
        const panel = one('[data-appearance-panel]')
        button.click()
        choice('light').click()
        expect(panel.hidden).toBe(false)
        one('#text').click()
        expect(panel.hidden).toBe(true)
        expect(button.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(button)
    })

    test('a second click on the button closes it', () => {
        load()
        const button = one('[data-appearance-button]')
        button.click()
        button.click()
        expect(one('[data-appearance-panel]').hidden).toBe(true)
        expect(button.getAttribute('aria-expanded')).toBe('false')
    })

    test('Escape closes it from anywhere in the page, and gives the focus back', () => {
        load()
        const button = one('[data-appearance-button]')
        button.click()
        ;(document.activeElement as HTMLElement | null)?.blur()
        key('Escape')
        expect(one('[data-appearance-panel]').hidden).toBe(true)
        expect(button.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(button)
    })

    // WCAG 2.4.11: a panel that the focus left must not cover the focus.
    test('the focus that leaves it to another control closes it, and stays there', () => {
        load()
        const button = one('[data-appearance-button]')
        button.click()
        const search = one('[data-search-link]')
        search.focus()
        expect(one('[data-appearance-panel]').hidden).toBe(true)
        expect(button.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(search)
    })

    test('a screen that becomes as wide as the small breakpoint closes it', () => {
        load()
        const button = one('[data-appearance-button]')
        button.click()
        window.happyDOM.setViewport({ width: 1024 })
        expect(one('[data-appearance-panel]').hidden).toBe(true)
        expect(button.getAttribute('aria-expanded')).toBe('false')
    })
})
