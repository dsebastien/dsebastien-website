import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import {
    LIST_VIEW_KEY,
    LIST_VIEWS,
    listViewHeadScript,
    listViewOf,
    listViewScript
} from './list-view.ts'
import { modeScript } from './mode.ts'
import { PAGE_PARTS, PART_SCRIPTS } from './page-script.ts'

// The view of a list page (issue 227): Cards (the default) or List. The head
// shows the stored view before the first paint; the switch of the page shows
// a choice, stores it and marks it with `aria-pressed`.

describe('the view of a list page', () => {
    test.each([
        ['a stored list', 'list', 'list'],
        ['stored cards', 'cards', 'cards'],
        ['no stored choice', null, 'cards'],
        ['a stored value that is no view', 'table', 'cards'],
        ['an empty stored value', '', 'cards']
    ] as const)('%s gives %s', (_name, stored, view) => {
        expect(listViewOf(stored)).toBe(view)
    })

    test('has the cards first, as the default, then the list', () => {
        expect(LIST_VIEWS.map((view) => view.name)).toEqual(['cards', 'list'])
        expect(LIST_VIEWS.map((view) => view.label)).toEqual(['Cards', 'List'])
    })
})

/** Runs the script of the head with a storage, and gives the attributes of the root and the writes. */
function head(
    script: string,
    getItem: (key: string) => string | null
): { dataset: Record<string, string>; writes: string[] } {
    const dataset: Record<string, string> = {}
    const writes: string[] = []
    runInNewContext(script, {
        localStorage: {
            getItem,
            setItem: (key: string) => writes.push(key)
        },
        matchMedia: () => ({ matches: false }),
        document: { documentElement: { dataset }, querySelectorAll: () => [] }
    })
    return { dataset, writes }
}

describe('the script of the head', () => {
    test.each([
        ['list', 'list'],
        ['cards', 'cards'],
        [null, 'cards'],
        ['table', 'cards']
    ] as const)('shows the stored view %s as %s, and writes nothing', (stored, view) => {
        const page = head(listViewHeadScript, (key) => (key === LIST_VIEW_KEY ? stored : null))
        expect(page.dataset['listView']).toBe(view)
        expect(listViewOf(stored)).toBe(view)
        expect(page.writes).toEqual([])
    })

    test('shows the cards when the storage fails', () => {
        const page = head(listViewHeadScript, () => {
            throw new Error('no storage')
        })
        expect(page.dataset['listView']).toBe('cards')
    })

    // No new inline script: the view is a part of the script of the mode,
    // which every page with scripts runs before any style.
    test('is a part of the script of the mode, after the mode', () => {
        expect(modeScript).toContain(listViewHeadScript)
        const page = head(modeScript, (key) => (key === LIST_VIEW_KEY ? 'list' : null))
        expect(page.dataset['theme']).toBe('dark')
        expect(page.dataset['listView']).toBe('list')
    })
})

describe('the switch of a list page', () => {
    // The markup of `ListedNotes.astro`: the switch, then the list.
    const SWITCH = `
        <div role="group" aria-label="View" data-list-view-switch>
            <button type="button" aria-pressed="true" data-list-view-choice="cards">Cards</button>
            <button type="button" aria-pressed="false" data-list-view-choice="list">List</button>
        </div>
        <ul data-list><li><a href="/Compost" data-listed-note><span>Compost</span></a></li></ul>`

    let window: Window
    let document: Document

    beforeEach(() => {
        window = new Window({ url: 'https://notes.example/-/types/recipes' })
        document = window.document as unknown as Document
    })

    afterEach(async () => {
        await window.happyDOM.close()
    })

    /** Opens a list page with a stored choice: the head, then the switch, as the page runs them. */
    function load(stored: string | null): void {
        if (stored !== null) window.localStorage.setItem(LIST_VIEW_KEY, stored)
        const run = (code: string): void => {
            ;(window as unknown as { eval(code: string): void }).eval(code)
        }
        run(listViewHeadScript)
        document.body.innerHTML = SWITCH
        run(listViewScript)
    }

    function button(view: string): HTMLButtonElement {
        const found = document.querySelector<HTMLButtonElement>(`[data-list-view-choice="${view}"]`)
        if (found === null) throw new Error(`no button ${view}`)
        return found
    }

    function pressed(): (string | null)[] {
        return ['cards', 'list'].map((view) => button(view).getAttribute('aria-pressed'))
    }

    test('marks the stored view as pressed', () => {
        load('list')
        expect(document.documentElement.dataset['listView']).toBe('list')
        expect(pressed()).toEqual(['false', 'true'])
    })

    test('marks the cards with no stored choice, and stores nothing', () => {
        load(null)
        expect(document.documentElement.dataset['listView']).toBe('cards')
        expect(pressed()).toEqual(['true', 'false'])
        expect(window.localStorage.getItem(LIST_VIEW_KEY)).toBeNull()
    })

    test('a click shows the view, marks it and stores it', () => {
        load(null)
        button('list').click()
        expect(document.documentElement.dataset['listView']).toBe('list')
        expect(pressed()).toEqual(['false', 'true'])
        expect(window.localStorage.getItem(LIST_VIEW_KEY)).toBe('list')
        button('cards').click()
        expect(document.documentElement.dataset['listView']).toBe('cards')
        expect(pressed()).toEqual(['true', 'false'])
        expect(window.localStorage.getItem(LIST_VIEW_KEY)).toBe('cards')
    })

    test('a page that the back and forward cache restores takes the stored view again', () => {
        load(null)
        window.localStorage.setItem(LIST_VIEW_KEY, 'list')
        const restored = new window.Event('pageshow') as unknown as { persisted: boolean }
        Object.defineProperty(restored, 'persisted', { value: true })
        window.dispatchEvent(restored as unknown as Parameters<Window['dispatchEvent']>[0])
        expect(document.documentElement.dataset['listView']).toBe('list')
        expect(pressed()).toEqual(['false', 'true'])
    })

    test('is the part list-view of the shared script', () => {
        expect(PAGE_PARTS).toContain('list-view')
        expect(PART_SCRIPTS['list-view']).toBe(listViewScript)
    })
})
