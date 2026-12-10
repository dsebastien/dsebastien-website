// The view of a list page (issue 227): its notes as cards (a grid, the
// default) or as a list (one note per line, the full width of the content).
// The choice of the reader is stored in the browser and holds on every list
// page. As the mode (MODE-01), the head shows it before the first paint: a
// part of the script of the mode (`modeScript`) sets `data-list-view` on the
// root, which the style sheet reads, so a page never shows the cards first
// and nothing moves. The same attribute shows the switch: a page with no
// script has none and shows the cards.

/** The key of the stored choice of the reader. */
export const LIST_VIEW_KEY = 'list-view'

/** The views, the default view first. */
export const LIST_VIEWS = [
    { name: 'cards', label: 'Cards' },
    { name: 'list', label: 'List' }
] as const

export type ListView = (typeof LIST_VIEWS)[number]['name']

/** The view of a page: the stored choice, or the cards when there is none or it is no view. */
export function listViewOf(stored: string | null): ListView {
    return stored === 'list' ? 'list' : 'cards'
}

/**
 * The same rule as `listViewOf()`, as the text of an expression of the page
 * on `stored`: the scripts write it, not the text of the function, whose form
 * depends on the compiler (the tests run the scripts against `listViewOf()`).
 */
const VIEW_OF_STORED = `stored === 'list' ? 'list' : 'cards'`

/**
 * The part of the script of the head (`modeScript`), before any style: it
 * shows the stored view. A storage that fails gives the cards. It only reads
 * the storage.
 */
export const listViewHeadScript = `{
    let stored = null
    try {
        stored = localStorage.getItem(${JSON.stringify(LIST_VIEW_KEY)})
    } catch {}
    document.documentElement.dataset.listView = ${VIEW_OF_STORED}
}`

/**
 * The script of the switch of a list page, a part of the shared script
 * (`page-script.ts`, the part `list-view`), which runs when the page is
 * parsed. Its two buttons say the current view with `aria-pressed`; a click
 * shows a view, stores it and marks it. A page that the back and forward
 * cache restores takes the stored view again, so a choice made on a later
 * page holds there too. It is one block, so it declares no global name.
 */
export const listViewScript = `{
    const root = document.documentElement
    const buttons = document.querySelectorAll('[data-list-view-choice]')
    const show = (view) => {
        root.dataset.listView = view
        for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.listViewChoice === view))
    }
    show(root.dataset.listView)
    for (const button of buttons) {
        button.addEventListener('click', () => {
            show(button.dataset.listViewChoice)
            try {
                localStorage.setItem(${JSON.stringify(LIST_VIEW_KEY)}, button.dataset.listViewChoice)
            } catch {}
        })
    }
    addEventListener('pageshow', (event) => {
        if (!event.persisted) return
        let stored = null
        try {
            stored = localStorage.getItem(${JSON.stringify(LIST_VIEW_KEY)})
        } catch {}
        show(${VIEW_OF_STORED})
    })
}`
