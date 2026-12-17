import { matchesChips } from './chips.ts'
import type { Chip, ChipFacts } from './chips.ts'
import { isCanvasFile } from './canvas.ts'
import { fingerprintTextOf } from './clean.ts'
import type { EditEvent } from './edits.ts'
import { DIFF_LIMIT, lineDiff } from './line-diff.ts'
import type { DiffLimit, DiffLine } from './line-diff.ts'
import { readProperties } from './frontmatter.ts'
import type { PropertyEntry } from './frontmatter.ts'
import { compareCodePoints, sortByCodePoint } from './order.ts'
import { planLists, withGuardedAfterPlan } from './plan.ts'
import type { NormalSelection, PublicationPlan } from './plan.ts'
import type { GuardedEntry, Move, Progress, QueueLists } from './queue.ts'
import type { WithheldCards } from './tool.ts'

// The model of the publication center of the plugin (issue 39, decision
// R67): the ticks of the author, the selection that they give, the plan that
// the publish button states, the rows of the four lists, the filters and the
// state of the open note. The view only shows it (section 18.1 of the spec).
// It is a part of the plugin, outside the parity rule (TOOL-30): the command
// line program takes the lists of a selection as they are.

/**
 * What the author ticked and unticked. The defaults (PUB-19) need no entry:
 * a changed note is published unless it is held, a candidate and a note that
 * is missing from this vault are not (a tick in To remove selects it, also
 * from a folder tick or Select shown, R169), and a pairing is not confirmed.
 */
export interface Choices {
    /**
     * The ticked candidates, the ticked moved notes whose text changed (R67)
     * and the ticked notes that are older than the published version (R108).
     */
    readonly include: readonly string[]
    /** The unticked changed notes that the author edited. */
    readonly hold: readonly string[]
    /** True when the one line of the technical updates is unticked (PUB-24). */
    readonly holdTechnical: boolean
    /** The published notes to unpublish: the marked ones, and the ticked notes that are missing. */
    readonly unpublish: readonly string[]
    /** The confirmed pairings, and the pairings by hand (PUB-62, PUB-96). */
    readonly pair: readonly Move[]
    /**
     * The published notes that the author ticked for a removal from the row
     * menu (issue 224): the click on Publish removes everything of them, as
     * a takedown, in the same run as the additions and the updates.
     */
    readonly takeDown?: readonly string[]
    /**
     * The new and changed notes whose properties the build of the site
     * cannot read, with one plain line each (issue 224). The center sets
     * them at each check and at each edit: such a note cannot be ticked, and
     * its tick comes back once it is fixed.
     */
    readonly blocked?: ReadonlyMap<string, string>
}

/** No tick changed: the default selection. */
export const NO_CHOICES: Choices = {
    include: [],
    hold: [],
    holdTechnical: false,
    unpublish: [],
    pair: []
}

/** The pairings of the choices that the queue still allows: a missing note and a candidate, each one time. */
function pairsOf(queue: QueueLists, choices: Choices): Move[] {
    const missing = new Set(queue.missing)
    const candidates = new Set(queue.new)
    const from = new Set<string>()
    const to = new Set<string>()
    const pairs: Move[] = []
    for (const pairing of choices.pair) {
        if (
            missing.has(pairing.from) &&
            candidates.has(pairing.to) &&
            !from.has(pairing.from) &&
            !to.has(pairing.to)
        ) {
            from.add(pairing.from)
            to.add(pairing.to)
            pairs.push({ from: pairing.from, to: pairing.to })
        }
    }
    return pairs
}

/**
 * The notes that the author can tick for a removal (issue 224): every note
 * with a published or unpublished entry in the content store.
 */
function removableOf(queue: QueueLists): Set<string> {
    return new Set([
        ...queue.changed,
        ...queue.unchanged,
        ...queue.toRemove,
        ...queue.unpublishedUnderGuard
    ])
}

/** The notes ticked for a removal that the queue still allows, sorted by path (issue 224). */
export function removalsOf(queue: QueueLists, choices: Choices): string[] {
    const removable = removableOf(queue)
    return sortByCodePoint(
        [...new Set(choices.takeDown ?? [])].filter((path) => removable.has(path))
    )
}

/**
 * The choices after the menu item "Remove from the site" of a row (issue
 * 224): it ticks the removal of a published note, and a second click
 * unticks it. A removal wins over a tick and a mark for the unpublish.
 */
export function toggleRemoval(queue: QueueLists, choices: Choices, path: string): Choices {
    if (!removableOf(queue).has(path)) {
        return choices
    }
    const ticked = choices.takeDown ?? []
    if (ticked.includes(path)) {
        return { ...choices, takeDown: without(ticked, path) }
    }
    return {
        ...choices,
        include: without(choices.include, path),
        unpublish: without(choices.unpublish, path),
        pair: choices.pair.filter((one) => one.from !== path && one.to !== path),
        takeDown: [...ticked, path]
    }
}

/**
 * The choices with the removal of every note of these paths marked, or
 * cleared (issue 235): the removal of a whole folder. Each note gets a mark
 * of its own, as from the menu of its row, so a note added to the folder
 * later has none. A path that a removal cannot take changes nothing.
 */
export function setRemovals(
    queue: QueueLists,
    choices: Choices,
    paths: readonly string[],
    removed: boolean
): Choices {
    const removable = removableOf(queue)
    const ticked = new Set(choices.takeDown ?? [])
    const changing = new Set(
        paths.filter((path) => removable.has(path) && ticked.has(path) !== removed)
    )
    if (changing.size === 0) {
        return choices
    }
    if (!removed) {
        return { ...choices, takeDown: [...ticked].filter((path) => !changing.has(path)) }
    }
    return {
        ...choices,
        include: choices.include.filter((path) => !changing.has(path)),
        unpublish: choices.unpublish.filter((path) => !changing.has(path)),
        pair: choices.pair.filter((one) => !changing.has(one.from) && !changing.has(one.to)),
        takeDown: [...ticked, ...changing]
    }
}

/**
 * The published notes of a folder of the vault that a removal can take, at
 * any depth, apart by their mark (issue 235): the menu of a folder in the
 * file explorer. Each list is sorted by path.
 */
export function folderRemovals(
    queue: QueueLists,
    choices: Choices,
    folder: string
): { readonly unmarked: string[]; readonly marked: string[] } {
    const prefix = `${folder.replace(/\/+$/u, '')}/`
    const ticked = new Set(choices.takeDown ?? [])
    const inside = sortByCodePoint(
        [...removableOf(queue)].filter((path) => path.startsWith(prefix))
    )
    return {
        unmarked: inside.filter((path) => !ticked.has(path)),
        marked: inside.filter((path) => ticked.has(path))
    }
}

/**
 * The label of the publish button (issue 224): what the plan does, and the
 * count of the removals ("Publish: 3 new · Remove 1").
 */
export function labelOf(plan: PublicationPlan, removals: readonly string[]): string {
    if (removals.length === 0) {
        return describePlan(plan)
    }
    const remove = `Remove ${removals.length.toLocaleString('en-US')}`
    return isEmptyPlan(plan) ? remove : `${describePlan(plan)} · ${remove}`
}

/** The published notes that the author can unpublish: not the forced removals. */
function publishedOf(queue: QueueLists): Set<string> {
    return new Set([...queue.changed, ...queue.unchanged, ...queue.missing])
}

/**
 * The changed notes that the author edited: a technical update has the one
 * line of its own, a moved note whose text changed and a note that is older
 * than the published version wait for a tick.
 */
function editedOf(queue: QueueLists): string[] {
    const other = new Set([
        ...queue.technicalUpdates,
        ...queue.movedEdited,
        ...queue.olderThanPublished
    ])
    return queue.changed.filter((path) => !other.has(path))
}

/**
 * The paths that `include` can name: the candidates, the moved notes whose
 * text changed and the notes that are older than the published version.
 */
function includableOf(queue: QueueLists): Set<string> {
    return new Set([...queue.new, ...queue.movedEdited, ...queue.olderThanPublished])
}

/** The selection of the choices, for `plan` of the logic. Each list is sorted by path. */
export function selectionOf(queue: QueueLists, choices: Choices): NormalSelection {
    // A note that the build cannot read is no pairing of a plan (issue 224).
    const pairs = pairsOf(queue, choices).filter(
        (pairing) => choices.blocked?.has(pairing.to) !== true
    )
    const pairFrom = new Set(pairs.map((pairing) => pairing.from))
    const pairTo = new Set(pairs.map((pairing) => pairing.to))
    const candidates = includableOf(queue)
    const published = publishedOf(queue)
    // A note ticked for a removal leaves with its own step (issue 224): the
    // publication neither publishes nor unpublishes it.
    const removals = new Set(removalsOf(queue, choices))
    const remove = new Set(
        choices.unpublish.filter(
            (path) => published.has(path) && !pairFrom.has(path) && !removals.has(path)
        )
    )
    const edited = new Set(editedOf(queue))
    const technical = new Set(queue.technicalUpdates)
    const ticked = new Set(choices.include)
    // A note that the build cannot read is never part of a plan (issue 224).
    const blocked = new Set(choices.blocked?.keys() ?? [])
    const hold = [
        ...[...blocked].filter((path) => edited.has(path) || technical.has(path)),
        ...choices.hold.filter((path) => edited.has(path)),
        // A ticked moved note wins over the hold of the technical updates.
        ...(choices.holdTechnical
            ? queue.technicalUpdates.filter((path) => !ticked.has(path))
            : []),
        ...[...removals].filter((path) => edited.has(path) || technical.has(path))
    ].filter((path) => !remove.has(path))
    return {
        // The view never needs accept: the face plugin applies every plan (rule 10).
        accept: [],
        include: sortByCodePoint([
            ...new Set(
                // A mark for the unpublish wins over a tick of the same note.
                choices.include.filter(
                    (path) =>
                        candidates.has(path) &&
                        !pairTo.has(path) &&
                        !remove.has(path) &&
                        !removals.has(path) &&
                        !blocked.has(path)
                )
            )
        ]),
        hold: sortByCodePoint([...new Set(hold)]),
        remove: sortByCodePoint([...remove]),
        pair: pairs.sort((one, two) => compareCodePoints(one.from, two.from))
    }
}

/**
 * The notes that a click on Publish reads at its start (issue 232, item 4b):
 * the notes that the ticks publish or update, the ticked notes, both notes
 * of each pairing, the notes to unpublish and the notes that a rename moved
 * a tick to. Every other note comes from the index of facts.
 */
export function clickReads(
    queue: QueueLists,
    choices: Choices,
    edits: readonly EditEvent[],
    guardedEntries: readonly GuardedEntry[],
    openHashes: ReadonlyMap<string, ReadonlySet<string>>,
    moved: Iterable<string>
): string[] {
    const plan = planOfChoices(queue, choices, edits, guardedEntries, openHashes)
    return sortByCodePoint([
        ...new Set([
            ...plan.publish,
            ...plan.update,
            ...choices.include,
            ...choices.pair.flatMap((pairing) => [pairing.from, pairing.to]),
            ...choices.unpublish,
            ...moved
        ])
    ])
}

/**
 * The plan of the choices, from the queue, the events of the edits of the
 * guards since the last publication (R69), the published entries that list a
 * file under a guard (`guardedEntries` of the scan) and the hashes that each
 * candidate and each changed note lists from a file under no guard
 * (`openHashes` of the check), with the function that makes every plan
 * (`planLists`): the publish button states it (TOOL-21). `guardedAttachments`
 * reads the open users after the plan, as the stored plan does (issue 108). A
 * publication makes the plan again from the vault, and stops when it differs.
 */
export function planOfChoices(
    queue: QueueLists,
    choices: Choices,
    edits: readonly EditEvent[],
    guardedEntries: readonly GuardedEntry[],
    openHashes: ReadonlyMap<string, ReadonlySet<string>> = new Map()
): PublicationPlan {
    const selection = selectionOf(queue, choices)
    const plan = planLists(queue, selection, edits, guardedEntries)
    const open = new Map(
        [...plan.publish, ...plan.update].map((path) => [
            path,
            openHashes.get(path) ?? new Set<string>()
        ])
    )
    return withGuardedAfterPlan(plan, selection, guardedEntries, open)
}

function counted(count: number, one: string, many: string): string {
    return `${String(count)} ${count === 1 ? one : many}`
}

/** True when the plan publishes, updates, removes and moves nothing, and shows no edit of the guards. */
export function isEmptyPlan(plan: PublicationPlan): boolean {
    return (
        plan.publish.length +
            plan.update.length +
            plan.remove.length +
            plan.forcedRemove.length +
            plan.move.length +
            plan.guardedAttachments.length +
            plan.edits.length ===
        0
    )
}

/** The label of the publish button: exactly what the plan does. */
export function describePlan(plan: PublicationPlan): string {
    if (isEmptyPlan(plan)) {
        return 'Nothing to publish'
    }
    const parts = [
        [plan.publish.length, counted(plan.publish.length, 'new', 'new')],
        [plan.update.length, counted(plan.update.length, 'update', 'updates')],
        [plan.remove.length, counted(plan.remove.length, 'removal', 'removals')],
        [
            plan.forcedRemove.length,
            counted(plan.forcedRemove.length, 'forced removal', 'forced removals')
        ],
        [plan.move.length, counted(plan.move.length, 'move', 'moves')],
        // The publication deletes a file under a guard that these notes use.
        [
            plan.guardedAttachments.length,
            counted(plan.guardedAttachments.length, 'note loses a file', 'notes lose a file')
        ],
        // The publication marks them as shown (R69).
        [plan.edits.length, counted(plan.edits.length, 'edit of the guards', 'edits of the guards')]
    ] as const
    return `Publish: ${parts
        .filter(([count]) => count > 0)
        .map(([, text]) => text)
        .join(', ')}`
}

/**
 * The lists of the view: the four lists of the queue, with the marks of the
 * author, and apart the changed notes that are older than the published
 * version (R108).
 */
export type ViewList = 'new' | 'changed' | 'older' | 'toRemove' | 'unchanged'

/** Why a row is in its list. */
export type RowGroup =
    | 'candidate'
    | 'paired'
    | 'changed'
    | 'technical'
    | 'movedEdited'
    | 'older'
    | 'forced'
    | 'unpublishedUnderGuard'
    | 'unpublish'
    | 'missing'
    | 'unchanged'

/** One row of a list of the view. */
export interface Row {
    readonly path: string
    readonly group: RowGroup
    /** False when the row has no check box (an unchanged note). */
    readonly checkable: boolean
    /** True when the row is part of the plan. */
    readonly ticked: boolean
    /** True when a tick of the row changes nothing: a forced removal, a technical update, a paired note. */
    readonly locked: boolean
    /** The other note of a confirmed pairing. */
    readonly pairedWith?: string
    /** True when the author ticked the removal of the note from the row menu (issue 224). */
    readonly removal?: true
    /** Why the note cannot be ticked, or why its removal failed, in one plain line (issue 224). */
    readonly problem?: string
    /** True while the work of an action of the author on the row runs: its small mark (issue 224). */
    readonly inProgress?: true
}

function row(path: string, group: RowGroup, ticked: boolean, locked = false): Row {
    return { path, group, checkable: group !== 'unchanged', ticked, locked }
}

/** The rows of the lists of the view. Each group is sorted by path. */
export function rowsOf(queue: QueueLists, choices: Choices): Record<ViewList, Row[]> {
    const selection = selectionOf(queue, choices)
    const include = new Set(selection.include)
    const hold = new Set(selection.hold)
    const remove = new Set(selection.remove)
    const pairTo = new Map(selection.pair.map((pairing) => [pairing.to, pairing.from]))
    const pairFrom = new Map(selection.pair.map((pairing) => [pairing.from, pairing.to]))
    const technical = new Set(queue.technicalUpdates)
    const movedEdited = new Set(queue.movedEdited)
    const older = new Set(queue.olderThanPublished)
    const missing = new Set(queue.missing)
    const paired = (path: string, other: string): Row => ({
        ...row(path, 'paired', true, true),
        pairedWith: other
    })
    const marked = sortByCodePoint(
        [...queue.changed, ...queue.unchanged].filter((path) => remove.has(path))
    )
    // The rows ticked for a removal carry its mark (issue 224).
    const removals = new Set(removalsOf(queue, choices))
    const lists = listsOf()
    return {
        new: lists.new.map(markOf),
        changed: lists.changed.map(markOf),
        older: lists.older.map(markOf),
        toRemove: lists.toRemove.map(markOf),
        unchanged: lists.unchanged.map(markOf)
    }
    function markOf(one: Row): Row {
        const problem = choices.blocked?.get(one.path)
        const marked: Row = removals.has(one.path) ? { ...one, removal: true } : one
        return problem === undefined || !one.checkable
            ? marked
            : { ...marked, ticked: false, locked: true, problem }
    }
    function listsOf(): Record<ViewList, Row[]> {
        return {
            new: queue.new.map((path) => {
                const other = pairTo.get(path)
                return other === undefined
                    ? row(path, 'candidate', include.has(path))
                    : paired(path, other)
            }),
            changed: queue.changed
                .filter((path) => !remove.has(path) && !older.has(path))
                .map((path) =>
                    movedEdited.has(path)
                        ? row(path, 'movedEdited', include.has(path))
                        : technical.has(path)
                          ? row(path, 'technical', !hold.has(path), true)
                          : row(path, 'changed', !hold.has(path))
                ),
            // Apart, unticked until the author ticks one by hand (R108).
            older: queue.olderThanPublished
                .filter((path) => !remove.has(path))
                .map((path) => row(path, 'older', include.has(path))),
            toRemove: [
                ...queue.toRemove
                    .filter((path) => !missing.has(path))
                    .map((path) => row(path, 'forced', true, true)),
                ...queue.unpublishedUnderGuard.map((path) =>
                    row(path, 'unpublishedUnderGuard', true, true)
                ),
                ...marked.map((path) => row(path, 'unpublish', true)),
                ...queue.missing.map((path) => {
                    const other = pairFrom.get(path)
                    return other === undefined
                        ? row(path, 'missing', remove.has(path))
                        : paired(path, other)
                })
            ],
            unchanged: queue.unchanged
                .filter((path) => !remove.has(path))
                .map((path) => row(path, 'unchanged', false))
        }
    }
}

/** The line of a row whose removal failed (rule 23, issue 224). */
export const REMOVAL_FAILED = 'Could not remove this note. Click Publish to try again.'

/** The actions of the author whose work runs, for the rows (issue 224). */
export interface RowsInProgress {
    /** The notes whose removal runs: their rows show among the new notes at once. */
    readonly removing: ReadonlySet<string>
    /** The notes of the publication that runs, until the site shows them. */
    readonly publishing: ReadonlySet<string>
    /** The notes whose removal failed: their rows went back, with one plain line. */
    readonly failed: ReadonlySet<string>
}

/**
 * The rows with the actions of the author that run (issue 224): every action
 * shows its result at once. A ticked removal moves its row to the new notes
 * at the click; a row of the publication that runs carries a small mark
 * until the site shows it; a removal that failed stays where it was, with
 * one plain line. The check after the work puts each row where it is.
 */
export function withProgress(
    rows: Record<ViewList, Row[]>,
    progress: RowsInProgress
): Record<ViewList, Row[]> {
    const { removing, publishing, failed } = progress
    if (removing.size + publishing.size + failed.size === 0) {
        return rows
    }
    const marked = (one: Row): Row =>
        failed.has(one.path) && !removing.has(one.path)
            ? { ...one, problem: REMOVAL_FAILED }
            : publishing.has(one.path)
              ? { ...one, inProgress: true }
              : one
    const moved: Row[] = []
    const stay = (list: readonly Row[]): Row[] =>
        list.flatMap((one) => {
            if (removing.has(one.path)) {
                moved.push({
                    path: one.path,
                    group: 'candidate',
                    checkable: true,
                    ticked: false,
                    locked: true,
                    inProgress: true
                })
                return []
            }
            return [marked(one)]
        })
    const changed = stay(rows.changed)
    const older = stay(rows.older)
    const toRemove = stay(rows.toRemove)
    const unchanged = stay(rows.unchanged)
    const known = new Set(rows.new.map((one) => one.path))
    const added = moved.filter((one) => !known.has(one.path))
    return {
        new: [...rows.new.map(marked), ...added].sort((one, two) =>
            compareCodePoints(one.path, two.path)
        ),
        changed,
        older,
        toRemove,
        unchanged
    }
}

function without(paths: readonly string[], path: string): string[] {
    return paths.filter((one) => one !== path)
}

function flip(paths: readonly string[], path: string): string[] {
    return paths.includes(path) ? without(paths, path) : [...paths, path]
}

/**
 * The choices after a tick or an untick of the row of a path. A locked row
 * and a row with no check box change nothing.
 */
export function toggleRow(queue: QueueLists, choices: Choices, path: string): Choices {
    const rows = rowsOf(queue, choices)
    const found = [...rows.new, ...rows.changed, ...rows.older, ...rows.toRemove].find(
        (one) => one.path === path
    )
    if (found === undefined || found.locked || !found.checkable) {
        return choices
    }
    switch (found.group) {
        case 'candidate':
        case 'movedEdited':
        case 'older':
            return { ...choices, include: flip(choices.include, path) }
        case 'changed':
            return { ...choices, hold: flip(choices.hold, path) }
        case 'unpublish':
        case 'missing':
            return { ...choices, unpublish: flip(choices.unpublish, path) }
        default:
            return choices
    }
}

/**
 * The choices with every row of these paths ticked or unticked: "select
 * shown" and "unselect shown" (R132). They act on everything: "unselect
 * shown" unticks every shown row but a locked one, a ticked moved note whose
 * text changed (R67) and a ticked note missing from this vault (PUB-95)
 * included, and holds the technical updates (their one line, PUB-24) when one
 * of them is shown; "select shown" ticks that line only when every technical update of
 * the list is shown, so it never selects a note that a filter hides. "Select
 * shown" never ticks a moved note whose text is not the published text (R67)
 * or a note that is older than the published version (R108): each one is a
 * choice of its own. In "To remove", the list of the removals, it ticks a
 * note that is missing from this vault (R169). A locked row never changes.
 */
export function setTicks(
    queue: QueueLists,
    choices: Choices,
    paths: readonly string[],
    ticked: boolean
): Choices {
    const rows = rowsOf(queue, choices)
    const byPath = new Map(
        [...rows.new, ...rows.changed, ...rows.toRemove].map((one) => [one.path, one])
    )
    const include = new Set(choices.include)
    const hold = new Set(choices.hold)
    const unpublish = new Set(choices.unpublish)
    for (const path of paths) {
        const found = byPath.get(path)
        if (found === undefined || found.locked || !found.checkable || found.ticked === ticked) {
            continue
        }
        if (found.group === 'candidate') {
            if (ticked) include.add(path)
            else include.delete(path)
        } else if (found.group === 'changed') {
            if (ticked) hold.delete(path)
            else hold.add(path)
        } else if (found.group === 'unpublish') {
            if (ticked) unpublish.add(path)
            else unpublish.delete(path)
        } else if (found.group === 'movedEdited' && !ticked) {
            // To untick is always safe.
            include.delete(path)
        } else if (found.group === 'missing') {
            // In To remove, the list of removals, a tick is the choice of the author (R169).
            if (ticked) unpublish.add(path)
            else unpublish.delete(path)
        }
    }
    const shown = new Set(paths)
    const technical = rows.changed.filter((one) => one.group === 'technical')
    const holdTechnical = ticked
        ? choices.holdTechnical &&
          !(technical.length > 0 && technical.every((one) => shown.has(one.path)))
        : choices.holdTechnical || technical.some((one) => shown.has(one.path))
    return {
        ...choices,
        include: [...include],
        hold: [...hold],
        holdTechnical,
        unpublish: [...unpublish]
    }
}

/** The shown rows that one of the two select buttons leaves, by reason. */
export interface BulkLeft {
    /** The rows that need a tick of their own: a moved note whose text changed, a note older than the published version. */
    readonly own: number
    /** The technical updates: "select shown" leaves them when the filter hides one (R132). */
    readonly technical: number
    /** The locked rows: a forced removal, a pairing. */
    readonly locked: number
}

/** What "select shown" and "unselect shown" leave of the shown rows (issue 154, R132). */
export interface BulkScope {
    readonly select: BulkLeft
    readonly unselect: BulkLeft
    /** The technical updates of the list. */
    readonly technicalTotal: number
    /** The technical updates of the list that the filter hides. */
    readonly technicalHidden: number
}

/**
 * A row that a tick of its own only can change (R67, R108). A note missing
 * from this vault shows in To remove only, where a bulk tick takes it (R169).
 */
function needsOwnTick(one: Row): boolean {
    return one.group === 'movedEdited' || one.group === 'older'
}

/**
 * The shown rows that "select shown" and "unselect shown" really leave, from
 * the rows of the list and the shown ones (R132): a row that stays unticked
 * after "select shown", or ticked after "unselect shown". "Select shown"
 * leaves an unticked row that needs a tick of its own, and the unticked
 * technical updates when the filter hides one of them; "unselect shown"
 * leaves only a ticked locked row. It says the same as `setTicks`.
 */
export function bulkScope(rows: readonly Row[], shown: readonly Row[]): BulkScope {
    const visible = new Set(shown.map((one) => one.path))
    const technical = rows.filter((one) => one.group === 'technical')
    const technicalHidden = technical.filter((one) => !visible.has(one.path)).length
    const select = { own: 0, technical: 0, locked: 0 }
    const unselect = { own: 0, technical: 0, locked: 0 }
    for (const one of shown) {
        if (!one.checkable) {
            continue
        }
        if (one.group === 'technical') {
            if (!one.ticked && technicalHidden > 0) select.technical += 1
        } else if (needsOwnTick(one)) {
            if (!one.ticked) select.own += 1
        } else if (one.locked) {
            if (one.ticked) unselect.locked += 1
            else select.locked += 1
        }
    }
    return { select, unselect, technicalTotal: technical.length, technicalHidden }
}

/**
 * The note beside "select shown" and "unselect shown" (issue 154, R132): one
 * sentence per button and reason, or `undefined` when they change every
 * shown row.
 */
export function bulkText(scope: BulkScope): string | undefined {
    const count = (value: number): string => value.toLocaleString('en-US')
    const notes = (value: number, one: string, many: string): string =>
        `${count(value)} ${value === 1 ? one : many}`
    const sentences: string[] = []
    for (const [button, left] of [
        ['Select shown', scope.select],
        ['Unselect shown', scope.unselect]
    ] as const) {
        if (left.own > 0) {
            sentences.push(
                `${button} leaves ${notes(left.own, 'note that needs a tick of its own', 'notes that need a tick of their own')}.`
            )
        }
        if (left.technical > 0) {
            sentences.push(
                `${button} leaves the ${count(scope.technicalTotal)} technical updates, because the filter hides ${count(scope.technicalHidden)} of them.`
            )
        }
        if (left.locked > 0) {
            sentences.push(
                `${button} leaves ${notes(left.locked, 'note that is locked', 'notes that are locked')} (a forced removal or a pairing).`
            )
        }
    }
    return sentences.length === 0 ? undefined : sentences.join(' ')
}

/** The choices after a tick or an untick of the one line of the technical updates. */
export function toggleTechnical(choices: Choices): Choices {
    return { ...choices, holdTechnical: !choices.holdTechnical }
}

/** The choices with a published note marked for its unpublish: it shows, ticked, in "to remove". */
export function markUnpublish(queue: QueueLists, choices: Choices, path: string): Choices {
    const markable = new Set([...queue.changed, ...queue.unchanged])
    if (!markable.has(path) || choices.unpublish.includes(path)) {
        return choices
    }
    return { ...choices, unpublish: [...choices.unpublish, path] }
}

function samePairing(one: Move, two: Move): boolean {
    return one.from === two.from && one.to === two.to
}

/** The choices after the confirmation of a pairing, or the end of it. */
export function togglePairing(choices: Choices, pairing: Move): Choices {
    const confirmed = choices.pair.some((one) => samePairing(one, pairing))
    return {
        ...choices,
        pair: confirmed
            ? choices.pair.filter((one) => !samePairing(one, pairing))
            : [
                  ...choices.pair.filter(
                      (one) => one.from !== pairing.from && one.to !== pairing.to
                  ),
                  { from: pairing.from, to: pairing.to }
              ]
    }
}

/** The choices with a pairing by hand (PUB-96): a missing note and the candidate that is that note now. */
export function pairByHand(choices: Choices, from: string, to: string): Choices {
    return togglePairing(
        {
            ...choices,
            pair: choices.pair.filter((one) => one.from !== from && one.to !== to)
        },
        { from, to }
    )
}

/**
 * What a tick of a note means in a queue (issue 268), for `include` and for
 * `unpublish`: a tick of its own (R67, R108, PUB-95), a tick of a candidate,
 * the default tick of a changed note, or a mark for the unpublish. A note in
 * no such list has no kind.
 */
export interface TickKinds {
    readonly include?: string
    readonly unpublish?: string
}

function tickKindsOf(queue: QueueLists): {
    include: Map<string, string>
    unpublish: Map<string, string>
} {
    const kinds = (lists: [readonly string[], string][]): Map<string, string> => {
        const found = new Map<string, string>()
        for (const [paths, kind] of lists) {
            for (const path of paths) {
                if (!found.has(path)) found.set(path, kind)
            }
        }
        return found
    }
    return {
        // A moved note that is also older is listed with the older notes.
        include: kinds([
            [queue.olderThanPublished, 'older'],
            [queue.movedEdited, 'movedEdited'],
            [queue.new, 'candidate'],
            [queue.changed, 'changed']
        ]),
        unpublish: kinds([
            [queue.missing, 'missing'],
            [[...queue.changed, ...queue.unchanged], 'published']
        ])
    }
}

/**
 * The kinds of the ticks of a note in a queue (issue 268): a rename keeps
 * the kinds of the path that the author ticked, for `reconcile`.
 */
export function tickKindOf(queue: QueueLists | undefined, path: string): TickKinds {
    if (queue === undefined) {
        return {}
    }
    const kinds = tickKindsOf(queue)
    const include = kinds.include.get(path)
    const unpublish = kinds.unpublish.get(path)
    return {
        ...(include === undefined ? {} : { include }),
        ...(unpublish === undefined ? {} : { unpublish })
    }
}

/**
 * The choices after a new check: a choice about a note that left its list is
 * dropped. With the lists on which the author ticked (`before`, issue 268,
 * R172), a tick follows its note to another list only when that list takes
 * the same tick: a tick of its own (a moved note whose text changed, a note
 * older than the published version, a note missing from this vault) stays
 * only on a row of the same kind, and no other tick becomes one; a mark for
 * the unpublish may become the tick of a missing note. A tick that a rename
 * moved (`moved`, by its new path) has the kinds of the path that the author
 * ticked: a changed note that its plan updated may become a moved note whose
 * text changed (issue 223). A path with no kind keeps the rule of every
 * other change.
 */
export function reconcile(
    queue: QueueLists,
    choices: Choices,
    before?: QueueLists,
    moved?: ReadonlyMap<string, TickKinds>
): Choices {
    const candidates = includableOf(queue)
    const edited = new Set(editedOf(queue))
    const published = publishedOf(queue)
    const then = before === undefined ? undefined : tickKindsOf(before)
    const now = tickKindsOf(queue)
    const follows = (list: 'include' | 'unpublish', path: string): boolean => {
        const kinds = moved?.get(path)
        const was = kinds === undefined ? then?.[list].get(path) : kinds[list]
        const is = now[list].get(path)
        return (
            was === undefined ||
            was === is ||
            (was === 'published' && is === 'missing') ||
            (kinds !== undefined && was === 'changed' && is === 'movedEdited')
        )
    }
    return {
        include: choices.include.filter((path) => candidates.has(path) && follows('include', path)),
        hold: choices.hold.filter((path) => edited.has(path)),
        holdTechnical: choices.holdTechnical,
        unpublish: choices.unpublish.filter(
            (path) => published.has(path) && follows('unpublish', path)
        ),
        pair: pairsOf(queue, choices),
        ...(choices.takeDown === undefined ? {} : { takeDown: removalsOf(queue, choices) }),
        ...(choices.blocked === undefined ? {} : { blocked: choices.blocked })
    }
}

/**
 * The notes whose tick `reconcile` forgot, sorted by path (issue 268), for
 * the one line of the console (rule 23): a tick, a mark, a removal or a
 * pairing that the choices `after` no longer hold, and an untick of a note
 * that became a technical update, which goes with its one line (PUB-24). A
 * ticked candidate that became a changed note keeps its tick (the changed
 * notes go by default), and so does one that another device published with
 * the same text.
 */
export function forgottenTicks(queue: QueueLists, ticks: Choices, after: Choices): string[] {
    const held = new Set(after.hold)
    const own = new Set([...queue.movedEdited, ...queue.olderThanPublished])
    const technical = new Set(queue.technicalUpdates)
    const heldTechnical = after.holdTechnical ? technical : new Set<string>()
    const byDefault = new Set([
        ...queue.changed.filter(
            (path) => !held.has(path) && !own.has(path) && !heldTechnical.has(path)
        ),
        ...queue.unchanged
    ])
    const include = new Set(after.include)
    const unpublish = new Set(after.unpublish)
    const takeDown = new Set(after.takeDown ?? [])
    const pairs = new Set(after.pair.map((one) => JSON.stringify([one.from, one.to])))
    const forgotten = [
        ...ticks.include.filter((path) => !include.has(path) && !byDefault.has(path)),
        ...ticks.hold.filter(
            (path) => !held.has(path) && technical.has(path) && !after.holdTechnical
        ),
        ...ticks.unpublish.filter((path) => !unpublish.has(path)),
        ...(ticks.takeDown ?? []).filter((path) => !takeDown.has(path)),
        ...ticks.pair
            .filter((one) => !pairs.has(JSON.stringify([one.from, one.to])))
            .flatMap((one) => [one.from, one.to])
    ]
    return sortByCodePoint([...new Set(forgotten)])
}

/** The most paths that the console line of the forgotten ticks names (issue 268). */
const FORGOTTEN_PATHS = 20

/** The console line of the forgotten ticks (rule 23, issue 268): the first paths, then "+N". */
export function forgottenTicksLine(paths: readonly string[]): string {
    const shown = paths.slice(0, FORGOTTEN_PATHS).join(', ')
    const more = paths.length > FORGOTTEN_PATHS ? ` +${String(paths.length - FORGOTTEN_PATHS)}` : ''
    return `Vault Publish: the check forgot the ticks of ${String(paths.length)} notes that their lists no longer take (gone, under a guard, or another kind of row): ${shown}${more}`
}

/**
 * The rows whose choice the author changed between two choices (issue 224),
 * added to the ones of `earlier`, and whether the line of the technical
 * updates changed: a path that entered or left a list of the choices, and
 * both notes of a pairing that came or went.
 */
export interface ChangedTicks {
    readonly paths: ReadonlySet<string>
    readonly technical: boolean
}

/** No choice changed. */
export const NO_CHANGED_TICKS: ChangedTicks = { paths: new Set(), technical: false }

/** The paths that are in one list and not in the other. */
function differing(one: readonly string[], two: readonly string[]): string[] {
    const first = new Set(one)
    const second = new Set(two)
    return [...first, ...second].filter((path) => first.has(path) !== second.has(path))
}

/** The rows whose choice changed from `before` to `after`, with the ones of `earlier` (issue 224). */
export function changedTicks(
    before: Choices,
    after: Choices,
    earlier: ChangedTicks = NO_CHANGED_TICKS
): ChangedTicks {
    const pairings = (choices: Choices): string[] =>
        choices.pair.map((pairing) => JSON.stringify([pairing.from, pairing.to]))
    const pairs = differing(pairings(before), pairings(after)).flatMap(
        (pairing) => JSON.parse(pairing) as string[]
    )
    return {
        paths: new Set([
            ...earlier.paths,
            ...differing(before.include, after.include),
            ...differing(before.hold, after.hold),
            ...differing(before.unpublish, after.unpublish),
            ...differing(before.takeDown ?? [], after.takeDown ?? []),
            ...pairs
        ]),
        technical: earlier.technical || before.holdTechnical !== after.holdTechnical
    }
}

/**
 * The choices of the publication that follows a run by itself (issue 224,
 * decision of the author): only the rows that the author changed during the
 * run, when they are still ticked. Every other changed note is held, the
 * line of the technical updates too unless it changed, and no other tick,
 * mark, removal or pairing goes. The choices of the lists stay as they are.
 */
export function onlyChangedTicks(
    queue: QueueLists,
    choices: Choices,
    changed: ChangedTicks
): Choices {
    const keep = (paths: readonly string[]): string[] =>
        paths.filter((path) => changed.paths.has(path))
    return {
        ...choices,
        include: keep(choices.include),
        hold: [
            ...new Set([
                ...choices.hold,
                ...editedOf(queue).filter((path) => !changed.paths.has(path))
            ])
        ],
        holdTechnical: choices.holdTechnical || !changed.technical,
        unpublish: keep(choices.unpublish),
        pair: choices.pair.filter(
            (pairing) => changed.paths.has(pairing.from) || changed.paths.has(pairing.to)
        ),
        ...(choices.takeDown === undefined ? {} : { takeDown: keep(choices.takeDown) })
    }
}

/**
 * True when the choices of `onlyChangedTicks()` still tick a row that the
 * author changed during the run (issue 224): an untick alone starts no
 * publication. The forced removals and the moves that every plan holds do
 * not count.
 */
export function followsUp(queue: QueueLists, only: Choices, changed: ChangedTicks): boolean {
    const selection = selectionOf(queue, only)
    const held = new Set(selection.hold)
    const ticked = [
        ...removalsOf(queue, only),
        ...selection.include,
        ...selection.remove,
        ...selection.pair.flatMap((pairing) => [pairing.from, pairing.to]),
        ...editedOf(queue).filter((path) => !held.has(path))
    ]
    return (
        ticked.some((path) => changed.paths.has(path)) ||
        (changed.technical && queue.technicalUpdates.some((path) => !held.has(path)))
    )
}

/** The filters of the view (TOOL-21): a text, a folder and chips (issue 248), together. */
export interface Filter {
    /** Words that the path must hold, in any letter case. */
    readonly text: string
    /** A folder of the vault: the rows of this folder and of the folders below it. Empty for every folder. */
    readonly folder: string
    /** The chips (issue 248): every kind that has one must match, by any of its chips. */
    readonly chips?: readonly Chip[]
}

/**
 * The rows that the filter shows, in their order. `factsOf` gives the facts
 * of a note for the chips; it reads no file (issue 248).
 */
export function filterRows(
    rows: readonly Row[],
    filter: Filter,
    factsOf?: (path: string) => ChipFacts | undefined
): Row[] {
    const chips = filter.chips ?? []
    const words = filter.text
        .toLowerCase()
        .split(/\s+/u)
        .filter((word) => word !== '')
    const folder = filter.folder.replace(/\/+$/u, '')
    return rows.filter((one) => {
        if (folder !== '' && !one.path.startsWith(`${folder}/`)) {
            return false
        }
        const path = one.path.toLowerCase()
        return (
            words.every((word) => path.includes(word)) &&
            (chips.length === 0 || matchesChips(chips, factsOf?.(one.path)))
        )
    })
}

/** The line under the filters (B11 of the tool study): shown, selected, and selected but hidden. */
export function summaryOf(
    rows: readonly Row[],
    shown: readonly Row[]
): { shown: number; total: number; selected: number; hidden: number } {
    const visible = new Set(shown.map((one) => one.path))
    const ticked = rows.filter((one) => one.checkable && one.ticked)
    return {
        shown: shown.length,
        total: rows.length,
        selected: ticked.length,
        hidden: ticked.filter((one) => !visible.has(one.path)).length
    }
}

/** The state of a note in the status bar (TOOL-23). */
export type NoteStateKind =
    | 'unknown'
    | 'unchecked'
    | 'live'
    | 'changed'
    | 'technical'
    | 'moved'
    | 'movedEdited'
    | 'older'
    | 'new'
    | 'unpublish'
    | 'forced'
    | 'excluded'

export interface NoteState {
    readonly kind: NoteStateKind
    readonly label: string
}

const LABELS: Record<NoteStateKind, string> = {
    unknown: 'State unknown',
    unchecked: 'Not checked yet',
    live: 'Live',
    changed: 'Live: changes not published',
    technical: 'Live: an update of its links or files waits',
    moved: 'Live: moves to this path at the next publication',
    movedEdited:
        'Live: moves to this path at the next publication, and its new text waits for a tick',
    older: 'Live: another device published a newer text of this note, and this one waits for a tick',
    new: 'Not published',
    unpublish: 'Will be unpublished',
    forced: 'Removal forced: a guard excludes it',
    excluded: 'Not in the queue: a guard excludes it'
}

function kindOf(queue: QueueLists, choices: Choices, path: string): NoteStateKind | undefined {
    if (selectionOf(queue, choices).remove.includes(path)) {
        return 'unpublish'
    }
    if (queue.unpublishedUnderGuard.includes(path)) {
        return 'forced'
    }
    if (queue.toRemove.includes(path)) {
        return queue.missing.includes(path) ? undefined : 'forced'
    }
    if (queue.olderThanPublished.includes(path)) {
        return 'older'
    }
    if (queue.movedEdited.includes(path)) {
        return 'movedEdited'
    }
    if (queue.renamed.some((move) => move.to === path)) {
        return 'moved'
    }
    if (queue.technicalUpdates.includes(path)) {
        return 'technical'
    }
    if (queue.changed.includes(path)) {
        return 'changed'
    }
    if (queue.unchanged.includes(path)) {
        return 'live'
    }
    if (queue.new.includes(path)) {
        return 'new'
    }
    return undefined
}

/**
 * The state of a note at the last check. `edited` is true when the note
 * changed after that check: a note in no list is then not checked yet, and
 * every other state gets a mark. A note in no list that did not change is
 * under a guard: in a folder of the deny list, or with `publish_ignore`.
 */
export function stateOfNote(
    queue: QueueLists | undefined,
    choices: Choices,
    path: string,
    edited: boolean
): NoteState {
    if (queue === undefined) {
        return { kind: 'unknown', label: LABELS.unknown }
    }
    const kind = kindOf(queue, choices, path) ?? (edited ? 'unchecked' : 'excluded')
    // A canvas that a confirmed unignore holds does not move (issue 164).
    const label =
        kind === 'movedEdited' &&
        isCanvasFile(path) &&
        !queue.renamed.some((move) => move.to === path)
            ? 'Live: its new text waits for a tick'
            : LABELS[kind]
    return {
        kind,
        label: edited && kind !== 'unchecked' ? `${label} (edited since the check)` : label
    }
}

/** A time since a start, in the units that a person reads at a glance. */
function durationText(milliseconds: number): string {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000))
    if (seconds < 60) {
        return `${String(seconds)} s`
    }
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) {
        return `${String(minutes)} min ${String(seconds % 60)} s`
    }
    return `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} min`
}

/**
 * The line of a check that runs (issue 149): its step, its count when the
 * step has one, and the time since its start.
 */
export function progressText(progress: Progress, startedAt: Date, now: Date): string {
    return `${progressStepText(progress)} · ${durationText(now.getTime() - startedAt.getTime())}`
}

/** The step of a check with its count, with no time: what a screen reader reads of its bar (issue 154). */
export function progressStepText(progress: Progress): string {
    const step = `${progress.step[0]?.toUpperCase() ?? ''}${progress.step.slice(1)}`
    const count =
        progress.done === undefined
            ? ''
            : progress.total === undefined
              ? `: ${progress.done.toLocaleString('en-US')}`
              : `: ${progress.done.toLocaleString('en-US')} of ${progress.total.toLocaleString('en-US')}`
    const sources =
        progress.read === undefined || progress.stored === undefined
            ? ''
            : ` (${progress.read.toLocaleString('en-US')} read, ${progress.stored.toLocaleString('en-US')} from the stored state)`
    return `${step}${count}${sources}`
}

/**
 * Why a changed note was skipped by a publication (issue 154): each reason
 * that the plan knows (`planLists`), in the words of the view.
 */
export const SKIP_REASONS = {
    held: 'not ticked: you unticked it',
    technical: 'a technical update, and the line "Technical updates" was not ticked',
    movedEdited: 'moved, and its text changed: it waits for a tick of its own',
    older: 'another device published a newer text of this note: this one waits for a tick of its own',
    tooLarge: 'held: it links a file above the size limit of an attachment',
    changedAfterCheck:
        'changed after the lists were last refreshed: it waits for the next publication',
    other: 'not part of this publication'
} as const

/**
 * The skipped notes of a publication report, in groups by reason (issue
 * 154), from the lists of the check and the selection of the publication,
 * and the notes of the plan above the size limit (`tooLarge` of the stored
 * plan). A group lists its notes in the order of `skipped`; the groups come
 * in the order of `SKIP_REASONS`, and a group with no note is left out.
 */
export function skippedReasons(
    queue: QueueLists,
    selection: NormalSelection,
    tooLarge: readonly { readonly path: string }[],
    skipped: readonly string[]
): { readonly reason: string; readonly paths: readonly string[] }[] {
    const held = new Set(selection.hold)
    const included = new Set(selection.include)
    const technical = new Set(queue.technicalUpdates)
    const movedEdited = new Set(queue.movedEdited)
    const older = new Set(queue.olderThanPublished)
    const large = new Set(tooLarge.map((item) => item.path))
    const changed = new Set(queue.changed)
    const reasonOf = (path: string): keyof typeof SKIP_REASONS => {
        if (!changed.has(path)) {
            return 'changedAfterCheck'
        }
        if (held.has(path)) {
            return technical.has(path) ? 'technical' : 'held'
        }
        if (movedEdited.has(path) && !included.has(path)) {
            return 'movedEdited'
        }
        if (older.has(path) && !included.has(path)) {
            return 'older'
        }
        return large.has(path) ? 'tooLarge' : 'other'
    }
    const groups = new Map<keyof typeof SKIP_REASONS, string[]>()
    for (const path of skipped) {
        const reason = reasonOf(path)
        const group = groups.get(reason)
        if (group === undefined) {
            groups.set(reason, [path])
        } else {
            group.push(path)
        }
    }
    return (Object.keys(SKIP_REASONS) as (keyof typeof SKIP_REASONS)[]).flatMap((key) => {
        const paths = groups.get(key)
        return paths === undefined ? [] : [{ reason: SKIP_REASONS[key], paths }]
    })
}

/**
 * The bar of a check that runs (issue 154): the count of a step with a known
 * total (`value` of `max`), and no value for a step with no total, which the
 * bar shows as a step that runs. No check runs: no bar.
 */
export function progressMeter(
    progress: Progress | undefined
): { readonly value: number; readonly max: number } | 'running' | undefined {
    if (progress === undefined) {
        return undefined
    }
    const { done, total } = progress
    if (done === undefined || total === undefined || total <= 0) {
        return 'running'
    }
    return { value: Math.min(Math.max(done, 0), total), max: total }
}

/**
 * The mark of the last known lists of the stored state (issue 151, R121,
 * PERF-01): when they were written, and whether a check runs to replace them.
 */
export function lastKnownText(asOf: string, checking: boolean): string {
    return checking
        ? `Last known lists, as of ${asOf}, checking…`
        : `Last known lists, as of ${asOf}: check to publish`
}

/**
 * The line of the withheld cards of one canvas of a plan (issue 164, D27):
 * how many of its cards will show "Not published", the files of its
 * withheld file cards and the addresses of its withheld link cards. The view
 * shows it, never the run log: it names notes of the vault.
 */
export function withheldCardsText(item: WithheldCards): string {
    const quoted = (paths: readonly string[]): string => paths.map((path) => `"${path}"`).join(', ')
    const files = item.files.length === 0 ? '' : `: ${quoted(item.files)}`
    const addresses =
        item.addresses.length === 0 ? '' : `; addresses that cannot show: ${quoted(item.addresses)}`
    const cards = `${String(item.cards)} ${item.cards === 1 ? 'card' : 'cards'}`
    return `"${item.path}": ${cards} will show "Not published"${files}${addresses}`
}

/** The rows whose published text differs from the text of the vault (issue 213). */
const CHANGED_TEXT_GROUPS: ReadonlySet<RowGroup> = new Set(['changed', 'movedEdited', 'older'])

/**
 * True when the row can show the changes of its note (issue 213): a changed
 * note, a moved note whose text changed and a note older than the published
 * version. Never a new note, a removal, a technical update (its text is the
 * published one) or a canvas (its published form is a cleaned canvas, not
 * its text).
 */
export function showsChanges(row: Row): boolean {
    return CHANGED_TEXT_GROUPS.has(row.group) && !isCanvasFile(row.path)
}

/** The path of the published text of a note: its former path when it moves at the next run. */
export function publishedPathOf(queue: QueueLists, path: string): string {
    return queue.renamed.find((move) => move.to === path)?.from ?? path
}

/** A property whose value differs between the published text and the vault (issue 213). */
export interface PropertyChange {
    readonly key: string
    readonly kind: 'added' | 'removed' | 'changed'
    /** Its value in the published text. */
    readonly before?: string
    /** Its value in the vault. */
    readonly after?: string
}

/**
 * What changed in the properties (issue 213): per key, or the lines of the
 * properties when a change per key cannot say it (a key moved, written two
 * times or with spaces at its end, a line `---` changed). No key and no line
 * when the properties did not change.
 */
export type PropertiesChange =
    | { readonly kind: 'keys'; readonly keys: readonly PropertyChange[] }
    | { readonly kind: 'lines'; readonly lines: readonly DiffLine[] }

/**
 * What changed in a note since its publication (issue 213): nothing but the
 * properties that the fingerprint leaves out (`same`), a change too large to
 * show, or the properties and the lines of the body (none when the body did
 * not change).
 */
export type NoteChanges =
    | { readonly kind: 'same' }
    | { readonly kind: 'tooLarge' }
    | {
          readonly kind: 'changes'
          readonly properties: PropertiesChange
          readonly body: readonly DiffLine[]
      }

/** The lines that a value of a property shows: a value of several lines starts under its key. */
export function propertyLines(key: string, value: string): string[] {
    return value.includes('\n') ? [`${key}:`, ...value.split('\n')] : [`${key}: ${value}`]
}

/** The changes per key, or `undefined` when a key is written two times on a side. */
function keyChanges(
    before: readonly PropertyEntry[],
    after: readonly PropertyEntry[]
): PropertyChange[] | undefined {
    const old = new Map(before.map((entry) => [entry.key, entry.value]))
    const now = new Map(after.map((entry) => [entry.key, entry.value]))
    if (old.size !== before.length || now.size !== after.length) {
        return undefined
    }
    const changes: PropertyChange[] = []
    for (const [key, value] of now) {
        const was = old.get(key)
        if (was === undefined) {
            changes.push({ key, kind: 'added', after: value })
        } else if (was !== value) {
            changes.push({ key, kind: 'changed', before: was, after: value })
        }
    }
    for (const [key, value] of old) {
        if (!now.has(key)) {
            changes.push({ key, kind: 'removed', before: value })
        }
    }
    return changes
}

/** The count of the lines that the changes per key show. */
function shownLines(changes: readonly PropertyChange[]): number {
    const count = (key: string, value: string | undefined): number =>
        value === undefined ? 0 : propertyLines(key, value).length
    return changes.reduce(
        (sum, change) => sum + count(change.key, change.before) + count(change.key, change.after),
        0
    )
}

/**
 * The changes of a note (issue 213, decisions of the author of 2026-12-14):
 * the published text (the cleaned note in the copy of the content store)
 * against the text of the vault, both after the removals of the fingerprint
 * (`public_note` and the properties of `ignored`, `fingerprintIgnoredProperties`
 * of the configuration), so it never shows a change that the center does not
 * count (rule 22). It is `same` only when the two texts are then equal. The
 * properties show per key, in the order of the vault, then the removed ones,
 * else as lines. The body shows as a line diff. One limit holds for all of
 * it: over the characters nothing is read, and the lines of the properties
 * and the changed lines of the body share the most changes.
 */
export function noteChanges(
    published: string,
    vault: string,
    ignored: readonly string[],
    limit: DiffLimit = DIFF_LIMIT
): NoteChanges {
    // The removals of the fingerprint cost as much as the diff on a large note.
    if (published.length + vault.length > limit.characters) {
        return { kind: 'tooLarge' }
    }
    const beforeText = fingerprintTextOf(published, ignored)
    const afterText = fingerprintTextOf(vault, ignored)
    if (beforeText === afterText) {
        return { kind: 'same' }
    }
    const before = readProperties(beforeText)
    const after = readProperties(afterText)
    let properties: PropertiesChange = { kind: 'keys', keys: [] }
    let used = 0
    if (before.head !== after.head) {
        const keys = keyChanges(before.entries, after.entries)
        if (keys !== undefined && keys.length > 0) {
            properties = { kind: 'keys', keys }
            used = shownLines(keys)
        } else {
            const diff = lineDiff(before.head, after.head, limit)
            if (diff.kind === 'tooLarge') {
                return diff
            }
            properties = { kind: 'lines', lines: diff.lines }
            used = diff.lines.filter((line) => line.kind !== 'same').length
        }
        if (used > limit.changes) {
            return { kind: 'tooLarge' }
        }
    }
    if (before.body === after.body) {
        return { kind: 'changes', properties, body: [] }
    }
    const body = lineDiff(before.body, after.body, { ...limit, changes: limit.changes - used })
    return body.kind === 'tooLarge' ? body : { kind: 'changes', properties, body: body.lines }
}

/** How many paths the preview of a guard lists (issue 262, R175). */
export const GUARD_PREVIEW_LIMIT = 50

/** One path of the preview of a guard, with its mark: it is live on the site now. */
export interface GuardPreviewRow {
    readonly path: string
    readonly live: boolean
}

/**
 * What a guard that the author types would match, for the editor of the
 * settings (issue 262, R175): how many paths it matches, and the first
 * `GUARD_PREVIEW_LIMIT` of them, the live ones first, each group in the order
 * of the code points. A second guard list uses it with its own `matches`.
 */
export interface GuardPreview {
    readonly total: number
    readonly shown: readonly GuardPreviewRow[]
    /** How many matches the list leaves out. */
    readonly more: number
}

export function previewOfGuard(
    paths: Iterable<string>,
    matches: (path: string) => boolean,
    isLive: (path: string) => boolean,
    limit: number = GUARD_PREVIEW_LIMIT
): GuardPreview {
    const live: string[] = []
    const other: string[] = []
    for (const path of paths) {
        if (matches(path)) {
            ;(isLive(path) ? live : other).push(path)
        }
    }
    const rows = [
        ...sortByCodePoint(live).map((path) => ({ path, live: true })),
        ...sortByCodePoint(other).map((path) => ({ path, live: false }))
    ]
    return {
        total: rows.length,
        shown: rows.slice(0, limit),
        more: Math.max(0, rows.length - limit)
    }
}

/**
 * The entries of `removes` that the site shows now, in their order: the ones
 * the author must see before they leave (issue 262, R175). An entry that is not
 * live (unpublished, or a candidate) leaves with no dialog. With no check yet,
 * every entry counts as live.
 */
export function leavingLive(queue: QueueLists | undefined, removes: readonly string[]): string[] {
    if (queue === undefined) {
        return [...removes]
    }
    const live = liveOnSite(queue)
    return removes.filter((path) => live.has(path))
}

/**
 * The notes and canvases that the site shows now, or still shows until the
 * next publication: the paths with a published entry in the lists of the last
 * check. A candidate and an unpublished entry are not in it. One set for many
 * paths: a pattern such as `*` matches the whole vault.
 */
export function liveOnSite(queue: QueueLists): Set<string> {
    return new Set([
        ...queue.changed,
        ...queue.unchanged,
        ...queue.toRemove,
        ...queue.movedEdited,
        ...queue.olderThanPublished,
        ...queue.technicalUpdates,
        ...queue.renamed.map((move) => move.to)
    ])
}
