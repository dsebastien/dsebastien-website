import { canonicalPath, folderPath, foldersOf } from '@dsebastien-website/resolver'
import { compareEachCodePoint as compareCodePoints } from '../../plugin/src/publishing/order.ts'
import type { PublishedCanvas, PublishedNote } from './content-store.ts'
import { folderLinkOf, listedFoldersOf } from './site-files.ts'

// The generated list of each folder without a published folder note (URL-16
// of the spec): its published notes and the folders inside it. Its page
// (`pages/-/folder/[id].astro`) and its Markdown form (issue 215) show the
// same list.

/** A row of the list of a folder: a note, or a canvas with a page (issue 173). */
export interface FolderListNote {
    /** The vault path, which orders the rows. */
    readonly key: string
    readonly href: string
    readonly title: string
    readonly canvas: boolean
}

/** The list of one folder. */
export interface FolderList {
    /** The vault path of the folder. */
    readonly path: string
    /** The name of the folder: the last segment of its vault path. */
    readonly name: string
    readonly notes: readonly FolderListNote[]
    readonly folders: readonly { readonly href: string; readonly title: string }[]
}

/**
 * The lists of the folders without a published folder note. A published
 * canvas with a page is in the list of its folder, in the order of the vault
 * paths (issue 173, D20); a folder that holds canvases only has no list (a
 * canvas has no folder of its own in the resolver map).
 */
export function folderListsOf(
    notes: readonly PublishedNote[],
    canvases: readonly PublishedCanvas[]
): FolderList[] {
    const all = new Map(
        foldersOf(notes.map((note) => ({ path: note.vaultPath, aliases: note.aliases }))).map(
            (folder) => [folder.path, folder]
        )
    )
    const titles = new Map(notes.map((note) => [note.vaultPath, note.title]))
    const boards = new Map<string, PublishedCanvas[]>()
    for (const canvas of canvases) {
        const folder = canvas.vaultPath.slice(0, Math.max(0, canvas.vaultPath.lastIndexOf('/')))
        boards.set(folder, [...(boards.get(folder) ?? []), canvas])
    }
    return listedFoldersOf(notes).map((folder) => ({
        path: folder.path,
        name: folder.path.slice(folder.path.lastIndexOf('/') + 1),
        notes: [
            ...folder.notes.map((path) => ({
                key: path,
                href: canonicalPath(path),
                title: titles.get(path) ?? path,
                canvas: false
            })),
            ...(boards.get(folder.path) ?? []).map((canvas) => ({
                key: canvas.vaultPath,
                href: canvas.path,
                title: canvas.title,
                canvas: true
            }))
        ].sort((one, two) => compareCodePoints(one.key, two.key)),
        folders: folder.folders.map((path) => {
            const inside = all.get(path)
            return {
                href: inside === undefined ? folderPath(path) : folderLinkOf(inside),
                title: path.slice(path.lastIndexOf('/') + 1)
            }
        })
    }))
}
