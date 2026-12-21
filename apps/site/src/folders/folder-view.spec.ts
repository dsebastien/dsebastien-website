import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import { Window } from 'happy-dom'
import { titleFilesOf } from '../search/title-files.ts'
import { titleIndexOf } from '../search/titles.ts'
import { folderFilesOf, folderTreeOf } from './folder-tree.ts'
import { TITLES_FOLDER } from '../search/paths.ts'
import { mountFolderTree, NOTES_SHOWN, TITLE_INDEX, type FolderTreeHere } from './folder-view.ts'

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
    note('2 Kitchen/Drafts/Garden herbs.md'),
    ...MANY
]

/** The files of the title index of the search for these notes (issue 293), by their paths. */
function titleFiles(): [string, string][] {
    const files = titleFilesOf(
        titleIndexOf(NOTES.map((one) => ({ ...one, aliases: [], type: '' })))
    )
    return [
        ['/-/search/titles.json', files.keys],
        ...[...files.parts].map(([name, text]): [string, string] => [
            `/-/search/titles/${name}.json`,
            text
        ])
    ]
}

const PARTS = `
    <div data-ready hidden><input type="search" data-filter /></div>
    <p role="status" data-status></p>
    <ul role="tree" hidden data-tree></ul>`

let window: Window
let document: Document
let loaded: string[]
let files: Map<string, string>
/** When set, the parts of the title index wait for it. */
let gate: Promise<void> | undefined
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
        ]),
        ...titleFiles()
    ])
    loaded = []
    gate = undefined
})

afterEach(async () => {
    for (const name of GLOBALS) Reflect.deleteProperty(globalThis, name)
    await window.happyDOM.close()
})

async function load(path: string): Promise<Response> {
    loaded.push(path)
    if (gate !== undefined && path.startsWith('/-/search/titles/')) await gate
    const text = files.get(path)
    return text === undefined ? new Response('', { status: 404 }) : new Response(text)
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

describe('the filter finds notes by their titles (issue 293)', () => {
    const status = (): string => parts().status?.textContent ?? ''
    const matchesShown = (): string[] =>
        [...document.querySelectorAll('a.folder-match')].map((one) => one.textContent)
    const titleLoads = (): string[] => loaded.filter((path) => path.startsWith('/-/search/'))

    test('opens the folders above a note whose path and title hold the words, and marks it', async () => {
        await mount()
        const before = loaded.length
        await typeFilter('KITCHEN bread')
        expect(folderItem('2 Kitchen').getAttribute('aria-expanded')).toBe('true')
        expect(folderItem('Drafts').getAttribute('aria-expanded')).toBe('true')
        const found = document.querySelectorAll<HTMLAnchorElement>('a.folder-match')
        expect(found).toHaveLength(1)
        expect(found[0]?.textContent).toBe('Bread')
        expect(found[0]?.getAttribute('href')).toBe(canonicalPath('2 Kitchen/Drafts/Bread.md'))
        expect(found[0]?.getAttribute('role')).toBe('treeitem')
        expect(found[0]?.closest('li[aria-expanded]')).toBe(folderItem('Drafts'))
        // The other notes of the folder are not there: only the notes that match.
        expect(document.querySelectorAll('a.folder-note')).toHaveLength(1)
        expect(status()).toBe('1 note matches.')
        // The keys file and one part of the title index, and no file of the notes of a folder.
        const added = loaded.slice(before)
        expect(added[0]).toBe('/-/search/titles.json')
        expect(added).toHaveLength(2)
        expect(added[1]).toMatch(/^\/-\/search\/titles\/[0-9a-f]+\.[0-9a-f]{8}\.json$/u)
    })

    test('reads the title index at the path of the search, which the palette reads', () => {
        expect(TITLE_INDEX).toBe(TITLES_FOLDER)
    })

    test('reads the keys again when a new publication renamed the part', async () => {
        await mount()
        const part = [...files.keys()].find((path) => path.startsWith('/-/search/titles/'))
        await typeFilter('bread')
        expect(matchesShown()).toEqual(['Bread'])
        // A new build: every part has another name, and the old ones are gone.
        const renamed = new Map(
            [...files].map(([path, text]): [string, string] =>
                path.startsWith('/-/search/titles/')
                    ? [path.replace(/\.(\w+)\.json$/u, '.0$1.json'), text]
                    : [path, text]
            )
        )
        const keys = JSON.parse(renamed.get('/-/search/titles.json') ?? '{}') as {
            parts: Record<string, string>
        }
        for (const key of Object.keys(keys.parts)) keys.parts[key] = `0${keys.parts[key] ?? ''}`
        renamed.set('/-/search/titles.json', JSON.stringify(keys))
        files = renamed
        expect(part).toBeDefined()
        // The old name of the part answers 404: the keys load again, then the new part.
        await typeFilter('herbs')
        expect(matchesShown()).toEqual(['Garden herbs'])
        expect(titleLoads().filter((path) => path === '/-/search/titles.json')).toHaveLength(2)
    })

    test('loads no title file for a query of one letter, and the keys file one time', async () => {
        await mount()
        await typeFilter('b')
        expect(titleLoads()).toEqual([])
        await typeFilter('bread')
        await typeFilter('herbs')
        await typeFilter('bread')
        expect(titleLoads().filter((path) => path === '/-/search/titles.json')).toHaveLength(1)
        expect(matchesShown()).toEqual(['Bread'])
    })

    test('shows the folders that match first, then adds the notes, and counts both', async () => {
        await mount()
        let open = (): void => undefined
        gate = new Promise((resolve) => {
            open = resolve
        })
        await typeFilter('garden')
        expect(folderItem('10 Garden').getAttribute('aria-expanded')).toBe('false')
        expect(matchesShown()).toEqual([])
        expect(status()).toBe('1 folder matches. Looking for the notes…')
        open()
        await settle()
        expect(matchesShown()).toEqual(['Garden herbs'])
        expect(folderItem('10 Garden').getAttribute('aria-expanded')).toBe('false')
        expect(status()).toBe('1 folder and 1 note match.')
    })

    test('keeps the folders that match when the titles do not load, says it plainly, and tries again', async () => {
        const kept = files
        files = new Map([...files].filter(([path]) => !path.startsWith('/-/search/')))
        await mount()
        await typeFilter('garden')
        expect(folderItem('10 Garden')).toBeDefined()
        expect(status()).toBe('1 folder matches. The titles of the notes could not load.')
        await typeFilter('bread')
        expect(parts().tree.hidden).toBe(true)
        expect(status()).toBe('No folder matches. The titles of the notes could not load.')
        files = kept
        await typeFilter('bread herbs')
        expect(status()).toBe('No folder and no note match.')
        await typeFilter('bread')
        expect(matchesShown()).toEqual(['Bread'])
    })

    test('marks the note of the current page among the notes found, and reveals it with the filter kept', async () => {
        const bread = '2 Kitchen/Drafts/Bread.md'
        const reveal = document.createElement('button')
        document.body.append(reveal)
        await mountFolderTree(
            document,
            { ...parts(), reveal },
            {
                listPath: '/-/folders/data.json',
                load,
                here: { folder: '2 Kitchen/Drafts', note: canonicalPath(bread) }
            }
        )
        await settle()
        await typeFilter('bread')
        const current = document.querySelector<HTMLElement>('a.folder-match[aria-current="page"]')
        expect(current?.textContent).toBe('Bread')
        const before = loaded.length
        reveal.click()
        await settle()
        expect(parts().filter.value).toBe('bread')
        expect(document.activeElement).toBe(current)
        expect(loaded).toHaveLength(before)
    })
})
