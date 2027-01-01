import { describe, expect, test } from 'bun:test'
import { expectLinear } from '@dsebastien-website/testing'
import type { Row, RowGroup } from './center.ts'
import { NO_CHOICES } from './center.ts'
import type { QueueLists } from './queue.ts'
import {
    flatLines,
    folderKeepTitle,
    folderRemovalTitle,
    isRemovableRow,
    tickFolder,
    folderTickLeft,
    folderTickOf,
    folderTickText,
    folderTree,
    rowsOfFolder,
    treeLines
} from './folder-tree.ts'
import type { FolderLine, TreeLine } from './folder-tree.ts'

// The tree of folders of the lists of the publication center (issue 235):
// the folders of the shown rows with their counts, the compact chains, the
// open folders, the tri-state box of a folder and what its tick leaves. The
// paths are invented.

function rowOf(path: string, group: RowGroup = 'candidate', change: Partial<Row> = {}): Row {
    return {
        path,
        group,
        checkable: group !== 'unchanged',
        ticked: false,
        locked: false,
        ...change
    }
}

/** A line as text, for a short expectation: a folder with its counts, a note with its name. */
function textOf(line: TreeLine): string {
    const indent = '  '.repeat(line.depth)
    if (line.kind === 'note') {
        return `${indent}${line.label}`
    }
    const mark = line.open ? 'v' : '>'
    return `${indent}${mark} ${line.label} ${String(line.ticked)}/${String(line.boxes)} (${String(line.notes)})`
}

const ALL_OPEN = (): boolean => true

describe('the tree of the shown rows', () => {
    const rows = [
        rowOf('Garden/Herbs/Basil.md', 'candidate', { ticked: true }),
        rowOf('Garden/Herbs/Mint.md'),
        rowOf('Garden/Plan.canvas'),
        rowOf('Garden/Alpha.md', 'candidate', { ticked: true }),
        rowOf('Shed/Tools/Saws/Hand saw.md'),
        rowOf('Shed/Tools/Saws/Band saw.md'),
        rowOf('Readme.md')
    ]

    test('folders come first, by name, then the notes of the folder; a note shows its name without .md', () => {
        expect(treeLines(folderTree(rows), ALL_OPEN).map(textOf)).toEqual([
            'v Garden 2/4 (4)',
            '  v Herbs 1/2 (2)',
            '    Basil',
            '    Mint',
            '  Plan.canvas',
            '  Alpha',
            'v Shed / Tools / Saws 0/2 (2)',
            '  Hand saw',
            '  Band saw',
            'Readme'
        ])
    })

    test('a folder with one child folder and no note shows on one row with it (a compact chain)', () => {
        const lines = treeLines(folderTree(rows), ALL_OPEN)
        const chain = lines.find(
            (line): line is FolderLine => line.kind === 'folder' && line.label.startsWith('Shed')
        )
        expect(chain).toMatchObject({
            path: 'Shed/Tools/Saws',
            label: 'Shed / Tools / Saws',
            depth: 0
        })
        // A chain at the top of a filtered list too.
        const one = treeLines(folderTree([rowOf('A/B/C/Note.md')]), ALL_OPEN).map(textOf)
        expect(one).toEqual(['v A / B / C 0/1 (1)', '  Note'])
    })

    test('a closed folder hides its rows; the open state is asked by the path of the deepest folder of a chain', () => {
        const asked: string[] = []
        const lines = treeLines(folderTree(rows), (folder) => {
            asked.push(folder)
            return folder !== 'Garden'
        })
        expect(lines.map(textOf)).toEqual([
            '> Garden 2/4 (4)',
            'v Shed / Tools / Saws 0/2 (2)',
            '  Hand saw',
            '  Band saw',
            'Readme'
        ])
        expect(asked).toEqual(['Garden', 'Shed/Tools/Saws'])
    })

    test('the counts of a folder: notes, boxes, ticks, published notes and removal marks, at any depth', () => {
        const tree = folderTree([
            rowOf('Garden/Stable.md', 'unchanged', { removal: true }),
            rowOf('Garden/Deep/Old.md', 'unchanged'),
            rowOf('Garden/Deep/Edited.md', 'changed', { ticked: true }),
            rowOf('Garden/New.md', 'candidate'),
            rowOf('Garden/Forced.md', 'forced', { ticked: true, locked: true })
        ])
        const top = treeLines(tree, ALL_OPEN)[0]
        expect(top).toMatchObject({
            kind: 'folder',
            path: 'Garden',
            notes: 5,
            boxes: 3,
            ticked: 2,
            removable: 4,
            removals: 1,
            check: 'some'
        })
    })

    test('the tri-state box of a folder: none, some, all, and no box when no row has one', () => {
        const check = (list: Row[]): FolderLine['check'] => {
            const first = treeLines(folderTree(list), ALL_OPEN)[0]
            return first?.kind === 'folder' ? first.check : undefined
        }
        expect(check([rowOf('F/a.md'), rowOf('F/b.md')])).toBe('none')
        expect(check([rowOf('F/a.md', 'candidate', { ticked: true }), rowOf('F/b.md')])).toBe(
            'some'
        )
        expect(
            check([
                rowOf('F/a.md', 'candidate', { ticked: true }),
                rowOf('F/b.md', 'candidate', { ticked: true })
            ])
        ).toBe('all')
        expect(check([rowOf('F/a.md', 'unchanged')])).toBeUndefined()
    })

    test('the rows of a folder, at any depth, also of a folder inside a compact chain', () => {
        const tree = folderTree(rows)
        expect(rowsOfFolder(tree, 'Garden').map((row) => row.path)).toEqual([
            'Garden/Herbs/Basil.md',
            'Garden/Herbs/Mint.md',
            'Garden/Plan.canvas',
            'Garden/Alpha.md'
        ])
        expect(rowsOfFolder(tree, 'Shed/Tools').map((row) => row.path)).toEqual([
            'Shed/Tools/Saws/Hand saw.md',
            'Shed/Tools/Saws/Band saw.md'
        ])
        expect(rowsOfFolder(tree, 'Nowhere')).toEqual([])
        // A folder whose name starts like another one holds only its own rows.
        const near = folderTree([rowOf('Gar/a.md'), rowOf('Garden/b.md')])
        expect(rowsOfFolder(near, 'Gar').map((row) => row.path)).toEqual(['Gar/a.md'])
    })

    test('the flat lines keep the rows in their order, with their full paths', () => {
        expect(
            flatLines(rows.slice(0, 2)).map((line) => [line.kind, line.label, line.depth])
        ).toEqual([
            ['note', 'Garden/Herbs/Basil.md', 0],
            ['note', 'Garden/Herbs/Mint.md', 0]
        ])
    })

    /** The rows of `count` notes, 7 levels deep, in a number of folders that grows with the notes. */
    function manyRows(count: number): Row[] {
        return Array.from({ length: count }, (_, index) => {
            const note = String(index)
            const topic = String(index % Math.ceil(count / 100))
            return rowOf(
                `Area ${String(index % 9)}/Topic ${topic}/Part ${String(index % 5)}/Year ${String(index % 3)}/Month ${String(index % 2)}/Day/Note ${note}.md`,
                'unchanged'
            )
        })
    }

    // A limit of 400 ms failed on a slow machine of CI (issue 308). The real
    // lists have about 20,000 notes (issue 235): the larger tree here.
    test('a tree of the size of the real lists takes a time that grows with its rows, not with their square', async () => {
        const sizes = { 1: manyRows(5_000), 4: manyRows(20_000) }
        await expectLinear((scale) => {
            const lines = treeLines(folderTree(sizes[scale]), ALL_OPEN)
            expect(lines.filter((line) => line.kind === 'note')).toHaveLength(scale * 5_000)
        })
    })

    test('the tree and its lines read each row a fixed number of times, whatever the number of rows', () => {
        const readsPerRow = (count: number): number => {
            let reads = 0
            const counted = manyRows(count).map(
                (row) =>
                    new Proxy(row, {
                        get(target, key) {
                            reads += 1
                            return Reflect.get(target, key) as unknown
                        }
                    })
            )
            treeLines(folderTree(counted), ALL_OPEN)
            return reads / count
        }
        // 18 today: the counts of each of the 7 levels, the path and the group.
        expect(readsPerRow(500)).toBeLessThan(27)
        expect(readsPerRow(2_000)).toBe(readsPerRow(500))
    })
})

describe('the tick of a folder (issue 235, R132)', () => {
    test('a click ticks the folder, unless every row that a tick can change is ticked: then it unticks', () => {
        expect(
            folderTickOf([rowOf('F/a.md'), rowOf('F/b.md', 'candidate', { ticked: true })])
        ).toBe(true)
        expect(
            folderTickOf([
                rowOf('F/a.md', 'candidate', { ticked: true }),
                rowOf('F/b.md', 'movedEdited')
            ])
        ).toBe(false)
        // Nothing ticked and nothing that a tick can change: a tick, so the line says why.
        expect(folderTickOf([rowOf('F/a.md', 'older')])).toBe(true)
        // In To remove, a tick changes a note missing from this vault (R169).
        expect(
            folderTickOf([
                rowOf('F/a.md', 'forced', { ticked: true, locked: true }),
                rowOf('F/b.md', 'missing')
            ])
        ).toBe(true)
    })

    test('a tick leaves the notes that need a tick of their own, the technical updates and the locked rows', () => {
        const rows = [
            rowOf('F/a.md', 'changed'),
            rowOf('F/b.md', 'movedEdited'),
            rowOf('F/c.md', 'older'),
            rowOf('F/d.md', 'technical', { ticked: false, locked: true }),
            rowOf('F/e.md', 'changed', { locked: true, problem: 'The properties cannot be read.' }),
            rowOf('F/f.md', 'forced', { ticked: true, locked: true }),
            // In To remove, a tick takes a note missing from this vault (R169).
            rowOf('F/g.md', 'missing')
        ]
        expect(folderTickLeft(rows, true)).toEqual({ own: 2, technical: 1, locked: 1 })
        expect(folderTickLeft(rows, false)).toEqual({ own: 0, technical: 0, locked: 1 })
        const ticked = [rowOf('F/d.md', 'technical', { ticked: true, locked: true })]
        expect(folderTickLeft(ticked, false)).toEqual({ own: 0, technical: 1, locked: 0 })
    })

    test('the line under the filters says what a tick of a folder left, in plain words', () => {
        expect(folderTickText('F', true, { own: 0, technical: 0, locked: 0 })).toBeUndefined()
        expect(folderTickText('Garden', true, { own: 2, technical: 1, locked: 1 })).toBe(
            'The tick on the folder Garden leaves 2 notes that need a tick of their own, 1 technical update (it follows the line "Technical updates") and 1 note that is locked (a forced removal, a pairing or a note that cannot be ticked).'
        )
        expect(folderTickText('Garden', false, { own: 0, technical: 3, locked: 0 })).toBe(
            'The untick of the folder Garden leaves 3 technical updates (they follow the line "Technical updates").'
        )
    })
})

describe('the choices of a tick of a folder (issue 235)', () => {
    const queue: QueueLists = {
        changed: ['F/Edited.md', 'F/Linked.md', 'G/Linked.md'],
        technicalUpdates: ['F/Linked.md', 'G/Linked.md'],
        new: ['F/Idea.md'],
        missing: [],
        movedEdited: [],
        olderThanPublished: [],
        pairings: [],
        renamed: [],
        toRemove: [],
        unchanged: [],
        unpublishedUnderGuard: []
    } as unknown as QueueLists
    const rows = [
        rowOf('F/Edited.md', 'changed', { ticked: true }),
        rowOf('F/Linked.md', 'technical', { ticked: true, locked: true }),
        rowOf('F/Idea.md')
    ]

    test('ticks and unticks the rows of the folder, and never the line of the technical updates', () => {
        const ticked = tickFolder(queue, NO_CHOICES, rows, true)
        expect(ticked.include).toEqual(['F/Idea.md'])
        expect(ticked.holdTechnical).toBe(false)
        const unticked = tickFolder(queue, ticked, rows, false)
        expect(unticked.include).toEqual([])
        expect(unticked.hold).toEqual(['F/Edited.md'])
        // Unselect shown would hold every technical update: the untick of one folder does not.
        expect(unticked.holdTechnical).toBe(false)
        const held = { ...NO_CHOICES, holdTechnical: true }
        expect(tickFolder(queue, held, rows, true).holdTechnical).toBe(true)
    })

    test('a published note can be removed; a new note and a note on its way out cannot', () => {
        expect(isRemovableRow(rowOf('F/a.md', 'unchanged'))).toBe(true)
        expect(isRemovableRow(rowOf('F/a.md', 'unpublishedUnderGuard'))).toBe(true)
        expect(isRemovableRow(rowOf('F/a.md', 'candidate'))).toBe(false)
        expect(isRemovableRow(rowOf('F/a.md', 'paired'))).toBe(false)
        expect(isRemovableRow(rowOf('F/a.md', 'unchanged', { inProgress: true }))).toBe(false)
    })

    test('the menu items of a folder say how many notes they mark or keep', () => {
        expect(folderRemovalTitle(4895)).toBe('Remove this folder from the site (4,895 notes)…')
        expect(folderRemovalTitle(1)).toBe('Remove this folder from the site (1 note)…')
        expect(folderKeepTitle(2)).toBe('Keep this folder on the site (2 notes)')
    })
})
