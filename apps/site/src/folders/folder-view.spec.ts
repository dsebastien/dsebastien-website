import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import { Window } from 'happy-dom'
import { folderFilesOf, folderTreeOf } from './folder-tree.ts'
import { mountFolderTree, NOTES_SHOWN, type FolderTreeHere } from './folder-view.ts'

// The tree of the folders as the drawer shows it (issue 211, slice 2): the
// same tree as the folders page, opened at the folder of the current note,
// with its path open and the note marked.

function note(vaultPath: string): { vaultPath: string; path: string; title: string } {
    const name = vaultPath.slice(vaultPath.lastIndexOf('/') + 1).replace(/\.md$/u, '')
    return { vaultPath, path: canonicalPath(vaultPath), title: name }
}

const BED_9 = '10 Garden/Beds/Bed 9.md'
const MANY = Array.from({ length: NOTES_SHOWN + 50 }, (_, at) =>
    note(`20 Library/Book ${String(at + 100)}.md`)
)
const NOTES = [
    note('Welcome.md'),
    note('10 Garden/Rain barrel.md'),
    note('10 Garden/Compost.md'),
    note(BED_9),
    note('10 Garden/Beds/Bed 10.md'),
    note('2 Kitchen/Drafts/Bread.md'),
    ...MANY
]

const PARTS = `
    <div data-ready hidden><input type="search" data-filter /></div>
    <p role="status" data-status></p>
    <ul role="tree" hidden data-tree></ul>`

let window: Window
let document: Document
let loaded: string[]
let files: Map<string, string>
const GLOBALS = ['Element', 'HTMLElement', 'HTMLAnchorElement'] as const

beforeEach(() => {
    window = new Window({ url: 'https://notes.dsebastien.net/10+Garden/Beds/Bed+9' })
    document = window.document as unknown as Document
    document.body.innerHTML = PARTS
    for (const name of GLOBALS) Object.assign(globalThis, { [name]: window[name] })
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

function parts(): Parameters<typeof mountFolderTree>[1] {
    const tree = document.querySelector<HTMLUListElement>('[data-tree]')
    const ready = document.querySelector<HTMLElement>('[data-ready]')
    const filter = document.querySelector<HTMLInputElement>('[data-filter]')
    const status = document.querySelector<HTMLElement>('[data-status]')
    if (tree === null || ready === null || filter === null || status === null) {
        throw new Error('the page of the test is incomplete')
    }
    return { tree, ready, filter, status }
}

async function mount(here?: FolderTreeHere): Promise<void> {
    await mountFolderTree(document, parts(), {
        listPath: '/-/folders/data.json',
        load,
        ...(here === undefined ? {} : { here })
    })
    await settle()
}

function folderItem(name: string): HTMLElement {
    for (const item of document.querySelectorAll<HTMLElement>('li[aria-expanded]')) {
        if (item.querySelector(':scope > .folder-row .folder-name')?.textContent === name) {
            return item
        }
    }
    throw new Error(`no folder ${name}`)
}

async function typeFilter(text: string): Promise<void> {
    const field = parts().filter
    field.value = text
    field.dispatchEvent(new window.Event('input') as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 200))
    await settle()
}

describe('the folder tree at the current note (issue 211, slice 2)', () => {
    test('opens the folders of the path of the note and marks the note, loading one file per folder of the path', async () => {
        await mount({ folder: '10 Garden/Beds', note: canonicalPath(BED_9) })
        expect(folderItem('10 Garden').getAttribute('aria-expanded')).toBe('true')
        expect(folderItem('Beds').getAttribute('aria-expanded')).toBe('true')
        expect(folderItem('2 Kitchen').getAttribute('aria-expanded')).toBe('false')
        const current = document.querySelectorAll('[aria-current="page"]')
        expect(current).toHaveLength(1)
        expect(current[0]?.getAttribute('href')).toBe(canonicalPath(BED_9))
        expect(current[0]?.textContent).toBe('Bed 9')
        // The list, the notes at the root, the notes of the garden and of the beds: nothing else.
        expect(loaded).toHaveLength(4)
        expect(loaded).not.toContain('/-/folders/1.json')
    })

    test('shows the current note even when it is past the first notes of its folder', async () => {
        const last = MANY[MANY.length - 1]
        if (last === undefined) throw new Error('no note')
        await mount({ folder: '20 Library', note: last.path })
        const current = document.querySelector('[aria-current="page"]')
        expect(current?.textContent).toBe(last.title)
        expect(folderItem('20 Library').querySelector('[data-more]')).toBeNull()
    })

    test('opens as deep as the list goes when the folder of the note is not in it', async () => {
        await mount({ folder: '10 Garden/Gone/Deeper', note: '/10+Garden/Gone/Deeper/Lost' })
        expect(folderItem('10 Garden').getAttribute('aria-expanded')).toBe('true')
        expect(document.querySelector('[aria-current="page"]')).toBeNull()
    })

    test('opens at the top level when the page has no folder', async () => {
        await mount()
        for (const item of document.querySelectorAll('li[aria-expanded]')) {
            expect(item.getAttribute('aria-expanded')).toBe('false')
        }
        expect(loaded).toEqual(['/-/folders/data.json', '/-/folders/0.json'])
    })

    test('marks a note at the root of the vault', async () => {
        await mount({ folder: '', note: canonicalPath('Welcome.md') })
        expect(document.querySelector('[aria-current="page"]')?.textContent).toBe('Welcome')
    })

    test('opens the path again when the filter is cleared', async () => {
        await mount({ folder: '10 Garden/Beds', note: canonicalPath(BED_9) })
        await typeFilter('kitchen')
        expect(document.querySelector('[aria-current="page"]')).toBeNull()
        await typeFilter('')
        expect(folderItem('Beds').getAttribute('aria-expanded')).toBe('true')
        expect(document.querySelector('[aria-current="page"]')?.textContent).toBe('Bed 9')
    })
})
