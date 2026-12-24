import { graphPathOf } from '../graph/graph-format.ts'
import { foldedWords } from '../search/folded-words.ts'
import type { TitleRow } from '../search/titles.ts'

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
    /**
     * The notes of this folder that a filter found by their titles (issue
     * 293), in the order of the tree. Only a folder of a filter, above a
     * match, has them.
     */
    readonly found?: readonly TreeNote[]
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

/** The order of the notes of a folder, as the build sorts them (`folder-tree.ts`). */
const READER_ORDER = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

// The title index of the search, as the filter reads it (issue 293): the
// same files as the palette, at the same URLs, so the browser keeps one copy.
// The palette reads them with `site-sources.ts` and `titles.ts`; the drawer
// imports neither, since a module that both load would leave the bundle of
// the palette for a chunk of its own, and its loader has no bytes left
// (R93). These few functions mirror theirs, and `folder-tree.spec.ts` checks
// that both give the same answers.

/** The fewest letters of a key of the title index (`SHORTEST_KEY` of `titles.ts`). */
const TITLE_WORD_LETTERS = 2
/** The most letters of a key of the title index (`LONGEST_KEY` of `titles.ts`). */
const TITLE_KEY_LETTERS = 8

/** The keys file of the title index: the key of each part, complete or split, and its hash. */
export interface TitleKeys {
    readonly keys: Readonly<Record<string, boolean>>
    readonly parts: Readonly<Record<string, string>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The keys file of the title index, checked; throws on another form. */
export function titleKeysFrom(value: unknown): TitleKeys {
    const keys = isRecord(value) ? value['keys'] : undefined
    const parts = isRecord(value) ? value['parts'] : undefined
    if (!isRecord(keys) || !isRecord(parts)) throw new Error('the title index has no keys')
    const hashes: Record<string, string> = {}
    for (const [key, hash] of Object.entries(parts)) {
        if (typeof hash === 'string') hashes[key] = hash
    }
    return {
        keys: Object.fromEntries(Object.entries(keys).map(([key, one]) => [key, one === true])),
        parts: hashes
    }
}

/** The rows of a part of the title index, as `site-sources.ts` keeps them; throws when it is not a list. */
export function titleRowsFrom(value: unknown): TitleRow[] {
    if (!Array.isArray(value)) throw new Error('a part of the title index is not a list')
    return value.filter(
        (row): row is TitleRow =>
            Array.isArray(row) &&
            (row.length === 3 || row.length === 4) &&
            row.every((cell) => typeof cell === 'string')
    )
}

/** The file name of a part, without `.json` (`partFileName()` of `titles.ts`). */
export function titlePartFile(key: string, hash: string): string {
    const hex = [...new TextEncoder().encode(key)]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
    return `${hex}.${hash}`
}

/** The part of the title index that answers a query (`partOf()` of `titles.ts`). */
export function titlePartOf(
    query: string,
    keys: Readonly<Record<string, boolean>>
): { key: string; complete: boolean } | undefined {
    const found: { key: string; complete: boolean }[] = []
    for (const word of foldedWords(query)) {
        const letters = Array.from(word)
        if (letters.length < TITLE_WORD_LETTERS) continue
        let size = TITLE_WORD_LETTERS
        let key = letters.slice(0, size).join('')
        if (!Object.hasOwn(keys, key)) return undefined
        while (keys[key] === false && letters.length > size && size < TITLE_KEY_LETTERS) {
            size += 1
            key = letters.slice(0, size).join('')
            if (!Object.hasOwn(keys, key)) return undefined
        }
        found.push({ key, complete: keys[key] === true })
    }
    found.sort(
        (one, two) =>
            (one.complete ? 0 : 1) - (two.complete ? 0 : 1) ||
            Array.from(two.key).length - Array.from(one.key).length
    )
    return found[0]
}

/** The folded words of the names of the folders under a node, at any depth. */
const nameWords = new WeakMap<FolderNode, ReadonlySet<string>>()

function folderWordsOf(root: FolderNode): ReadonlySet<string> {
    let words = nameWords.get(root)
    if (words === undefined) {
        const all = new Set<string>()
        const walk = (node: FolderNode): void => {
            for (const inside of node.folders) {
                for (const word of foldedWords(inside.name)) all.add(word)
                walk(inside)
            }
        }
        walk(root)
        words = all
        nameWords.set(root, words)
    }
    return words
}

/**
 * The words of a query that choose the part of the title index that the
 * filter reads (issue 293): its words of two letters or more that no name of
 * a folder holds, as the title of a match must hold them, else all its words
 * of two letters or more. `undefined` when it has none: the filter then reads
 * no title.
 */
export function titleQueryOf(root: FolderNode, query: string): string | undefined {
    const words = foldedWords(query).filter((word) => Array.from(word).length >= TITLE_WORD_LETTERS)
    if (words.length === 0) return undefined
    const names = [...folderWordsOf(root)]
    const inNoName = words.filter((word) => !names.some((name) => name.includes(word)))
    return (inNoName.length > 0 ? inNoName : words).join(' ')
}

/** The vault folder of a canonical path, by its segments (`graphPathOf`); `undefined` when it is not one. */
function folderOfPath(path: string): string[] | undefined {
    const segments = path.split('/').slice(1, -1)
    try {
        return segments.map((segment) => decodeURIComponent(segment.replaceAll('+', ' ')))
    } catch {
        return undefined
    }
}

/**
 * The notes of the rows of the title index that match the words: each in its
 * folder of the tree, by the path of its folder. A row of an alias, of a
 * canvas (its page ends in `.canvas`, and a canvas is not in the tree) or of
 * a folder that the tree does not have is left out.
 */
function foundNotes(
    root: FolderNode,
    wanted: readonly string[],
    rows: readonly TitleRow[]
): Map<FolderNode, TreeNote[]> {
    const found = new Map<FolderNode, TreeNote[]>()
    const seen = new Set<string>()
    for (const row of rows) {
        if (row.length !== 3) continue
        const [title, path] = row
        if (seen.has(path) || path.endsWith('.canvas')) continue
        const names = folderOfPath(path)
        if (names === undefined) continue
        let node: FolderNode | undefined = root
        const words: string[] = []
        for (const name of names) {
            node = node.folders.find((inside) => inside.name === name)
            if (node === undefined) break
            words.push(...foldedWords(name))
        }
        if (node === undefined) continue
        const titleWords = foldedWords(title)
        // One word at least is in the title: the note is found by its title.
        if (!wanted.some((one) => titleWords.some((word) => word.includes(one)))) continue
        if (!matches(wanted, [...words, ...titleWords])) continue
        seen.add(path)
        const list = found.get(node) ?? []
        list.push({ title, path })
        found.set(node, list)
    }
    for (const list of found.values()) {
        // A stable sort: two notes of one title keep the order of the rows of the build.
        list.sort((one, two) => READER_ORDER.compare(one.title, two.title))
    }
    return found
}

/**
 * The tree with only the folders whose names hold every word of the query
 * (no letter case, no accents), each whole, the notes that the rows of the
 * title index find (issue 293), and the folders above them, which show the
 * way to them with none of their own notes but the notes found in them. A
 * note matches when each word is in its title or in the name of a folder of
 * its path, and one word at least in its title; a note of a folder that
 * matches is in that folder. The notes of a folder load only when it opens:
 * without rows the filter finds no note. The count of a folder above a match
 * is the count of the matches under it. `undefined` when nothing matches; the
 * tree itself for a query with no word.
 */
export function filteredTree(
    root: FolderNode,
    query: string,
    rows: readonly TitleRow[] = []
): FolderNode | undefined {
    const wanted = foldedWords(query)
    if (wanted.length === 0) return root
    const found = foundNotes(root, wanted, rows)
    const keep = (node: FolderNode, top: boolean): FolderNode | undefined => {
        if (!top && matches(wanted, foldedWords(node.name))) return node
        const folders = node.folders.flatMap((inside) => {
            const kept = keep(inside, false)
            return kept === undefined ? [] : [kept]
        })
        const notes = found.get(node) ?? []
        const count = folders.reduce((sum, inside) => sum + inside.count, notes.length)
        if (count === 0) return undefined
        return { ...node, count, own: 0, folders, ...(notes.length > 0 ? { found: notes } : {}) }
    }
    return keep(root, true)
}
