import {
    filteredTree,
    folderListFrom,
    folderNodesOf,
    folderNotesFile,
    folderNotesFrom,
    notesOf,
    titleKeysFrom,
    titlePartFile,
    titlePartOf,
    titleQueryOf,
    titleRowsFrom,
    type FolderListData,
    type FolderNode,
    type FolderNoteEntry,
    type TitleKeys,
    type TreeNote
} from './folder-format.ts'
import { treeKey, type TreeRow } from './tree-keys.ts'
import type { TitleRow } from '../search/titles.ts'

// The folder tree of the folders page and of the drawer (issue 205, NAV-15;
// issue 211): it loads the folder list (PERF-26), shows the filter and the
// tree, and loads the notes of a folder and writes its rows only when the
// reader opens it. A folder shows its first notes and a row that shows them
// all, so a folder with thousands of notes stays fast. The drawer gives the
// place of the current page: the folders of its path open, and its note is
// marked, and a button can reveal that note again (issue 261).
// The tree follows the tree pattern of WAI-ARIA: `tree`, `treeitem` and
// `group`, `aria-expanded` on a folder, one row in the tab order, and the
// keys of `tree-keys.ts`. A note is a plain link.
// The filter finds folders by their names and notes by their titles (issue
// 293): it reads the title index of the search, from the URLs of the palette
// so that the browser keeps one copy (`folder-format.ts`), and only from the
// first query that needs it. The folders that match show first, the notes
// when their part of the index comes.

/** The notes that a folder shows before its row "Show all N notes". */
export const NOTES_SHOWN = 100

/** The rows that a filter opens at most by itself; the other folders stay closed. */
const FILTER_ROWS = 400

/** How long the filter waits after a key, in milliseconds. */
const FILTER_DELAY = 150

const SVG = 'http://www.w3.org/2000/svg'

/** The title index of the search (`TITLES` of the palette, `TITLES_FOLDER`): `.json` is its keys file. */
export const TITLE_INDEX = '/-/search/titles'

/** Where the notes of a filter stand: found, still searched, or not searched as the titles did not load. */
type TitleState = 'done' | 'looking' | 'failed'

/** The notes of a folder that came from another folder list: a deploy came after the page loaded. */
class OtherList extends Error {}

interface Shown {
    readonly node: FolderNode
    readonly notes: readonly FolderNoteEntry[]
    /** The number of notes that show before the row "Show all". */
    readonly first: number
}

/** The elements of the tree. */
export interface FolderTreeParts {
    readonly tree: HTMLUListElement
    /** The element that holds the filter, hidden until the folder list has loaded. */
    readonly ready?: HTMLElement
    readonly filter: HTMLInputElement
    readonly status?: HTMLElement
    /**
     * The button that reveals the note of the current page again: it opens the folders of its
     * path, clears a filter that hides it, scrolls the tree (never the page) to it, and moves the
     * focus to it. The folders that the reader opened stay open.
     */
    readonly reveal?: HTMLElement
}

/** The place of the current page: the vault folder of its note, and its canonical path. */
export interface FolderTreeHere {
    readonly folder: string
    readonly note: string
}

export interface FolderTreeOptions {
    /** The path of the folder list; the notes of each folder load from its folder. */
    readonly listPath: string
    /** The fetch of a file of the tree, by its path. */
    readonly load?: (path: string) => Promise<Response>
    /** Opens the tree at this place. */
    readonly here?: FolderTreeHere
}

function counted(value: number, one: string, many: string): string {
    return `${value.toLocaleString('en')} ${value === 1 ? one : many}`
}

/**
 * Mounts the folder tree on its elements.
 *
 * @param parts the tree, its filter and its status line
 * @param options the path of the folder list, the fetch, and the place of the current page
 * @returns false when the folder list did not load: the caller can try again
 */
export async function mountFolderTree(
    document: Document,
    parts: FolderTreeParts,
    options: FolderTreeOptions
): Promise<boolean> {
    const { tree, ready, filter, status, reveal } = parts
    const { listPath, here } = options
    const load = options.load ?? ((path: string) => fetch(path))
    const say = (text: string): void => {
        if (status != null) status.textContent = text
    }
    say('Loading the folders…')
    let data: FolderListData
    try {
        const response = await load(listPath)
        if (!response.ok) throw new Error(String(response.status))
        data = folderListFrom(await response.json())
    } catch {
        say('The folders could not load. Reload the page to try again.')
        return false
    }
    const top = folderNodesOf(data.root)
    // The folders of the list itself; a filter makes new ones for the folders above a match.
    const listed = new WeakSet<FolderNode>()
    const remember = (node: FolderNode): void => {
        listed.add(node)
        node.folders.forEach(remember)
    }
    remember(top)
    /** The folder whose rows the tree shows: the top, or the tree of a filter. */
    let shownRoot: FolderNode | undefined
    const folders = new WeakMap<Element, FolderNode>()
    const mores = new WeakMap<Element, Shown>()

    // The notes of each folder, loaded one time, beside the folder list.
    const notesFolder = listPath.slice(0, listPath.lastIndexOf('/') + 1)

    // The title index of the search: its keys file loads at the first query
    // that needs it, one time (a failed read is tried again at the next
    // query), and each part one time.
    let titleKeys: Promise<TitleKeys> | undefined
    const keysOfTitles = (): Promise<TitleKeys> => {
        if (titleKeys === undefined) {
            const reading = load(`${TITLE_INDEX}.json`).then(async (response) => {
                if (!response.ok) throw new Error(String(response.status))
                return titleKeysFrom(await response.json())
            })
            reading.catch(() => {
                if (titleKeys === reading) titleKeys = undefined
            })
            titleKeys = reading
        }
        return titleKeys
    }
    const titleParts = new Map<string, Promise<readonly TitleRow[] | undefined>>()
    /** The rows of the one part of the title index that answers these words; none when no title can. */
    const titleRowsFor = async (words: string): Promise<readonly TitleRow[]> => {
        // A part that a new publication renamed (404) makes the filter read the keys again, one time.
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const reading = keysOfTitles()
            const index = await reading
            const part = titlePartOf(words, index.keys)
            if (part === undefined) return []
            const hash = index.parts[part.key]
            if (hash !== undefined) {
                const file = `${TITLE_INDEX}/${titlePartFile(part.key, hash)}.json`
                let rows = titleParts.get(file)
                if (rows === undefined) {
                    rows = load(file).then(async (response) => {
                        if (response.status === 404) return undefined
                        if (!response.ok) throw new Error(String(response.status))
                        return titleRowsFrom(await response.json())
                    })
                    titleParts.set(file, rows)
                }
                const read = await rows.catch((error: unknown) => {
                    titleParts.delete(file)
                    throw error
                })
                if (read !== undefined) return read
                titleParts.delete(file)
            }
            if (titleKeys === reading) titleKeys = undefined
        }
        return []
    }

    const loads = new Map<number, Promise<readonly FolderNoteEntry[]>>()
    const notesOfFolder = (node: FolderNode): Promise<readonly FolderNoteEntry[]> => {
        let loading = loads.get(node.file)
        if (loading === undefined) {
            loading = load(`${notesFolder}${folderNotesFile(node.file)}`).then(async (response) => {
                if (!response.ok) throw new Error(String(response.status))
                const notes = folderNotesFrom(await response.json())
                if (notes.key !== data.key) throw new OtherList()
                return notes.notes
            })
            loads.set(node.file, loading)
            loading.catch(() => loads.delete(node.file))
        }
        return loading
    }

    /**
     * Scrolls the box of the tree, never the page, so that this row is in its middle. On a low
     * screen the menu of a phone scrolls as a whole (`drawer.css`), and this box does not.
     */
    const scrollTreeTo = (row: HTMLElement): void => {
        const box = tree.parentElement
        if (box === null) return
        const offset = row.getBoundingClientRect().top - box.getBoundingClientRect().top
        box.scrollTop += offset - (box.clientHeight - row.offsetHeight) / 2
    }

    const chevron = (): SVGSVGElement => {
        const svg = document.createElementNS(SVG, 'svg')
        svg.setAttribute('viewBox', '0 0 24 24')
        svg.setAttribute('fill', 'none')
        svg.setAttribute('stroke', 'currentColor')
        svg.setAttribute('stroke-width', '2')
        svg.setAttribute('stroke-linecap', 'round')
        svg.setAttribute('stroke-linejoin', 'round')
        svg.setAttribute('aria-hidden', 'true')
        svg.setAttribute('class', 'folder-chevron')
        const path = document.createElementNS(SVG, 'path')
        path.setAttribute('d', 'm9 6 6 6-6 6')
        svg.append(path)
        return svg
    }

    const folderItem = (node: FolderNode): HTMLLIElement => {
        const item = document.createElement('li')
        item.setAttribute('role', 'treeitem')
        item.setAttribute('aria-expanded', 'false')
        // The name for a screen reader and for voice control starts with the
        // visible text: the name of the folder, a space, the count (WCAG
        // 2.5.3, issue 297). The space of the row is for this text only.
        item.setAttribute('aria-label', `${node.name} ${counted(node.count, 'note', 'notes')}`)
        item.tabIndex = -1
        const row = document.createElement('div')
        row.className = 'folder-row'
        const name = document.createElement('span')
        name.className = 'folder-name'
        name.textContent = node.name
        const count = document.createElement('span')
        count.className = 'folder-count'
        count.textContent = node.count.toLocaleString('en')
        row.append(chevron(), name, ' ', count)
        item.append(row)
        folders.set(item, node)
        return item
    }

    /** The row of a note: a plain link, marked when a filter found it by its title. */
    const noteItem = (note: TreeNote, found: boolean): HTMLLIElement => {
        const item = document.createElement('li')
        item.setAttribute('role', 'none')
        const link = document.createElement('a')
        link.setAttribute('role', 'treeitem')
        link.className = found ? 'folder-note folder-match' : 'folder-note'
        link.href = note.path
        link.tabIndex = -1
        link.textContent = note.title
        if (here !== undefined && note.path === here.note) {
            link.setAttribute('aria-current', 'page')
            link.classList.add('folder-current')
        }
        item.append(link)
        return item
    }

    const noteItems = (shown: Shown, from: number, to: number): HTMLLIElement[] =>
        notesOf(shown.node.path, shown.notes)
            .slice(from, to)
            .map((note) => noteItem(note, false))

    const moreItem = (shown: Shown): HTMLLIElement => {
        const item = document.createElement('li')
        item.setAttribute('role', 'treeitem')
        item.className = 'folder-more'
        item.tabIndex = -1
        item.dataset['more'] = ''
        item.textContent = `Show all ${counted(shown.notes.length, 'note', 'notes')}`
        mores.set(item, shown)
        return item
    }

    /**
     * The rows of a folder: its folders, the notes that a filter found in it,
     * then its first notes, then the row that shows them all. The notes come
     * when their file has loaded; until then a line that is not a row of the
     * tree says so.
     */
    const fill = (list: HTMLUListElement, node: FolderNode): number => {
        const found = node.found ?? []
        list.append(...node.folders.map(folderItem), ...found.map((note) => noteItem(note, true)))
        if (node.own > 0) {
            const waiting = document.createElement('li')
            waiting.setAttribute('role', 'none')
            waiting.className = 'folder-wait'
            waiting.textContent = 'Loading the notes…'
            list.append(waiting)
            notesOfFolder(node).then(
                (notes) => {
                    // The current note shows, even when it is past the first notes.
                    const at =
                        here === undefined
                            ? -1
                            : notesOf(node.path, notes).findIndex((one) => one.path === here.note)
                    const shown = { node, notes, first: Math.max(NOTES_SHOWN, at + 1) }
                    waiting.replaceWith(
                        ...noteItems(shown, 0, shown.first),
                        ...(notes.length > shown.first ? [moreItem(shown)] : [])
                    )
                    const current = list.querySelector<HTMLElement>('.folder-current')
                    if (current !== null) scrollTreeTo(current)
                },
                (error: unknown) => {
                    waiting.textContent =
                        error instanceof OtherList
                            ? 'The folders changed since this page loaded. Reload the page.'
                            : 'The notes could not load. Reload the page to try again.'
                }
            )
        }
        return node.folders.length + found.length + Math.min(node.own, NOTES_SHOWN + 1)
    }

    const expand = (item: Element): number => {
        const node = folders.get(item)
        if (node === undefined || item.getAttribute('aria-expanded') !== 'false') return 0
        let group = item.querySelector<HTMLUListElement>(':scope > [role="group"]')
        let rows = 0
        if (group === null) {
            group = document.createElement('ul')
            group.setAttribute('role', 'group')
            rows = fill(group, node)
            item.append(group)
        }
        group.hidden = false
        item.setAttribute('aria-expanded', 'true')
        return rows
    }

    const collapse = (item: Element): void => {
        const group = item.querySelector<HTMLElement>(':scope > [role="group"]')
        if (group !== null) group.hidden = true
        item.setAttribute('aria-expanded', 'false')
    }

    /** Puts this row alone in the tab order. */
    const enter = (item: HTMLElement): void => {
        for (const other of tree.querySelectorAll<HTMLElement>('[tabindex="0"]')) {
            other.tabIndex = -1
        }
        item.tabIndex = 0
    }

    const focus = (item: HTMLElement | undefined): void => {
        if (item === undefined) return
        enter(item)
        item.focus()
    }

    /** Shows every note of the folder of a row "Show all N notes", and gives the focus to the first new one. */
    const showAll = (more: HTMLElement): void => {
        const shown = mores.get(more)
        if (shown === undefined) return
        const rest = noteItems(shown, shown.first, shown.notes.length)
        more.replaceWith(...rest)
        focus(rest[0]?.querySelector<HTMLElement>('[role="treeitem"]') ?? undefined)
    }

    /** The rows that show, in their order, as the keys read them. */
    const visibleRows = (): { items: HTMLElement[]; rows: TreeRow[] } => {
        const items = [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter(
            (item) => item.parentElement?.closest('[role="group"][hidden]') == null
        )
        const index = new Map(items.map((item, at) => [item, at]))
        const rows = items.map((item) => {
            const parent = item.parentElement?.closest('[role="group"]')?.parentElement
            const expanded = item.getAttribute('aria-expanded')
            return {
                parent: parent == null ? -1 : (index.get(parent) ?? -1),
                folder: expanded !== null,
                expanded: expanded === 'true'
            }
        })
        return { items, rows }
    }

    /**
     * Writes the tree of this folder: its top rows, and the folders that a
     * filter opens by itself: the folders above a match, never a match, so
     * that a filter loads no notes.
     */
    const show = (shown: FolderNode, open: boolean): void => {
        shownRoot = shown
        tree.replaceChildren()
        let rows = fill(tree, shown)
        if (open) {
            // The folders in the order of the page, while the rows stay few.
            for (let at = 0; at < tree.querySelectorAll('[aria-expanded]').length; at += 1) {
                if (rows >= FILTER_ROWS) break
                const item = tree.querySelectorAll('[aria-expanded]')[at]
                const node = item === undefined ? undefined : folders.get(item)
                if (item !== undefined && node !== undefined && !listed.has(node)) {
                    rows += expand(item)
                }
            }
        }
        const first = tree.querySelector<HTMLElement>('[role="treeitem"]')
        if (first !== null) first.tabIndex = 0
    }

    /**
     * Opens the folders of the path of the current page in the tree that
     * shows, as far as it has them: their notes load, and the current note is
     * marked. Folders that are open stay open.
     *
     * @returns the folder of the note when its notes show, or when a filter
     *   found the note in it, else `undefined` (a filter hides it, or the
     *   list does not have the whole path)
     */
    const openHere = (): FolderNode | undefined => {
        if (here === undefined || shownRoot === undefined) return undefined
        let list: Element = tree
        let node = shownRoot
        for (const name of here.folder.split('/')) {
            if (name === '') break
            const next = node.folders.find((inside) => inside.name === name)
            const item = [...list.children].find((row) => folders.get(row) === next)
            if (next === undefined || item === undefined) return undefined
            expand(item)
            const group = item.querySelector(':scope > [role="group"]')
            if (group === null) return undefined
            list = group
            node = next
        }
        // A folder of a filter shows no notes of its own, only the notes found in it.
        const found = node.found?.some((note) => note.path === here.note) ?? false
        return listed.has(node) || found ? node : undefined
    }

    tree.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null
        const more = target?.closest<HTMLElement>('[data-more]')
        if (more != null) {
            showAll(more)
            return
        }
        const item = target?.closest('.folder-row')?.parentElement
        if (item == null) return
        enter(item)
        if (item.getAttribute('aria-expanded') === 'true') collapse(item)
        else expand(item)
    })

    tree.addEventListener('focusin', (event) => {
        if (
            event.target instanceof HTMLElement &&
            event.target.getAttribute('role') === 'treeitem'
        ) {
            enter(event.target)
        }
    })

    tree.addEventListener('keydown', (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return
        const current =
            event.target instanceof Element
                ? event.target.closest<HTMLElement>('[role="treeitem"]')
                : null
        if (current === null) return
        const { items, rows } = visibleRows()
        const action = treeKey(rows, items.indexOf(current), event.key)
        if (action === undefined) return
        const item = items[action.row]
        if (item === undefined) return
        // Enter on a note is the link of the browser.
        if (
            action.action === 'activate' &&
            event.key === 'Enter' &&
            item instanceof HTMLAnchorElement
        ) {
            return
        }
        event.preventDefault()
        if (action.action === 'focus') focus(item)
        else if (action.action === 'expand') expand(item)
        else if (action.action === 'collapse') collapse(item)
        else if (item.dataset['more'] !== undefined) showAll(item)
        else item.click()
    })

    let timer: ReturnType<typeof setTimeout> | undefined
    /** The number of the last filter: a part of the title index that comes late serves it only. */
    let asked = 0

    /** The folders that match whole and the notes found under a tree of a filter. */
    const matchesIn = (node: FolderNode): { folders: number; notes: number } => {
        if (node !== top && listed.has(node)) return { folders: 1, notes: 0 }
        return node.folders.reduce(
            (sum, inside) => {
                const one = matchesIn(inside)
                return { folders: sum.folders + one.folders, notes: sum.notes + one.notes }
            },
            { folders: 0, notes: node.found?.length ?? 0 }
        )
    }

    /** The status line of a filter. */
    const matchLine = (folders: number, notes: number, state: TitleState): string => {
        const counts = [
            ...(folders > 0 ? [counted(folders, 'folder', 'folders')] : []),
            ...(notes > 0 ? [counted(notes, 'note', 'notes')] : [])
        ]
        let line = `${counts.join(' and ')} ${folders + notes === 1 ? 'matches' : 'match'}.`
        if (counts.length === 0) {
            line = state === 'done' ? 'No folder and no note match.' : 'No folder matches.'
        }
        if (state === 'looking') return `${line} Looking for the notes…`
        if (state === 'failed') return `${line} The titles of the notes could not load.`
        return line
    }

    /** Shows the tree of a filter (when `draw`), and says what matches. */
    const showFilter = (kept: FolderNode | undefined, state: TitleState, draw: boolean): void => {
        if (kept === undefined) {
            shownRoot = undefined
            tree.replaceChildren()
            tree.hidden = true
            say(matchLine(0, 0, state))
            return
        }
        tree.hidden = false
        const filtered = kept !== top
        if (draw) {
            show(kept, filtered)
            if (!filtered) openHere()
        }
        const { folders: matched, notes } = matchesIn(kept)
        say(filtered ? matchLine(matched, notes, state) : '')
    }

    const apply = (): void => {
        clearTimeout(timer)
        timer = undefined
        asked += 1
        const ask = asked
        const query = filter.value
        const words = titleQueryOf(top, query)
        showFilter(filteredTree(top, query), words === undefined ? 'done' : 'looking', true)
        if (words === undefined) return
        titleRowsFor(words).then(
            (rows) => {
                if (ask !== asked) return
                const kept = filteredTree(top, query, rows)
                // The tree is drawn again only when notes were found: the folders already show.
                showFilter(kept, 'done', kept !== undefined && matchesIn(kept).notes > 0)
            },
            () => {
                if (ask === asked) showFilter(filteredTree(top, query), 'failed', false)
            }
        )
    }
    filter.addEventListener('input', () => {
        clearTimeout(timer)
        timer = setTimeout(apply, FILTER_DELAY)
    })

    /** Reveals the note of the current page (`reveal` of the parts). */
    const revealHere = (): void => {
        // A filter that the reader typed and that has not run yet runs first.
        if (timer !== undefined) apply()
        let folder = openHere()
        if (folder === undefined && filter.value !== '') {
            filter.value = ''
            apply()
            folder = openHere()
        }
        if (folder === undefined) return
        const focusCurrent = (): void => {
            const current = tree.querySelector<HTMLElement>('.folder-current')
            if (current === null) return
            scrollTreeTo(current)
            enter(current)
            current.focus({ preventScroll: true })
            // A box that does not scroll is in one that does.
            current.scrollIntoView({ block: 'nearest' })
        }
        // A note that a filter found shows already: no file of notes to wait for.
        if (!listed.has(folder)) focusCurrent()
        else notesOfFolder(folder).then(focusCurrent, () => undefined)
    }
    reveal?.addEventListener('click', revealHere)
    reveal?.removeAttribute('disabled')

    show(top, false)
    openHere()
    if (ready != null) ready.hidden = false
    tree.hidden = false
    say('')
    return true
}
