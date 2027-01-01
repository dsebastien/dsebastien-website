import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { Window } from 'happy-dom'
import { startFoldersLoader, type DrawerHandle } from './loader.ts'

// The loader of the folder drawer on every page with scripts (issue 211, slice 2): the Folders
// button of the header opens the drawer, which loads at the first opening. A page that the head
// marks as pinned (the default on a wide screen, issue 255) loads it with the page. Before that, a
// page holds this loader only. DOM tests with a fake drawer.

let window: Window
let document: Document

const PAGE = `
    <header><a href="/-/folders" data-folders-link id="folders">Folders</a></header>
    <main><button id="more">More</button></main>`

const MENU =
    '<button type="button" id="menu" data-folders-menu popovertarget="site-menu">Menu</button>'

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
    widen: (value: boolean) => void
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
    const listeners: (() => void)[] = []
    const query = {
        matches: options.wide === true,
        addEventListener: (_type: 'change', listener: () => void) => {
            listeners.push(listener)
        }
    }
    startFoldersLoader(document, {
        load: () => {
            loads += 1
            return options.fail === true
                ? Promise.reject(new Error('offline'))
                : Promise.resolve(() => drawer)
        },
        follow: (href) => followed.push(href),
        wide: query
    })
    return {
        followed,
        openings,
        widen: (value) => {
            query.matches = value
            for (const listener of listeners) listener()
        },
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
    init: { button?: number; ctrlKey?: boolean; detail?: number } = {}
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

    // Issue 252 and R219: the button at the far left of the header of a phone, where the Folders
    // button is hidden. With no script it opens its popover; the drawer takes its place.
    test('opens the drawer from the menu button of a phone, which gets the focus back', async () => {
        document.body.innerHTML = `<header>${MENU}${PAGE}</header>`
        const run = started({ visible: false })
        const menu = document.querySelector('#menu')
        if (menu === null) throw new Error('no menu button')
        expect(menu.getAttribute('aria-haspopup')).toBe('dialog')
        expect(click(menu).prevented).toBe(true)
        await run.settle()
        expect(run.loads()).toBe(1)
        expect(run.openings).toEqual(['menu'])
        // A button has no new tab to open: every click opens the drawer.
        expect(click(menu, { ctrlKey: true }).prevented).toBe(true)
    })

    test('opens the popover of the menu button when the drawer cannot load', async () => {
        document.body.innerHTML = `<header>${MENU}${PAGE}<div id="site-menu" data-site-menu popover></div></header>`
        const popover = document.querySelector<HTMLElement>('#site-menu')
        if (popover === null) throw new Error('no popover')
        let shown = 0
        popover.showPopover = () => {
            shown += 1
        }
        const run = started({ visible: false, fail: true })
        const menu = document.querySelector('#menu')
        if (menu === null) throw new Error('no menu button')
        click(menu)
        await run.settle()
        expect(shown).toBe(1)
        expect(run.followed).toEqual([])
    })

    // A slow network (review of issue 301): a tap on the menu button shows the pages of the site,
    // which the page holds already, and nothing moves under the finger when the drawer comes.
    describe('with a drawer that comes late', () => {
        const WAIT = 1_000
        let drawerComes: () => Promise<void>
        let drawerFails: () => Promise<void>
        let openings: string[]
        let popover: { shown: number; open: boolean }

        beforeEach(() => {
            jest.useFakeTimers()
            document.body.innerHTML = `<header>${MENU}${PAGE}<div id="site-menu" data-site-menu popover></div></header>`
            const element = document.querySelector<HTMLElement>('#site-menu')
            if (element === null) throw new Error('no popover')
            popover = { shown: 0, open: false }
            element.showPopover = () => {
                // A browser of 2023 throws on a popover that shows.
                if (popover.open) throw new Error('the popover shows already')
                popover = { shown: popover.shown + 1, open: true }
            }
            element.matches = (selector) => selector === ':popover-open' && popover.open
            openings = []
            const late = Promise.withResolvers<() => DrawerHandle>()
            const turns = async (): Promise<void> => {
                for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
            }
            drawerComes = () => {
                late.resolve(() => ({
                    open: (opener) => openings.push(opener?.id ?? 'none'),
                    showPinned: () => undefined
                }))
                return turns()
            }
            drawerFails = () => {
                late.reject(new Error('offline'))
                return turns()
            }
            startFoldersLoader(document, {
                load: () => late.promise,
                wide: { matches: false, addEventListener: () => undefined }
            })
            for (const control of ['#menu', '#folders']) {
                const found = document.querySelector<HTMLElement>(control)
                if (found !== null) {
                    found.getClientRects = () => [{}] as unknown as DOMRectList
                }
            }
        })

        afterEach(() => {
            jest.useRealTimers()
        })

        const tap = (selector: string): { prevented: boolean } => {
            const target = document.querySelector(selector)
            if (target === null) throw new Error(`no ${selector}`)
            return click(target)
        }

        test('shows the pages after a second, and the drawer at the next tap', async () => {
            tap('#menu')
            jest.advanceTimersByTime(WAIT - 1)
            expect(popover.shown).toBe(0)
            jest.advanceTimersByTime(1)
            expect(popover.shown).toBe(1)
            await drawerComes()
            expect(openings).toEqual([])
            popover.open = false
            tap('#menu')
            await drawerComes()
            jest.advanceTimersByTime(WAIT)
            expect(openings).toEqual(['menu'])
            expect(popover.shown).toBe(1)
        })

        test('opens the drawer alone when it comes within the second', async () => {
            tap('#menu')
            jest.advanceTimersByTime(WAIT - 1)
            await drawerComes()
            jest.advanceTimersByTime(WAIT)
            expect(openings).toEqual(['menu'])
            expect(popover.shown).toBe(0)
        })

        test('counts the second from the first tap of a reader who taps again and again', async () => {
            for (let taps = 0; taps < 4; taps += 1) {
                tap('#menu')
                jest.advanceTimersByTime(WAIT / 4)
            }
            expect(popover.shown).toBe(1)
            await drawerComes()
            expect(openings).toEqual([])
        })

        test('opens the drawer one time for two taps', async () => {
            tap('#menu')
            tap('#menu')
            await drawerComes()
            expect(openings).toEqual(['menu'])
        })

        test('leaves a key on the button of an open popover to the browser, which closes it, and stops a tap', async () => {
            tap('#menu')
            jest.advanceTimersByTime(WAIT)
            const menu = document.querySelector('#menu')
            if (menu === null) throw new Error('no menu button')
            expect(click(menu, { detail: 1 }).prevented).toBe(true)
            expect(click(menu, { detail: 0 }).prevented).toBe(false)
            jest.advanceTimersByTime(WAIT)
            await drawerComes()
            expect(popover.shown).toBe(1)
            expect(openings).toEqual([])
        })

        test('opens what the last tap asked for', async () => {
            tap('#menu')
            tap('#folders')
            jest.advanceTimersByTime(WAIT)
            expect(popover.shown).toBe(0)
            await drawerComes()
            expect(openings).toEqual(['folders'])
        })

        test('shows nothing over a dialog that opened in the meantime', async () => {
            tap('#menu')
            document.body.append(document.createElement('dialog'))
            document.querySelector('dialog')?.setAttribute('open', '')
            jest.advanceTimersByTime(WAIT)
            await drawerComes()
            expect(popover.shown).toBe(0)
            expect(openings).toEqual([])
        })

        test('shows the pages one time when the drawer fails after them', async () => {
            tap('#menu')
            jest.advanceTimersByTime(WAIT)
            popover.open = false
            await drawerFails()
            expect(popover.shown).toBe(1)
        })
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

    test('loads at once on a wide screen when the page is pinned (the default, issue 255)', async () => {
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
    test('clears the reserved place when the drawer cannot load, so the text takes its normal place', async () => {
        const run = started({ pinnedBefore: true, wide: true, fail: true })
        await run.settle()
        expect(document.documentElement.hasAttribute('data-folders-pinned')).toBe(false)
        expect(run.pinned()).toBe(0)
    })

    test('loads when the window widens on a pinned page, and not on a page whose reader unpinned it', async () => {
        const pinned = started({ pinnedBefore: true, wide: false })
        await pinned.settle()
        expect(pinned.loads()).toBe(0)
        pinned.widen(true)
        await pinned.settle()
        expect(pinned.loads()).toBe(1)
        expect(pinned.pinned()).toBe(1)
        document.documentElement.removeAttribute('data-folders-pinned')
        const unpinned = started({ wide: false })
        unpinned.widen(true)
        await unpinned.settle()
        expect(unpinned.loads()).toBe(0)
    })

    test('leaves the folders page to its own tree: no pinned drawer there', async () => {
        document.documentElement.setAttribute('data-folders-page', '')
        const run = started({ pinnedBefore: true, wide: true })
        await run.settle()
        expect(run.loads()).toBe(0)
    })
})
