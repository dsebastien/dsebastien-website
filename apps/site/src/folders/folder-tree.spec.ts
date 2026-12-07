import { describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import { filteredTree, folderTreeFrom, notesOf, type FolderEntry } from './folder-format.ts'
import { folderTreeOf, folderTreeText } from './folder-tree.ts'

// The data of the folder tree (issue 205, NAV-15): the folders of the
// published notes only, each with its number of notes, sorted for a reader.

/** A published note of an invented vault, with its canonical path. */
function note(
    vaultPath: string,
    title?: string
): { vaultPath: string; path: string; title: string } {
    const name = vaultPath.slice(vaultPath.lastIndexOf('/') + 1).replace(/\.md$/u, '')
    return { vaultPath, path: canonicalPath(vaultPath), title: title ?? name }
}

const NOTES = [
    note('Welcome.md'),
    note('10 Garden/Rain barrel.md'),
    note('10 Garden/Compost.md'),
    note('10 Garden/Beds/Bed 10.md'),
    note('10 Garden/Beds/Bed 9.md'),
    note('10 Garden/Beds/bed 2.md'),
    note('2 Kitchen/Soup.md', 'Pumpkin soup'),
    note('2 Kitchen/Drafts/Deep/Bread.md'),
    note('Émile/Letters.md')
]

/** The names of the folders of an entry, as the tree shows them. */
function names(entry: FolderEntry): string[] {
    return entry[2].map((folder) => folder[0])
}

/** The sub-folder of an entry by its name. */
function folder(entry: FolderEntry | undefined, name: string): FolderEntry | undefined {
    return entry?.[2].find((inside) => inside[0] === name)
}

describe('the data of the folder tree', () => {
    test('counts every note of a folder and of the folders under it', () => {
        const tree = folderTreeOf(NOTES)
        expect(tree.notes).toBe(NOTES.length)
        expect(tree.root[1]).toBe(NOTES.length)
        expect(folder(tree.root, '10 Garden')?.[1]).toBe(5)
        expect(folder(folder(tree.root, '10 Garden'), 'Beds')?.[1]).toBe(3)
        expect(folder(tree.root, '2 Kitchen')?.[1]).toBe(2)
    })

    test('counts the folders that it holds', () => {
        // 10 Garden, Beds, 2 Kitchen, Drafts, Deep, Émile.
        expect(folderTreeOf(NOTES).folders).toBe(6)
    })

    test('sorts the folders and the notes by number and by letter, not by code point', () => {
        const tree = folderTreeOf(NOTES)
        // "2 Kitchen" before "10 Garden"; "Émile" with the E, not after Z.
        expect(names(tree.root)).toEqual(['2 Kitchen', '10 Garden', 'Émile'])
        const beds = folder(folder(tree.root, '10 Garden'), 'Beds')
        expect(notesOf('10 Garden/Beds', beds ?? ['', 0, [], []]).map((one) => one.title)).toEqual([
            'bed 2',
            'Bed 9',
            'Bed 10'
        ])
    })

    test('has no folder that holds no published note', () => {
        const tree = folderTreeOf(NOTES)
        const empty: string[] = []
        const walk = (entry: FolderEntry, path: string): void => {
            for (const inside of entry[2]) {
                if (inside[1] === 0) empty.push(`${path}/${inside[0]}`)
                walk(inside, `${path}/${inside[0]}`)
            }
        }
        walk(tree.root, '')
        expect(empty).toEqual([])
        // A folder that holds only a folder with notes is in the tree, with their count.
        const drafts = folder(folder(tree.root, '2 Kitchen'), 'Drafts')
        expect(drafts?.[1]).toBe(1)
        expect(drafts?.[3]).toEqual([])
    })

    test('gives each note its canonical path and its display title', () => {
        const all: { title: string; path: string }[] = []
        const walk = (entry: FolderEntry, path: string): void => {
            all.push(...notesOf(path, entry))
            for (const inside of entry[2]) {
                walk(inside, path === '' ? inside[0] : `${path}/${inside[0]}`)
            }
        }
        walk(folderTreeOf(NOTES).root, '')
        expect(all.map((one) => one.path).sort()).toEqual(NOTES.map((one) => one.path).sort())
        expect(all).toContainEqual({
            title: 'Pumpkin soup',
            path: canonicalPath('2 Kitchen/Soup.md')
        })
    })

    test('keeps the path of a note whose path does not follow from its folder and its name', () => {
        const odd = { vaultPath: '10 Garden/Odd.md', path: '/10+Garden/Odd-1', title: 'Odd' }
        const tree = folderTreeOf([odd])
        expect(notesOf('10 Garden', folder(tree.root, '10 Garden') ?? ['', 0, [], []])).toEqual([
            { title: 'Odd', path: '/10+Garden/Odd-1' }
        ])
    })

    test('is the same text for the same notes in any order, and reads back', () => {
        const one = folderTreeText(folderTreeOf(NOTES))
        const two = folderTreeText(folderTreeOf([...NOTES].reverse()))
        expect(two).toBe(one)
        expect(folderTreeFrom(JSON.parse(one))).toEqual(folderTreeOf(NOTES))
    })

    test('refuses a file of another form', () => {
        expect(() => folderTreeFrom({ version: 2 })).toThrow()
        expect(() => folderTreeFrom({ version: 1, notes: 1, folders: 0, root: ['', 1] })).toThrow()
        expect(() => folderTreeFrom(null)).toThrow()
    })
})

describe('the filter of the folder tree', () => {
    const root = folderTreeOf(NOTES).root

    test('keeps the notes whose titles hold the words, in their folders, with the count of the matches', () => {
        const kept = filteredTree(root, 'bed')
        expect(kept?.[1]).toBe(3)
        expect(names(kept ?? root)).toEqual(['10 Garden'])
        expect(folder(kept, '10 Garden')?.[3]).toEqual([])
        expect(folder(folder(kept, '10 Garden'), 'Beds')?.[1]).toBe(3)
    })

    test('ignores the letter case and the accents', () => {
        expect(filteredTree(root, 'PUMPKIN')?.[1]).toBe(1)
        expect(filteredTree(root, 'emile')?.[1]).toBe(1)
    })

    test('keeps a whole folder whose name matches', () => {
        const kept = filteredTree(root, 'kitchen')
        expect(folder(kept, '2 Kitchen')?.[1]).toBe(2)
    })

    test('gives nothing when nothing matches, and the whole tree for no words', () => {
        expect(filteredTree(root, 'zebra')).toBeUndefined()
        expect(filteredTree(root, '  ')).toBe(root)
    })
})
