import { mountFolderTree } from './folder-view.ts'

// The script of the folder tree page (issue 205, NAV-15): it finds the filter
// and the tree of the page and mounts the folder tree on them
// (`folder-view.ts`, which the drawer of issue 211 shares).

export { NOTES_SHOWN } from './folder-view.ts'

/**
 * Starts the folder tree page.
 *
 * @param load the fetch of a file of the tree, by its path.
 */
export async function startFoldersPage(
    document: Document,
    load: (path: string) => Promise<Response> = (path) => fetch(path)
): Promise<void> {
    const root = document.querySelector<HTMLElement>('[data-folders]')
    const tree = root?.querySelector<HTMLUListElement>('[data-folders-tree]')
    const ready = root?.querySelector<HTMLElement>('[data-folders-ready]')
    const filter = root?.querySelector<HTMLInputElement>('[data-folders-filter]')
    const status = root?.querySelector<HTMLElement>('[data-folders-status]')
    if (root == null || tree == null || ready == null || filter == null) return
    await mountFolderTree(
        document,
        { tree, ready, filter, ...(status == null ? {} : { status }) },
        { listPath: root.dataset['foldersData'] ?? '', load }
    )
}
