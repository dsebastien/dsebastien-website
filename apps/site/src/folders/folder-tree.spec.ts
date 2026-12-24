import { describe, expect, test } from 'bun:test'
import { canonicalPath } from '@dsebastien-website/resolver'
import {
    filteredTree,
    folderListFrom,
    folderNodesOf,
    folderNotesFile,
    folderNotesFrom,
    folderPathIn,
    notesOf,
    titleKeysFrom,
    titlePartFile,
    titlePartOf,
    titleQueryOf,
    titleRowsFrom,
    type FolderNode
} from './folder-format.ts'
import { folderFilesOf, folderTreeOf, type FolderEntry } from './folder-tree.ts'
import { titleFilesOf } from '../search/title-files.ts'
import { partFileName, partOf, titleIndexOf, type TitleRow } from '../search/titles.ts'

// The data of the folder tree (issue 205, NAV-15): the folders of the
// published notes only, each with its number of notes, sorted for a reader.
// Issue 211: a list of the folders with no note, and the notes of each
// folder in a file of their own, which the page loads when a folder opens.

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

/** The sub-folder of a node by its name. */
function node(entry: FolderNode | undefined, name: string): FolderNode | undefined {
    return entry?.folders.find((inside) => inside.name === name)
}

/** Every folder of a node, the node first, in the order of the page. */
function everyNode(root: FolderNode): FolderNode[] {
    return [root, ...root.folders.flatMap(everyNode)]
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
        expect(notesOf('10 Garden/Beds', beds?.[3] ?? []).map((one) => one.title)).toEqual([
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

    test('keeps the path of a note whose path does not follow from its folder and its name', () => {
        const odd = { vaultPath: '10 Garden/Odd.md', path: '/10+Garden/Odd-1', title: 'Odd' }
        const tree = folderTreeOf([odd])
        expect(notesOf('10 Garden', folder(tree.root, '10 Garden')?.[3] ?? [])).toEqual([
            { title: 'Odd', path: '/10+Garden/Odd-1' }
        ])
    })
})

describe('the files of the folder tree (issue 211)', () => {
    const files = folderFilesOf(folderTreeOf(NOTES))
    const root = folderNodesOf(files.list.root)

    test('the list holds every folder with its count and no note', () => {
        const list = folderListFrom(JSON.parse(files.listText))
        expect(list).toEqual(files.list)
        expect(list.notes).toBe(NOTES.length)
        expect(list.folders).toBe(6)
        expect(root.count).toBe(NOTES.length)
        expect(node(root, '10 Garden')?.count).toBe(5)
        expect(node(node(root, '10 Garden'), 'Beds')?.count).toBe(3)
        expect(root.folders.map((one) => one.name)).toEqual(['2 Kitchen', '10 Garden', 'Émile'])
        for (const one of NOTES) {
            expect(files.listText).not.toContain(one.title)
        }
    })

    test('gives each folder its path, its own notes and its number in the order of the page', () => {
        const all = everyNode(root)
        expect(all.map((one) => one.file)).toEqual(all.map((_, at) => at))
        expect(all.map((one) => one.path)).toEqual([
            '',
            '2 Kitchen',
            '2 Kitchen/Drafts',
            '2 Kitchen/Drafts/Deep',
            '10 Garden',
            '10 Garden/Beds',
            'Émile'
        ])
        expect(all.map((one) => one.own)).toEqual([1, 1, 0, 1, 2, 3, 1])
    })

    test('writes the notes of each folder with notes of its own in a file named by its number', () => {
        const withNotes = everyNode(root).filter((one) => one.own > 0)
        expect(files.notes.map((one) => one.file)).toEqual(withNotes.map((one) => one.file))
        const all: { title: string; path: string }[] = []
        for (const one of withNotes) {
            const text = files.notes.find((file) => file.file === one.file)?.text ?? ''
            const data = folderNotesFrom(JSON.parse(text))
            expect(data.key).toBe(files.list.key)
            expect(data.notes).toHaveLength(one.own)
            all.push(...notesOf(one.path, data.notes))
        }
        expect(all.map((one) => one.path).sort()).toEqual(NOTES.map((one) => one.path).sort())
        expect(all).toContainEqual({
            title: 'Pumpkin soup',
            path: canonicalPath('2 Kitchen/Soup.md')
        })
        expect(folderNotesFile(12)).toBe('12.json')
    })

    test('is the same text for the same notes in any order, and a new key for other folders', () => {
        const again = folderFilesOf(folderTreeOf([...NOTES].reverse()))
        expect(again.listText).toBe(files.listText)
        expect(again.notes).toEqual(files.notes)
        const other = folderFilesOf(folderTreeOf([...NOTES, note('30 Shed/Tools.md')]))
        expect(other.list.key).not.toBe(files.list.key)
        expect(files.list.key).toMatch(/^[0-9a-f]{12}$/u)
    })

    test('refuses a file of another form', () => {
        expect(() => folderListFrom({ version: 1 })).toThrow()
        expect(() =>
            folderListFrom({ version: 2, key: 'a', notes: 1, folders: 0, root: ['', 1, [], []] })
        ).toThrow()
        expect(() => folderListFrom(null)).toThrow()
        expect(() => folderNotesFrom({ key: 'a', notes: [1] })).toThrow()
        expect(() => folderNotesFrom({ notes: [] })).toThrow()
    })
})

describe('the filter of the folder tree', () => {
    const root = folderNodesOf(folderFilesOf(folderTreeOf(NOTES)).list.root)

    test('keeps the whole of each folder whose name holds the words, in its folders', () => {
        const kept = filteredTree(root, 'beds')
        expect(kept?.count).toBe(3)
        expect(kept?.folders.map((one) => one.name)).toEqual(['10 Garden'])
        // The folder above a match shows the way to it, with none of its own notes.
        expect(node(kept, '10 Garden')?.own).toBe(0)
        expect(node(kept, '10 Garden')?.count).toBe(3)
        expect(node(node(kept, '10 Garden'), 'Beds')).toBe(node(node(root, '10 Garden'), 'Beds'))
    })

    test('keeps every folder under a folder that matches', () => {
        const kept = filteredTree(root, 'kitchen')
        expect(node(kept, '2 Kitchen')).toBe(node(root, '2 Kitchen'))
        expect(kept?.count).toBe(2)
    })

    test('ignores the letter case and the accents, and finds no note without the titles', () => {
        expect(filteredTree(root, 'GARDEN')?.count).toBe(5)
        expect(filteredTree(root, 'emile')?.count).toBe(1)
        expect(filteredTree(root, 'pumpkin')).toBeUndefined()
    })

    test('gives nothing when nothing matches, and the whole tree for no words', () => {
        expect(filteredTree(root, 'zebra')).toBeUndefined()
        expect(filteredTree(root, '  ')).toBe(root)
    })

    test('keeps the paths and the numbers of the files', () => {
        const deep = node(node(filteredTree(root, 'deep'), '2 Kitchen'), 'Drafts')
        expect(deep?.path).toBe(folderPathIn('2 Kitchen', 'Drafts'))
        expect(deep?.file).toBe(node(node(root, '2 Kitchen'), 'Drafts')?.file)
    })
})

// Issue 293: the filter also finds a note by its title, from the rows of the
// title index of the search (`[title, canonical path, type]`). A note matches
// when every word is in the names of the folders of its path or in its title,
// and one word at least is in its title.
describe('the filter of the folder tree with the titles of the notes (issue 293)', () => {
    const root = folderNodesOf(folderFilesOf(folderTreeOf(NOTES)).list.root)
    const ROWS: TitleRow[] = NOTES.map((one) => [one.title, one.path, ''])

    test('finds a note by its title, in the folders above it, which show only the notes that match', () => {
        const kept = filteredTree(root, 'PUMPKIN', ROWS)
        expect(kept?.count).toBe(1)
        expect(kept?.folders.map((one) => one.name)).toEqual(['2 Kitchen'])
        const kitchen = node(kept, '2 Kitchen')
        expect(kitchen?.own).toBe(0)
        expect(kitchen?.count).toBe(1)
        expect(kitchen?.found).toEqual([
            { title: 'Pumpkin soup', path: canonicalPath('2 Kitchen/Soup.md') }
        ])
        // A folder of the way holds no folder that has no match under it.
        expect(node(kitchen, 'Drafts')).toBeUndefined()
    })

    test('matches the words across the names of the folders of the path and the title', () => {
        const kept = filteredTree(root, 'garden compost', ROWS)
        expect(node(kept, '10 Garden')?.found?.map((one) => one.title)).toEqual(['Compost'])
        expect(node(kept, '10 Garden')?.count).toBe(1)
        const deep = node(
            node(node(filteredTree(root, 'deep bread', ROWS), '2 Kitchen'), 'Drafts'),
            'Deep'
        )
        expect(deep?.found?.map((one) => one.title)).toEqual(['Bread'])
        expect(deep?.path).toBe('2 Kitchen/Drafts/Deep')
        expect(deep?.file).toBe(node(node(node(root, '2 Kitchen'), 'Drafts'), 'Deep')?.file)
        // The words of the title alone, in any order, and a word inside a word.
        expect(node(filteredTree(root, 'soup umpk', ROWS), '2 Kitchen')?.found).toHaveLength(1)
    })

    test('needs one word of the query in the title of a note', () => {
        // Every word is in the path of the notes of the beds, none in their titles.
        expect(filteredTree(root, 'garden beds', ROWS)).toBeUndefined()
    })

    test('keeps a folder that matches whole, with its notes that match in it', () => {
        const kept = filteredTree(root, 'kitchen', ROWS)
        expect(node(kept, '2 Kitchen')).toBe(node(root, '2 Kitchen'))
        expect(kept?.count).toBe(2)
    })

    test('keeps the folder matches beside the notes that match, and counts both', () => {
        const rows: TitleRow[] = [
            ...ROWS,
            ['Garden letters', canonicalPath('Émile/Letters.md'), '']
        ]
        const kept = filteredTree(root, 'garden', rows)
        expect(node(kept, '10 Garden')).toBe(node(root, '10 Garden'))
        expect(node(kept, 'Émile')?.found?.map((one) => one.title)).toEqual(['Garden letters'])
        expect(kept?.count).toBe(6)
    })

    test('reads only the titles of notes of the list: no alias, no canvas, no folder that it does not have', () => {
        const rows: TitleRow[] = [
            ['Pumpkin pie', canonicalPath('2 Kitchen/Soup.md'), '', 'Pumpkin soup'],
            ['Pumpkin board', '/2+Kitchen/Pumpkin+board.canvas', 'Canvas'],
            ['Pumpkin seeds', canonicalPath('30 Shed/Pumpkin seeds.md'), ''],
            ['Pumpkin', '/2+Kit%E0%A4chen/Pumpkin', '']
        ]
        expect(filteredTree(root, 'pumpkin', rows)).toBeUndefined()
    })

    test('shows the notes of a folder in the order of the tree, each one time', () => {
        const rows: TitleRow[] = [
            ['Bed 10', canonicalPath('10 Garden/Beds/Bed 10.md'), ''],
            ['bed 2', canonicalPath('10 Garden/Beds/bed 2.md'), ''],
            ['Bed 9', canonicalPath('10 Garden/Beds/Bed 9.md'), ''],
            ['Bed 9', canonicalPath('10 Garden/Beds/Bed 9.md'), '']
        ]
        const beds = node(node(filteredTree(root, 'garden bed', rows), '10 Garden'), 'Beds')
        expect(beds?.found?.map((one) => one.title)).toEqual(['bed 2', 'Bed 9', 'Bed 10'])
    })
})

describe('the words of a query that choose the part of the title index (issue 293)', () => {
    const root = folderNodesOf(folderFilesOf(folderTreeOf(NOTES)).list.root)

    test('needs a word of two letters at least', () => {
        expect(titleQueryOf(root, '')).toBeUndefined()
        expect(titleQueryOf(root, 'a b')).toBeUndefined()
        expect(titleQueryOf(root, 'a soup')).toBe('soup')
    })

    test('prefers the words that no name of a folder holds: a title must hold them', () => {
        expect(titleQueryOf(root, 'Garden COMPOST')).toBe('compost')
        expect(titleQueryOf(root, 'kitchen soup pumpkin')).toBe('soup pumpkin')
        expect(titleQueryOf(root, 'garden beds')).toBe('garden beds')
    })
})

// The drawer reads the files of the title index with its own few functions,
// so that it shares no module with the palette (issue 293): they give the
// answers of the code of the palette.
describe('the reader of the title index of the filter (issue 293)', () => {
    const SYLLABLES = ['ga', 'gar', 'den', 'be', 'bed', 'ka', 'ki', 'tch', 'é', 'mi', 'le', 'tt']
    const word = (seed: number): string =>
        Array.from(
            { length: 1 + (seed % 5) },
            (_, at) => SYLLABLES[(seed * 7 + at * 3) % 12] ?? ''
        ).join('')
    const entries = Array.from({ length: 600 }, (_, at) => ({
        path: `/n${String(at)}`,
        title: `${word(at)} ${word(at * 13 + 5)}`,
        aliases: [],
        type: ''
    }))
    const index = titleIndexOf(entries, { partBytes: 600, rowsOfSplitPart: 5 })
    const files = titleFilesOf(index)

    test('chooses the part that the palette chooses', () => {
        expect(Object.values(index.keys)).toContain(false)
        const queries = [
            ...Array.from({ length: 300 }, (_, at) => `${word(at * 3 + 1)} ${word(at)}`),
            'g',
            'Gä',
            'gardengardengarden',
            'zz',
            'ga zz',
            'a b',
            '',
            'KI TCH'
        ]
        for (const query of queries) {
            expect(titlePartOf(query, index.keys), query).toEqual(partOf(query, index.keys))
        }
    })

    test('names the files of the parts as the build does, and reads the keys file', () => {
        const keys = titleKeysFrom(JSON.parse(files.keys))
        expect(keys.keys).toEqual(index.keys)
        for (const [key, hash] of Object.entries(keys.parts)) {
            expect(files.parts.has(titlePartFile(key, hash))).toBe(true)
            expect(titlePartFile(key, hash)).toBe(partFileName(key, hash))
        }
        expect(titlePartFile('é', 'abc')).toBe(partFileName('é', 'abc'))
        expect(() => titleKeysFrom({ keys: {} })).toThrow()
        expect(() => titleKeysFrom([])).toThrow()
    })

    test('keeps the rows of a part that have the form of a row', () => {
        expect(
            titleRowsFrom([['A', '/a', ''], ['B', '/b', '', 'C'], ['D', '/d'], ['E', 1, ''], 'F'])
        ).toEqual([
            ['A', '/a', ''],
            ['B', '/b', '', 'C']
        ])
        expect(() => titleRowsFrom({})).toThrow()
    })
})
