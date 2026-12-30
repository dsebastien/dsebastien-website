import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { startSearchPage } from './search-page.ts'
import { titleFilesOf } from './title-files.ts'
import { titleIndexOf } from './titles.ts'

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

describe('a title result', () => {
    const real = globalThis.fetch

    afterEach(() => {
        globalThis.fetch = real
    })

    test('shows the alias, then the description of its note (issue 300)', async () => {
        const files = titleFilesOf(
            titleIndexOf([
                {
                    path: '/Compost',
                    title: 'Compost',
                    aliases: ['Brown matter'],
                    type: '',
                    description: 'What <b>rots</b>.'
                },
                { path: '/Broom', title: 'Broom', aliases: [], type: '' }
            ])
        )
        globalThis.fetch = ((path: string) => {
            const name = /titles\/(.+)\.json$/u.exec(path)?.[1]
            return Promise.resolve(
                new Response(name === undefined ? files.keys : files.parts.get(name))
            )
        }) as typeof fetch
        window.happyDOM.setURL('https://notes.dsebastien.net/-/search')
        const document = window.document as unknown as Document
        document.body.innerHTML = PAGE
        startSearchPage(document)
        const field = document.querySelector<HTMLInputElement>('[data-search-input]')
        if (field === null) throw new Error('no field')
        field.value = 'bro'
        field.dispatchEvent(new window.Event('input') as unknown as Event)
        const rows = (): Element[] => [
            ...document.querySelectorAll('[data-search-titles] .search-result')
        ]
        for (let turn = 0; turn < 200 && rows().length === 0; turn += 1) {
            await new Promise((resolve) => setTimeout(resolve, 5))
        }
        expect(
            rows().map((row) => [
                row.querySelector('a')?.textContent,
                ...[...row.querySelectorAll('.text-muted')].map((line) => line.textContent)
            ])
        ).toEqual([['Broom'], ['Brown matter', 'Alias of Compost', 'What <b>rots</b>.']])
    })
})

describe('the button of the full text (issue 275)', () => {
    function start(fullText = '/nowhere/'): {
        document: Document
        button: HTMLButtonElement
        field: HTMLInputElement
        status: HTMLElement
        type(text: string): void
    } {
        const document = window.document as unknown as Document
        document.body.innerHTML = PAGE
        document.querySelector('[data-search-input]')?.setAttribute('data-full-text', fullText)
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

    /** Waits for the search: its files answer, or fail, in their own time. */
    async function until(done: () => boolean): Promise<void> {
        for (let turn = 0; turn < 200 && !done(); turn += 1) {
            await new Promise((resolve) => setTimeout(resolve, 5))
        }
        expect(done()).toBe(true)
    }

    test('shows when the titles of a query answered or failed, and hides for a short one', async () => {
        const page = start()
        expect(page.button.hidden).toBe(true)
        page.type('compost')
        expect(page.button.hidden).toBe(true)
        // No file of the title index answers here: the titles fail.
        await until(() => !page.button.hidden)
        page.type('c')
        expect(page.button.hidden).toBe(true)
    })

    test('starts the full text, and stays with the focus when it fails', async () => {
        const page = start()
        page.type('compost')
        await until(() => !page.button.hidden)
        page.button.focus()
        page.button.click()
        expect(page.status.textContent).toBe('Searching the text of the notes…')
        expect(page.button.getAttribute('aria-busy')).toBe('true')
        // No file of the search answers here: the search fails.
        await until(() => page.button.getAttribute('aria-busy') === 'false')
        expect(page.status.textContent).toStartWith('The search could not load.')
        expect(page.button.hidden).toBe(false)
        expect(page.document.activeElement).toBe(page.button)
    })

    test('gives the focus to the first result of the text, else to the line', async () => {
        for (const urls of [['/Rain+barrel', '/Tea'], []]) {
            const results = urls.map(
                (url) => `{ data: async () => ({ url: '${url}', excerpt: 'compost' }) }`
            )
            // A full-text library in the address itself: the name of its file is a comment.
            const library = `data:text/javascript,${encodeURIComponent(
                `export const options = async () => {}
                export const search = async () => ({ results: [${results.join(',')}] })
                //`
            )}`
            // The page of the round before wrote its query into the address.
            window.happyDOM.setURL('https://notes.dsebastien.net/-/search')
            const page = start(library)
            page.type('compost')
            await until(() => !page.button.hidden)
            page.button.focus()
            page.button.click()
            await until(() => page.button.hidden)
            const links = [...page.document.querySelectorAll('[data-search-text] a')]
            expect(links.map((link) => link.getAttribute('href'))).toEqual(urls)
            expect(page.document.activeElement).toBe(links[0] ?? page.status)
        }
    })
})
