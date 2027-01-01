import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { DESIGN_KEY } from './designs.ts'
import { MODE_KEY, modeSwitchScript } from './mode.ts'

// The Appearance button of the header and its panel, with the theme and the
// mode (DES-10, MODE-01, issue 138, R219). A choice shows on the page, is
// stored and is marked. A DOM test: the markup holds the attributes of the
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

describe('the theme and the mode of the panel', () => {
    test('the button shows with its script, and the panel marks the current choices', () => {
        load({ [DESIGN_KEY]: 'signal' }, 'light')
        // It kept its place, invisible, until the script ran (R57).
        expect(one('[data-appearance]').classList.contains('invisible')).toBe(false)
        expect(one('[data-appearance-panel]').hidden).toBe(true)
        expect(checked()).toEqual(['signal', 'light'])
    })

    test('a theme shows, is stored and is marked', () => {
        load()
        choice('signal').click()
        expect(document.documentElement.dataset['design']).toBe('signal')
        expect(window.localStorage.getItem(DESIGN_KEY)).toBe('signal')
        expect(checked()).toEqual(['signal', 'dark'])

        choice('aurora').click()
        // The default theme is the page with no attribute (DES-10).
        expect(document.documentElement.dataset['design']).toBeUndefined()
        expect(window.localStorage.getItem(DESIGN_KEY)).toBe('aurora')
    })

    test('a mode shows, is stored and is marked, also while the panel is closed', () => {
        load()
        // The command of the palette clicks the choice of the closed panel.
        choice('light').click()
        expect(one('[data-appearance-panel]').hidden).toBe(true)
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

    // R219: the button shows at every width, so a wider screen keeps its panel.
    test('a screen that becomes wide keeps it open', () => {
        load()
        const button = one('[data-appearance-button]')
        button.click()
        window.happyDOM.setViewport({ width: 1024 })
        expect(one('[data-appearance-panel]').hidden).toBe(false)
        expect(button.getAttribute('aria-expanded')).toBe('true')
    })
})
