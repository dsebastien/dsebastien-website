import {
    filteredTree,
    folderPathIn,
    folderTreeFrom,
    notesOf,
    type FolderEntry,
    type FolderTreeData
} from './folder-format.ts'
import { treeKey, type TreeRow } from './tree-keys.ts'

// The script of the folder tree page (issue 205, NAV-15): it loads the data
// file (PERF-26), shows the filter and the tree, and writes the rows of a
// folder only when the reader opens it. A folder shows its first notes and a
// row that shows them all, so a folder with thousands of notes stays fast.
// The tree follows the tree pattern of WAI-ARIA: `tree`, `treeitem` and
// `group`, `aria-expanded` on a folder, one row in the tab order, and the
// keys of `tree-keys.ts`. A note is a plain link.

/** The notes that a folder shows before its row "Show all N notes". */
export const NOTES_SHOWN = 100

/** The rows that a filter opens at most by itself; the other folders stay closed. */
const FILTER_ROWS = 400

/** How long the filter waits after a key, in milliseconds. */
const FILTER_DELAY = 150

const SVG = 'http://www.w3.org/2000/svg'

interface Shown {
    readonly entry: FolderEntry
    readonly path: string
}

function counted(value: number, one: string, many: string): string {
    return `${value.toLocaleString('en')} ${value === 1 ? one : many}`
}

/** Starts the folder tree page. */
export async function startFoldersPage(document: Document): Promise<void> {
    const root = document.querySelector<HTMLElement>('[data-folders]')
    const tree = root?.querySelector<HTMLUListElement>('[data-folders-tree]')
    const ready = root?.querySelector<HTMLElement>('[data-folders-ready]')
    const filter = root?.querySelector<HTMLInputElement>('[data-folders-filter]')
    const status = root?.querySelector<HTMLElement>('[data-folders-status]')
    if (root == null || tree == null || ready == null || filter == null) return
    const say = (text: string): void => {
        if (status != null) status.textContent = text
    }
    say('Loading the folders…')
    let data: FolderTreeData
    try {
        const response = await fetch(root.dataset['foldersData'] ?? '')
        if (!response.ok) throw new Error(String(response.status))
        data = folderTreeFrom(await response.json())
    } catch {
        say('The folders could not load. Reload the page to try again.')
        return
    }
    const folders = new WeakMap<Element, Shown>()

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

    const folderItem = (entry: FolderEntry, path: string): HTMLLIElement => {
        const item = document.createElement('li')
        item.setAttribute('role', 'treeitem')
        item.setAttribute('aria-expanded', 'false')
        item.setAttribute('aria-label', `${entry[0]}, ${counted(entry[1], 'note', 'notes')}`)
        item.tabIndex = -1
        const row = document.createElement('div')
        row.className = 'folder-row'
        const name = document.createElement('span')
        name.className = 'folder-name'
        name.textContent = entry[0]
        const count = document.createElement('span')
        count.className = 'folder-count'
        count.textContent = entry[1].toLocaleString('en')
        row.append(chevron(), name, count)
        item.append(row)
        folders.set(item, { entry, path })
        return item
    }

    const noteItems = (shown: Shown, from: number, to: number): HTMLLIElement[] =>
        notesOf(shown.path, shown.entry)
            .slice(from, to)
            .map((note) => {
                const item = document.createElement('li')
                item.setAttribute('role', 'none')
                const link = document.createElement('a')
                link.setAttribute('role', 'treeitem')
                link.className = 'folder-note'
                link.href = note.path
                link.tabIndex = -1
                link.textContent = note.title
                item.append(link)
                return item
            })

    const moreItem = (shown: Shown): HTMLLIElement => {
        const item = document.createElement('li')
        item.setAttribute('role', 'treeitem')
        item.className = 'folder-more'
        item.tabIndex = -1
        item.dataset['more'] = ''
        item.textContent = `Show all ${counted(shown.entry[3].length, 'note', 'notes')}`
        folders.set(item, shown)
        return item
    }

    /** The rows of a folder: its folders, then its first notes, then the row that shows them all. */
    const fill = (list: HTMLUListElement, shown: Shown): number => {
        list.append(
            ...shown.entry[2].map((inside) =>
                folderItem(inside, folderPathIn(shown.path, inside[0]))
            ),
            ...noteItems(shown, 0, NOTES_SHOWN)
        )
        if (shown.entry[3].length > NOTES_SHOWN) list.append(moreItem(shown))
        return shown.entry[2].length + Math.min(shown.entry[3].length, NOTES_SHOWN + 1)
    }

    const expand = (item: Element): number => {
        const shown = folders.get(item)
        if (shown === undefined || item.getAttribute('aria-expanded') !== 'false') return 0
        let group = item.querySelector<HTMLUListElement>(':scope > [role="group"]')
        let rows = 0
        if (group === null) {
            group = document.createElement('ul')
            group.setAttribute('role', 'group')
            rows = fill(group, shown)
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
        const shown = folders.get(more)
        if (shown === undefined) return
        const rest = noteItems(shown, NOTES_SHOWN, shown.entry[3].length)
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

    /** Writes the tree of this folder: its top rows, and the folders that a filter opens by itself. */
    const show = (top: FolderEntry, open: boolean): void => {
        tree.replaceChildren()
        let rows = fill(tree, { entry: top, path: '' })
        if (open) {
            // The folders in the order of the page, while the rows stay few.
            for (let at = 0; at < tree.querySelectorAll('[aria-expanded]').length; at += 1) {
                if (rows >= FILTER_ROWS) break
                const item = tree.querySelectorAll('[aria-expanded]')[at]
                if (item !== undefined) rows += expand(item)
            }
        }
        const first = tree.querySelector<HTMLElement>('[role="treeitem"]')
        if (first !== null) first.tabIndex = 0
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
    const apply = (): void => {
        const query = filter.value
        const kept = filteredTree(data.root, query)
        if (kept === undefined) {
            tree.replaceChildren()
            tree.hidden = true
            say('No folder and no note match.')
            return
        }
        tree.hidden = false
        const filtered = kept !== data.root
        show(kept, filtered)
        say(filtered ? `${counted(kept[1], 'note matches', 'notes match')}.` : '')
    }
    filter.addEventListener('input', () => {
        clearTimeout(timer)
        timer = setTimeout(apply, FILTER_DELAY)
    })

    show(data.root, false)
    ready.hidden = false
    tree.hidden = false
    say('')
}
