import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import { Window } from 'happy-dom'
import { createDrawer, type DrawerWide } from './drawer.ts'
import { folderFilesOf, folderTreeOf } from './folder-tree.ts'
import type { DrawerHandle } from './loader.ts'
import { PIN_KEY, PIN_OFF, PIN_ON, WIDTH_KEY } from './pin.ts'

// The folder drawer (issue 211, slice 2): an overlay from the left, opened at
// the folder of the current page, closed by Escape, the backdrop or a note;
// on a wide screen it can be pinned beside the text. DOM tests with the real
// tree and fake files.

function note(vaultPath: string): { vaultPath: string; path: string; title: string } {
    const name = vaultPath.slice(vaultPath.lastIndexOf('/') + 1).replace(/\.md$/u, '')
    return { vaultPath, path: canonicalPath(vaultPath), title: name }
}

const BED_9 = '10 Garden/Beds/Bed 9.md'
const NOTES = [
    note('Welcome.md'),
    note('10 Garden/Rain barrel.md'),
    note(BED_9),
    note('2 Kitchen/Drafts/Bread.md')
]

let window: Window
let document: Document
let loaded: string[]
let files: Map<string, string>
const GLOBALS = ['Element', 'HTMLElement', 'HTMLAnchorElement'] as const

/** A media query of the test: the test says when it matches. */
function wideQuery(matches: boolean): DrawerWide & { set(value: boolean): void } {
    const listeners: (() => void)[] = []
    const query = {
        matches,
        addEventListener: (_type: 'change', listener: () => void) => {
            listeners.push(listener)
        },
        set(value: boolean) {
            query.matches = value
            for (const listener of listeners) listener()
        }
    }
    return query
}

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/10+Garden/Beds/Bed+9' })
    document = window.document as unknown as Document
    document.body.innerHTML = `
        <header><a href="/-/folders" id="folders" data-folders-link
            data-folders-folder="10 Garden/Beds" data-folders-note="${canonicalPath(BED_9)}">Folders</a></header>
        <main><p>Text</p></main>`
    for (const name of GLOBALS) Object.assign(globalThis, { [name]: window[name] })
    // A layout engine says what shows; the test says it: an element shows unless it is marked.
    Object.defineProperty(window.HTMLElement.prototype, 'getClientRects', {
        configurable: true,
        value: function (this: HTMLElement): unknown[] {
            return this.hasAttribute('data-test-hidden') ? [] : [{}]
        }
    })
    const built = folderFilesOf(folderTreeOf(NOTES))
    files = new Map([
        ['/-/folders/data.json', built.listText],
        ...built.notes.map((one): [string, string] => [
            `/-/folders/${String(one.file)}.json`,
            one.text
        ])
    ])
    loaded = []
})

afterEach(async () => {
    for (const name of GLOBALS) Reflect.deleteProperty(globalThis, name)
    await window.happyDOM.close()
})

function load(path: string): Promise<Response> {
    loaded.push(path)
    const text = files.get(path)
    return Promise.resolve(
        text === undefined ? new Response('', { status: 404 }) : new Response(text)
    )
}

async function settle(): Promise<void> {
    for (let turn = 0; turn < 5; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
    }
}

function made(
    wide = wideQuery(false),
    phone = false
): {
    drawer: DrawerHandle
    wide: ReturnType<typeof wideQuery>
    replaced: string[]
} {
    const replaced: string[] = []
    const drawer = createDrawer(document, {
        load,
        wide,
        phone: { matches: phone },
        replace: (href) => replaced.push(href)
    })
    return { drawer, wide, replaced }
}

function dialog(): HTMLDialogElement {
    const found = document.querySelector<HTMLDialogElement>('dialog.folders-drawer')
    if (found === null) throw new Error('no drawer')
    return found
}

/** True when the drawer is in the page and open: it is put in the page at its first showing. */
function shown(): boolean {
    return document.querySelector<HTMLDialogElement>('dialog.folders-drawer')?.open ?? false
}

function control(): HTMLElement {
    const found = document.querySelector<HTMLElement>('#folders')
    if (found === null) throw new Error('no control')
    return found
}

function pinButton(): HTMLButtonElement {
    const found = dialog().querySelector<HTMLButtonElement>('[data-folders-pin]')
    if (found === null) throw new Error('no pin button')
    return found
}

function key(target: Element, name: string): void {
    target.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: name, bubbles: true }) as unknown as Event
    )
}

describe('the drawer of the folders as an overlay (issue 211, slice 2)', () => {
    test('loads nothing and writes nothing before its first opening', () => {
        made()
        expect(loaded).toEqual([])
        expect(document.querySelector('dialog')).toBeNull()
    })

    test('opens as a modal dialog at the folder of the current page, with its path open and its note marked', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        expect(dialog().open).toBe(true)
        expect(dialog().getAttribute('aria-label')).toBe('Folders')
        expect(document.documentElement.classList.contains('folders-open')).toBe(true)
        const current = dialog().querySelector('[aria-current="page"]')
        expect(current?.getAttribute('href')).toBe(canonicalPath(BED_9))
        expect(loaded).toContain('/-/folders/data.json')
        expect(dialog().querySelector('li[aria-expanded="true"]')).not.toBeNull()
    })

    test('puts the focus into the drawer, never into the filter (a phone would show its keyboard)', async () => {
        const { drawer } = made()
        control().focus()
        drawer.open(control())
        await settle()
        expect(dialog().contains(document.activeElement)).toBe(true)
        expect(document.activeElement?.tagName).not.toBe('INPUT')
    })

    test('closes with Escape and gives the focus back to its control', async () => {
        const { drawer } = made()
        control().focus()
        drawer.open(control())
        await settle()
        key(dialog(), 'Escape')
        await settle()
        expect(dialog().open).toBe(false)
        expect(document.documentElement.classList.contains('folders-open')).toBe(false)
        expect(document.activeElement).toBe(control())
    })

    test('closes with a tap on the backdrop, and not with a tap inside the panel', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        const panel = dialog().querySelector('.folders-panel')
        panel?.dispatchEvent(
            new window.MouseEvent('pointerdown', { bubbles: true }) as unknown as Event
        )
        panel?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event)
        expect(dialog().open).toBe(true)
        dialog().dispatchEvent(new window.MouseEvent('pointerdown') as unknown as Event)
        dialog().dispatchEvent(new window.MouseEvent('click') as unknown as Event)
        expect(dialog().open).toBe(false)
        expect(document.activeElement).not.toBe(dialog())
    })

    test('closes with the close button, and with a tap on a note, which keeps its link', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        expect(dialog().open).toBe(false)
        drawer.open(control())
        await settle()
        const link = dialog().querySelector<HTMLAnchorElement>('a.folder-note')
        if (link === null) throw new Error('no note')
        const event = new window.MouseEvent('click', { bubbles: true, cancelable: true })
        link.dispatchEvent(event as unknown as Event)
        expect(event.defaultPrevented).toBe(false)
        expect(dialog().open).toBe(false)
        expect(link.getAttribute('href')).not.toBe('')
    })

    test('opens again with the same tree, and loads the folder list one time', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        drawer.open(control())
        await settle()
        expect(loaded.filter((path) => path === '/-/folders/data.json')).toHaveLength(1)
    })

    test('filters the names of the folders and loads no file of notes for it', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        const before = loaded.length
        const field = dialog().querySelector<HTMLInputElement>('input[type="search"]')
        if (field === null) throw new Error('no filter')
        expect(field.labels?.[0]?.textContent).toBe('Filter the folders')
        field.value = 'kitchen'
        field.dispatchEvent(new window.Event('input') as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 200))
        await settle()
        const names = [...dialog().querySelectorAll('.folder-name')].map((one) => one.textContent)
        expect(names).toEqual(['2 Kitchen'])
        // Only the title index of the search, which finds the notes by their titles (issue 293).
        expect(loaded.slice(before).filter((path) => path.startsWith('/-/folders/'))).toEqual([])
    })

    test('has a link to the folders page at its foot', () => {
        const { drawer } = made()
        drawer.open(control())
        const foot = dialog().querySelector('.folders-foot a')
        expect(foot?.getAttribute('href')).toBe('/-/folders')
        expect(foot?.textContent).toBe('Open the folders page')
    })

    test('opens at the top level on a page with no folder', async () => {
        control().removeAttribute('data-folders-folder')
        control().removeAttribute('data-folders-note')
        const { drawer } = made()
        drawer.open(control())
        await settle()
        expect(dialog().querySelector('[aria-current="page"]')).toBeNull()
        expect(dialog().querySelector('li[aria-expanded="true"]')).toBeNull()
    })
})

// R219: on a phone the menu button opens the same drawer as the menu of the site: the pages of the
// site, which the HTML holds in the popover of the button, then the folders.
describe('the drawer as the menu of a phone (issue 301)', () => {
    beforeEach(() => {
        document.querySelector('header')?.insertAdjacentHTML(
            'afterbegin',
            `<button id="menu" data-folders-menu>Menu</button>
            <div id="site-menu" data-site-menu><nav data-site-pages aria-label="Site pages"><ul>
                <li><a href="/-/types">Note types</a></li><li><a href="/-/tags">Tags</a></li>
            </ul></nav></div>`
        )
    })

    const menuButton = (): HTMLElement => {
        const found = document.querySelector<HTMLElement>('#menu')
        if (found === null) throw new Error('no menu button')
        return found
    }
    const headings = (): (string | null)[] =>
        [...dialog().querySelectorAll('h2, h3')]
            .filter((one) => one.closest('[hidden]') === null)
            .map((one) => one.textContent)
    const closer = (): HTMLElement => {
        const found = dialog().querySelector<HTMLElement>('[data-folders-close]')
        if (found === null) throw new Error('no close button')
        return found
    }

    test('shows the pages of the site first, then the folders open at the current note', async () => {
        const { drawer } = made(wideQuery(false), true)
        drawer.open(menuButton())
        await settle()
        expect(dialog().getAttribute('aria-label')).toBe('Menu')
        expect(closer().getAttribute('aria-label')).toBe('Close the menu')
        expect(headings()).toEqual(['Menu', 'Folders'])
        const pages = dialog().querySelector('[data-site-pages]')
        const tree = dialog().querySelector('[role="tree"]')
        if (pages === null || tree === null) throw new Error('no pages or no tree')
        expect([...pages.querySelectorAll('a')].map((link) => link.textContent)).toEqual([
            'Note types',
            'Tags'
        ])
        expect(pages.compareDocumentPosition(tree) & 4).toBe(4)
        expect(dialog().querySelector('[aria-current="page"]')?.getAttribute('href')).toBe(
            canonicalPath(BED_9)
        )
        // The button that reveals the note stands beside the name of the folders.
        const reveal = dialog().querySelector('[data-folders-reveal]')
        expect(reveal?.parentElement?.textContent).toBe('Folders')
    })

    test('keeps the folders alone for every other control', async () => {
        const { drawer } = made(wideQuery(false), true)
        drawer.open(menuButton())
        await settle()
        closer().click()
        drawer.open(control())
        await settle()
        expect(dialog().getAttribute('aria-label')).toBe('Folders')
        expect(closer().getAttribute('aria-label')).toBe('Close the folders')
        expect(headings()).toEqual(['Folders'])
        expect(dialog().querySelector('[data-site-pages]')?.closest('[hidden]')).not.toBeNull()
        expect(dialog().querySelector('[data-folders-reveal]')?.nextElementSibling).toBe(
            pinButton()
        )
        closer().click()
        // The More sheet of a note and the palette: the focus was on no control of the folders.
        drawer.open(null)
        await settle()
        expect(headings()).toEqual(['Folders'])
    })

    test('a page of the menu opens in place of the entry of the drawer, and the focus comes back', async () => {
        const { drawer, replaced } = made(wideQuery(false), true)
        drawer.open(menuButton())
        await settle()
        const link = dialog().querySelector<HTMLAnchorElement>('[data-site-pages] a')
        const event = new window.MouseEvent('click', { bubbles: true, cancelable: true })
        link?.dispatchEvent(event as unknown as Event)
        expect(event.defaultPrevented).toBe(true)
        expect(replaced).toEqual(['https://notes.dsebastien.net/-/types'])
        expect(dialog().open).toBe(false)
        expect(document.activeElement).toBe(menuButton())
    })

    test('becomes the pinned folders, with no page of the site, when the screen becomes wide', async () => {
        const { drawer, wide } = made(wideQuery(false), true)
        drawer.open(menuButton())
        await settle()
        wide.set(true)
        await settle()
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        expect(dialog().getAttribute('aria-label')).toBe('Folders')
        expect(headings()).toEqual(['Folders'])
    })
})

describe('the button that reveals the current page (issue 261)', () => {
    function revealButton(): HTMLButtonElement {
        const found = dialog().querySelector<HTMLButtonElement>('[data-folders-reveal]')
        if (found === null) throw new Error('no reveal button')
        return found
    }

    function row(name: string): HTMLElement {
        const found = [...dialog().querySelectorAll<HTMLElement>('.folder-row')].find(
            (one) => one.querySelector('.folder-name')?.textContent === name
        )
        if (found === undefined) throw new Error(`no folder ${name}`)
        return found
    }

    function expanded(name: string): string | null | undefined {
        return row(name).parentElement?.getAttribute('aria-expanded')
    }

    async function filterBy(query: string): Promise<HTMLInputElement> {
        const field = dialog().querySelector<HTMLInputElement>('input[type="search"]')
        if (field === null) throw new Error('no filter')
        field.value = query
        field.dispatchEvent(new window.Event('input') as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 200))
        await settle()
        return field
    }

    test('sits beside the Pin button, with a name, a title and a target icon hidden from assistive technology', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        const button = revealButton()
        expect(button.hidden).toBe(false)
        expect(button.type).toBe('button')
        expect(button.getAttribute('aria-label')).toBe('Reveal the current page')
        expect(button.title).toBe('Reveal the current page')
        expect(button.textContent).toBe('')
        expect(button.nextElementSibling).toBe(pinButton())
        const icon = button.querySelector('svg')
        expect(icon?.getAttribute('aria-hidden')).toBe('true')
        expect(icon?.getAttribute('stroke')).toBe('currentColor')
    })

    test('is hidden on a page that is not in the tree', async () => {
        control().removeAttribute('data-folders-folder')
        control().removeAttribute('data-folders-note')
        const { drawer } = made()
        drawer.open(control())
        await settle()
        expect(revealButton().hidden).toBe(true)
    })

    test('opens the path of the current page again, keeps the folders that the reader opened, and moves the focus to its note', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        row('10 Garden').click()
        row('2 Kitchen').click()
        await settle()
        expect(expanded('10 Garden')).toBe('false')
        revealButton().click()
        await settle()
        expect(expanded('10 Garden')).toBe('true')
        expect(expanded('Beds')).toBe('true')
        expect(expanded('2 Kitchen')).toBe('true')
        const current = dialog().querySelector<HTMLElement>('[aria-current="page"]')
        expect(current?.getAttribute('href')).toBe(canonicalPath(BED_9))
        expect(current?.closest('[role="group"][hidden]')).toBeNull()
        expect(document.activeElement).toBe(current)
        expect(current?.tabIndex).toBe(0)
        expect(dialog().querySelectorAll('[role="tree"] [tabindex="0"]')).toHaveLength(1)
    })

    test('clears a filter that hides the note of the current page, and keeps one that shows it', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        const field = await filterBy('kitchen')
        expect(dialog().querySelector('[aria-current="page"]')).toBeNull()
        revealButton().click()
        await settle()
        expect(field.value).toBe('')
        const current = dialog().querySelector<HTMLElement>('[aria-current="page"]')
        expect(current?.getAttribute('href')).toBe(canonicalPath(BED_9))
        expect(document.activeElement).toBe(current)
        await filterBy('beds')
        revealButton().click()
        await settle()
        expect(field.value).toBe('beds')
        const kept = dialog().querySelector<HTMLElement>('[aria-current="page"]')
        expect(kept?.getAttribute('href')).toBe(canonicalPath(BED_9))
        expect(document.activeElement).toBe(kept)
        expect(dialog().querySelectorAll('.folder-name')[0]?.textContent).toBe('10 Garden')
        expect(dialog().querySelector('[role="status"]')?.textContent).toContain('match')
    })
})

describe('the drawer when things go wrong (issue 211, slice 2)', () => {
    test('has a navigation landmark whose name is not the title of the drawer or of its tree', async () => {
        const { drawer } = made()
        drawer.open(control())
        await settle()
        const nav = dialog().querySelector('nav')
        const names = [
            dialog().getAttribute('aria-label'),
            nav?.getAttribute('aria-label'),
            dialog().querySelector('[role="tree"]')?.getAttribute('aria-label')
        ]
        expect(nav).not.toBeNull()
        expect(new Set(names).size).toBe(3)
        expect(names).not.toContain(null)
    })

    test('tries the folder list again at the next opening when it did not load', async () => {
        files.delete('/-/folders/data.json')
        const { drawer } = made()
        drawer.open(control())
        await settle()
        expect(dialog().querySelector('[role="status"]')?.textContent).toContain('could not load')
        expect(dialog().querySelector('li[aria-expanded]')).toBeNull()
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        files = new Map([
            ...files,
            ['/-/folders/data.json', folderFilesOf(folderTreeOf(NOTES)).listText]
        ])
        drawer.open(control())
        await settle()
        expect(dialog().querySelector('li[aria-expanded]')).not.toBeNull()
        expect(dialog().querySelector('[aria-current="page"]')).not.toBeNull()
    })

    test('gives the focus back to the More button when the Folders button is hidden (a phone)', async () => {
        document.body.insertAdjacentHTML('beforeend', '<button id="more" data-more>More</button>')
        control().setAttribute('data-test-hidden', '')
        const { drawer } = made()
        drawer.open(null)
        await settle()
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        expect(document.activeElement?.id).toBe('more')
    })

    test('gives the focus back to the Folders button, else to the main content, never to the page body', async () => {
        const { drawer } = made()
        drawer.open(null)
        await settle()
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        expect(document.activeElement).toBe(control())
        control().setAttribute('data-test-hidden', '')
        drawer.open(null)
        await settle()
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        expect(document.activeElement?.tagName).toBe('MAIN')
    })

    test('gives no Pin button on the folders page, which has its own tree', async () => {
        document.documentElement.setAttribute('data-folders-page', '')
        const { drawer } = made(wideQuery(true))
        drawer.open(control())
        await settle()
        expect(pinButton().hidden).toBe(true)
    })

    test('keeps a pin for the session when the storage is blocked, and shows it when the window widens again', async () => {
        Object.defineProperty(window, 'localStorage', {
            get: () => {
                throw new Error('denied')
            }
        })
        const { drawer, wide } = made(wideQuery(true))
        drawer.open(control())
        await settle()
        pinButton().click()
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        wide.set(false)
        expect(dialog().open).toBe(false)
        wide.set(true)
        expect(dialog().open).toBe(true)
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        pinButton().click()
        wide.set(false)
        wide.set(true)
        expect(dialog().open).toBe(false)
    })
})

describe('the pin of the drawer on a wide screen (issue 211, slice 2)', () => {
    test('offers the Pin button only on a wide screen', async () => {
        window.localStorage.setItem(PIN_KEY, PIN_OFF)
        const { drawer, wide } = made(wideQuery(false))
        drawer.open(control())
        await settle()
        expect(pinButton().hidden).toBe(true)
        wide.set(true)
        expect(pinButton().hidden).toBe(false)
        expect(pinButton().getAttribute('aria-pressed')).toBe('false')
    })

    test('an open overlay becomes the pinned drawer when the window widens, with the focus kept in it', async () => {
        const { drawer, wide } = made(wideQuery(false))
        drawer.open(control())
        await settle()
        expect(dialog().contains(document.activeElement)).toBe(true)
        wide.set(true)
        expect(dialog().open).toBe(true)
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        expect(document.documentElement.classList.contains('folders-open')).toBe(false)
        expect(pinButton().getAttribute('aria-pressed')).toBe('true')
        expect(dialog().contains(document.activeElement)).toBe(true)
    })

    test('is pinned by default: a window that widens shows it to a reader who never chose (issue 255)', () => {
        const { wide } = made(wideQuery(false))
        expect(shown()).toBe(false)
        wide.set(true)
        expect(dialog().open).toBe(true)
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        expect(pinButton().getAttribute('aria-pressed')).toBe('true')
    })

    test('keeps an unpin for the page when the storage cannot write it', async () => {
        Object.defineProperty(window, 'localStorage', {
            get: () => ({
                getItem: (): null => null,
                setItem: (): never => {
                    throw new Error('full')
                }
            })
        })
        const { drawer, wide } = made(wideQuery(true))
        drawer.showPinned()
        await settle()
        pinButton().click()
        expect(dialog().open).toBe(false)
        wide.set(false)
        wide.set(true)
        expect(dialog().open).toBe(false)
    })

    test('a window that widens shows nothing to a reader who unpinned it (issue 255)', () => {
        window.localStorage.setItem(PIN_KEY, PIN_OFF)
        const { wide } = made(wideQuery(false))
        wide.set(true)
        expect(shown()).toBe(false)
    })

    test('pins the drawer beside the text: stored on the device, kept in the head, open with no backdrop', async () => {
        const { drawer } = made(wideQuery(true))
        drawer.open(control())
        await settle()
        pinButton().click()
        expect(window.localStorage.getItem(PIN_KEY)).toBe(PIN_ON)
        expect(document.documentElement.hasAttribute('data-folders-pinned')).toBe(true)
        expect(dialog().open).toBe(true)
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        expect(document.documentElement.classList.contains('folders-open')).toBe(false)
        expect(pinButton().getAttribute('aria-pressed')).toBe('true')
        expect(dialog().contains(document.activeElement)).toBe(true)
    })

    test('stays open on Escape and on a tap on a note, as a pinned drawer', async () => {
        const { drawer } = made(wideQuery(true))
        drawer.open(control())
        await settle()
        pinButton().click()
        key(dialog(), 'Escape')
        dialog().querySelector<HTMLElement>('a.folder-note')?.click()
        expect(dialog().open).toBe(true)
    })

    test('unpins: keeps "off" on the device, closes the drawer and gives the focus back to its control', async () => {
        const { drawer } = made(wideQuery(true))
        drawer.showPinned()
        await settle()
        pinButton().click()
        expect(window.localStorage.getItem(PIN_KEY)).toBe(PIN_OFF)
        expect(document.documentElement.hasAttribute('data-folders-pinned')).toBe(false)
        expect(dialog().open).toBe(false)
        expect(document.activeElement).toBe(control())
    })

    test('shows the pinned drawer when the page loads, with no opening and no focus taken', async () => {
        window.localStorage.setItem(PIN_KEY, PIN_ON)
        const { drawer } = made(wideQuery(true))
        control().focus()
        drawer.showPinned()
        await settle()
        expect(dialog().open).toBe(true)
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        expect(dialog().querySelector('[aria-current="page"]')).not.toBeNull()
        expect(document.activeElement).toBe(control())
    })

    test('a click on the Folders button of a pinned drawer takes the focus to it, with no overlay', async () => {
        window.localStorage.setItem(PIN_KEY, PIN_ON)
        const { drawer } = made(wideQuery(true))
        drawer.showPinned()
        await settle()
        drawer.open(control())
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
        expect(dialog().contains(document.activeElement)).toBe(true)
        expect(document.documentElement.classList.contains('folders-open')).toBe(false)
    })

    test('hides a pinned drawer on a screen that is not wide any more, and shows it again when it is', async () => {
        window.localStorage.setItem(PIN_KEY, PIN_ON)
        const { drawer, wide } = made(wideQuery(true))
        drawer.showPinned()
        await settle()
        wide.set(false)
        expect(dialog().open).toBe(false)
        // The overlay still opens, as on any narrow screen.
        drawer.open(control())
        await settle()
        expect(dialog().open).toBe(true)
        expect(dialog().hasAttribute('data-pinned')).toBe(false)
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        wide.set(true)
        expect(dialog().open).toBe(true)
        expect(dialog().hasAttribute('data-pinned')).toBe(true)
    })
})

describe('the handle that resizes the pinned drawer (issue 292)', () => {
    function handle(): HTMLElement {
        const found = dialog().querySelector<HTMLElement>('[role="separator"]')
        if (found === null) throw new Error('no handle')
        return found
    }

    test('shows on the right edge of a pinned drawer only, for the panel of the drawer', async () => {
        const { drawer, wide } = made(wideQuery(true))
        drawer.showPinned()
        await settle()
        expect(handle().hidden).toBe(false)
        expect(handle().previousElementSibling?.classList.contains('folders-panel')).toBe(true)
        const panel = dialog().querySelector('.folders-panel')
        expect(panel?.id).not.toBe('')
        expect(handle().getAttribute('aria-controls')).toBe(panel?.id ?? '')
        // The overlay of a narrower screen has no handle.
        wide.set(false)
        drawer.open(control())
        await settle()
        expect(dialog().open).toBe(true)
        expect(handle().hidden).toBe(true)
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        wide.set(true)
        expect(handle().hidden).toBe(false)
        pinButton().click()
        expect(handle().hidden).toBe(true)
    })

    test('has no handle in the overlay of a phone, nor on the folders page', async () => {
        const { drawer } = made(wideQuery(false), true)
        drawer.open(control())
        await settle()
        expect(handle().hidden).toBe(true)
        dialog().remove()
        document.documentElement.setAttribute('data-folders-page', '')
        const own = made(wideQuery(true))
        own.drawer.open(control())
        await settle()
        expect(handle().hidden).toBe(true)
    })

    test('a window that resizes clamps the width that the handle shows', async () => {
        let screen = 120
        window.localStorage.setItem(WIDTH_KEY, '30')
        const drawer = createDrawer(document, {
            load,
            wide: wideQuery(true),
            measure: () => ({ screen: screen * 16, rem: 16 })
        })
        drawer.showPinned()
        await settle()
        expect(handle().getAttribute('aria-valuenow')).toBe('30')
        screen = 108
        window.dispatchEvent(new window.Event('resize'))
        expect(handle().getAttribute('aria-valuenow')).toBe('22')
        expect(handle().getAttribute('aria-valuemax')).toBe('22')
    })
})

// Issue 253: on a phone the drawer fills the screen, and Back closes it. Opening adds one entry
// to the history; Close and Escape remove it, so the history does not fill with dead entries.
describe('the drawer of the folders and the history of a phone (issue 253)', () => {
    const history = (): History => window.history

    test('adds one entry when it opens, and its close button removes it', async () => {
        const { drawer } = made(wideQuery(false), true)
        const before = history().length
        drawer.open(control())
        await settle()
        expect(history().length).toBe(before + 1)
        expect(history().state).not.toBeNull()
        dialog().querySelector<HTMLElement>('[data-folders-close]')?.click()
        await settle()
        expect(dialog().open).toBe(false)
        expect(history().state).toBeNull()
        expect(document.activeElement).toBe(control())
    })

    test('Escape removes its entry', async () => {
        const { drawer } = made(wideQuery(false), true)
        drawer.open(control())
        await settle()
        key(dialog(), 'Escape')
        await settle()
        expect(dialog().open).toBe(false)
        expect(history().state).toBeNull()
    })

    test('Back closes it and gives the focus back to its control', async () => {
        const { drawer } = made(wideQuery(false), true)
        drawer.open(control())
        await settle()
        history().back()
        await settle()
        expect(dialog().open).toBe(false)
        expect(document.documentElement.classList.contains('folders-open')).toBe(false)
        expect(document.activeElement).toBe(control())
        // It opens again, with its entry again.
        drawer.open(control())
        await settle()
        expect(dialog().open).toBe(true)
        expect(history().state).not.toBeNull()
    })

    test('a tap on a note opens it in place of its entry: Back from there leads to the page', async () => {
        const { drawer, replaced } = made(wideQuery(false), true)
        drawer.open(control())
        await settle()
        const link = dialog().querySelector<HTMLAnchorElement>('a.folder-note')
        if (link === null) throw new Error('no note')
        const event = new window.MouseEvent('click', { bubbles: true, cancelable: true })
        link.dispatchEvent(event as unknown as Event)
        expect(event.defaultPrevented).toBe(true)
        expect(dialog().open).toBe(false)
        expect(replaced).toEqual([link.href])
        expect(history().state).toBeNull()
    })

    test('adds no entry above the small breakpoint: a tablet and a desktop do not change', async () => {
        const { drawer } = made()
        const before = history().length
        drawer.open(control())
        await settle()
        expect(history().length).toBe(before)
        expect(history().state).toBeNull()
    })
})
