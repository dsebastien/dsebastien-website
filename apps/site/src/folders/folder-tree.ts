import { createHash } from 'node:crypto'
import { compareEachCodePoint as compareCodePoints } from '../../../plugin/src/publishing/order.ts'
import { graphPathOf } from '../graph/graph-format.ts'
import {
    FOLDER_TREE_FORMAT,
    folderNodesOf,
    folderPathIn,
    type FolderListData,
    type FolderListEntry,
    type FolderNode,
    type FolderNoteEntry
} from './folder-format.ts'

// The data of the folder tree of a build (issue 205, NAV-15): the folders of
// the published notes, and nothing else. The build sees only published notes,
// so a folder of the deny list, or a folder that holds no published note, is
// never in it. The page loads it from files of its own (PERF-26): the folder
// list, then the notes of a folder when the reader opens it (issue 211).

/** A folder of the whole tree: its name, its count at any depth, its folders and its notes, each sorted. */
export type FolderEntry = readonly [
    name: string,
    count: number,
    folders: readonly FolderEntry[],
    notes: readonly FolderNoteEntry[]
]

/** The whole folder tree of a build, which the build cuts into its files. */
export interface FolderTreeData {
    /** The number of published notes. */
    readonly notes: number
    /** The number of folders, at any depth. */
    readonly folders: number
    /** The root of the vault: no name, its folders and the notes at the root. */
    readonly root: FolderEntry
}

/** The files of the folder tree: the folder list, and the notes of each folder with notes of its own. */
export interface FolderFiles {
    readonly list: FolderListData
    readonly listText: string
    /** By the number of the folder, in the order of the numbers. */
    readonly notes: readonly { readonly file: number; readonly text: string }[]
}

/** A published note as the folder tree reads it. */
export interface FolderTreeNote {
    readonly vaultPath: string
    /** Its canonical path. */
    readonly path: string
    /** Its display title. */
    readonly title: string
}

/**
 * The order of the tree for a reader: by number and by letter (`Notes 2`
 * before `Notes 10`, `Émile` with the E, no letter case), then by code point,
 * so that the same notes always give the same bytes.
 */
const READER_ORDER = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function inReaderOrder(one: string, two: string): number {
    return READER_ORDER.compare(one, two) || compareCodePoints(one, two)
}

interface Building {
    readonly folders: Map<string, Building>
    readonly notes: FolderTreeNote[]
}

/** The entry of a note in its folder: its title alone when its path follows from it. */
function noteEntry(folder: string, note: FolderTreeNote): FolderNoteEntry {
    if (graphPathOf(folder, note.title) === note.path) return note.title
    const name = note.vaultPath.slice(note.vaultPath.lastIndexOf('/') + 1).replace(/\.md$/iu, '')
    return [note.title, graphPathOf(folder, name) === note.path ? name : note.path]
}

/** The folder tree of these published notes. */
export function folderTreeOf(notes: readonly FolderTreeNote[]): FolderTreeData {
    const root: Building = { folders: new Map(), notes: [] }
    for (const note of notes) {
        const parts = note.vaultPath.split('/').slice(0, -1)
        let at = root
        for (const part of parts) {
            let inside = at.folders.get(part)
            if (inside === undefined) {
                inside = { folders: new Map(), notes: [] }
                at.folders.set(part, inside)
            }
            at = inside
        }
        at.notes.push(note)
    }
    let folders = 0
    const entryOf = (name: string, path: string, building: Building): FolderEntry => {
        const inside = [...building.folders]
            .sort(([one], [two]) => inReaderOrder(one, two))
            .map(([folder, child]) => {
                folders += 1
                return entryOf(folder, folderPathIn(path, folder), child)
            })
        const listed = [...building.notes]
            .sort(
                (one, two) =>
                    inReaderOrder(one.title, two.title) ||
                    compareCodePoints(one.vaultPath, two.vaultPath)
            )
            .map((note) => noteEntry(path, note))
        const count = listed.length + inside.reduce((sum, folder) => sum + folder[1], 0)
        return [name, count, inside, listed]
    }
    const tree = entryOf('', '', root)
    return { notes: tree[1], folders, root: tree }
}

/** The length of the key of a folder list: hexadecimal digits of its SHA-256. */
const KEY_LENGTH = 12

/** The files of a folder tree: the list with no note, and the notes of each folder in its own file. */
export function folderFilesOf(tree: FolderTreeData): FolderFiles {
    const listOf = (entry: FolderEntry): FolderListEntry => [
        entry[0],
        entry[1],
        entry[2].map(listOf)
    ]
    const counted: Omit<FolderListData, 'key' | 'root'> = {
        version: FOLDER_TREE_FORMAT,
        notes: tree.notes,
        folders: tree.folders
    }
    const root = listOf(tree.root)
    const key = createHash('sha256')
        .update(JSON.stringify({ ...counted, root }))
        .digest('hex')
        .slice(0, KEY_LENGTH)
    const list: FolderListData = { ...counted, key, root }
    const notes: { file: number; text: string }[] = []
    // The numbers come from the reader of the page, so that both agree.
    const walk = (entry: FolderEntry, node: FolderNode): void => {
        if (entry[3].length > 0) {
            notes.push({ file: node.file, text: JSON.stringify({ key, notes: entry[3] }) })
        }
        entry[2].forEach((inside, at) => {
            const child = node.folders[at]
            if (child !== undefined) walk(inside, child)
        })
    }
    walk(tree.root, folderNodesOf(root))
    return { list, listText: JSON.stringify(list), notes }
}
