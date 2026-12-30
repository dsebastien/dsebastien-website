import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import { Window } from 'happy-dom'
import { titleFilesOf } from '../search/title-files.ts'
import { titleIndexOf } from '../search/titles.ts'
import { folderFilesOf, folderTreeOf } from './folder-tree.ts'
import { startFoldersPage } from './folders-page.ts'

// The script of the folder tree page with the split data (issue 211): a DOM
// test of what it loads and when. The page loads the folder list, then the
// notes of a folder only when the reader opens it; the filter reads the
// names of the folders, and the title index of the search for the titles of
// the notes (issue 293), as the drawer does.

function note(vaultPath: string): { vaultPath: string; path: string; title: string } {
    const name = vaultPath.slice(vaultPath.lastIndexOf('/') + 1).replace(/\.md$/u, '')
    return { vaultPath, path: canonicalPath(vaultPath), title: name }
}

const NOTES = [
    note('Welcome.md'),
    note('10 Garden/Rain barrel.md'),
    note('10 Garden/Compost.md'),
    note('10 Garden/Beds/Bed 9.md'),
    note('10 Garden/Beds/Bed 10.md'),
    note('2 Kitchen/Drafts/Bread.md')
]

const PAGE = `
    <section data-folders data-folders-data="/-/folders/data.json">
        <div hidden data-folders-ready><input type="search" data-folders-filter /></div>
        <p role="status" data-folders-status></p>
        <ul role="tree" hidden data-folders-tree></ul>
    </section>`

let window: Window
let document: Document
let loaded: string[]
let files: Map<string, string>
const GLOBALS = ['Element', 'HTMLElement', 'HTMLAnchorElement'] as const

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/-/folders' })
    document = window.document as unknown as Document
    document.body.innerHTML = PAGE
    for (const name of GLOBALS) {
        Object.assign(globalThis, { [name]: window[name] })
    }
    const built = folderFilesOf(folderTreeOf(NOTES))
    files = new Map([
        ['/-/folders/data.json', built.listText],
        ...built.notes.map((one): [string, string] => [
            `/-/folders/${String(one.file)}.json`,
            one.text
        ])
    ])
    const titles = titleFilesOf(
        titleIndexOf(NOTES.map((one) => ({ ...one, aliases: [], type: '' })))
    )
    files.set('/-/search/titles.json', titles.keys)
    for (const [name, text] of titles.parts) files.set(`/-/search/titles/${name}.json`, text)
    loaded = []
})

afterEach(async () => {
    for (const name of GLOBALS) {
        Reflect.deleteProperty(globalThis, name)
    }
    await window.happyDOM.close()
})

/** The files of the built tree, and the paths that the page asked for. */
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

function tree(): HTMLElement {
    const element = document.querySelector<HTMLElement>('[data-folders-tree]')
    if (element === null) throw new Error('no tree')
    return element
}

function folderItem(name: string): HTMLElement {
    for (const item of tree().querySelectorAll<HTMLElement>('li[aria-expanded]')) {
        if (item.querySelector(':scope > .folder-row .folder-name')?.textContent === name) {
            return item
        }
    }
    throw new Error(`no folder ${name}`)
}

function click(item: HTMLElement): void {
    item.querySelector<HTMLElement>(':scope > .folder-row')?.click()
}

function notesIn(item: HTMLElement): string[] {
    return [
        ...item.querySelectorAll<HTMLAnchorElement>(':scope > [role="group"] .folder-note')
    ].map((link) => link.getAttribute('href') ?? '')
}

function status(): string {
    return document.querySelector('[data-folders-status]')?.textContent ?? ''
}

describe('the folders page with the split data (issue 211)', () => {
    test('loads the folder list and the notes at the root, and no other notes', async () => {
        await startFoldersPage(document, load)
        await settle()
        expect(loaded).toEqual(['/-/folders/data.json', '/-/folders/0.json'])
        const rows = [...tree().querySelectorAll(':scope > li')].map((item) =>
            item.textContent.trim()
        )
        // The name for a screen reader starts with the visible text (WCAG 2.5.3, issue 297).
        expect(folderItem('10 Garden').getAttribute('aria-label')).toBe('10 Garden 4 notes')
        expect(rows).toEqual(['2 Kitchen 1', '10 Garden 4', 'Welcome'])
    })

    test('loads the notes of a folder when it opens, one time', async () => {
        await startFoldersPage(document, load)
        await settle()
        const garden = folderItem('10 Garden')
        click(garden)
        await settle()
        expect(loaded.at(-1)).toBe('/-/folders/3.json')
        expect(notesIn(garden)).toEqual([
            canonicalPath('10 Garden/Compost.md'),
            canonicalPath('10 Garden/Rain barrel.md')
        ])
        click(garden)
        click(garden)
        await settle()
        expect(loaded.filter((path) => path === '/-/folders/3.json')).toHaveLength(1)
        // A folder with no notes of its own loads nothing.
        click(folderItem('2 Kitchen'))
        await settle()
        expect(loaded).not.toContain('/-/folders/1.json')
    })

    test('keeps the keys of the tree: Right opens a folder, Down goes to its rows', async () => {
        await startFoldersPage(document, load)
        await settle()
        const garden = folderItem('10 Garden')
        garden.focus()
        const key = (name: string): void => {
            const target = document.activeElement ?? garden
            target.dispatchEvent(
                new window.KeyboardEvent('keydown', {
                    key: name,
                    bubbles: true
                }) as unknown as Event
            )
        }
        key('ArrowRight')
        await settle()
        expect(garden.getAttribute('aria-expanded')).toBe('true')
        key('ArrowRight')
        expect(document.activeElement).toBe(folderItem('Beds'))
        key('ArrowDown')
        expect(document.activeElement?.getAttribute('href')).toBe(
            canonicalPath('10 Garden/Compost.md')
        )
    })

    test('filters by the names of the folders, and opens only the way to them', async () => {
        await startFoldersPage(document, load)
        await settle()
        const before = loaded.length
        const field = document.querySelector<HTMLInputElement>('[data-folders-filter]')
        if (field === null) throw new Error('no filter')
        field.value = 'beds'
        field.dispatchEvent(new window.Event('input') as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 200))
        await settle()
        // No file of notes: the keys of the title index and one part (issue 293).
        const added = loaded.slice(before)
        expect(added[0]).toBe('/-/search/titles.json')
        expect(added).toHaveLength(2)
        expect(added.filter((path) => path.startsWith('/-/folders/'))).toEqual([])
        const garden = folderItem('10 Garden')
        expect(garden.getAttribute('aria-expanded')).toBe('true')
        expect(notesIn(garden)).toEqual([])
        expect(folderItem('Beds').getAttribute('aria-expanded')).toBe('false')
        expect(status()).toBe('1 folder matches.')
        click(folderItem('Beds'))
        await settle()
        expect(notesIn(folderItem('Beds'))).toHaveLength(2)
    })

    test('finds a note by its title as the drawer does (issue 293)', async () => {
        await startFoldersPage(document, load)
        await settle()
        const field = document.querySelector<HTMLInputElement>('[data-folders-filter]')
        if (field === null) throw new Error('no filter')
        field.value = 'garden compost'
        field.dispatchEvent(new window.Event('input') as unknown as Event)
        await new Promise((resolve) => setTimeout(resolve, 200))
        await settle()
        const garden = folderItem('10 Garden')
        expect(garden.getAttribute('aria-expanded')).toBe('true')
        expect(notesIn(garden)).toEqual([canonicalPath('10 Garden/Compost.md')])
        expect(garden.querySelector('a.folder-match')?.textContent).toBe('Compost')
        expect(status()).toBe('1 note matches.')
    })

    test('asks for a reload when the notes of a folder belong to another list', async () => {
        await startFoldersPage(document, load)
        await settle()
        files.set('/-/folders/3.json', JSON.stringify({ key: 'another', notes: ['Odd'] }))
        const garden = folderItem('10 Garden')
        click(garden)
        await settle()
        expect(notesIn(garden)).toEqual([])
        expect(garden.textContent).toContain('Reload the page')
    })

    test('says so when the notes of a folder do not load', async () => {
        await startFoldersPage(document, load)
        await settle()
        files.delete('/-/folders/3.json')
        const garden = folderItem('10 Garden')
        click(garden)
        await settle()
        expect(garden.textContent).toContain('could not load')
    })
})
