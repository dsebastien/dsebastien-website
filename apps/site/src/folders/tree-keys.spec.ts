import { describe, expect, test } from 'bun:test'
import { treeKey, type TreeRow } from './tree-keys.ts'

// The keys of the folder tree (issue 205), as the tree pattern of WAI-ARIA
// says: the rows that show, in their order, and what a key does on one.

// 0 Garden (open)
// 1   Beds (closed)
// 2   Rain barrel
// 3 Kitchen (closed)
// 4 Welcome
const ROWS: TreeRow[] = [
    { parent: -1, folder: true, expanded: true },
    { parent: 0, folder: true, expanded: false },
    { parent: 0, folder: false, expanded: false },
    { parent: -1, folder: true, expanded: false },
    { parent: -1, folder: false, expanded: false }
]

describe('the keys of the folder tree', () => {
    test('the down and up arrows move to the next and the previous row, and stop at the ends', () => {
        expect(treeKey(ROWS, 0, 'ArrowDown')).toEqual({ action: 'focus', row: 1 })
        expect(treeKey(ROWS, 2, 'ArrowUp')).toEqual({ action: 'focus', row: 1 })
        expect(treeKey(ROWS, 4, 'ArrowDown')).toBeUndefined()
        expect(treeKey(ROWS, 0, 'ArrowUp')).toBeUndefined()
    })

    test('the right arrow opens a closed folder, then goes to its first row', () => {
        expect(treeKey(ROWS, 1, 'ArrowRight')).toEqual({ action: 'expand', row: 1 })
        expect(treeKey(ROWS, 0, 'ArrowRight')).toEqual({ action: 'focus', row: 1 })
        expect(treeKey(ROWS, 2, 'ArrowRight')).toBeUndefined()
    })

    test('the left arrow closes an open folder, else goes to the folder of the row', () => {
        expect(treeKey(ROWS, 0, 'ArrowLeft')).toEqual({ action: 'collapse', row: 0 })
        expect(treeKey(ROWS, 2, 'ArrowLeft')).toEqual({ action: 'focus', row: 0 })
        expect(treeKey(ROWS, 1, 'ArrowLeft')).toEqual({ action: 'focus', row: 0 })
        expect(treeKey(ROWS, 3, 'ArrowLeft')).toBeUndefined()
    })

    test('Home and End go to the first and the last row that shows', () => {
        expect(treeKey(ROWS, 2, 'Home')).toEqual({ action: 'focus', row: 0 })
        expect(treeKey(ROWS, 2, 'End')).toEqual({ action: 'focus', row: 4 })
    })

    test('Enter and Space open or close a folder, and Enter opens a note', () => {
        expect(treeKey(ROWS, 0, 'Enter')).toEqual({ action: 'collapse', row: 0 })
        expect(treeKey(ROWS, 3, ' ')).toEqual({ action: 'expand', row: 3 })
        expect(treeKey(ROWS, 4, 'Enter')).toEqual({ action: 'activate', row: 4 })
        expect(treeKey(ROWS, 4, ' ')).toEqual({ action: 'activate', row: 4 })
    })

    test('another key does nothing, and so does a row that is not there', () => {
        expect(treeKey(ROWS, 0, 'a')).toBeUndefined()
        expect(treeKey([], 0, 'ArrowDown')).toBeUndefined()
        expect(treeKey(ROWS, 9, 'Home')).toBeUndefined()
    })
})
