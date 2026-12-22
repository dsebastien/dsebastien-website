import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { startSearchPage } from './search-page.ts'

// The view of the search page in a DOM (issue 100, point 10; issue 122): the
// focus at the arrival, and the button of the full text (issue 275). The
// session under the view has its own tests.

/** The parts of `pages/-/search.astro` that the script reads. */
const PAGE = `
    <form data-search-form>
        <input type="search" name="q" data-search-input data-titles="/nowhere/titles" data-full-text="/nowhere/">
    </form>
    <p tabindex="-1" data-search-status></p>
    <p aria-live="polite" data-search-announce></p>
    <section data-search-titles hidden><ol data-search-list></ol></section>
    <button type="button" data-search-full-text hidden>Search in the text of the notes</button>
    <section data-search-text hidden>
        <ol data-search-list></ol>
        <button type="button" data-search-more hidden>More results</button>
    </section>`

let window: Window

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/-/search' })
})

afterEach(async () => {
    await window.happyDOM.close()
})

describe('the arrival on the search page', () => {
    test('with no query, the field has the focus, so the reader types at once', () => {
        const document = window.document as unknown as Document
        document.body.innerHTML = PAGE
        startSearchPage(document)
        expect(document.activeElement).toBe(document.querySelector('[data-search-input]'))
    })

    test('with a query, the field holds it and the focus stays where the browser puts it', () => {
        window.happyDOM.setURL('https://notes.dsebastien.net/-/search?q=compost')
        const document = window.document as unknown as Document
        document.body.innerHTML = PAGE
        startSearchPage(document)
        const field = document.querySelector<HTMLInputElement>('[data-search-input]')
        expect(field?.value).toBe('compost')
        expect(document.activeElement).not.toBe(field)
    })
})

describe('the button of the full text (issue 275)', () => {
    function start(): {
        document: Document
        button: HTMLButtonElement
        field: HTMLInputElement
        status: HTMLElement
        type(text: string): void
    } {
        const document = window.document as unknown as Document
        document.body.innerHTML = PAGE
        startSearchPage(document)
        const element = (selector: string): HTMLElement => {
            const found = document.querySelector<HTMLElement>(selector)
            if (found === null) throw new Error(`no ${selector}`)
            return found
        }
        const field = element('[data-search-input]') as HTMLInputElement
        return {
            document,
            button: element('[data-search-full-text]') as HTMLButtonElement,
            field,
            status: element('[data-search-status]'),
            type: (text) => {
                field.value = text
                field.dispatchEvent(new window.Event('input') as unknown as Event)
            }
        }
    }

    test('shows while the reader types a query, and hides for a short one', () => {
        const page = start()
        expect(page.button.hidden).toBe(true)
        page.type('compost')
        expect(page.button.hidden).toBe(false)
        page.type('c')
        expect(page.button.hidden).toBe(true)
    })

    test('starts the full text, and gives the focus to the line when nothing comes', async () => {
        const page = start()
        page.type('compost')
        page.button.focus()
        page.button.click()
        expect(page.status.textContent).toBe('Searching the text of the notes…')
        expect(page.button.getAttribute('aria-busy')).toBe('true')
        // No file of the search answers here: the search fails.
        for (let turn = 0; turn < 200 && !page.button.hidden; turn += 1) {
            await new Promise((resolve) => setTimeout(resolve, 5))
        }
        expect(page.button.hidden).toBe(true)
        expect(page.button.getAttribute('aria-busy')).toBe('false')
        expect(page.document.activeElement).toBe(page.status)
    })
})
