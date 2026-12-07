import { compareEachCodePoint as compareCodePoints } from '../../../plugin/src/publishing/order.ts'
import { graphPathOf } from '../graph/graph-format.ts'
import {
    FOLDER_TREE_FORMAT,
    folderPathIn,
    type FolderEntry,
    type FolderNoteEntry,
    type FolderTreeData
} from './folder-format.ts'

// The data of the folder tree of a build (issue 205, NAV-15): the folders of
// the published notes, and nothing else. The build sees only published notes,
// so a folder of the deny list, or a folder that holds no published note, is
// never in it. The page loads it from a file of its own (PERF-26).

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
    return { version: FOLDER_TREE_FORMAT, notes: tree[1], folders, root: tree }
}

/** The text of the data file. */
export function folderTreeText(data: FolderTreeData): string {
    return JSON.stringify(data)
}
