import { setTicks } from './center.ts'
import type { Choices, Row, RowGroup } from './center.ts'
import { compareCodePoints } from './order.ts'
import type { QueueLists } from './queue.ts'

// The tree of folders of the lists of the publication center (issue 235): the
// folders of the shown rows, each with its counts at any depth, the compact
// chains (a folder with one child folder and no note shows on one row with
// it), the lines of the open folders for the virtual list, the tri-state box
// of a folder and what its tick leaves (R132). It is a part of the model of
// the center, outside the parity rule (TOOL-30), and holds no rule of the
// selection: a tick of a folder goes through `setTicks` of the model.

/** The counts of a folder, at any depth. */
export interface FolderCounts {
    /** Every row of the folder. */
    readonly notes: number
    /** The rows with a check box. */
    readonly boxes: number
    /** The rows with a ticked check box. */
    readonly ticked: number
    /** The rows of a published note, which a removal can take (issue 224). */
    readonly removable: number
    /** The rows with a removal mark. */
    readonly removals: number
}

/** A line of a folder: a folder, or a compact chain of folders. */
export interface FolderLine extends FolderCounts {
    readonly kind: 'folder'
    /** The path of the folder; of the deepest folder of a chain. */
    readonly path: string
    /** Its name; the names of a chain, joined by " / ". */
    readonly label: string
    readonly depth: number
    readonly open: boolean
    /** The state of its box: no tick, some, all; `undefined` when no row of it has a box. */
    readonly check: 'none' | 'some' | 'all' | undefined
}

/** A line of a note: its row, with its name in a tree and its path in a flat list. */
export interface NoteLine {
    readonly kind: 'note'
    readonly row: Row
    readonly label: string
    readonly depth: number
}

export type TreeLine = FolderLine | NoteLine

interface Counts {
    notes: number
    boxes: number
    ticked: number
    removable: number
    removals: number
}

interface Folder {
    readonly name: string
    readonly path: string
    readonly folders: Map<string, Folder>
    readonly notes: Row[]
    readonly counts: Counts
    /** The child folders sorted by name, made at the first need. */
    sorted?: Folder[]
}

/** The tree of the shown rows of a list: build it one time per rows, read its lines at each open or close. */
export interface FolderTree {
    readonly root: unknown
}

/** The groups of a row of a published note: its menu offers its removal (issue 224). */
const REMOVABLE_GROUPS: ReadonlySet<RowGroup> = new Set<RowGroup>([
    'changed',
    'technical',
    'movedEdited',
    'older',
    'forced',
    'unpublish',
    'missing',
    'unchanged',
    'unpublishedUnderGuard'
])

/** True when the row is a published note, which a removal can take (issue 224). */
export function isRemovableRow(row: Row): boolean {
    return REMOVABLE_GROUPS.has(row.group) && row.inProgress !== true
}

function folderOf(name: string, path: string): Folder {
    return {
        name,
        path,
        folders: new Map(),
        notes: [],
        counts: { notes: 0, boxes: 0, ticked: 0, removable: 0, removals: 0 }
    }
}

function count(counts: Counts, row: Row, removable: boolean): void {
    counts.notes += 1
    if (row.checkable) {
        counts.boxes += 1
        if (row.ticked) counts.ticked += 1
    }
    if (removable) counts.removable += 1
    if (row.removal === true) counts.removals += 1
}

/**
 * The tree of these rows: each row in the folder of its path, each folder
 * with its counts at any depth. The rows of a folder keep their order.
 */
export function folderTree(rows: readonly Row[]): FolderTree {
    const root = folderOf('', '')
    for (const row of rows) {
        const parts = row.path.split('/')
        const removable = isRemovableRow(row)
        let folder = root
        count(folder.counts, row, removable)
        for (let index = 0; index < parts.length - 1; index += 1) {
            const name = parts[index] ?? ''
            let child = folder.folders.get(name)
            if (child === undefined) {
                child = folderOf(name, folder.path === '' ? name : `${folder.path}/${name}`)
                folder.folders.set(name, child)
            }
            folder = child
            count(folder.counts, row, removable)
        }
        folder.notes.push(row)
    }
    return { root }
}

function rootOf(tree: FolderTree): Folder {
    return tree.root as Folder
}

function sortedFolders(folder: Folder): Folder[] {
    folder.sorted ??= [...folder.folders.values()].sort((one, two) =>
        compareCodePoints(one.name, two.name)
    )
    return folder.sorted
}

/** The name of a note in a tree: its file name, without `.md`. */
function noteName(path: string): string {
    const name = path.slice(path.lastIndexOf('/') + 1)
    return name.endsWith('.md') ? name.slice(0, -3) : name
}

function checkOf(counts: Counts): FolderLine['check'] {
    if (counts.boxes === 0) {
        return undefined
    }
    return counts.ticked === 0 ? 'none' : counts.ticked === counts.boxes ? 'all' : 'some'
}

/**
 * The lines of the tree, from the top: in a folder, its folders by name,
 * then its notes. A closed folder hides its lines. `isOpen` is asked once
 * per shown folder, by the path of the deepest folder of a chain.
 */
export function treeLines(tree: FolderTree, isOpen: (folder: string) => boolean): TreeLine[] {
    const lines: TreeLine[] = []
    const walk = (folder: Folder, depth: number): void => {
        for (const child of sortedFolders(folder)) {
            let last = child
            let label = child.name
            // A compact chain: a narrow pane keeps its width.
            while (last.notes.length === 0 && last.folders.size === 1) {
                const [only] = last.folders.values()
                if (only === undefined) break
                last = only
                label = `${label} / ${last.name}`
            }
            const open = isOpen(last.path)
            lines.push({
                kind: 'folder',
                path: last.path,
                label,
                depth,
                open,
                check: checkOf(last.counts),
                ...last.counts
            })
            if (open) {
                walk(last, depth + 1)
            }
        }
        for (const row of folder.notes) {
            lines.push({ kind: 'note', row, label: noteName(row.path), depth })
        }
    }
    walk(rootOf(tree), 0)
    return lines
}

/** The lines of a flat list: every row with its full path, in its order. */
export function flatLines(rows: readonly Row[]): TreeLine[] {
    return rows.map((row) => ({ kind: 'note', row, label: row.path, depth: 0 }))
}

/** Every row of a folder of the tree, at any depth; none for a folder that the tree does not have. */
export function rowsOfFolder(tree: FolderTree, path: string): Row[] {
    let folder: Folder | undefined = rootOf(tree)
    for (const name of path.split('/')) {
        folder = folder.folders.get(name)
        if (folder === undefined) {
            return []
        }
    }
    const rows: Row[] = []
    const walk = (one: Folder): void => {
        for (const child of sortedFolders(one)) {
            walk(child)
        }
        rows.push(...one.notes)
    }
    walk(folder)
    return rows
}

/**
 * A row that a tick of its own only can change (R67, R108). The tick of a
 * folder in To remove takes a note missing from this vault (R169).
 */
function needsOwnTick(row: Row): boolean {
    return row.group === 'movedEdited' || row.group === 'older'
}

/** A row whose box a tick of a folder ticks: no lock, no technical update, no tick of its own. */
function tickable(row: Row): boolean {
    return row.checkable && !row.locked && row.group !== 'technical' && !needsOwnTick(row)
}

/**
 * What a click on the box of a folder does: `true` ticks its rows, `false`
 * unticks them. It ticks unless every row that a tick can change is ticked
 * already, so a folder that a tick leaves partly ticked unticks at the next
 * click.
 */
export function folderTickOf(rows: readonly Row[]): boolean {
    const ticked = rows.some((row) => row.checkable && row.ticked)
    return !ticked || rows.some((row) => tickable(row) && !row.ticked)
}

/** The rows of a folder that its tick or untick leaves, by reason (R132). */
export interface FolderTickLeft {
    /** The notes that need a tick of their own: a moved note whose text changed, a note older than the published version. */
    readonly own: number
    /** The technical updates: they follow their one line (PUB-24). */
    readonly technical: number
    /** The locked rows: a forced removal, a pairing, a note that cannot be ticked. */
    readonly locked: number
}

/**
 * The rows of a folder that its tick (`ticked`) or its untick leaves as they
 * are (R132): a tick leaves an unticked note that needs a tick of its own,
 * an unticked technical update and an unticked locked row; an untick leaves
 * a ticked technical update and a ticked locked row.
 */
export function folderTickLeft(rows: readonly Row[], ticked: boolean): FolderTickLeft {
    const left = { own: 0, technical: 0, locked: 0 }
    for (const row of rows) {
        if (!row.checkable || row.ticked === ticked) {
            continue
        }
        if (row.group === 'technical') {
            left.technical += 1
        } else if (row.locked) {
            left.locked += 1
        } else if (ticked && needsOwnTick(row)) {
            left.own += 1
        }
    }
    return left
}

/**
 * The line under the filters after a tick of a folder (issue 235, R132): what
 * it left, in plain words, or `undefined` when it changed every row.
 */
export function folderTickText(
    folder: string,
    ticked: boolean,
    left: FolderTickLeft
): string | undefined {
    const number = (value: number): string => value.toLocaleString('en-US')
    const parts: string[] = []
    if (left.own > 0) {
        parts.push(
            `${number(left.own)} ${left.own === 1 ? 'note that needs a tick of its own' : 'notes that need a tick of their own'}`
        )
    }
    if (left.technical > 0) {
        parts.push(
            `${number(left.technical)} ${left.technical === 1 ? 'technical update (it follows' : 'technical updates (they follow'} the line "Technical updates")`
        )
    }
    if (left.locked > 0) {
        parts.push(
            `${number(left.locked)} ${left.locked === 1 ? 'note that is locked' : 'notes that are locked'} (a forced removal, a pairing or a note that cannot be ticked)`
        )
    }
    if (parts.length === 0) {
        return undefined
    }
    const last = parts.pop() ?? ''
    const list = parts.length === 0 ? last : `${parts.join(', ')} and ${last}`
    return `The ${ticked ? 'tick on' : 'untick of'} the folder ${folder} leaves ${list}.`
}

/**
 * The choices after a tick (`ticked`) or an untick of the rows of a folder
 * (R132): `setTicks` of the model on its rows, but the technical updates,
 * which follow their one line for the whole list (PUB-24), so the tick of
 * one folder never changes them in another one.
 */
export function tickFolder(
    queue: QueueLists,
    choices: Choices,
    rows: readonly Row[],
    ticked: boolean
): Choices {
    const paths = rows.filter((row) => row.group !== 'technical').map((row) => row.path)
    return { ...setTicks(queue, choices, paths, ticked), holdTechnical: choices.holdTechnical }
}

function notesText(count: number): string {
    return `${count.toLocaleString('en-US')} ${count === 1 ? 'note' : 'notes'}`
}

/** The menu item of a folder that marks the removal of its published notes (issue 235). */
export function folderRemovalTitle(count: number): string {
    return `Remove this folder from the site (${notesText(count)})…`
}

/** The button of a filtered list that marks the removal of the published notes that it shows (issue 248). */
export function shownRemovalTitle(count: number): string {
    return `Remove shown from the site (${notesText(count)})…`
}

/** The menu item of a folder that takes the removal marks of its notes away (issue 235). */
export function folderKeepTitle(count: number): string {
    return `Keep this folder on the site (${notesText(count)})`
}
