import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { MAXIMIZED, startFullScreen } from './full-screen.ts'

// The full screen of a graph (issue 150, R122): the button is a toggle, and
// where the browser has no full screen for an element, or refuses it, the
// element covers the window and Escape leaves it. A DOM test; the real full
// screen is in the UI tests.

let window: Window
let document: Document

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/-/graph' })
    document = window.document as unknown as Document
    document.body.innerHTML = `
        <section data-full><button data-graph-fullscreen aria-pressed="false">Full screen</button>
        <details data-graph-filters><summary>Filters</summary><input></details></section>
        <details data-sheet open><summary>Sheet</summary></details>`
})

afterEach(async () => {
    await window.happyDOM.close()
})

function parts(): { target: HTMLElement; button: HTMLElement } {
    const target = document.querySelector<HTMLElement>('[data-full]')
    const button = document.querySelector<HTMLElement>('[data-graph-fullscreen]')
    if (target === null || button === null) throw new Error('no element')
    return { target, button }
}

/** An element with no full screen of the browser, as on an iPhone. */
function withoutApi(target: HTMLElement): void {
    Object.defineProperty(target, 'requestFullscreen', { value: undefined })
}

function press(target: EventTarget, key: string): KeyboardEvent {
    const event = new window.KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true
    }) as unknown as KeyboardEvent
    target.dispatchEvent(event)
    return event
}

describe('the full screen of a graph', () => {
    test('covers the window where the browser has no full screen, and the button says it', () => {
        const { target, button } = parts()
        withoutApi(target)
        const changes: boolean[] = []
        const screen = startFullScreen(target, button, (active) => changes.push(active))
        button.click()
        expect(screen.active).toBe(true)
        expect(target.hasAttribute(MAXIMIZED)).toBe(true)
        expect(document.documentElement.hasAttribute(MAXIMIZED)).toBe(true)
        expect(button.getAttribute('aria-pressed')).toBe('true')
        button.click()
        expect(screen.active).toBe(false)
        expect(document.documentElement.hasAttribute(MAXIMIZED)).toBe(false)
        expect(button.getAttribute('aria-pressed')).toBe('false')
        expect(changes).toEqual([false, true, false])
    })

    test('covers the window when the browser refuses the full screen', async () => {
        const { target, button } = parts()
        Object.defineProperty(document, 'fullscreenEnabled', { value: true })
        Object.defineProperty(target, 'requestFullscreen', {
            value: () => Promise.reject(new Error('refused'))
        })
        const screen = startFullScreen(target, button)
        button.click()
        await Promise.resolve()
        await Promise.resolve()
        expect(screen.active).toBe(true)
        expect(target.hasAttribute(MAXIMIZED)).toBe(true)
    })

    test('Escape leaves the cover of the window, and nothing else of the page sees the key', () => {
        const { target, button } = parts()
        withoutApi(target)
        const screen = startFullScreen(target, button)
        let seen = false
        document.addEventListener('keydown', () => {
            seen = true
        })
        screen.toggle()
        const event = press(button, 'Escape')
        expect(screen.active).toBe(false)
        expect(event.defaultPrevented).toBe(true)
        expect(seen).toBe(false)
        // Out of the full screen, Escape goes to the page.
        press(button, 'Escape')
        expect(seen).toBe(true)
    })

    test('makes the rest of the page inert while it covers the window, and gives it back', () => {
        const { target, button } = parts()
        withoutApi(target)
        const screen = startFullScreen(target, button)
        const sheet = document.querySelector('[data-sheet]')
        screen.toggle()
        expect(sheet?.hasAttribute('inert')).toBe(true)
        expect(target.hasAttribute('inert')).toBe(false)
        expect(button.closest('[inert]')).toBeNull()
        screen.toggle()
        expect(document.querySelector('[inert]')).toBeNull()
    })

    test('leaves the cover of the window when the reader mode turns on', async () => {
        const { target, button } = parts()
        withoutApi(target)
        const screen = startFullScreen(target, button)
        screen.toggle()
        document.documentElement.dataset['reader'] = 'on'
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(screen.active).toBe(false)
        expect(document.documentElement.hasAttribute(MAXIMIZED)).toBe(false)
    })

    test('Escape closes an open panel of the filters first', () => {
        const { target, button } = parts()
        withoutApi(target)
        const screen = startFullScreen(target, button)
        screen.toggle()
        const filters = document.querySelector<HTMLDetailsElement>('[data-graph-filters]')
        if (filters === null) throw new Error('no filters')
        filters.open = true
        press(button, 'Escape')
        expect(screen.active).toBe(true)
        filters.open = false
        press(button, 'Escape')
        expect(screen.active).toBe(false)
    })

    // Issue 152: on a wide screen the panel is the legend, beside the picture.
    test('Escape leaves the cover of the window when the open panel is the legend', () => {
        const { target, button } = parts()
        withoutApi(target)
        const screen = startFullScreen(target, button)
        screen.toggle()
        const filters = document.querySelector<HTMLDetailsElement>('[data-graph-filters]')
        if (filters === null) throw new Error('no filters')
        filters.open = true
        filters.toggleAttribute('data-graph-legend', true)
        press(button, 'Escape')
        expect(screen.active).toBe(false)
        expect(filters.open).toBe(true)
    })
})
