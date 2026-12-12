import { leftText, stepText, STEP_IDS } from '@dsebastien-website/deploy-progress'
import type { ProgressState, StepId, StepState } from '@dsebastien-website/deploy-progress'

// What the publication center and the status bar say of a publication that
// runs (issue 231), in plain words (rule 23: no internal term). Pure: the
// center gives the state, the time left and the notes of the run; this
// module gives the texts and the rows. Every text that the center can show
// of the progress is made here, so that one test checks them all.

/** The state of the progress as the center holds it: the events, the time left, the slow step. */
export interface ProgressView {
    readonly state: ProgressState
    /** The time left in milliseconds, when it is known. */
    readonly leftMs?: number
    /** The step that takes much longer than usual. */
    readonly slow?: StepId
    /** True when the author asked to stop. */
    readonly stopRequested: boolean
}

export type RowState = 'waiting' | 'saved' | 'online' | 'updated' | 'removed'

/** One note of "This publication". */
export interface PublicationRow {
    readonly path: string
    /** What the publication does to the note. */
    readonly kind: 'new' | 'updated' | 'removed'
    readonly state: RowState
}

/** The words of a state of a row. */
export const ROW_LABELS: Record<RowState, string> = {
    waiting: 'Waiting',
    saved: 'Saved',
    online: 'Online',
    updated: 'Updated',
    removed: 'Removed'
}

/** The rows of a plan, all waiting: the new notes, the updated ones and the removed ones. */
export function rowsOfPlan(plan: {
    readonly publish: readonly string[]
    readonly update: readonly string[]
    readonly remove: readonly string[]
    readonly forcedRemove?: readonly string[]
}): PublicationRow[] {
    return [
        ...plan.publish.map((path) => ({ path, kind: 'new' as const, state: 'waiting' as const })),
        ...plan.update.map((path) => ({
            path,
            kind: 'updated' as const,
            state: 'waiting' as const
        })),
        ...[...plan.remove, ...(plan.forcedRemove ?? [])].map((path) => ({
            path,
            kind: 'removed' as const,
            state: 'waiting' as const
        }))
    ]
}

/** The rows after the push: the notes are saved. */
export function rowsSaved(rows: readonly PublicationRow[]): PublicationRow[] {
    return rows.map((row) => ({ ...row, state: 'saved' }))
}

/** The rows once the site shows the publication: each note online, updated or removed. */
export function rowsDone(rows: readonly PublicationRow[]): PublicationRow[] {
    return rows.map((row) => ({
        ...row,
        state: row.kind === 'new' ? 'online' : row.kind === 'updated' ? 'updated' : 'removed'
    }))
}

/** The line after a Stop of a step that ends at once. */
export const STOP_ASKED = 'Stopping. Your notes stay saved, and the site stays as it was.'

/** The line after a Stop of a step that cannot stop safely. */
export const STOP_WAITS =
    'Stopping as soon as this step can end safely. Your notes stay saved, and the site stays as it was.'

/** The line when the publication was stopped. */
export const STOPPED =
    'The publication was stopped. Your notes are saved: the next publication puts them online.'

/** The line of a slow step, with the offer to stop. */
export const SLOW =
    'This step takes much longer than usual. You can wait, or stop it: your notes stay saved, and the next publication puts them online.'

/** The line of the status bar when something blocks. */
export const BLOCKED = 'Publication stopped: open to see why'

/** The line while the publication runs and no step started yet. */
export const STARTING = 'Getting ready'

/** The status bar line while the notes are written (before the site is built). */
export const SAVING = 'Publishing: saving the notes'

/**
 * The step of a run that the status bar shows while no deploy runs (issue
 * 232, finding 2 of 2026-12-10): the preparation, the write, the push, the
 * correction of the notes after the push, and the quiet check after the
 * deploy.
 */
export type RunStep = 'preparing' | 'writing' | 'pushing' | 'correcting' | 'checking'

/** The status bar line of each step of a run. */
export const RUN_STEP_TEXTS: Record<RunStep, string> = {
    preparing: 'Publishing: preparing the notes',
    writing: SAVING,
    pushing: 'Publishing: sending the notes',
    correcting: 'Publishing: updating the state of the notes',
    checking: 'Looking for changes in the notes'
}

/**
 * The line of the status bar item of a publication (issue 231, issue 232):
 * the deploy while it runs, else the step of the run, else the line of what
 * blocked. `undefined`: the item hides.
 */
export function progressStatusText(input: {
    readonly deploying: boolean
    readonly view: ProgressView | undefined
    readonly step: RunStep | undefined
    readonly blocked: boolean
}): string | undefined {
    if (input.deploying) {
        return statusText(input.view)
    }
    if (input.step !== undefined) {
        return RUN_STEP_TEXTS[input.step]
    }
    return input.blocked ? BLOCKED : undefined
}

/** The line when a deploy runs and its progress is not known (no file). */
export const WORKING = 'Putting the notes online'

/** The step that runs now, or the steps' last one while a step is between two. */
function shown(state: ProgressState): StepState | undefined {
    return state.current ?? state.steps.at(-1)
}

/** The current step with its count and the time left: "Building 8,400 of 20,777 pages, 6 min left". */
export function stepLine(view: ProgressView): string {
    const step = shown(view.state)
    const text = step === undefined ? STARTING : stepText(step)
    return view.leftMs === undefined ? text : `${text}, ${leftText(view.leftMs)}`
}

/** The text of the status bar during a run: "Publishing: building 8,400 of 20,777 pages, 6 min left". */
export function statusText(view: ProgressView | undefined): string {
    if (view === undefined) {
        return `Publishing: ${WORKING.toLowerCase()}`
    }
    const step = shown(view.state)
    const text = step === undefined ? STARTING.toLowerCase() : stepText(step, true)
    return `Publishing: ${view.leftMs === undefined ? text : `${text}, ${leftText(view.leftMs)}`}`
}

/** The notice at the end, when the center is closed. */
export function onlineNotice(url: string | undefined): string {
    return url === undefined ? 'The site is online.' : `The site is online: ${url}`
}

/** The texts of the progress that carry no address or count, for the test of rule 23. */
export function everyMessage(): string[] {
    const counted: ProgressView[] = STEP_IDS.flatMap((step) => {
        const state: ProgressState = {
            startedAt: 0,
            takedown: false,
            steps: [{ step, startedAt: 0, done: 5, total: 10 }],
            current: { step, startedAt: 0, done: 5, total: 10 },
            stopping: false
        }
        const bare: ProgressState = {
            ...state,
            steps: [{ step, startedAt: 0 }],
            current: { step, startedAt: 0 }
        }
        return [
            { state, leftMs: 600_000, stopRequested: false },
            { state: bare, stopRequested: false }
        ]
    })
    return [
        ...counted.flatMap((view) => [stepLine(view), statusText(view)]),
        statusText(undefined),
        onlineNotice(undefined),
        onlineNotice('https://example.org/'),
        ...Object.values(ROW_LABELS),
        STOP_ASKED,
        STOP_WAITS,
        STOPPED,
        SLOW,
        BLOCKED,
        STARTING,
        WORKING,
        SAVING,
        ...Object.values(RUN_STEP_TEXTS),
        'This publication',
        'Stop'
    ]
}
