import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { startFoldersLoader, type DrawerHandle } from './loader.ts'

// The loader of the folder drawer on every page with scripts (issue 211,
// slice 2): the Folders button of the header opens the drawer, which loads at
// the first opening; a reader who pinned it on a wide screen loads it with
// the page. Before that, a page holds this loader only. DOM tests with a
// fake drawer.

let window: Window
let document: Document

const PAGE = `
    <header><a href="/-/folders" data-folders-link id="folders">Folders</a></header>
    <main><button id="more">More</button></main>`

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/10+Garden/Rain+barrel' })
    document = window.document as unknown as Document
    document.body.innerHTML = PAGE
})

afterEach(async () => {
    await window.happyDOM.close()
})

interface Started {
    loads: () => number
    openings: string[]
    pinned: () => number
    followed: string[]
    settle: () => Promise<void>
}

function started(
    options: { fail?: boolean; wide?: boolean; pinnedBefore?: boolean; visible?: boolean } = {}
): Started {
    const followed: string[] = []
    const openings: string[] = []
    let loads = 0
    let pinned = 0
    const drawer: DrawerHandle = {
        open: (opener) => openings.push(opener?.id ?? 'none'),
        showPinned: () => {
            pinned += 1
        }
    }
    if (options.pinnedBefore === true) {
        document.documentElement.setAttribute('data-folders-pinned', '')
    }
    const link = document.querySelector<HTMLAnchorElement>('[data-folders-link]')
    if (link !== null) {
        // A layout engine says whether a button shows; the test says it.
        link.getClientRects = (): DOMRectList =>
            (options.visible === false ? [] : [{}]) as unknown as DOMRectList
    }
    startFoldersLoader(document, {
        load: () => {
            loads += 1
            return options.fail === true
                ? Promise.reject(new Error('offline'))
                : Promise.resolve(() => drawer)
        },
        follow: (href) => followed.push(href),
        wide: { matches: options.wide === true }
    })
    return {
        followed,
        openings,
        loads: () => loads,
        pinned: () => pinned,
        settle: async () => {
            for (let turn = 0; turn < 4; turn += 1) {
                await new Promise((resolve) => setTimeout(resolve, 0))
            }
        }
    }
}

function click(
    target: Element,
    init: { button?: number; ctrlKey?: boolean } = {}
): { prevented: boolean } {
    const event = new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        ...init
    })
    target.dispatchEvent(event as unknown as Event)
    return { prevented: event.defaultPrevented }
}

describe('the loader of the folder drawer (issue 211, slice 2)', () => {
    test('loads nothing before the first opening', async () => {
        const run = started()
        await run.settle()
        expect(run.loads()).toBe(0)
    })

    test('opens the drawer on a click on the Folders button, which stays a link with no script', async () => {
        const run = started()
        const link = document.querySelector('#folders')
        if (link === null) throw new Error('no link')
        expect(link.getAttribute('href')).toBe('/-/folders')
        expect(click(link).prevented).toBe(true)
        await run.settle()
        expect(run.loads()).toBe(1)
        expect(run.openings).toEqual(['folders'])
        click(link)
        await run.settle()
        expect(run.loads()).toBe(1)
        expect(run.openings).toEqual(['folders', 'folders'])
    })

    test('leaves a click with a key held, or a middle click, to the browser', async () => {
        const run = started()
        const link = document.querySelector('#folders')
        if (link === null) throw new Error('no link')
        expect(click(link, { ctrlKey: true }).prevented).toBe(false)
        expect(click(link, { button: 1 }).prevented).toBe(false)
        await run.settle()
        expect(run.loads()).toBe(0)
    })

    test('gives the focus back to the element that has it when the button is hidden (a phone)', async () => {
        const run = started({ visible: false })
        document.querySelector<HTMLElement>('#more')?.focus()
        const link = document.querySelector('#folders')
        if (link === null) throw new Error('no link')
        click(link)
        await run.settle()
        expect(run.openings).toEqual(['more'])
    })

    test('follows the link to the folders page when the drawer cannot load', async () => {
        const run = started({ fail: true })
        const link = document.querySelector('#folders')
        if (link === null) throw new Error('no link')
        click(link)
        await run.settle()
        expect(run.followed).toEqual(['https://notes.dsebastien.net/-/folders'])
        click(link)
        await run.settle()
        expect(run.loads()).toBe(2)
    })

    test('loads at once for a reader who pinned it, on a wide screen', async () => {
        const run = started({ pinnedBefore: true, wide: true })
        await run.settle()
        expect(run.loads()).toBe(1)
        expect(run.pinned()).toBe(1)
        expect(run.openings).toEqual([])
    })

    test('loads nothing at once on a screen that is not wide, or when it is not pinned', async () => {
        const narrow = started({ pinnedBefore: true, wide: false })
        await narrow.settle()
        expect(narrow.loads()).toBe(0)
        document.documentElement.removeAttribute('data-folders-pinned')
        const unpinned = started({ wide: true })
        await unpinned.settle()
        expect(unpinned.loads()).toBe(0)
    })

    test('does nothing on a page with no Folders button', async () => {
        document.body.innerHTML = '<main>Text</main>'
        const run = started({ pinnedBefore: true, wide: true })
        await run.settle()
        expect(run.loads()).toBe(0)
    })
})
