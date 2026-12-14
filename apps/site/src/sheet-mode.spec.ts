import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { phoneSheets, startSheetHistory } from './sheet-mode.ts'

// The sheets of a note page are on in a phone (issues 141 and 187): the More
// button, which the style sheet shows below the small breakpoint only, says so.

/** A page with a More button of this width, or with none. */
function pageWith(width: number | undefined): Document {
    return {
        querySelector: (selector: string) =>
            selector === '[data-more]' && width !== undefined ? { offsetWidth: width } : null
    } as unknown as Document
}

describe('the sheets of a phone', () => {
    test('are on when the More button has a box', () => {
        expect(phoneSheets(pageWith(44))).toBe(true)
    })

    test('are off when the More button is hidden, as from 640 px, or missing', () => {
        expect(phoneSheets(pageWith(0))).toBe(false)
        expect(phoneSheets(pageWith(undefined))).toBe(false)
    })
})

// Issue 253 (R155): a sheet of a phone fills the screen, with a Close button, and Back closes
// it. Its opening adds an entry to the history; every other closing removes it, so the history
// keeps no dead entry; a link of the sheet opens in place of the entry. The script of the sheets
// (`note-sheets.ts`) opens and closes them (`data-sheet-open`); this module follows it.
describe('the history of the sheets of a phone', () => {
    let window: Window
    let document: Document
    let replaced: string[]

    /** Makes the page; `state` is the state of its entry of the history, as a reload keeps it. */
    const build = (state: unknown = null): void => {
        window = new Window({ url: 'https://notes.dsebastien.net/10+Garden/Rain+barrel' })
        document = window.document as unknown as Document
        document.body.innerHTML = `
            <button data-more id="more">More</button>
            <details id="outline-sheet" data-sheet="outline"><summary>On this page</summary>
                <button data-sheet-close id="close">Close</button>
                <a href="#step-2" id="step">Step 2</a></details>
            <details id="properties-sheet" data-sheet="properties"><summary>Properties</summary></details>`
        replaced = []
        window.history.replaceState(state, '')
        startSheetHistory(document, { replace: (href) => replaced.push(href) })
    }

    beforeEach(() => {
        build()
    })

    afterEach(async () => {
        await window.happyDOM.close()
    })

    const history = (): History => window.history
    const sheet = (id: string): HTMLDetailsElement => {
        const found = document.getElementById(id)
        if (found === null) throw new Error(`no ${id}`)
        return found as HTMLDetailsElement
    }
    /** The script of the sheets opens or closes a sheet. */
    const show = (id: string, on: boolean): void => {
        if (on) sheet(id).setAttribute('data-sheet-open', '')
        else sheet(id).removeAttribute('data-sheet-open')
        sheet(id).open = on
    }
    const settle = async (): Promise<void> => {
        for (let turn = 0; turn < 4; turn += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0))
        }
    }
    const click = (target: Element | null, init: { ctrlKey?: boolean } = {}): boolean => {
        const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, ...init })
        target?.dispatchEvent(event as unknown as Event)
        return event.defaultPrevented
    }

    test('adds one entry when a sheet opens, and removes it when it closes', async () => {
        const before = history().length
        show('outline-sheet', true)
        await settle()
        expect(history().length).toBe(before + 1)
        expect(history().state).not.toBeNull()
        show('outline-sheet', false)
        await settle()
        expect(history().state).toBeNull()
    })

    test('Back closes the open sheet: its block closes, so its script closes it and gives the focus back', async () => {
        show('outline-sheet', true)
        await settle()
        history().back()
        await settle()
        expect(sheet('outline-sheet').open).toBe(false)
        expect(history().state).toBeNull()
    })

    test('its Close button closes its block', async () => {
        show('outline-sheet', true)
        await settle()
        click(document.getElementById('close'))
        await settle()
        expect(sheet('outline-sheet').open).toBe(false)
    })

    test('a click with a key held on a link of the open sheet stays with the browser (a new tab)', async () => {
        show('outline-sheet', true)
        await settle()
        expect(click(document.getElementById('step'), { ctrlKey: true })).toBe(false)
        expect(replaced).toEqual([])
    })

    test('a link of the open sheet opens in place of its entry', async () => {
        show('outline-sheet', true)
        await settle()
        expect(click(document.getElementById('step'))).toBe(true)
        expect(replaced).toEqual(['https://notes.dsebastien.net/10+Garden/Rain+barrel#step-2'])
        expect(history().state).toBeNull()
        show('outline-sheet', false)
        await settle()
        // The entry is gone already: no step back.
        expect(replaced).toHaveLength(1)
        expect(history().state).toBeNull()
    })

    test('a link of the open sheet opens in place of its entry under a fake clock, which moves the time origin', async () => {
        // The UI tests fix the clock of the page: its `performance.timeOrigin` changes while it runs.
        let origin = -1
        Object.defineProperty(window.performance, 'timeOrigin', { get: () => (origin += 1) })
        show('outline-sheet', true)
        await settle()
        expect(click(document.getElementById('step'))).toBe(true)
        expect(replaced).toHaveLength(1)
    })

    test('a link of a closed block keeps its default: a tablet and a desktop do not change', () => {
        expect(click(document.getElementById('step'))).toBe(false)
        expect(replaced).toEqual([])
    })

    test('after a reload on the entry of a sheet, the next opening takes that entry: Back from it closes the sheet', async () => {
        // The entry that the last load added: the browser keeps it, with its state, through a
        // reload.
        await window.happyDOM.close()
        build({ panel: 'of the last load', load: -1 })
        const before = history().length
        show('outline-sheet', true)
        await settle()
        expect(history().length).toBe(before)
        // A closing does not step back from it: the entry before it belongs to the last load.
        show('outline-sheet', false)
        await settle()
        expect(history().length).toBe(before)
        show('outline-sheet', true)
        await settle()
        expect(history().length).toBe(before)
    })

    test('a sheet that opens as another closes keeps the one entry', async () => {
        const before = history().length
        show('outline-sheet', true)
        await settle()
        show('properties-sheet', true)
        show('outline-sheet', false)
        await settle()
        expect(history().length).toBe(before + 1)
        expect(history().state).not.toBeNull()
        show('properties-sheet', false)
        await settle()
        expect(history().state).toBeNull()
    })
})
