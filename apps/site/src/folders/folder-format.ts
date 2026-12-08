import { graphPathOf } from '../graph/graph-format.ts'
import { foldedWords } from '../search/folded-words.ts'

// The form of the files of the folder tree (issue 205, NAV-15, PERF-26; split
// in issue 211) and what the page reads from them. The page imports this
// module, so it imports nothing of the build.
//
// - The folder list (`data.json`): every folder, as a compact array (its
//   name, its number of notes with the notes of every folder under it, its
//   folders), and no note. A folder has a number: its place in the order of
//   the page, the root 0 (`folderNodesOf()`).
// - The notes of one folder (`<number>.json`), only for a folder with notes
//   of its own. A note is its display title alone when its path is the path
//   of its folder and of a file named after its title, else its title with
//   its file name, or with its whole path (`/` first) when the path does not
//   follow from its folder and its name. The file names publish nothing that
//   the list does not: the numbers of its folders.
//
// Both files carry the key of the list: a page that loaded another list (a
// deploy came between) sees it and asks for a reload.

/** The version of the form of the folder list; a reader refuses another one. */
export const FOLDER_TREE_FORMAT = 2

/** A note of a folder: its title, or its title and its file name or its path. */
export type FolderNoteEntry = string | readonly [title: string, name: string]

/** A folder of the list: its name, its number of notes at any depth, its folders, sorted. */
export type FolderListEntry = readonly [
    name: string,
    count: number,
    folders: readonly FolderListEntry[]
]

/** The folder list of the folder tree. */
export interface FolderListData {
    readonly version: typeof FOLDER_TREE_FORMAT
    /** The key of this list, which each file of notes repeats. */
    readonly key: string
    /** The number of published notes. */
    readonly notes: number
    /** The number of folders, at any depth. */
    readonly folders: number
    /** The root of the vault: no name and its folders. */
    readonly root: FolderListEntry
}

/** The file of the notes of one folder. */
export interface FolderNotesData {
    /** The key of the folder list that numbers this folder. */
    readonly key: string
    /** The notes of the folder itself, sorted; the notes of its folders are in their files. */
    readonly notes: readonly FolderNoteEntry[]
}

/** A folder of the list as the page reads it. */
export interface FolderNode {
    readonly name: string
    /** The vault path of the folder (`''` for the root). */
    readonly path: string
    /** Its number of notes at any depth. */
    readonly count: number
    /** Its number of notes of its own, outside its folders: 0 means no file of notes. */
    readonly own: number
    /** Its number, which names the file of its notes. */
    readonly file: number
    readonly folders: readonly FolderNode[]
}

/** A note of the tree as a link shows it. */
export interface TreeNote {
    readonly title: string
    readonly path: string
}

function isNoteEntry(value: unknown): value is FolderNoteEntry {
    return (
        typeof value === 'string' ||
        (Array.isArray(value) &&
            value.length === 2 &&
            typeof value[0] === 'string' &&
            typeof value[1] === 'string')
    )
}

function isListEntry(value: unknown): value is FolderListEntry {
    if (!Array.isArray(value) || value.length !== 3) return false
    const [name, count, folders] = value as unknown[]
    return (
        typeof name === 'string' &&
        typeof count === 'number' &&
        Array.isArray(folders) &&
        folders.every(isListEntry)
    )
}

/** The folder list of a data file, checked; throws on another form. */
export function folderListFrom(value: unknown): FolderListData {
    if (typeof value !== 'object' || value === null) {
        throw new Error('the folder list is not an object')
    }
    const data = value as Record<string, unknown>
    if (data['version'] !== FOLDER_TREE_FORMAT) {
        throw new Error('the folder list has another version')
    }
    const { key, notes, folders, root } = data
    if (
        typeof key !== 'string' ||
        typeof notes !== 'number' ||
        typeof folders !== 'number' ||
        !isListEntry(root)
    ) {
        throw new Error('the folder list has another form')
    }
    return { version: FOLDER_TREE_FORMAT, key, notes, folders, root }
}

/** The notes of a folder file, checked; throws on another form. */
export function folderNotesFrom(value: unknown): FolderNotesData {
    if (typeof value !== 'object' || value === null) {
        throw new Error('the notes of a folder are not an object')
    }
    const { key, notes } = value as Record<string, unknown>
    if (typeof key !== 'string' || !Array.isArray(notes) || !notes.every(isNoteEntry)) {
        throw new Error('the notes of a folder have another form')
    }
    return { key, notes }
}

/** The path of a folder inside the folder `parent` (`''` is the root). */
export function folderPathIn(parent: string, name: string): string {
    return parent === '' ? name : `${parent}/${name}`
}

/** The name of the file of the notes of the folder with this number, beside the folder list. */
export function folderNotesFile(file: number): string {
    return `${String(file)}.json`
}

/**
 * The folders of a list with their paths, their own notes and their numbers:
 * the root is 0, then each folder before its folders, in their order.
 */
export function folderNodesOf(root: FolderListEntry): FolderNode {
    let next = 0
    const nodeOf = (entry: FolderListEntry, path: string): FolderNode => {
        const file = next
        next += 1
        const folders = entry[2].map((inside) => nodeOf(inside, folderPathIn(path, inside[0])))
        const inside = folders.reduce((sum, one) => sum + one.count, 0)
        return { name: entry[0], path, count: entry[1], own: entry[1] - inside, file, folders }
    }
    return nodeOf(root, '')
}

/** The notes of a folder, with their paths, in their order. */
export function notesOf(folder: string, notes: readonly FolderNoteEntry[]): TreeNote[] {
    return notes.map((note) => {
        if (typeof note === 'string') return { title: note, path: graphPathOf(folder, note) }
        const [title, name] = note
        return { title, path: name.startsWith('/') ? name : graphPathOf(folder, name) }
    })
}

/** True when each word of the query is in one of these words. */
function matches(wanted: readonly string[], words: readonly string[]): boolean {
    return wanted.every((one) => words.some((word) => word.includes(one)))
}

/**
 * The tree with only the folders whose names hold every word of the query
 * (no letter case, no accents), each whole, and the folders above them,
 * which show the way to them with none of their own notes. The filter reads
 * no title of a note: the notes load only when a folder opens. The count of
 * a folder above a match is the count of the matches under it. `undefined`
 * when nothing matches; the tree itself for a query with no word.
 */
export function filteredTree(root: FolderNode, query: string): FolderNode | undefined {
    const wanted = foldedWords(query)
    if (wanted.length === 0) return root
    const keep = (node: FolderNode, top: boolean): FolderNode | undefined => {
        if (!top && matches(wanted, foldedWords(node.name))) return node
        const folders = node.folders.flatMap((inside) => {
            const kept = keep(inside, false)
            return kept === undefined ? [] : [kept]
        })
        const count = folders.reduce((sum, inside) => sum + inside.count, 0)
        return count === 0 ? undefined : { ...node, count, own: 0, folders }
    }
    return keep(root, true)
}
