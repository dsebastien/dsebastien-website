import { describe, expect, test } from 'bun:test'
import {
    bulkScope,
    leavingLive,
    liveOnSite,
    previewOfGuard,
    bulkText,
    describePlan,
    filterRows,
    forgottenTicks,
    forgottenTicksLine,
    NO_CHOICES,
    pairByHand,
    planOfChoices,
    reconcile,
    setTicks,
    skippedReasons,
    SKIP_REASONS,
    rowsOf,
    selectionOf,
    stateOfNote,
    summaryOf,
    tickKindOf,
    toggleRow,
    toggleTechnical,
    togglePairing,
    markUnpublish,
    progressMeter,
    progressStepText,
    progressText,
    lastKnownText,
    withheldCardsText,
    labelOf,
    removalsOf,
    REMOVAL_FAILED,
    toggleRemoval,
    setRemovals,
    folderRemovals,
    withProgress,
    changedTicks,
    onlyChangedTicks,
    followsUp,
    noteChanges,
    publishedPathOf,
    showsChanges
} from './center.ts'
import type { Choices, NoteChanges, Row } from './center.ts'
import type { DiffLine } from './line-diff.ts'
import { fileNoteTypes, nodeDevice } from './node/device.ts'
import { plan, status } from './tool.ts'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeTestStores
} from '@dsebastien-website/testing'
import type { PublicationQueue, QueueLists } from './queue.ts'

// The model of the publication center (issue 39, R67): what the ticks of the
// author select, what the publish button counts, the rows of the four lists,
// the filters and the state of the open note. The view of the plugin only
// shows it (section 18.1 of the spec). The expected values are written by hand.

/** A queue as `status` gives it, with every list that the model reads. */
function queueOf(lists: Partial<PublicationQueue>): PublicationQueue {
    const queue = {
        behind: 0,
        changed: [],
        missing: [],
        movedEdited: [],
        olderThanPublished: [],
        new: [],
        pairings: [],
        proposals: [],
        renamed: [],
        technicalUpdates: [],
        tooLarge: [],
        toRemove: [],
        unchanged: [],
        unpublished: [],
        unpublishedUnderGuard: [],
        ...lists
    }
    return {
        ...queue,
        counts: {
            changed: queue.changed.length,
            new: queue.new.length,
            toRemove: queue.toRemove.length,
            unchanged: queue.unchanged.length
        }
    }
}

const QUEUE = queueOf({
    changed: ['Garden/Edited.md', 'Garden/Linked.md'],
    technicalUpdates: ['Garden/Linked.md'],
    new: ['Drafts/Idea.md', 'Garden/Renamed outside.md'],
    toRemove: ['Garden/Gone.md', 'Private/Moved in.md'],
    missing: ['Garden/Gone.md'],
    unchanged: ['Garden/Stable.md', 'Garden/Moved.md'],
    unpublishedUnderGuard: ['Private/Old.md'],
    renamed: [{ from: 'Garden/Before.md', to: 'Garden/Moved.md' }],
    pairings: [{ from: 'Garden/Gone.md', to: 'Garden/Renamed outside.md' }]
})

describe('the selection of the ticks', () => {
    test('by default, the changed notes and the forced removals only, as a plan without paths', () => {
        expect(selectionOf(QUEUE, NO_CHOICES)).toEqual({
            accept: [],
            include: [],
            hold: [],
            remove: [],
            pair: []
        })
        expect(planOfChoices(QUEUE, NO_CHOICES, [], [])).toEqual({
            edits: [],
            forcedRemove: ['Private/Moved in.md', 'Private/Old.md'],
            guardedAttachments: [],
            move: [{ from: 'Garden/Before.md', to: 'Garden/Moved.md' }],
            publish: [],
            update: ['Garden/Edited.md', 'Garden/Linked.md'],
            remove: []
        })
    })

    test('a ticked candidate is published, an unticked changed note and the technical line are held', () => {
        let choices = toggleRow(QUEUE, NO_CHOICES, 'Drafts/Idea.md')
        choices = toggleRow(QUEUE, choices, 'Garden/Edited.md')
        choices = toggleTechnical(choices)
        expect(selectionOf(QUEUE, choices)).toEqual({
            accept: [],
            include: ['Drafts/Idea.md'],
            hold: ['Garden/Edited.md', 'Garden/Linked.md'],
            remove: [],
            pair: []
        })
        expect(planOfChoices(QUEUE, choices, [], [])).toMatchObject({
            publish: ['Drafts/Idea.md'],
            update: []
        })
    })

    test('a mark removes a published note, and a ticked missing note is unpublished', () => {
        let choices = markUnpublish(QUEUE, NO_CHOICES, 'Garden/Edited.md')
        choices = markUnpublish(QUEUE, choices, 'Garden/Stable.md')
        choices = toggleRow(QUEUE, choices, 'Garden/Gone.md')
        expect(selectionOf(QUEUE, choices)).toEqual({
            accept: [],
            include: [],
            hold: [],
            remove: ['Garden/Edited.md', 'Garden/Gone.md', 'Garden/Stable.md'],
            pair: []
        })
        expect(planOfChoices(QUEUE, choices, [], [])).toMatchObject({
            update: ['Garden/Linked.md'],
            remove: ['Garden/Edited.md', 'Garden/Gone.md', 'Garden/Stable.md']
        })
    })

    test('a confirmed pairing moves the missing note, and its candidate is not a new note', () => {
        let choices = toggleRow(QUEUE, NO_CHOICES, 'Garden/Renamed outside.md')
        choices = toggleRow(QUEUE, choices, 'Garden/Gone.md')
        choices = togglePairing(choices, {
            from: 'Garden/Gone.md',
            to: 'Garden/Renamed outside.md'
        })
        expect(selectionOf(QUEUE, choices)).toEqual({
            accept: [],
            include: [],
            hold: [],
            remove: [],
            pair: [{ from: 'Garden/Gone.md', to: 'Garden/Renamed outside.md' }]
        })
        expect(planOfChoices(QUEUE, choices, [], [])).toMatchObject({
            move: [
                { from: 'Garden/Before.md', to: 'Garden/Moved.md' },
                { from: 'Garden/Gone.md', to: 'Garden/Renamed outside.md' }
            ],
            update: ['Garden/Edited.md', 'Garden/Linked.md', 'Garden/Renamed outside.md']
        })
    })

    test('a pairing by hand joins a missing note and a candidate', () => {
        const choices = pairByHand(NO_CHOICES, 'Garden/Gone.md', 'Drafts/Idea.md')
        expect(selectionOf(QUEUE, choices).pair).toEqual([
            { from: 'Garden/Gone.md', to: 'Drafts/Idea.md' }
        ])
    })

    test('a choice about a note that left its list is dropped after a check', () => {
        const before: Choices = {
            include: ['Drafts/Idea.md', 'Drafts/Deleted.md'],
            hold: ['Garden/Edited.md', 'Garden/Stable.md'],
            holdTechnical: true,
            unpublish: ['Garden/Stable.md', 'Garden/Deleted.md'],
            pair: [{ from: 'Garden/Gone.md', to: 'Garden/Deleted.md' }]
        }
        expect(reconcile(QUEUE, before)).toEqual({
            include: ['Drafts/Idea.md'],
            hold: ['Garden/Edited.md'],
            holdTechnical: true,
            unpublish: ['Garden/Stable.md'],
            pair: []
        })
    })
})

describe('the label of the publish button', () => {
    test('states each part of the plan', () => {
        expect(
            describePlan({
                edits: [],
                forcedRemove: ['a.md', 'b.md'],
                guardedAttachments: [],
                move: [{ from: 'c.md', to: 'd.md' }],
                publish: ['e.md'],
                update: ['f.md', 'g.md', 'h.md'],
                remove: ['i.md']
            })
        ).toBe('Publish: 1 new, 3 updates, 1 removal, 2 forced removals, 1 move')
    })

    test('says when a plan does nothing', () => {
        expect(
            describePlan({
                edits: [],
                forcedRemove: [],
                guardedAttachments: [],
                move: [],
                publish: [],
                update: [],
                remove: []
            })
        ).toBe('Nothing to publish')
    })
})

describe('the rows of the four lists', () => {
    test('show the default ticks, the locked rows and the marks', () => {
        const choices = markUnpublish(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        const rows = rowsOf(QUEUE, choices)
        const view = (list: keyof typeof rows): string[] =>
            rows[list].map(
                (row) =>
                    `${row.checkable ? (row.ticked ? '[x]' : '[ ]') : '   '}${row.locked ? '#' : ' '} ${row.path} (${row.group})`
            )
        expect(view('new')).toEqual([
            '[ ]  Drafts/Idea.md (candidate)',
            '[ ]  Garden/Renamed outside.md (candidate)'
        ])
        expect(view('changed')).toEqual([
            '[x]  Garden/Edited.md (changed)',
            '[x]# Garden/Linked.md (technical)'
        ])
        expect(view('toRemove')).toEqual([
            '[x]# Private/Moved in.md (forced)',
            '[x]# Private/Old.md (unpublishedUnderGuard)',
            '[x]  Garden/Stable.md (unpublish)',
            '[ ]  Garden/Gone.md (missing)'
        ])
        expect(view('unchanged')).toEqual(['     Garden/Moved.md (unchanged)'])
    })

    test('lock both notes of a confirmed pairing', () => {
        const choices = togglePairing(NO_CHOICES, {
            from: 'Garden/Gone.md',
            to: 'Garden/Renamed outside.md'
        })
        const rows = rowsOf(QUEUE, choices)
        expect(rows.new.find((row) => row.path === 'Garden/Renamed outside.md')).toMatchObject({
            group: 'paired',
            locked: true,
            ticked: true,
            pairedWith: 'Garden/Gone.md'
        })
        expect(rows.toRemove.find((row) => row.path === 'Garden/Gone.md')).toMatchObject({
            group: 'paired',
            locked: true,
            ticked: true,
            pairedWith: 'Garden/Renamed outside.md'
        })
    })

    test('a tick on a locked row changes nothing', () => {
        expect(toggleRow(QUEUE, NO_CHOICES, 'Private/Moved in.md')).toEqual(NO_CHOICES)
        expect(toggleRow(QUEUE, NO_CHOICES, 'Garden/Linked.md')).toEqual(NO_CHOICES)
    })

    test('an untick of a marked note cancels the mark', () => {
        const marked = markUnpublish(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        expect(toggleRow(QUEUE, marked, 'Garden/Stable.md')).toEqual(NO_CHOICES)
    })

    test('only a published note can be marked', () => {
        expect(markUnpublish(QUEUE, NO_CHOICES, 'Drafts/Idea.md')).toEqual(NO_CHOICES)
        expect(markUnpublish(QUEUE, NO_CHOICES, 'Private/Moved in.md')).toEqual(NO_CHOICES)
    })
})

describe('the filters', () => {
    const rows = rowsOf(
        queueOf({
            new: ['Garden/Compost basics.md', 'Garden/Frost dates.md', 'Kitchen/Compost tea.md']
        }),
        { ...NO_CHOICES, include: ['Garden/Frost dates.md', 'Kitchen/Compost tea.md'] }
    ).new

    test('keep the rows whose path holds every word of the text, in any letter case', () => {
        expect(
            filterRows(rows, { text: 'compost GARDEN', folder: '' }).map((row) => row.path)
        ).toEqual(['Garden/Compost basics.md'])
    })

    test('keep the rows of a folder and of the folders below it', () => {
        expect(filterRows(rows, { text: '', folder: 'Garden' }).map((row) => row.path)).toEqual([
            'Garden/Compost basics.md',
            'Garden/Frost dates.md'
        ])
        expect(filterRows(rows, { text: '', folder: 'Gar' })).toEqual([])
    })

    test('count the shown rows, the ticked rows and the ticked rows that the filter hides', () => {
        const shown = filterRows(rows, { text: 'compost', folder: '' })
        expect(summaryOf(rows, shown)).toEqual({ shown: 2, total: 3, selected: 2, hidden: 1 })
    })
})

describe('the state of the open note', () => {
    test('is unknown before the first check', () => {
        expect(stateOfNote(undefined, NO_CHOICES, 'Garden/Stable.md', false)).toEqual({
            kind: 'unknown',
            label: 'State unknown'
        })
    })

    test('names the list of the note at the last check', () => {
        const state = (path: string, choices = NO_CHOICES): string =>
            stateOfNote(QUEUE, choices, path, false).label
        expect(state('Garden/Stable.md')).toBe('Live')
        expect(state('Garden/Edited.md')).toBe('Live: changes not published')
        expect(state('Garden/Linked.md')).toBe('Live: an update of its links or files waits')
        expect(state('Drafts/Idea.md')).toBe('Not published')
        expect(state('Private/Moved in.md')).toBe('Removal forced: a guard excludes it')
        expect(state('Garden/Moved.md')).toBe('Live: moves to this path at the next publication')
        expect(state('Private/Secret.md')).toBe('Not in the queue: a guard excludes it')
        expect(
            state('Garden/Stable.md', markUnpublish(QUEUE, NO_CHOICES, 'Garden/Stable.md'))
        ).toBe('Will be unpublished')
    })

    test('marks an edit after the check', () => {
        expect(stateOfNote(QUEUE, NO_CHOICES, 'Garden/Stable.md', true).label).toBe(
            'Live (edited since the check)'
        )
        expect(stateOfNote(QUEUE, NO_CHOICES, 'Drafts/New.md', true)).toEqual({
            kind: 'unchecked',
            label: 'Not checked yet'
        })
    })
})

describe('the choices on the fixture vault', () => {
    test('give a selection that the logic takes, with the plan that the label counts', async () => {
        await using stores = await makeTestStores()
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: await makeContentStoreCopy(stores),
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
        const queue = await status(device)
        const choices = toggleRow(
            queue,
            toggleRow(queue, NO_CHOICES, '10 Garden/Frost dates explained.md'),
            '10 Garden/Compost basics.md'
        )

        const stored = await plan(device, selectionOf(queue, choices))

        expect(stored.plan).toEqual(planOfChoices(queue, choices, [], []))
        expect(describePlan(stored.plan)).toBe('Publish: 2 new')
    }, 60_000)
})

describe('the ticks of the shown rows', () => {
    test('tick and untick a note that is missing from this vault, in To remove (R169)', () => {
        expect(selectionOf(QUEUE, NO_CHOICES).remove).toEqual([])
        const ticked = setTicks(QUEUE, NO_CHOICES, ['Garden/Gone.md'], true)
        expect(selectionOf(QUEUE, ticked).remove).toEqual(['Garden/Gone.md'])
        const one = toggleRow(QUEUE, NO_CHOICES, 'Garden/Gone.md')
        expect(selectionOf(QUEUE, one).remove).toEqual(['Garden/Gone.md'])
        // To untick is always safe: nothing stays selected but a locked row.
        expect(selectionOf(QUEUE, setTicks(QUEUE, one, ['Garden/Gone.md'], false)).remove).toEqual(
            []
        )
    })

    test('tick or untick every row that the author can tick, and leave the locked rows', () => {
        const paths = [
            'Drafts/Idea.md',
            'Garden/Edited.md',
            'Garden/Linked.md',
            'Private/Moved in.md'
        ]
        const unticked = setTicks(QUEUE, NO_CHOICES, paths, false)
        // A shown technical update unticks the one line of them all (R132).
        expect(selectionOf(QUEUE, unticked)).toEqual({
            accept: [],
            include: [],
            hold: ['Garden/Edited.md', 'Garden/Linked.md'],
            remove: [],
            pair: []
        })
        expect(selectionOf(QUEUE, setTicks(QUEUE, unticked, paths, true))).toEqual({
            accept: [],
            include: ['Drafts/Idea.md'],
            hold: [],
            remove: [],
            pair: []
        })
    })
})

describe('the two select buttons act on everything in Changed (R132)', () => {
    const CHANGED = queueOf({
        changed: ['A/Edited.md', 'A/Linked.md', 'A/Moved.md', 'B/Edited.md', 'B/Linked.md'],
        technicalUpdates: ['A/Linked.md', 'B/Linked.md'],
        movedEdited: ['A/Moved.md'],
        renamed: [{ from: 'Old.md', to: 'A/Moved.md' }]
    })
    const changedRows = (choices: Choices): Row[] => rowsOf(CHANGED, choices).changed
    const pathsOf = (rows: readonly Row[]): string[] => rows.map((one) => one.path)
    const inA = { text: '', folder: 'A' }
    const inB = { text: 'edited', folder: 'B' }

    test('unselect shown leaves nothing selected, the technical updates and a ticked moved note included', () => {
        const moved = toggleRow(CHANGED, NO_CHOICES, 'A/Moved.md')
        expect(summaryOf(changedRows(moved), changedRows(moved)).selected).toBe(5)
        const unticked = setTicks(CHANGED, moved, pathsOf(changedRows(moved)), false)
        expect(unticked.holdTechnical).toBe(true)
        expect(changedRows(unticked).filter((one) => one.ticked)).toEqual([])
        expect(summaryOf(changedRows(unticked), changedRows(unticked)).selected).toBe(0)
        // The move itself is not a tick (R67): only the texts wait.
        expect(planOfChoices(CHANGED, unticked, [], []).update).toEqual([])
    })

    test('unselect shown holds the technical updates when one of them is shown', () => {
        const shownA = pathsOf(filterRows(changedRows(NO_CHOICES), inA))
        const unticked = setTicks(CHANGED, NO_CHOICES, shownA, false)
        expect(unticked.holdTechnical).toBe(true)
        expect(selectionOf(CHANGED, unticked).hold).toEqual([
            'A/Edited.md',
            'A/Linked.md',
            'B/Linked.md'
        ])
        // No technical update is shown: the line does not move.
        const shownB = pathsOf(filterRows(changedRows(NO_CHOICES), inB))
        const edited = setTicks(CHANGED, NO_CHOICES, shownB, false)
        expect(edited.holdTechnical).toBe(false)
        expect(selectionOf(CHANGED, edited).hold).toEqual(['B/Edited.md'])
    })

    test('select shown ticks the technical updates only when every one of them is shown', () => {
        const none = setTicks(CHANGED, NO_CHOICES, pathsOf(changedRows(NO_CHOICES)), false)
        const all = setTicks(CHANGED, none, pathsOf(changedRows(none)), true)
        expect(all.holdTechnical).toBe(false)
        expect(changedRows(all).map((one) => [one.path, one.ticked])).toEqual([
            ['A/Edited.md', true],
            ['A/Linked.md', true],
            // A moved note whose text changed waits for a tick of its own (R67).
            ['A/Moved.md', false],
            ['B/Edited.md', true],
            ['B/Linked.md', true]
        ])
        // The filter hides a technical update: the line stays unticked.
        const some = setTicks(CHANGED, none, pathsOf(filterRows(changedRows(none), inA)), true)
        expect(some.holdTechnical).toBe(true)
        expect(selectionOf(CHANGED, some).hold).toEqual([
            'A/Linked.md',
            'B/Edited.md',
            'B/Linked.md'
        ])
    })

    test('the technical updates of the list are the rows of their group: a marked one does not count', () => {
        const none = setTicks(CHANGED, NO_CHOICES, pathsOf(changedRows(NO_CHOICES)), false)
        const marked = markUnpublish(CHANGED, none, 'B/Linked.md')
        const all = setTicks(CHANGED, marked, pathsOf(filterRows(changedRows(marked), inA)), true)
        expect(all.holdTechnical).toBe(false)
        expect(selectionOf(CHANGED, all).remove).toEqual(['B/Linked.md'])
    })

    test('the buttons used three times in a row give the same ticks, with and without a filter', () => {
        for (const filter of [{ text: '', folder: '' }, inA, inB]) {
            let choices = NO_CHOICES
            const results: ReturnType<typeof selectionOf>[] = []
            for (let round = 0; round < 3; round += 1) {
                for (const ticked of [false, true]) {
                    choices = setTicks(
                        CHANGED,
                        choices,
                        pathsOf(filterRows(changedRows(choices), filter)),
                        ticked
                    )
                    results.push(selectionOf(CHANGED, choices))
                }
            }
            expect(results.slice(2)).toEqual([...results.slice(0, 2), ...results.slice(0, 2)])
        }
    })
})

describe('the note beside the ticks of the shown rows (issue 154, R132)', () => {
    const CHANGED = queueOf({
        changed: ['A/Edited.md', 'A/Linked.md', 'A/Moved.md', 'B/Linked.md'],
        technicalUpdates: ['A/Linked.md', 'B/Linked.md'],
        movedEdited: ['A/Moved.md'],
        renamed: [{ from: 'Old.md', to: 'A/Moved.md' }]
    })
    const inA = { text: '', folder: 'A' }

    /** The shown rows that a button really leaves: unticked after "select shown", ticked after "unselect shown". */
    function left(
        queue: QueueLists,
        choices: Choices,
        shown: readonly Row[],
        ticked: boolean
    ): string[] {
        const paths = shown.map((one) => one.path)
        const after = rowsOf(queue, setTicks(queue, choices, paths, ticked))
        const byPath = new Map(
            [...after.new, ...after.changed, ...after.toRemove].map((one) => [one.path, one])
        )
        return paths.filter((path) => {
            const found = byPath.get(path)
            return found !== undefined && found.ticked !== ticked
        })
    }

    function counted(scope: { own: number; technical: number; locked: number }): number {
        return scope.own + scope.technical + scope.locked
    }

    test('names only the shown rows that a button leaves, by button and reason', () => {
        const rows = rowsOf(CHANGED, NO_CHOICES).changed
        expect(bulkScope(rows, rows)).toEqual({
            select: { own: 1, technical: 0, locked: 0 },
            unselect: { own: 0, technical: 0, locked: 0 },
            technicalTotal: 2,
            technicalHidden: 0
        })
        expect(bulkText(bulkScope(rows, rows))).toBe(
            'Select shown leaves 1 note that needs a tick of its own.'
        )
        // The moved note is ticked: both buttons change every shown row.
        const moved = rowsOf(CHANGED, toggleRow(CHANGED, NO_CHOICES, 'A/Moved.md')).changed
        expect(bulkText(bulkScope(moved, moved))).toBeUndefined()
    })

    test('says why select shown leaves the technical updates when the filter hides some', () => {
        const rows = rowsOf(CHANGED, toggleTechnical(NO_CHOICES)).changed
        const shown = filterRows(rows, inA)
        expect(bulkScope(rows, shown)).toEqual({
            select: { own: 1, technical: 1, locked: 0 },
            unselect: { own: 0, technical: 0, locked: 0 },
            technicalTotal: 2,
            technicalHidden: 1
        })
        expect(bulkText(bulkScope(rows, shown))).toBe(
            'Select shown leaves 1 note that needs a tick of its own. Select shown leaves the 2 technical updates, because the filter hides 1 of them.'
        )
        // The line is ticked: select shown leaves no technical update.
        const ticked = rowsOf(CHANGED, NO_CHOICES).changed
        expect(bulkScope(ticked, filterRows(ticked, inA)).select.technical).toBe(0)
    })

    test('names the locked rows in New and To remove, and no other row of unselect shown', () => {
        const rows = rowsOf(QUEUE, NO_CHOICES)
        expect(bulkText(bulkScope(rows.new, rows.new))).toBeUndefined()
        expect(bulkText(bulkScope(rows.toRemove, rows.toRemove))).toBe(
            'Unselect shown leaves 2 notes that are locked (a forced removal or a pairing).'
        )
        const gone = rowsOf(QUEUE, toggleRow(QUEUE, NO_CHOICES, 'Garden/Gone.md')).toRemove
        expect(bulkText(bulkScope(gone, gone))).toBe(
            'Unselect shown leaves 2 notes that are locked (a forced removal or a pairing).'
        )
        const paired = rowsOf(
            QUEUE,
            pairByHand(NO_CHOICES, 'Garden/Gone.md', 'Garden/Renamed outside.md')
        ).new
        expect(bulkText(bulkScope(paired, paired))).toBe(
            'Unselect shown leaves 1 note that is locked (a forced removal or a pairing).'
        )
    })

    test('counts what the buttons really leave, for every list, filter and state', () => {
        const states: [QueueLists, Choices][] = [
            [CHANGED, NO_CHOICES],
            [CHANGED, toggleTechnical(NO_CHOICES)],
            [CHANGED, toggleRow(CHANGED, NO_CHOICES, 'A/Moved.md')],
            [QUEUE, NO_CHOICES],
            [QUEUE, toggleRow(QUEUE, NO_CHOICES, 'Garden/Gone.md')],
            [QUEUE, markUnpublish(QUEUE, NO_CHOICES, 'Garden/Stable.md')],
            [QUEUE, pairByHand(NO_CHOICES, 'Garden/Gone.md', 'Garden/Renamed outside.md')]
        ]
        const filters = [{ text: '', folder: '' }, inA, { text: 'gone', folder: '' }]
        for (const [queue, choices] of states) {
            const all = rowsOf(queue, choices)
            for (const list of ['new', 'changed', 'toRemove'] as const) {
                for (const filter of filters) {
                    const shown = filterRows(all[list], filter)
                    const scope = bulkScope(all[list], shown)
                    expect({ list, filter, select: counted(scope.select) }).toEqual({
                        list,
                        filter,
                        select: left(queue, choices, shown, true).length
                    })
                    expect({ list, filter, unselect: counted(scope.unselect) }).toEqual({
                        list,
                        filter,
                        unselect: left(queue, choices, shown, false).length
                    })
                }
            }
        }
    })

    test('writes large counts with separators', () => {
        expect(
            bulkText({
                select: { own: 1200, technical: 3, locked: 0 },
                unselect: { own: 0, technical: 0, locked: 2 },
                technicalTotal: 1500,
                technicalHidden: 1497
            })
        ).toBe(
            'Select shown leaves 1,200 notes that need a tick of their own. Select shown leaves the 1,500 technical updates, because the filter hides 1,497 of them. Unselect shown leaves 2 notes that are locked (a forced removal or a pairing).'
        )
    })
})

describe('the reasons of the skipped notes of a publication (issue 154)', () => {
    test('gives each skipped note the reason that the plan knows, in groups', () => {
        const queue = queueOf({
            changed: ['Held.md', 'Large.md', 'Linked.md', 'Moved.md', 'Older.md', 'Other.md'],
            technicalUpdates: ['Linked.md'],
            movedEdited: ['Moved.md'],
            olderThanPublished: ['Older.md']
        })
        const choices: Choices = { ...NO_CHOICES, hold: ['Held.md'], holdTechnical: true }
        const skipped = [
            'Held.md',
            'Large.md',
            'Late.md',
            'Linked.md',
            'Moved.md',
            'Older.md',
            'Other.md'
        ]

        expect(
            skippedReasons(queue, selectionOf(queue, choices), [{ path: 'Large.md' }], skipped)
        ).toEqual([
            { reason: 'not ticked: you unticked it', paths: ['Held.md'] },
            {
                reason: 'a technical update, and the line "Technical updates" was not ticked',
                paths: ['Linked.md']
            },
            {
                reason: 'moved, and its text changed: it waits for a tick of its own',
                paths: ['Moved.md']
            },
            {
                reason: 'another device published a newer text of this note: this one waits for a tick of its own',
                paths: ['Older.md']
            },
            {
                reason: 'held: it links a file above the size limit of an attachment',
                paths: ['Large.md']
            },
            {
                reason: 'changed after the lists were last refreshed: it waits for the next publication',
                paths: ['Late.md']
            },
            { reason: 'not part of this publication', paths: ['Other.md'] }
        ])
    })

    test('a ticked moved or older note that is skipped has another reason, and no skip gives no group', () => {
        const queue = queueOf({
            changed: ['Moved.md', 'Older.md'],
            movedEdited: ['Moved.md'],
            olderThanPublished: ['Older.md']
        })
        const choices: Choices = { ...NO_CHOICES, include: ['Moved.md', 'Older.md'] }
        const selection = selectionOf(queue, choices)
        expect(
            skippedReasons(queue, selection, [{ path: 'Moved.md' }], ['Moved.md', 'Older.md'])
        ).toEqual([
            {
                reason: 'held: it links a file above the size limit of an attachment',
                paths: ['Moved.md']
            },
            { reason: 'not part of this publication', paths: ['Older.md'] }
        ])
        expect(skippedReasons(queue, selection, [], [])).toEqual([])
    })
})

describe('a moved note whose text is not the published text (R67)', () => {
    const MOVED = queueOf({
        changed: ['New place.md'],
        movedEdited: ['New place.md'],
        renamed: [{ from: 'Old place.md', to: 'New place.md' }]
    })

    test('is unticked by default, and a tick includes it', () => {
        expect(rowsOf(MOVED, NO_CHOICES).changed).toEqual([
            {
                path: 'New place.md',
                group: 'movedEdited',
                checkable: true,
                ticked: false,
                locked: false
            }
        ])
        expect(planOfChoices(MOVED, NO_CHOICES, [], []).update).toEqual([])
        const ticked = toggleRow(MOVED, NO_CHOICES, 'New place.md')
        expect(selectionOf(MOVED, ticked).include).toEqual(['New place.md'])
        expect(planOfChoices(MOVED, ticked, [], []).update).toEqual(['New place.md'])
        expect(reconcile(MOVED, ticked)).toEqual(ticked)
    })

    test('a mark for the unpublish wins over its tick, so the selection stays valid', () => {
        const both = markUnpublish(
            MOVED,
            toggleRow(MOVED, NO_CHOICES, 'New place.md'),
            'New place.md'
        )
        expect(selectionOf(MOVED, both)).toEqual({
            accept: [],
            include: [],
            hold: [],
            remove: ['New place.md'],
            pair: []
        })
    })

    test('is never in a bulk tick: each one is a choice of its own', () => {
        expect(
            selectionOf(MOVED, setTicks(MOVED, NO_CHOICES, ['New place.md'], true)).include
        ).toEqual([])
    })

    test('a tick of it wins over the hold of the technical updates', () => {
        const both = queueOf({
            changed: ['New place.md'],
            movedEdited: ['New place.md'],
            technicalUpdates: ['New place.md'],
            renamed: [{ from: 'Old place.md', to: 'New place.md' }]
        })
        const choices = toggleTechnical(toggleRow(both, NO_CHOICES, 'New place.md'))
        expect(selectionOf(both, choices)).toEqual({
            accept: [],
            include: ['New place.md'],
            hold: [],
            remove: [],
            pair: []
        })
    })

    test('says that its text waits for a tick', () => {
        expect(stateOfNote(MOVED, NO_CHOICES, 'New place.md', false).label).toBe(
            'Live: moves to this path at the next publication, and its new text waits for a tick'
        )
    })
})

describe('a note that is older than the published version (R108)', () => {
    const OLDER = queueOf({
        changed: ['Edited.md', 'Lagging.md'],
        olderThanPublished: ['Lagging.md']
    })

    test('is listed apart, unticked by default, and a tick by hand includes it', () => {
        const rows = rowsOf(OLDER, NO_CHOICES)
        expect(rows.older).toEqual([
            { path: 'Lagging.md', group: 'older', checkable: true, ticked: false, locked: false }
        ])
        expect(rows.changed.map((row) => row.path)).toEqual(['Edited.md'])
        expect(planOfChoices(OLDER, NO_CHOICES, [], []).update).toEqual(['Edited.md'])
        expect(describePlan(planOfChoices(OLDER, NO_CHOICES, [], []))).toBe('Publish: 1 update')
        const ticked = toggleRow(OLDER, NO_CHOICES, 'Lagging.md')
        expect(rowsOf(OLDER, ticked).older[0]?.ticked).toBe(true)
        expect(selectionOf(OLDER, ticked).include).toEqual(['Lagging.md'])
        expect(planOfChoices(OLDER, ticked, [], []).update).toEqual(['Edited.md', 'Lagging.md'])
        expect(reconcile(OLDER, ticked)).toEqual(ticked)
        expect(toggleRow(OLDER, ticked, 'Lagging.md')).toEqual({ ...ticked, include: [] })
    })

    test('is never in a bulk tick, and an untick of the changed notes does not hold it', () => {
        expect(
            selectionOf(OLDER, setTicks(OLDER, NO_CHOICES, ['Lagging.md'], true)).include
        ).toEqual([])
        const unticked = setTicks(OLDER, NO_CHOICES, ['Edited.md', 'Lagging.md'], false)
        expect(selectionOf(OLDER, unticked).hold).toEqual(['Edited.md'])
    })

    test('a tick of it is dropped when a check finds it no more older', () => {
        const ticked = toggleRow(OLDER, NO_CHOICES, 'Lagging.md')
        const after = queueOf({ changed: ['Edited.md'], unchanged: ['Lagging.md'] })
        expect(reconcile(after, ticked).include).toEqual([])
    })

    test('a mark for the unpublish takes it to the list of the notes to remove', () => {
        const marked = markUnpublish(OLDER, NO_CHOICES, 'Lagging.md')
        expect(rowsOf(OLDER, marked).older).toEqual([])
        expect(rowsOf(OLDER, marked).toRemove.map((row) => row.path)).toEqual(['Lagging.md'])
    })

    test('a moved note that is also older is listed with the older notes', () => {
        const both = queueOf({
            changed: ['New place.md'],
            movedEdited: ['New place.md'],
            olderThanPublished: ['New place.md'],
            renamed: [{ from: 'Old place.md', to: 'New place.md' }]
        })
        expect(rowsOf(both, NO_CHOICES).older.map((row) => row.group)).toEqual(['older'])
        expect(rowsOf(both, NO_CHOICES).changed).toEqual([])
    })

    // In plain words, with no internal term (issue 230).
    test('says that another device published a newer text of the note', () => {
        const state = stateOfNote(OLDER, NO_CHOICES, 'Lagging.md', false)
        expect(state).toEqual({
            kind: 'older',
            label: 'Live: another device published a newer text of this note, and this one waits for a tick'
        })
        expect(state.label).not.toMatch(/fingerprint|plan|check|source/u)
        expect(SKIP_REASONS.older).not.toMatch(/fingerprint|plan|check|source/u)
    })
})

// The ticks made before and during a check, on the lists that the view shows,
// meet the lists of the check when it ends (issue 268, R172).
describe('the ticks at the end of a check (issue 268)', () => {
    const SHOWN = queueOf({
        new: ['Drafts/Idea.md', 'Drafts/Later.md', 'Drafts/Guarded.md', 'Drafts/Moved.md'],
        changed: ['Garden/Edited.md', 'Garden/Other.md', 'Garden/Lagging.md', 'Garden/Place.md'],
        movedEdited: ['Garden/Place.md'],
        olderThanPublished: ['Garden/Lagging.md'],
        toRemove: ['Garden/Gone.md'],
        missing: ['Garden/Gone.md'],
        unchanged: ['Garden/Stable.md']
    })

    test('a tick stays on its note in a list, and follows it to a list with the same tick', () => {
        let ticks = setTicks(SHOWN, NO_CHOICES, ['Drafts/Idea.md', 'Drafts/Later.md'], true)
        ticks = toggleRow(SHOWN, ticks, 'Garden/Other.md')
        ticks = markUnpublish(SHOWN, ticks, 'Garden/Stable.md')
        ticks = toggleRow(SHOWN, ticks, 'Garden/Place.md')
        // Another device published a new note, and the marked note changed.
        const checked = queueOf({
            new: ['Drafts/Idea.md'],
            changed: ['Drafts/Later.md', 'Garden/Other.md', 'Garden/Stable.md', 'Garden/Place.md'],
            movedEdited: ['Garden/Place.md']
        })
        const after = reconcile(checked, ticks, SHOWN)
        const rows = rowsOf(checked, after)
        const ticked = (list: readonly Row[]): [string, boolean][] =>
            list.map((one) => [one.path, one.ticked])
        expect(ticked(rows.new)).toEqual([['Drafts/Idea.md', true]])
        expect(ticked(rows.changed)).toEqual([
            ['Drafts/Later.md', true],
            ['Garden/Other.md', false],
            ['Garden/Place.md', true]
        ])
        expect(ticked(rows.toRemove)).toEqual([['Garden/Stable.md', true]])
        expect(forgottenTicks(checked, ticks, after)).toEqual([])
    })

    test('a tick whose note left the lists, is gone or came under a guard is forgotten', () => {
        let ticks = setTicks(SHOWN, NO_CHOICES, ['Drafts/Idea.md', 'Drafts/Guarded.md'], true)
        ticks = toggleRow(SHOWN, ticks, 'Garden/Gone.md')
        ticks = markUnpublish(SHOWN, ticks, 'Garden/Edited.md')
        // The idea is deleted, a guard covers two notes, and the missing note left the store.
        const checked = queueOf({
            changed: ['Garden/Other.md'],
            toRemove: ['Garden/Edited.md'],
            unchanged: ['Garden/Stable.md']
        })
        const after = reconcile(checked, ticks, SHOWN)
        expect(after).toEqual(NO_CHOICES)
        expect(forgottenTicks(checked, ticks, after)).toEqual([
            'Drafts/Guarded.md',
            'Drafts/Idea.md',
            'Garden/Edited.md',
            'Garden/Gone.md'
        ])
    })

    test('a tick of its own stays only on a row that still needs the same one', () => {
        let ticks = toggleRow(SHOWN, NO_CHOICES, 'Garden/Place.md')
        ticks = toggleRow(SHOWN, ticks, 'Garden/Lagging.md')
        ticks = toggleRow(SHOWN, ticks, 'Drafts/Moved.md')
        ticks = toggleRow(SHOWN, ticks, 'Drafts/Idea.md')
        ticks = toggleRow(SHOWN, ticks, 'Garden/Gone.md')
        ticks = markUnpublish(SHOWN, ticks, 'Garden/Stable.md')
        // Two published notes became new, a new note became a moved note whose
        // text changed, the missing note came back, and the marked note left the vault.
        const checked = queueOf({
            new: ['Drafts/Idea.md', 'Garden/Place.md', 'Garden/Lagging.md'],
            changed: ['Drafts/Moved.md', 'Garden/Gone.md'],
            movedEdited: ['Drafts/Moved.md'],
            toRemove: ['Garden/Stable.md'],
            missing: ['Garden/Stable.md']
        })
        const after = reconcile(checked, ticks, SHOWN)
        expect(after).toEqual({
            ...NO_CHOICES,
            include: ['Drafts/Idea.md'],
            unpublish: ['Garden/Stable.md']
        })
        expect(forgottenTicks(checked, ticks, after)).toEqual([
            'Drafts/Moved.md',
            'Garden/Gone.md',
            'Garden/Lagging.md',
            'Garden/Place.md'
        ])
        // The rule of a list without the lists before is the one of every other change.
        expect(reconcile(checked, ticks).include).toContain('Garden/Place.md')
    })

    test('a tick that a rename moved to a path of no earlier list keeps the rule of the rename', () => {
        const ticks: Choices = { ...NO_CHOICES, include: ['Garden/Renamed.md'] }
        const checked = queueOf({
            changed: ['Garden/Renamed.md'],
            movedEdited: ['Garden/Renamed.md']
        })
        expect(reconcile(checked, ticks, SHOWN)).toEqual(ticks)
    })

    test('a tick that a rename moved keeps the kind of the path that the author ticked', () => {
        // A ticked new note renamed onto the path of a missing note, which the check lists as older.
        const ticks: Choices = { ...NO_CHOICES, include: ['Garden/Gone.md'] }
        const older = queueOf({
            changed: ['Garden/Gone.md'],
            olderThanPublished: ['Garden/Gone.md']
        })
        const fromNew = new Map([['Garden/Gone.md', tickKindOf(SHOWN, 'Drafts/Idea.md')]])
        expect(reconcile(older, ticks, SHOWN, fromNew).include).toEqual([])
        expect(forgottenTicks(older, ticks, reconcile(older, ticks, SHOWN, fromNew))).toEqual([
            'Garden/Gone.md'
        ])
        // A changed note that its plan updated gets the tick of its own of the move (issue 223).
        const moved = queueOf({ changed: ['Garden/Gone.md'], movedEdited: ['Garden/Gone.md'] })
        const fromChanged = new Map([['Garden/Gone.md', tickKindOf(SHOWN, 'Garden/Edited.md')]])
        expect(reconcile(moved, ticks, SHOWN, fromChanged).include).toEqual(['Garden/Gone.md'])
        expect(reconcile(older, ticks, SHOWN, fromChanged).include).toEqual([])
    })

    test('an untick of a note that became a technical update is forgotten, unless its line is held', () => {
        const ticks = toggleRow(SHOWN, NO_CHOICES, 'Garden/Other.md')
        const checked = queueOf({
            changed: ['Garden/Other.md'],
            technicalUpdates: ['Garden/Other.md']
        })
        const after = reconcile(checked, ticks, SHOWN)
        expect(after.hold).toEqual([])
        expect(forgottenTicks(checked, ticks, after)).toEqual(['Garden/Other.md'])
        const held = reconcile(checked, toggleTechnical(ticks), SHOWN)
        expect(forgottenTicks(checked, toggleTechnical(ticks), held)).toEqual([])
    })

    test('a removal ticked on a row to remove stays when its note comes under a guard', () => {
        const ticks = toggleRemoval(SHOWN, NO_CHOICES, 'Garden/Gone.md')
        // A folder of the deny list covers the missing note: a forced removal now.
        const checked = queueOf({ toRemove: ['Garden/Gone.md'] })
        const after = reconcile(checked, ticks, SHOWN)
        expect(after.takeDown).toEqual(['Garden/Gone.md'])
        expect(forgottenTicks(checked, ticks, after)).toEqual([])
        expect(rowsOf(checked, after).toRemove).toEqual([
            {
                path: 'Garden/Gone.md',
                group: 'forced',
                checkable: true,
                ticked: true,
                locked: true,
                removal: true
            }
        ])
    })

    test('a ticked new note that another device published with the same text is not forgotten', () => {
        const ticks = toggleRow(SHOWN, NO_CHOICES, 'Drafts/Idea.md')
        const checked = queueOf({ unchanged: ['Drafts/Idea.md'] })
        expect(forgottenTicks(checked, ticks, reconcile(checked, ticks, SHOWN))).toEqual([])
    })

    test('the console line names the first 20 notes, then the count of the others', () => {
        const paths = Array.from(
            { length: 25 },
            (_, index) => `Drafts/Note ${String(index + 10)}.md`
        )
        const line = forgottenTicksLine(paths)
        expect(line).toContain('25 notes')
        expect(line).toContain('Drafts/Note 29.md')
        expect(line).not.toContain('Drafts/Note 30.md')
        expect(line.endsWith('Drafts/Note 29.md +5')).toBe(true)
        expect(forgottenTicksLine(paths.slice(0, 2))).toMatch(/Note 11\.md$/u)
    })
})

// The line of a check that runs (issue 149): its step, its count, its time.
describe('the progress of a check', () => {
    const START = new Date(Date.UTC(2031, 3, 1, 8, 0, 0))
    const after = (seconds: number): Date => new Date(START.getTime() + seconds * 1000)

    test('names the step, with the time since the start', () => {
        expect(progressText({ step: 'fetching the content store' }, START, after(4))).toBe(
            'Fetching the content store · 4 s'
        )
    })

    test('gives the count of a step that counts', () => {
        expect(
            progressText(
                { step: 'reading the notes', done: 12345, total: 20735 },
                START,
                after(125)
            )
        ).toBe('Reading the notes: 12,345 of 20,735 · 2 min 5 s')
    })

    test('gives the files read and the files taken from the stored state (issue 151, R121)', () => {
        expect(
            progressText(
                { step: 'reading the notes', done: 20735, total: 20735, read: 12, stored: 20723 },
                START,
                after(3)
            )
        ).toBe('Reading the notes: 20,735 of 20,735 (12 read, 20,723 from the stored state) · 3 s')
    })

    test('gives the bar a value for a step with a total, and none for a step with no total (issue 154)', () => {
        expect(progressMeter(undefined)).toBeUndefined()
        expect(progressMeter({ step: 'fetching the content store' })).toBe('running')
        expect(progressMeter({ step: 'reading the notes', done: 12 })).toBe('running')
        expect(progressMeter({ step: 'reading the notes', done: 0, total: 0 })).toBe('running')
        expect(progressMeter({ step: 'reading the notes', done: 12345, total: 20735 })).toEqual({
            value: 12345,
            max: 20735
        })
        expect(progressMeter({ step: 'reading the notes', done: 20736, total: 20735 })).toEqual({
            value: 20735,
            max: 20735
        })
        expect(
            progressStepText({
                step: 'reading the notes',
                done: 12,
                total: 20,
                read: 2,
                stored: 10
            })
        ).toBe('Reading the notes: 12 of 20 (2 read, 10 from the stored state)')
    })

    test('marks the last known lists with their time, while a check runs and after it failed', () => {
        expect(lastKnownText('30/11/2026 08:00', true)).toBe(
            'Last known lists, as of 30/11/2026 08:00, checking…'
        )
        expect(lastKnownText('30/11/2026 08:00', false)).toBe(
            'Last known lists, as of 30/11/2026 08:00: check to publish'
        )
    })

    test('says the hours of a long check, and never a time before the start', () => {
        expect(progressText({ step: 'asking the note types' }, START, after(3720))).toBe(
            'Asking the note types · 1 h 2 min'
        )
        expect(progressText({ step: 'reading the copy' }, START, after(-3))).toBe(
            'Reading the copy · 0 s'
        )
    })
})

describe('the withheld cards of a canvas of a plan (issue 164, D27)', () => {
    test('one line per canvas: the count of its cards, the files and the addresses', () => {
        expect(
            withheldCardsText({
                path: 'Boards/Beds.canvas',
                cards: 3,
                files: ['Private/Plans.md', 'Sheds/Old.md'],
                addresses: ['obsidian://open']
            })
        ).toBe(
            '"Boards/Beds.canvas": 3 cards will show "Not published": "Private/Plans.md", "Sheds/Old.md"; addresses that cannot show: "obsidian://open"'
        )
        expect(
            withheldCardsText({
                path: 'Beds.canvas',
                cards: 1,
                files: ['Gone.md'],
                addresses: []
            })
        ).toBe('"Beds.canvas": 1 card will show "Not published": "Gone.md"')
        expect(
            withheldCardsText({
                path: 'Beds.canvas',
                cards: 2,
                files: [],
                addresses: ['file:///a', 'HTTP://b']
            })
        ).toBe(
            '"Beds.canvas": 2 cards will show "Not published"; addresses that cannot show: "file:///a", "HTTP://b"'
        )
    })
})

describe('the state of a canvas that a confirmed unignore holds (issue 164)', () => {
    test('a held canvas that does not move says that its text waits, a moved note keeps its label', () => {
        const queue = queueOf({
            changed: ['Boards/Shed.canvas', 'New place.md'],
            movedEdited: ['Boards/Shed.canvas', 'New place.md'],
            renamed: [{ from: 'Old place.md', to: 'New place.md' }]
        })
        expect(stateOfNote(queue, NO_CHOICES, 'Boards/Shed.canvas', false).label).toBe(
            'Live: its new text waits for a tick'
        )
        expect(stateOfNote(queue, NO_CHOICES, 'New place.md', false).label).toBe(
            'Live: moves to this path at the next publication, and its new text waits for a tick'
        )
    })
})

describe('a removal ticked from the row menu (issue 224)', () => {
    test('toggles on every published row, and a second click unticks it', () => {
        let choices = toggleRemoval(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        choices = toggleRemoval(QUEUE, choices, 'Garden/Edited.md')
        choices = toggleRemoval(QUEUE, choices, 'Garden/Gone.md')
        expect(removalsOf(QUEUE, choices)).toEqual([
            'Garden/Edited.md',
            'Garden/Gone.md',
            'Garden/Stable.md'
        ])
        choices = toggleRemoval(QUEUE, choices, 'Garden/Stable.md')
        expect(removalsOf(QUEUE, choices)).toEqual(['Garden/Edited.md', 'Garden/Gone.md'])
    })

    test('a note that was never published cannot be ticked for a removal', () => {
        expect(toggleRemoval(QUEUE, NO_CHOICES, 'Drafts/Idea.md')).toBe(NO_CHOICES)
    })

    test('a note ticked for a removal is neither published nor unpublished by the publication', () => {
        let choices = markUnpublish(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        choices = toggleRemoval(QUEUE, choices, 'Garden/Stable.md')
        choices = toggleRemoval(QUEUE, choices, 'Garden/Edited.md')
        choices = toggleRemoval(QUEUE, choices, 'Garden/Linked.md')
        expect(selectionOf(QUEUE, choices)).toEqual({
            accept: [],
            include: [],
            hold: ['Garden/Edited.md', 'Garden/Linked.md'],
            remove: [],
            pair: []
        })
        expect(planOfChoices(QUEUE, choices, [], [])).toMatchObject({ update: [], remove: [] })
    })

    test('the row carries a removal mark, and is no tick of the publication', () => {
        const choices = toggleRemoval(
            QUEUE,
            toggleRemoval(QUEUE, NO_CHOICES, 'Garden/Edited.md'),
            'Garden/Stable.md'
        )
        const rows = rowsOf(QUEUE, choices)
        expect(rows.changed.find((one) => one.path === 'Garden/Edited.md')).toMatchObject({
            removal: true,
            ticked: false
        })
        expect(rows.unchanged.find((one) => one.path === 'Garden/Stable.md')).toMatchObject({
            removal: true
        })
        expect(
            rows.unchanged.find((one) => one.path === 'Garden/Moved.md')?.removal
        ).toBeUndefined()
    })

    test('the publish button counts the removals', () => {
        const one = toggleRemoval(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        expect(labelOf(planOfChoices(QUEUE, one, [], []), removalsOf(QUEUE, one))).toBe(
            'Publish: 2 updates, 2 forced removals, 1 move · Remove 1'
        )
        const empty = queueOf({ unchanged: ['Garden/Stable.md'] })
        const only = toggleRemoval(empty, NO_CHOICES, 'Garden/Stable.md')
        expect(labelOf(planOfChoices(empty, only, [], []), removalsOf(empty, only))).toBe(
            'Remove 1'
        )
        expect(labelOf(planOfChoices(empty, NO_CHOICES, [], []), [])).toBe('Nothing to publish')
    })

    test('a check keeps the removals of the notes that are still published', () => {
        const choices = toggleRemoval(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        const later = queueOf({ new: ['Garden/Stable.md'] })
        expect(removalsOf(later, reconcile(later, choices))).toEqual([])
        expect(removalsOf(QUEUE, reconcile(QUEUE, choices))).toEqual(['Garden/Stable.md'])
    })
})

describe('a note whose properties the site cannot read (issue 224)', () => {
    const blocked = new Map([
        ['Drafts/Idea.md', 'The properties cannot be read: line 4 has a second `tags`.'],
        ['Garden/Edited.md', 'The properties cannot be read: line 2 is not valid.'],
        ['Garden/Linked.md', 'The properties cannot be read: line 3 is not valid.']
    ])

    test('is never part of the plan, also when the author ticked it', () => {
        let choices = toggleRow(QUEUE, NO_CHOICES, 'Drafts/Idea.md')
        choices = { ...choices, blocked }
        expect(selectionOf(QUEUE, choices)).toEqual({
            accept: [],
            include: [],
            hold: ['Garden/Edited.md', 'Garden/Linked.md'],
            remove: [],
            pair: []
        })
        expect(planOfChoices(QUEUE, choices, [], [])).toMatchObject({ publish: [], update: [] })
    })

    test('its row has a warning line and a box that cannot be ticked', () => {
        const rows = rowsOf(QUEUE, { ...toggleRow(QUEUE, NO_CHOICES, 'Drafts/Idea.md'), blocked })
        expect(rows.new.find((one) => one.path === 'Drafts/Idea.md')).toMatchObject({
            ticked: false,
            locked: true,
            problem: 'The properties cannot be read: line 4 has a second `tags`.'
        })
        expect(rows.changed.find((one) => one.path === 'Garden/Edited.md')).toMatchObject({
            ticked: false,
            locked: true
        })
        expect(toggleRow(QUEUE, { ...NO_CHOICES, blocked }, 'Drafts/Idea.md').include).toEqual([])
    })

    test('the box comes back with the tick of the author once the note is fixed', () => {
        const ticked = { ...toggleRow(QUEUE, NO_CHOICES, 'Drafts/Idea.md'), blocked }
        const fixed = { ...ticked, blocked: new Map<string, string>() }
        expect(rowsOf(QUEUE, fixed).new.find((one) => one.path === 'Drafts/Idea.md')).toMatchObject(
            { ticked: true, locked: false }
        )
    })
})

describe('the rows of an action in progress (issue 224)', () => {
    test('a ticked removal moves its row to the new notes at the click, with a mark', () => {
        const choices = toggleRemoval(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        const rows = withProgress(rowsOf(QUEUE, choices), {
            removing: new Set(['Garden/Stable.md']),
            publishing: new Set(),
            failed: new Set()
        })
        expect(rows.unchanged.map((one) => one.path)).toEqual(['Garden/Moved.md'])
        expect(rows.new.find((one) => one.path === 'Garden/Stable.md')).toMatchObject({
            inProgress: true,
            ticked: false,
            locked: true
        })
        expect(rows.new.map((one) => one.path)).toEqual([
            'Drafts/Idea.md',
            'Garden/Renamed outside.md',
            'Garden/Stable.md'
        ])
    })

    test('a row of the publication that runs carries the mark until the site shows it', () => {
        const rows = withProgress(rowsOf(QUEUE, NO_CHOICES), {
            removing: new Set(),
            publishing: new Set(['Garden/Edited.md']),
            failed: new Set()
        })
        expect(rows.changed.find((one) => one.path === 'Garden/Edited.md')?.inProgress).toBe(true)
        expect(rows.changed.find((one) => one.path === 'Garden/Linked.md')?.inProgress).toBe(
            undefined
        )
    })

    test('a removal that failed stays in its list with one plain line', () => {
        const choices = toggleRemoval(QUEUE, NO_CHOICES, 'Garden/Stable.md')
        const rows = withProgress(rowsOf(QUEUE, choices), {
            removing: new Set(),
            publishing: new Set(),
            failed: new Set(['Garden/Stable.md'])
        })
        expect(rows.unchanged.find((one) => one.path === 'Garden/Stable.md')).toMatchObject({
            removal: true,
            problem: REMOVAL_FAILED
        })
        expect(REMOVAL_FAILED).toBe('Could not remove this note. Click Publish to try again.')
    })
})

describe('the publication that follows a run takes only the ticks made during it (issue 224)', () => {
    test('the rows whose choice changed, and the line of the technical updates', () => {
        const before = toggleRow(QUEUE, NO_CHOICES, 'Drafts/Idea.md')
        let after = toggleRow(QUEUE, before, 'Garden/Edited.md')
        after = toggleRemoval(QUEUE, after, 'Garden/Stable.md')
        after = togglePairing(after, { from: 'Garden/Gone.md', to: 'Garden/Renamed outside.md' })
        const changed = changedTicks(before, after)
        expect([...changed.paths].sort()).toEqual([
            'Garden/Edited.md',
            'Garden/Gone.md',
            'Garden/Renamed outside.md',
            'Garden/Stable.md'
        ])
        expect(changed.technical).toBe(false)
        const more = changedTicks(after, toggleTechnical(after), changed)
        expect(more.technical).toBe(true)
        expect(more.paths.size).toBe(4)
    })

    test('the follow-up holds every other row, and keeps the ticks of the rows changed during the run', () => {
        const before = toggleRow(QUEUE, NO_CHOICES, 'Drafts/Idea.md')
        const after = toggleRow(
            QUEUE,
            toggleRemoval(QUEUE, before, 'Garden/Stable.md'),
            'Garden/Renamed outside.md'
        )
        const only = onlyChangedTicks(QUEUE, after, changedTicks(before, after))
        expect(selectionOf(QUEUE, only)).toEqual({
            accept: [],
            include: ['Garden/Renamed outside.md'],
            hold: ['Garden/Edited.md', 'Garden/Linked.md'],
            remove: [],
            pair: []
        })
        expect(removalsOf(QUEUE, only)).toEqual(['Garden/Stable.md'])
        expect(followsUp(QUEUE, only, changedTicks(before, after))).toBe(true)
        // The choices of the lists stay as they are.
        expect(after.include).toContain('Drafts/Idea.md')
    })

    test('an untick during the run starts no follow-up, a tick of the technical line does', () => {
        const before = NO_CHOICES
        const unticked = toggleRow(QUEUE, before, 'Garden/Edited.md')
        const changed = changedTicks(before, unticked)
        expect(followsUp(QUEUE, onlyChangedTicks(QUEUE, unticked, changed), changed)).toBe(false)

        const held = toggleTechnical(NO_CHOICES)
        const ticked = toggleTechnical(held)
        const line = changedTicks(held, ticked)
        const only = onlyChangedTicks(QUEUE, ticked, line)
        expect(planOfChoices(QUEUE, only, [], [])).toMatchObject({ update: ['Garden/Linked.md'] })
        expect(followsUp(QUEUE, only, line)).toBe(true)
        expect(followsUp(QUEUE, onlyChangedTicks(QUEUE, held, line), line)).toBe(false)
    })
})

describe('the removal of a whole folder (issue 235)', () => {
    const FOLDER = queueOf({
        changed: ['Garden/Edited.md'],
        new: ['Garden/Idea.md'],
        toRemove: ['Garden/Gone.md'],
        missing: ['Garden/Gone.md'],
        unchanged: ['Garden/Stable.md', 'Garden/Deep/Old.md', 'Gardens/Other.md', 'Shed/Saw.md'],
        unpublishedUnderGuard: ['Garden/Private.md']
    })

    test('marks each published note of the paths with a removal of its own; a new note gets none', () => {
        const paths = [
            'Garden/Edited.md',
            'Garden/Idea.md',
            'Garden/Stable.md',
            'Garden/Deep/Old.md'
        ]
        const choices = setRemovals(FOLDER, NO_CHOICES, paths, true)
        expect(removalsOf(FOLDER, choices)).toEqual([
            'Garden/Deep/Old.md',
            'Garden/Edited.md',
            'Garden/Stable.md'
        ])
        // A mark wins over a tick and over a mark for the unpublish, as the row menu.
        const marked = markUnpublish(
            FOLDER,
            { ...NO_CHOICES, include: ['Garden/Idea.md'] },
            'Garden/Stable.md'
        )
        const after = setRemovals(FOLDER, marked, paths, true)
        expect(after.unpublish).toEqual([])
        expect(after.include).toEqual(['Garden/Idea.md'])
    })

    test('a second call takes the marks away again; a mark of another note stays', () => {
        let choices = toggleRemoval(FOLDER, NO_CHOICES, 'Shed/Saw.md')
        choices = setRemovals(FOLDER, choices, ['Garden/Stable.md', 'Garden/Deep/Old.md'], true)
        choices = setRemovals(FOLDER, choices, ['Garden/Stable.md', 'Garden/Deep/Old.md'], false)
        expect(removalsOf(FOLDER, choices)).toEqual(['Shed/Saw.md'])
        // A note marked one time is marked one time only.
        const twice = setRemovals(
            FOLDER,
            toggleRemoval(FOLDER, NO_CHOICES, 'Shed/Saw.md'),
            ['Shed/Saw.md'],
            true
        )
        expect(twice.takeDown).toEqual(['Shed/Saw.md'])
    })

    test('the published notes of a folder of the vault, marked or not, at any depth and from every list', () => {
        const choices = toggleRemoval(FOLDER, NO_CHOICES, 'Garden/Stable.md')
        expect(folderRemovals(FOLDER, choices, 'Garden')).toEqual({
            unmarked: [
                'Garden/Deep/Old.md',
                'Garden/Edited.md',
                'Garden/Gone.md',
                'Garden/Private.md'
            ],
            marked: ['Garden/Stable.md']
        })
        // A folder whose name starts like another one, and a slash at the end.
        expect(folderRemovals(FOLDER, NO_CHOICES, 'Gardens/').unmarked).toEqual([
            'Gardens/Other.md'
        ])
        expect(folderRemovals(FOLDER, NO_CHOICES, 'Drafts')).toEqual({ unmarked: [], marked: [] })
    })

    test('a note added to the folder later is not marked: a mark is for one note', () => {
        const choices = setRemovals(
            FOLDER,
            NO_CHOICES,
            folderRemovals(FOLDER, NO_CHOICES, 'Shed').unmarked,
            true
        )
        const later = queueOf({ unchanged: ['Shed/Saw.md', 'Shed/Hammer.md'] })
        expect(folderRemovals(later, reconcile(later, choices), 'Shed')).toEqual({
            unmarked: ['Shed/Hammer.md'],
            marked: ['Shed/Saw.md']
        })
    })
})

// The changes of a note (issue 213): the published text against the text of
// the vault, both without the properties that the fingerprint leaves out, the
// properties per key and the body line by line. The notes are invented.
describe('the changes of a note (issue 213)', () => {
    const IGNORED = ['created', 'updated']
    const PUBLISHED = [
        '---',
        'created: 2031-01-01',
        'updated: 2031-02-01',
        'title: Frost dates',
        'status: draft',
        'tags:',
        '  - garden',
        '  - frost',
        'source: A seed catalog',
        '---',
        '# Frost dates',
        '',
        'The last frost comes in April.',
        'Cover the seedlings.',
        ''
    ].join('\n')
    const VAULT = [
        '---',
        'created: 2031-01-01',
        'updated: 2031-03-09',
        'public_note: true',
        'title: Frost dates',
        'status: published',
        'tags:',
        '  - garden',
        '  - weather',
        'rating: 4',
        '---',
        '# Frost dates',
        '',
        'The last frost comes in May.',
        'Cover the seedlings.',
        ''
    ].join('\n')
    /** The properties and the body of changes, as text: `+ added`, `- removed`, `  same`. */
    const shown = (changes: NoteChanges): { properties: string[]; body: string[] } | string => {
        if (changes.kind !== 'changes') {
            return changes.kind
        }
        const mark = (line: DiffLine): string =>
            `${line.kind === 'same' ? ' ' : line.kind === 'added' ? '+' : '-'} ${line.text}`
        const { properties } = changes
        return {
            properties:
                properties.kind === 'lines'
                    ? properties.lines.map(mark)
                    : properties.keys.map(
                          (one) =>
                              `${one.kind} ${one.key}: ${one.before ?? ''} > ${one.after ?? ''}`
                      ),
            body: changes.body.map(mark)
        }
    }

    test('lists the properties per key and the body line by line, without the ignored properties', () => {
        expect(shown(noteChanges(PUBLISHED, VAULT, IGNORED))).toEqual({
            properties: [
                'changed status: draft > published',
                'changed tags:   - garden\n  - frost >   - garden\n  - weather',
                'added rating:  > 4',
                'removed source: A seed catalog > '
            ],
            body: [
                '  # Frost dates',
                '  ',
                '- The last frost comes in April.',
                '+ The last frost comes in May.',
                '  Cover the seedlings.'
            ]
        })
    })

    test('the same text but for the ignored properties is no change (rule 22, issue 230)', () => {
        const vault = PUBLISHED.replace('updated: 2031-02-01', 'Updated: 2031-03-09')
        expect(noteChanges(PUBLISHED, vault, IGNORED)).toEqual({ kind: 'same' })
        // With no ignored property, the date is a change.
        expect(shown(noteChanges(PUBLISHED, vault, []))).toEqual({
            properties: ['added Updated:  > 2031-03-09', 'removed updated: 2031-02-01 > '],
            body: []
        })
    })

    test('a byte order mark on one side is no change', () => {
        expect(noteChanges(PUBLISHED, `\uFEFF${PUBLISHED}`, IGNORED)).toEqual({ kind: 'same' })
    })

    test('properties added to a note that had none, with the same body', () => {
        expect(
            shown(noteChanges('Plain text.\n', '---\ntitle: Plain\n---\nPlain text.\n', []))
        ).toEqual({
            properties: ['added title:  > Plain'],
            body: []
        })
    })

    test('properties that are not closed on one side: they are text of the body there', () => {
        const open = PUBLISHED.replace('---\n# Frost dates', '# Frost dates')
        const changes = shown(noteChanges(PUBLISHED, open, IGNORED))
        expect(typeof changes === 'string' ? [] : changes.properties).toEqual([
            'removed title: Frost dates > ',
            'removed status: draft > ',
            'removed tags:   - garden\n  - frost > ',
            'removed source: A seed catalog > '
        ])
        expect(typeof changes === 'string' ? [] : changes.body.slice(0, 3)).toEqual([
            '+ ---',
            '+ created: 2031-01-01',
            '+ updated: 2031-02-01'
        ])
    })

    // A change that the list per key cannot say shows as the lines of the properties.
    test('a key that moved shows the lines of the properties', () => {
        const moved = '---\nstatus: draft\ntitle: Frost dates\n---\nBody.\n'
        expect(
            shown(noteChanges('---\ntitle: Frost dates\nstatus: draft\n---\nBody.\n', moved, []))
        ).toEqual({
            properties: [
                '  ---',
                '- title: Frost dates',
                '  status: draft',
                '+ title: Frost dates',
                '  ---'
            ],
            body: []
        })
    })

    test('spaces at the end of a value show the lines of the properties', () => {
        expect(
            shown(noteChanges('---\ntitle: Frost\n---\n', '---\ntitle: Frost  \n---\n', []))
        ).toEqual({
            properties: ['  ---', '- title: Frost', '+ title: Frost  ', '  ---'],
            body: []
        })
    })

    test('a key written two times shows the lines of the properties', () => {
        expect(
            shown(noteChanges('---\ntitle: A\n---\n', '---\ntitle: A\ntitle: B\n---\n', []))
        ).toEqual({ properties: ['  ---', '  title: A', '+ title: B', '  ---'], body: [] })
    })

    test('a changed line --- shows the lines of the properties', () => {
        expect(shown(noteChanges('---\ntitle: A\n---\n', '---\ntitle: A\n---  \n', []))).toEqual({
            properties: ['  ---', '  title: A', '- ---', '+ ---  '],
            body: []
        })
    })

    test('a body that did not change has no line', () => {
        const vault = PUBLISHED.replace('status: draft', 'status: done')
        expect(shown(noteChanges(PUBLISHED, vault, IGNORED))).toEqual({
            properties: ['changed status: draft > done'],
            body: []
        })
    })

    test('two texts over the limit of the characters are too large as a whole, with nothing read', () => {
        // 198 + 207 characters.
        expect(PUBLISHED.length + VAULT.length).toBe(405)
        const limit = { characters: 404, lines: 100, changes: 100 }
        expect(noteChanges(PUBLISHED, VAULT, IGNORED, limit)).toEqual({ kind: 'tooLarge' })
        expect(noteChanges(PUBLISHED, VAULT, IGNORED, { ...limit, characters: 405 }).kind).toBe(
            'changes'
        )
    })

    test('the lines of the properties and the changed lines of the body share the limit of the changes', () => {
        // 2 + 6 + 1 + 1 lines of the properties (a list starts under its key), 2 of the body.
        const limit = { characters: 1_000, lines: 100, changes: 11 }
        expect(noteChanges(PUBLISHED, VAULT, IGNORED, limit)).toEqual({ kind: 'tooLarge' })
        expect(noteChanges(PUBLISHED, VAULT, IGNORED, { ...limit, changes: 12 }).kind).toBe(
            'changes'
        )
    })

    test('a huge list property is too large to show', () => {
        const items = Array.from({ length: 20_000 }, (_, index) => `  - tag${String(index)}`)
        const vault = `---\ntags:\n${items.join('\n')}\n---\nBody.\n`
        expect(noteChanges('---\ntags:\n  - one\n---\nBody.\n', vault, [])).toEqual({
            kind: 'tooLarge'
        })
    })

    test('the rows that show their changes: a changed note, a moved and edited one, an older one; never a canvas', () => {
        const queue = queueOf({
            new: ['Fresh.md'],
            changed: ['Edited.md', 'Linked.md', 'New place.md', 'Lagging.md', 'Board.canvas'],
            technicalUpdates: ['Linked.md'],
            movedEdited: ['New place.md'],
            olderThanPublished: ['Lagging.md'],
            renamed: [{ from: 'Old place.md', to: 'New place.md' }],
            toRemove: ['Gone.md'],
            unchanged: ['Same.md']
        })
        const rows = rowsOf(queue, NO_CHOICES)
        const shownRows = Object.values(rows)
            .flat()
            .filter(showsChanges)
            .map((row) => row.path)
        expect(shownRows.sort()).toEqual(['Edited.md', 'Lagging.md', 'New place.md'])
        // A moved note was published under its former path.
        expect(publishedPathOf(queue, 'New place.md')).toBe('Old place.md')
        expect(publishedPathOf(queue, 'Edited.md')).toBe('Edited.md')
    })
})

describe('the preview of a guard while the author types (issue 262, R175)', () => {
    const paths = [
        'Notes/Draft 3.md',
        'Notes/Draft 1.md',
        'Boards/Draft board.canvas',
        'Notes/Public.md',
        'Notes/Draft 2.md'
    ]
    const matches = (path: string): boolean => path.includes('Draft')

    test('counts the matches and lists the live ones first, each group in the order of the code points', () => {
        const live = new Set(['Notes/Draft 2.md', 'Boards/Draft board.canvas'])
        expect(previewOfGuard(paths, matches, (path) => live.has(path))).toEqual({
            total: 4,
            shown: [
                { path: 'Boards/Draft board.canvas', live: true },
                { path: 'Notes/Draft 2.md', live: true },
                { path: 'Notes/Draft 1.md', live: false },
                { path: 'Notes/Draft 3.md', live: false }
            ],
            more: 0
        })
    })

    test('lists at most 50 paths, the live ones first, and says how many more there are', () => {
        const many = Array.from(
            { length: 120 },
            (_, at) => `Notes/Draft ${String(at).padStart(3, '0')}.md`
        )
        const preview = previewOfGuard(
            many,
            () => true,
            (path) => path.endsWith('119.md')
        )
        expect(preview.total).toBe(120)
        expect(preview.shown.length).toBe(50)
        expect(preview.shown[0]).toEqual({ path: 'Notes/Draft 119.md', live: true })
        expect(preview.more).toBe(70)
    })

    test('has no path when nothing matches', () => {
        expect(
            previewOfGuard(
                paths,
                () => false,
                () => false
            )
        ).toEqual({
            total: 0,
            shown: [],
            more: 0
        })
    })

    test('of the entries that leave, the live ones are the published notes; with no check, all of them', () => {
        const queue = queueOf({ unchanged: ['A.md'], toRemove: ['B.md'], new: ['C.md'] })
        expect(leavingLive(queue, ['A.md', 'B.md', 'C.md', 'D.md'])).toEqual(['A.md', 'B.md'])
        expect(leavingLive(queue, ['C.md', 'D.md'])).toEqual([])
        expect(leavingLive(undefined, ['C.md'])).toEqual(['C.md'])
    })

    test('a note is live on the site while the queue holds its entry: changed, unchanged, to remove, moved', () => {
        const queue = queueOf({
            changed: ['A.md'],
            unchanged: ['B.md'],
            toRemove: ['C.md'],
            missing: ['C.md'],
            movedEdited: ['D.md'],
            olderThanPublished: ['E.md'],
            technicalUpdates: ['F.md'],
            renamed: [{ from: 'G0.md', to: 'G.md' }],
            new: ['H.md'],
            unpublishedUnderGuard: ['I.md']
        })
        const onSite = liveOnSite(queue)
        const live = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].filter((name) =>
            onSite.has(`${name}.md`)
        )
        expect(live).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G'])
    })
})
