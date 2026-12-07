// The keys of the folder tree (issue 205), after the tree pattern of the
// WAI-ARIA Authoring Practices: a pure function of the rows that show, so a
// test runs it with no page.

/** A row of the tree that shows: a folder, a note, or the row that shows every note of a folder. */
export interface TreeRow {
    /** The index of the row of its folder, or -1 at the top. */
    readonly parent: number
    readonly folder: boolean
    /** For a folder: true when its rows show. */
    readonly expanded: boolean
}

/** What a key does: move the focus to a row, open or close a folder, or use a row. */
export interface TreeAction {
    readonly action: 'focus' | 'expand' | 'collapse' | 'activate'
    readonly row: number
}

/**
 * What a key does on the row `at` of these rows. `undefined`: nothing, and
 * the key keeps what the browser does with it.
 *
 * - Down and Up: the next and the previous row;
 * - Right: opens a closed folder; on an open folder, its first row;
 * - Left: closes an open folder; else the folder of the row;
 * - Home and End: the first and the last row;
 * - Enter and Space: open or close a folder; use a note or another row.
 */
export function treeKey(rows: readonly TreeRow[], at: number, key: string): TreeAction | undefined {
    const row = rows[at]
    if (row === undefined) return undefined
    const focus = (index: number): TreeAction | undefined =>
        index >= 0 && index < rows.length ? { action: 'focus', row: index } : undefined
    switch (key) {
        case 'ArrowDown':
            return focus(at + 1)
        case 'ArrowUp':
            return focus(at - 1)
        case 'Home':
            return focus(0)
        case 'End':
            return focus(rows.length - 1)
        case 'ArrowRight':
            if (!row.folder) return undefined
            if (!row.expanded) return { action: 'expand', row: at }
            return rows[at + 1]?.parent === at ? focus(at + 1) : undefined
        case 'ArrowLeft':
            if (row.folder && row.expanded) return { action: 'collapse', row: at }
            return focus(row.parent)
        case 'Enter':
        case ' ':
            if (!row.folder) return { action: 'activate', row: at }
            return { action: row.expanded ? 'collapse' : 'expand', row: at }
        default:
            return undefined
    }
}
