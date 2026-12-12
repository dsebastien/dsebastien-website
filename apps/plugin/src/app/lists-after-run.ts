import { sortByCodePoint } from '../publishing/order.ts'
import type { PublicationQueue } from '../publishing/queue.ts'
import type { PublicationReport, TakedownReport } from '../publishing/tool.ts'

// The lists of the publication center after a run (issue 232, item 4b, S4):
// no check of the vault after a publication, an unpublish or a takedown. The
// lists take the result of the run at once: what it published, updated,
// unpublished, removed and moved. What the result does not say (a note that
// links to a new one, a file under a guard) waits for the quiet check after
// the deploy, which reads the vault again.

/** The result of one push of a run: the report of a publication (or an unpublish), or of a takedown. */
export type PushResult =
    | { readonly kind: 'publication'; readonly report: PublicationReport }
    | { readonly kind: 'takedown'; readonly report: TakedownReport }

/** The paths of the lists of the queue that hold notes of the vault. */
const LISTS = [
    'changed',
    'missing',
    'movedEdited',
    'olderThanPublished',
    'new',
    'technicalUpdates',
    'toRemove',
    'unchanged',
    'unpublished',
    'unpublishedUnderGuard'
] as const

type ListName = (typeof LISTS)[number]

/** The queue after the results of the pushes of a run, in their order. */
export function queueAfterRun(
    queue: PublicationQueue,
    results: readonly PushResult[]
): PublicationQueue {
    let next = queue
    for (const result of results) {
        next =
            result.kind === 'publication'
                ? afterPublication(next, result.report)
                : afterTakedown(next, result.report)
    }
    return next
}

/** A queue whose lists the run changed: every list sorted again, and the counts. */
function withLists(
    queue: PublicationQueue,
    lists: Record<ListName, Set<string>>,
    rest: Partial<PublicationQueue>
): PublicationQueue {
    const sorted = Object.fromEntries(
        LISTS.map((name) => [name, sortByCodePoint([...lists[name]])])
    ) as Record<ListName, string[]>
    return {
        ...queue,
        // The push made the copy the content store of now.
        behind: 0,
        ...rest,
        ...sorted,
        counts: {
            changed: sorted.changed.length,
            new: sorted.new.length,
            toRemove: sorted.toRemove.length,
            unchanged: sorted.unchanged.length
        }
    }
}

function setsOf(queue: PublicationQueue): Record<ListName, Set<string>> {
    return Object.fromEntries(LISTS.map((name) => [name, new Set(queue[name])])) as Record<
        ListName,
        Set<string>
    >
}

/** Takes a path out of every list. */
function forget(lists: Record<ListName, Set<string>>, path: string): void {
    for (const name of LISTS) {
        lists[name].delete(path)
    }
}

/** True when the note is in the vault and was published: a list of the vault notes holds it. */
function inVault(lists: Record<ListName, Set<string>>, path: string): boolean {
    return lists.changed.has(path) || lists.unchanged.has(path) || lists.new.has(path)
}

function afterPublication(queue: PublicationQueue, report: PublicationReport): PublicationQueue {
    const lists = setsOf(queue)
    const failed = new Set(report.failed.map((one) => one.path))
    // A move: the old path leaves the content store, and the note at the new
    // path is published there, with its text of before when it was a pairing.
    for (const { from, to } of report.moved) {
        forget(lists, from)
        if (lists.new.has(to) && !failed.has(to)) {
            lists.new.delete(to)
            lists.unchanged.add(to)
        }
    }
    // Published or updated: its text is the published text now.
    for (const path of [...report.published, ...report.updated]) {
        forget(lists, path)
        lists.unchanged.add(path)
    }
    // Unpublished: a note that is still in the vault is a candidate again,
    // with its entry kept as unpublished (its addresses answer 410).
    for (const path of report.removed) {
        const candidate = inVault(lists, path) && !lists.toRemove.has(path)
        forget(lists, path)
        if (candidate) {
            lists.new.add(path)
        }
        lists.unpublished.add(path)
    }
    // A forced removal: the entry leaves the content store, under its guard.
    for (const path of report.forcedRemoved) {
        forget(lists, path)
    }
    const moved = new Set(report.moved.map(({ from, to }) => `${from}\n${to}`))
    const gone = new Set([
        ...report.removed,
        ...report.forcedRemoved,
        ...report.moved.map(({ from }) => from)
    ])
    return withLists(queue, lists, {
        renamed: queue.renamed.filter(({ from, to }) => !moved.has(`${from}\n${to}`)),
        pairings: queue.pairings.filter(
            ({ from, to }) => !gone.has(from) && !lists.unchanged.has(to)
        ),
        tooLarge: queue.tooLarge.filter(({ path }) => !gone.has(path))
    })
}

function afterTakedown(queue: PublicationQueue, report: TakedownReport): PublicationQueue {
    const lists = setsOf(queue)
    const gone = new Set(report.takenDown)
    for (const path of report.takenDown) {
        // A note of the vault that was online is a candidate again: its entry
        // left the content store. A note under a guard or missing is gone.
        const candidate =
            (lists.changed.has(path) || lists.unchanged.has(path) || lists.new.has(path)) &&
            !lists.toRemove.has(path)
        forget(lists, path)
        if (candidate) {
            lists.new.add(path)
        }
        // Its addresses answer 410: the content store keeps a gone entry (rule 16).
        lists.unpublished.add(path)
    }
    // A note that a move of the queue moved leaves at its old path: the note
    // at its new path is a candidate.
    for (const { from, to } of queue.renamed) {
        if (gone.has(from)) {
            const candidate = lists.changed.has(to) || lists.unchanged.has(to)
            forget(lists, to)
            if (candidate) {
                lists.new.add(to)
            }
        }
    }
    return withLists(queue, lists, {
        renamed: queue.renamed.filter(({ from }) => !gone.has(from)),
        pairings: queue.pairings.filter(({ from }) => !gone.has(from)),
        tooLarge: queue.tooLarge.filter(({ path }) => !gone.has(path))
    })
}

/**
 * The queue after the refresh of the frozen lists after a run (R84, R140):
 * a published note whose text the refresh wrote is no longer its published
 * text, so it is a changed note, which the next click publishes.
 */
export function queueAfterRefresh(
    queue: PublicationQueue,
    written: readonly string[]
): PublicationQueue {
    const lists = setsOf(queue)
    for (const path of written) {
        if (lists.unchanged.delete(path)) {
            lists.changed.add(path)
        }
    }
    return withLists(queue, lists, { behind: queue.behind })
}
