import { graphPathOf } from '../graph/graph-format.ts'
import { foldedWords } from '../search/folded-words.ts'

// The form of the data file of the folder tree (issue 205, NAV-15, PERF-26)
// and what the page reads from it. The page imports this module, so it
// imports nothing of the build. The file is compact: a folder is an array
// (its name, its number of notes with the notes of every folder under it,
// its folders, its notes), and a note is its display title alone when its
// path is the path of its folder and of a file named after its title, else
// its title with its file name, or with its whole path (`/` first) when the
// path does not follow from its folder and its name.

/** The version of the form; a reader refuses another one. */
export const FOLDER_TREE_FORMAT = 1

/** A note of a folder: its title, or its title and its file name or its path. */
export type FolderNoteEntry = string | readonly [title: string, name: string]

/** A folder: its name, its number of notes at any depth, its folders and its notes, each sorted. */
export type FolderEntry = readonly [
    name: string,
    count: number,
    folders: readonly FolderEntry[],
    notes: readonly FolderNoteEntry[]
]

/** The data file of the folder tree. */
export interface FolderTreeData {
    readonly version: typeof FOLDER_TREE_FORMAT
    /** The number of published notes. */
    readonly notes: number
    /** The number of folders, at any depth. */
    readonly folders: number
    /** The root of the vault: no name, its folders and the notes at the root. */
    readonly root: FolderEntry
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

function isFolderEntry(value: unknown): value is FolderEntry {
    if (!Array.isArray(value) || value.length !== 4) return false
    const [name, count, folders, notes] = value as unknown[]
    return (
        typeof name === 'string' &&
        typeof count === 'number' &&
        Array.isArray(folders) &&
        Array.isArray(notes) &&
        folders.every(isFolderEntry) &&
        notes.every(isNoteEntry)
    )
}

/** The folder tree of a data file, checked; throws on another form. */
export function folderTreeFrom(value: unknown): FolderTreeData {
    if (typeof value !== 'object' || value === null) {
        throw new Error('the data of the folder tree is not an object')
    }
    const data = value as Record<string, unknown>
    if (data['version'] !== FOLDER_TREE_FORMAT) {
        throw new Error('the data of the folder tree has another version')
    }
    const { notes, folders, root } = data
    if (typeof notes !== 'number' || typeof folders !== 'number' || !isFolderEntry(root)) {
        throw new Error('the data of the folder tree has another form')
    }
    return { version: FOLDER_TREE_FORMAT, notes, folders, root }
}

/** The path of a folder inside the folder `parent` (`''` is the root). */
export function folderPathIn(parent: string, name: string): string {
    return parent === '' ? name : `${parent}/${name}`
}

/** The notes of a folder, with their paths, in their order. */
export function notesOf(folder: string, entry: FolderEntry): TreeNote[] {
    return entry[3].map((note) => {
        if (typeof note === 'string') return { title: note, path: graphPathOf(folder, note) }
        const [title, name] = note
        return { title, path: name.startsWith('/') ? name : graphPathOf(folder, name) }
    })
}

function titleOf(note: FolderNoteEntry): string {
    return typeof note === 'string' ? note : note[0]
}

/** True when each word of the query is in one of these words. */
function matches(wanted: readonly string[], words: readonly string[]): boolean {
    return wanted.every((one) => words.some((word) => word.includes(one)))
}

/**
 * The tree with only what matches the words of the query: the notes whose
 * titles hold every word (no letter case, no accents) in their folders, and
 * the whole of a folder whose name holds them. The count of each folder is
 * its number of matches. `undefined` when nothing matches; the tree itself
 * for a query with no word.
 */
export function filteredTree(root: FolderEntry, query: string): FolderEntry | undefined {
    const wanted = foldedWords(query)
    if (wanted.length === 0) return root
    const keep = (entry: FolderEntry, top: boolean): FolderEntry | undefined => {
        if (!top && matches(wanted, foldedWords(entry[0]))) return entry
        // A folder entry is an array: `flatMap` must get it inside a list.
        const folders = entry[2].flatMap((inside) => {
            const kept = keep(inside, false)
            return kept === undefined ? [] : [kept]
        })
        const notes = entry[3].filter((note) => matches(wanted, foldedWords(titleOf(note))))
        const count = notes.length + folders.reduce((sum, inside) => sum + inside[1], 0)
        return count === 0 ? undefined : [entry[0], count, folders, notes]
    }
    return keep(root, true)
}
