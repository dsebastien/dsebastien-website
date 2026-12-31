import {
    eventsOf,
    foldProgress,
    historyOf,
    slowStep,
    stopPolicy,
    timeLeftMs
} from '@dsebastien-website/deploy-progress'
import { canonicalPath, SITE_ORIGIN } from '@dsebastien-website/resolver'
import {
    rowsDone,
    rowsOfPlan,
    rowsSaved,
    STOP_ASKED,
    STOP_WAITS,
    STOPPED
} from '../publishing/progress-view.ts'
import type { ProgressView, PublicationRow, RunStep } from '../publishing/progress-view.ts'
import { toCanonicalJson } from '../publishing/canonical.ts'
import {
    changedTicks,
    describePlan,
    followsUp,
    forgottenTicks,
    forgottenTicksLine,
    isEmptyPlan,
    NO_CHANGED_TICKS,
    NO_CHOICES,
    onlyChangedTicks,
    clickReads,
    planOfChoices,
    labelOf,
    noteChanges,
    publishedPathOf,
    reconcile,
    removalsOf,
    REMOVAL_FAILED,
    selectionOf,
    leavingLive,
    skippedReasons,
    stateOfNote,
    tickKindOf
} from '../publishing/center.ts'
import type {
    ChangedTicks,
    Choices,
    NoteChanges,
    NoteState,
    RowsInProgress,
    TickKinds
} from '../publishing/center.ts'
import { SelectionError } from '../publishing/plan.ts'
import type { NormalSelection, PublicationPlan } from '../publishing/plan.ts'
import { contentFileOf, isCanvasFile } from '../publishing/canvas.ts'
import { configurationText, parseConfiguration } from '../publishing/configuration.ts'
import { propertiesProblem } from './properties.ts'
import { compareCodePoints, sortByCodePoint } from '../publishing/order.ts'
import type { EditEvent } from '../publishing/edits.ts'
import {
    REFRESH_STOPPED,
    refreshAfterRun,
    SeenNotes,
    seeingVault,
    untilStopped
} from '../publishing/after.ts'
import type { ListsAfterRun } from '../publishing/after.ts'
import type { NoteLinks } from '../publishing/changed-lists.ts'
import { StoreMoved, TicksChanged } from '../publishing/ports.ts'
import type { Device, RefreshProgress, RefreshResult } from '../publishing/ports.ts'
import {
    DEFAULT_TIMEOUT_MINUTES,
    lastText,
    reportOfRun,
    reportOfStartError,
    RESULT_PREFIX,
    startedText,
    succeeded,
    takedownWaits,
    takedownWaitsText
} from '../publishing/deploy.ts'
import type {
    DeployKind,
    Deployment,
    DeployRecord,
    DeployReport,
    TakedownMarker
} from '../publishing/deploy.ts'
import {
    outcomeOfEdit,
    outcomeOfGuards,
    outcomeOfPlan,
    outcomeOfPublication,
    outcomeOfTakedown
} from '../publishing/mcp.ts'
import type { LeftOut, ToolCall, ToolOutcome } from '../publishing/mcp.ts'
import type { NoteType } from '../publishing/note-types.ts'
import { noteTypesOf, noteTypesReady, withNotReady } from '../publishing/queue.ts'
import type {
    GuardedEntry,
    Move,
    Progress,
    ProgressListener,
    PublicationQueue
} from '../publishing/queue.ts'
import { isNoteEdit } from '../publishing/edits.ts'
import { namesInProperties } from '../publishing/frontmatter.ts'
import { hasFalseForm, ignoredByProperties, IGNORE_PROPERTY } from '../publishing/guards.ts'
import { SealDiffers } from '../publishing/seal.ts'
import type { ConfigurationFolders } from '../publishing/seal.ts'
import {
    changeCanvasExclusions,
    changeStoreSetting,
    confirmProposal,
    confirmState,
    reviewProposal,
    reviewStoreSetting,
    edit,
    guards,
    checkFetchedState,
    plan,
    prepare,
    publish,
    publishPrepared,
    PublicationNotKnown,
    rejectProposal,
    settle,
    status,
    statusWithEdits,
    takedown,
    unlock,
    unpublish,
    lastKnownStatus,
    exclusionFacts,
    storedPlanOf,
    writeExclusionProperty
} from '../publishing/tool.ts'
import type {
    EditOptions,
    EditRequest,
    Prepared,
    ProposalReview,
    PublicationReport,
    Run,
    Settled,
    ExclusionAction,
    StoreSettingReview,
    StoredPlan,
    TakedownReport,
    WithheldCards
} from '../publishing/tool.ts'
import {
    FailedRun,
    isolateName,
    LONG_WAIT_MINUTES,
    NOT_READY_REASON,
    notReadyMoveText,
    notReadyText,
    PUBLICATION_WAIT_SECONDS,
    PUBLICATION_WAITS,
    PUSH_WAITS,
    pushNotKnownText,
    starterKitText
} from './messages.ts'
import type { FailedStep, PushedRun } from './messages.ts'
import { busyNoteOfError, starterKitProblemOf } from './starter-kit.ts'
import { forgetPath, obsidianNamesOf } from './note-paths.ts'
import type { ObsidianNames } from './note-paths.ts'
import { canonicalTime } from './rename-journal.ts'
import type { DeviceStorage } from './rename-journal.ts'
import { LogHistory } from './log-history.ts'
import type { ActionGroup, GroupKind, LogGroup, StartedBy } from './log-history.ts'
import { FactIndex } from './fact-index.ts'
import { queueAfterExclusion, queueAfterRefresh, queueAfterRun } from './lists-after-run.ts'
import type { PushResult } from './lists-after-run.ts'
import { CheckStop, CheckStopped } from './stoppable.ts'
import type { Click, FileTree } from './fact-index.ts'
import type { RefreshOwed } from './settings.ts'
import type { Destination } from './destination.ts'
import { readManifest } from '../publishing/manifest.ts'
import { publishedPaths, StatsStopped, vaultStats } from './stats.ts'
import type { StatsSource } from './stats.ts'
import { StatsBroken, statsText, vaultStatsFrom } from './stats-schema.ts'

// The controller of the publication center (issue 39, decision R67): what the
// view starts, one activity at a time, in the background. It holds the last
// queue, the choices of the author, the run log and the report, and it calls
// the operations of the publishing logic (`tool.ts`). It imports no Obsidian:
// the plugin gives it the device, the pull and the clock. The view only shows
// its state (section 18.1 of the spec).

/** What the controller needs from the plugin. */
export interface CenterHost {
    /** The properties of the note at this vault path, as Obsidian holds them (its metadata cache), or none: the one reading of "excluded" for a note (issue 225). */
    noteProperties?(path: string): Readonly<Record<string, unknown>> | undefined
    /** The device of the settings. It throws with a message that names the missing setting. */
    device(): Device
    /**
     * Pulls the content store into the copy (`pullContentStore`). With `to`,
     * it moves the copy to exactly that commit of its last fetch, with no fetch.
     */
    pull(to?: string): Promise<void>
    now(): Date
    /**
     * The milliseconds of a clock that only goes forward, for the pace of the
     * progress of a check (issue 149). By default `performance.now()`.
     */
    ticks?(): number
    /** The name of this device, for the commit of a publication. One line of text. */
    readonly deviceName: string
    /**
     * Called when a publication starts: its plan is the plan of the label
     * (PERF-04). `clickedAt` is the moment of the click, when the view gave it.
     */
    started?(label: string, clickedAt: number | undefined): void
    /**
     * Runs the deploy of the site after a push (issue 32, BUILD-02, PUB-42):
     * the deploy command of the site, as a child process, with the settings
     * of this device. It never throws: a failure, or a missing setting, is in
     * the report. It runs with `--takedown` also while the marker of a
     * takedown is set. Without it, nothing is deployed (the tests of the logic).
     */
    deploy?(kind: DeployKind, signal: AbortSignal): Promise<Deployment>
    /** The marker of the takedowns of this device (`TakedownMarker`). */
    takedowns?(): TakedownMarker
    /** The record of the deploys of this device: whether one runs, and the last report. */
    record?(): DeployRecord
    /**
     * The size and the time of the last change of a note of the vault, read
     * as the face reads them for an event of Obsidian, or `undefined` when
     * the note cannot be read. Without it, every event is an edit.
     */
    stat?(path: string): Promise<FileStat | undefined>
    /**
     * Waits until Obsidian read the state property of each note as the run
     * left it (its metadata cache), at most `limit` milliseconds, before the
     * refresh after a run (R84). It gives the paths that it still has not
     * read. Without it, the refresh does not wait.
     */
    indexed?(written: readonly PropertyWrite[], limit: number): Promise<readonly string[]>
    /**
     * The links of the notes as Obsidian resolves them, for the refresh after
     * a run (R131): it asks only the notes whose list can change. Without it,
     * every note whose query names public_note is asked.
     */
    links?(): NoteLinks
    /**
     * The mark of an owed refresh of the lists after a run (R131), kept by
     * the device across a restart: set before a publication or a takedown
     * writes `public_note`. A refresh after a run keeps in it the notes that it
     * did not refresh to their end (issue 231), and clears it when none is
     * left. A mark `true` (the older build, or a run cut before its notes were
     * known) means every note whose query names public_note; a list means
     * these notes, asked with the notes of the rule. Without it, nothing is kept.
     */
    readonly owedRefresh?: {
        load(): RefreshOwed
        save(owed: RefreshOwed): void
    }
    /**
     * Where a publication of this device goes (issue 154): the copy of the
     * content store, its origin with no secret, and the deployment that
     * follows. Read at each check. Without it, the view does not say it.
     */
    destination?(): Promise<Destination>
    /**
     * Runs `run` once after `ms` milliseconds, for the background retry of a
     * check while Obsidian indexes the notes (issue 219). It gives the cancel.
     * Without it, there is no background retry.
     */
    later?(ms: number, run: () => void): () => void
    /**
     * The file tree of Obsidian (issue 232, item 4b): the click on Publish
     * lists the folders from it, and compares the size and the time of a
     * canvas and of a file with the index of facts, with no read of the disk.
     * Without it, the vault of the device gives them.
     */
    readonly files?: FileTree
    /**
     * The Markdown files of the vault whose change on disk Obsidian missed
     * (issue 260): the size or the time that Obsidian holds differs from the
     * disk; with `keep`, only the files that it keeps get a stat. `reread`
     * makes Obsidian read one again, as its file watcher does.
     * A check reads them again before it asks the note types, and a click on
     * Publish the published notes among them before its plan (issue 246).
     * Without it, nothing is read again.
     */
    readonly missedChanges?: {
        list(keep?: (path: string) => boolean): Promise<readonly string[]>
        reread(path: string): Promise<void>
    }
    /** True while the publication center is open. Without it, it counts as open. */
    viewOpen?(): boolean
    /** The time limit of the deploy in the settings, in minutes: the slow warning of a step with no history waits for it. */
    deployLimitMinutes?(): number
    /**
     * The length of each git command of the content store since the last call
     * (issue 231), for the timing table of a write in the console.
     */
    readonly timings?: {
        take(): readonly { readonly step: string; readonly ms: number }[]
    }
    /**
     * The vault statistics (issue 58, slice A): their source in Obsidian, and
     * the write of `stats.json` into the folder of the plugin in the vault.
     * `read` gives that file, or `undefined` when there is none: the next
     * publication seals it into the content store (slice B, R166). Without
     * it, there are no stats.
     */
    readonly stats?: {
        source(): StatsSource
        write(text: string): Promise<void>
        read(): Promise<string | undefined>
    }
    /**
     * Where the history of the Log tab is kept (issue 245, R181): the local
     * storage of Obsidian on this device, and the number of groups that it
     * keeps (the setting "Actions kept in the log"). Without a storage, the
     * history lives in memory.
     */
    readonly history?: {
        readonly storage?: DeviceStorage
        readonly limit?: () => number
    }
}

/** The largest stats file that a publication reads as JSON (issue 58): a larger one is not sealed. */
export const MOST_STATS_BYTES = 1024 * 1024

/** The problems of a broken stats file that its console line names: the others are counted. */
const MOST_STATS_PROBLEMS = 5

/**
 * The text of the stats file of the plugin that a publication seals into the
 * content store (issue 58, slice B, R166): the file checked against the
 * schema of the stats, in the form that the plugin writes. A file that is
 * missing, cannot be read, is over `MOST_STATS_BYTES` or breaks the schema
 * gives `undefined`: the store keeps the stats that it has, the center says
 * nothing, and the console gets one line (business rule 23). It never throws.
 */
async function statsToSeal(stats: NonNullable<CenterHost['stats']>): Promise<string | undefined> {
    const skip = (why: string): void => {
        console.warn(
            `Vault Publish: the stats file was not published, the published stats stay: ${why}`
        )
    }
    try {
        const text = await stats.read()
        if (text === undefined) {
            console.warn('Vault Publish: no stats file to publish yet; the published stats stay')
            return undefined
        }
        // Each UTF-16 unit is one byte at least: a long text is too large without an encoding.
        const bytes =
            text.length > MOST_STATS_BYTES ? text.length : new TextEncoder().encode(text).length
        if (bytes > MOST_STATS_BYTES) {
            skip(`it is over 1 MB (${String(bytes)} bytes or more)`)
            return undefined
        }
        return statsText(vaultStatsFrom(JSON.parse(text) as unknown))
    } catch (error) {
        if (error instanceof StatsBroken) {
            const { problems } = error
            const more = problems.length - MOST_STATS_PROBLEMS
            skip(
                `it breaks the schema of the stats (${String(problems.length)} problems): ${problems.slice(0, MOST_STATS_PROBLEMS).join('; ')}${more > 0 ? `, and ${String(more)} more` : ''}`
            )
            return undefined
        }
        skip(error instanceof Error ? error.message : String(error))
        return undefined
    }
}

/** The wait after a Stop of a step that ends at once, before the programs of the deploy are stopped by force. */
export const STOP_GRACE = 30 * 1000

/** The time of a step in a sentence of the timing table: "8.4 s", "1 min 1 s". */
function durationText(ms: number): string {
    if (ms < 60_000) {
        return `${(ms / 1000).toFixed(1)} s`
    }
    const seconds = Math.round(ms / 1000)
    return `${String(Math.floor(seconds / 60))} min ${String(seconds % 60)} s`
}

/**
 * Makes Obsidian read again the notes whose change on disk it missed (issue
 * 260), before a check asks the note types: the Starter Kit answers busy for
 * a note that Obsidian holds with an older size or time. Nothing in the
 * center (rule 23): a console line gives the count. A list or a re-read that
 * fails leaves the check as before. A stop of the quiet check, before the
 * list or between two notes, stops it: the action of the author goes first.
 * With `keep`, only the notes that it keeps are read again: a click on
 * Publish keeps the published notes (issue 246). It gives the notes that it
 * tried to read again.
 */
export async function rereadMissed(
    missed: CenterHost['missedChanges'],
    stop: Pick<CheckStop, 'check'> | undefined,
    keep?: (path: string) => boolean
): Promise<readonly string[]> {
    stop?.check()
    if (missed === undefined) {
        return []
    }
    const what = 'that changed on disk with no event'
    let paths: readonly string[]
    try {
        // Only the kept files get a stat; the filter holds for a list that ignores it too.
        const listed = await (keep === undefined ? missed.list() : missed.list(keep))
        paths = keep === undefined ? listed : listed.filter(keep)
    } catch (error) {
        console.warn(
            `Vault Publish: the notes ${what} of Obsidian could not be listed: ${messageOf(error)}`
        )
        return []
    }
    let read = 0
    const failures: string[] = []
    for (const path of paths) {
        stop?.check()
        try {
            await missed.reread(path)
            read += 1
        } catch (error) {
            failures.push(messageOf(error))
        }
    }
    const notes = (count: number): string =>
        `${count.toLocaleString('en-US')} ${count === 1 ? 'note' : 'notes'} ${what} of ${count === 1 ? 'its' : 'their'} own`
    if (read > 0) {
        console.warn(`Vault Publish: Obsidian read again ${notes(read)}`)
    }
    if (failures.length > 0) {
        console.warn(
            `Vault Publish: Obsidian could not read again ${notes(failures.length)}: ${failures[0] ?? ''}`
        )
    }
    return paths
}

/** The wait before the background retry of a check that found the note types not ready (issue 219). */
export const NOT_READY_RETRY = 30 * 1000

/** The wait after which a message names the note that Obsidian does not index (issue 219). */
const LONG_WAIT = LONG_WAIT_MINUTES * 60 * 1000

/** The sentence of the check after a run that succeeded, by activity (issue 219). */
const DONE: Partial<Record<Activity, string>> = {
    'publishing': 'The publication is done.',
    'taking down': 'The takedown is done.',
    'editing': 'The change is done.',
    'pulling': 'The pull is done.',
    'unlocking': 'The lock is removed.'
}

/** A note whose state property a run wrote: set when `published`, else removed. */
export interface PropertyWrite {
    readonly path: string
    readonly published: boolean
}

/** Why a refresh after a run asked every note: an earlier one did not run to its end (R131). */
export const OWED_REFRESH_TEXT =
    'An earlier refresh after a run did not run to its end, so every note was asked.'

/** Why a refresh after a run asked some notes that its run did not change (issue 231). */
const CONTINUED_TEXT = (notes: number): string =>
    `${notes.toLocaleString('en-US')} ${notes === 1 ? 'note was' : 'notes were'} asked again because an earlier refresh stopped before ${notes === 1 ? 'it' : 'them'}.`

/** The longest wait for Obsidian to read the property that a run wrote, before the refresh after the run. */
export const INDEX_LIMIT = 30 * 1000

/** The size and the time of the last change of a file, as the face reads them. */
export interface FileStat {
    readonly size: number
    readonly mtime: number
}

/** An event of a note: its path, and its size and time after the event when the face could read them. */
interface NoteEvent {
    readonly path: string
    readonly stat: FileStat | undefined
}

/** The least time between two counts of a step of a check that the view gets: 4 per second at most (issue 149). */
export const PROGRESS_INTERVAL = 250

/** Where the check that runs is (issue 149): its step, its count, and when it started. */
export interface CheckProgress extends Progress {
    /** When the check started, from the clock of the host. */
    readonly startedAt: Date
}

/** The result of one activity: refused, failed, or done. */
/** The outcome of a run of the vault statistics (issue 58): written, stopped by an action of the author, or failed. */
export type StatsOutcome = 'written' | 'stopped' | 'failed'

export type RunResult =
    | { readonly refused: string; readonly failure?: never }
    | { readonly refused?: never; readonly failure?: string }

/**
 * The deploy after the last push (PUB-42): it runs, or its report with the
 * whole output of the child, until the author closes it. The output can name
 * the address of a removed note: the view shows it on demand, and it goes
 * nowhere else (an agent gets the report only).
 */
export type DeploymentState =
    | { readonly running: true }
    | { readonly running: false; readonly report: DeployReport; readonly output: string }

/** What the controller does now. */
export type Activity =
    | 'idle'
    | 'checking'
    | 'publishing'
    | 'taking down'
    | 'pulling'
    | 'unlocking'
    | 'answering'
    | 'editing'
    | 'reviewing'
    | 'refreshing the lists'

/**
 * The last run that has a report, or a deploy with no publication (issue
 * 265): the title of its group in the Log tab and the line of the Publish tab.
 */
export interface LastRun {
    /** The time of the end of the run, in the canonical form. */
    readonly at: string
    /** True until the next check that the author asks for: the Publish tab shows its line. */
    readonly line: boolean
    /** True while a new run goes and has no report yet: the group is the run before. */
    readonly older: boolean
    /** True when the deploy in the state is the deploy of this run: another is the one of an earlier run. */
    readonly deploys: boolean
}

/** What happens to the last run (issue 265): the one place that changes it. */
export type RunMark = 'new' | 'older' | 'read' | 'cleared' | 'deployed'

/** The last run after a mark. `read`: the author asked for a check, or closed the report. */
export function nextRun(
    run: LastRun | undefined,
    mark: RunMark,
    now: () => string,
    deployed = false
): LastRun | undefined {
    switch (mark) {
        case 'new':
            return { at: now(), line: true, older: false, deploys: deployed }
        case 'deployed':
            return run === undefined || run.older ? run : { ...run, deploys: true }
        case 'older':
            return run === undefined ? undefined : { ...run, older: true }
        case 'read':
            return run === undefined ? undefined : { ...run, line: false }
        case 'cleared':
            return undefined
    }
}

/** The name of an activity in a message. */
const ACTIVITY_NAMES: Record<Activity, string> = {
    'idle': 'nothing',
    'checking': 'check',
    'publishing': 'publication',
    'taking down': 'takedown',
    'pulling': 'pull',
    'unlocking': 'unlock',
    'answering': 'request of an agent',
    'editing': 'edit of the guards',
    'reviewing': 'review of a proposal',
    'refreshing the lists': 'refresh of the lists after a run'
}

/**
 * The activity of each tool of the MCP server. `status` and `plan` are
 * answering: they change nothing that the view shows (a plan can put back a
 * publication that stopped halfway, which `status` refuses to read; in
 * Obsidian it also refreshes the frozen lists of its notes, R71).
 */
const TOOL_ACTIVITIES: Record<Exclude<ToolCall['tool'], 'deploy'>, Activity> = {
    status: 'answering',
    plan: 'answering',
    publish: 'publishing',
    unpublish: 'publishing',
    takedown: 'taking down',
    guards: 'answering',
    deny: 'editing',
    allow: 'editing',
    ignore: 'editing',
    unignore: 'editing',
    noindex: 'editing',
    index: 'editing',
    topic: 'editing',
    untopic: 'editing',
    raise: 'editing',
    pattern: 'editing',
    unpattern: 'editing',
    type: 'editing',
    untype: 'editing',
    thirdparty: 'editing',
    unthirdparty: 'editing',
    reserved: 'editing',
    unreserved: 'editing',
    hide: 'editing',
    show: 'editing',
    unlock: 'unlocking',
    confirm_store_state: 'editing'
}

/** The title of the group of a change of a setting of the content store in the log (issue 245). */
const SETTING_TITLE = 'Change of a setting'

/** The line of an action whose dialog the author cancelled (issue 245). */
export const REVIEW_CANCELLED = 'Cancelled by the author: nothing changed'

/** The line of an action that wrote no line of its own (issue 245): each action has at least one. */
const NOTHING_TO_REPORT = 'Done: nothing to report'

/** The titles of the groups of a decision on a proposal of an edit of the guards (issue 245). */
const CONFIRM_TITLES = {
    Confirm: 'Confirmation of an edit of the guards',
    Reject: 'Rejection of an edit of the guards'
} as const

/** The kind and the title of the group of each tool of the MCP server in the log (issue 245). */
const TOOL_GROUPS: Record<ToolCall['tool'], readonly [GroupKind, string]> = {
    status: ['check', 'Check'],
    plan: ['other', 'Plan'],
    publish: ['publication', 'Publication'],
    unpublish: ['publication', 'Unpublish'],
    takedown: ['takedown', 'Removal from the site'],
    guards: ['other', 'Read of the guards'],
    deny: ['setting', 'Change of a setting'],
    allow: ['setting', 'Change of a setting'],
    ignore: ['setting', 'Change of a setting'],
    unignore: ['setting', 'Change of a setting'],
    noindex: ['setting', 'Change of a setting'],
    index: ['setting', 'Change of a setting'],
    topic: ['setting', 'Change of a setting'],
    untopic: ['setting', 'Change of a setting'],
    raise: ['setting', 'Change of a setting'],
    pattern: ['setting', 'Change of a setting'],
    unpattern: ['setting', 'Change of a setting'],
    type: ['setting', 'Change of a setting'],
    untype: ['setting', 'Change of a setting'],
    thirdparty: ['setting', 'Change of a setting'],
    unthirdparty: ['setting', 'Change of a setting'],
    reserved: ['setting', 'Change of a setting'],
    unreserved: ['setting', 'Change of a setting'],
    hide: ['setting', 'Change of a setting'],
    show: ['setting', 'Change of a setting'],
    unlock: ['other', 'Removal of the lock'],
    confirm_store_state: ['setting', 'Confirmation of the state of the content store'],
    deploy: ['deploy', 'Deploy of the site']
}

export interface LogLine {
    /** The time, in the canonical form. */
    readonly time: string
    readonly text: string
}

/** The live address of a published or updated note (story 92). */
export interface Address {
    readonly path: string
    readonly url: string
}

/** The report of the last run, until the author closes it (PUB-43). */
export type Report =
    | {
          readonly kind: 'publication'
          readonly report: PublicationReport
          readonly addresses: readonly Address[]
          /**
           * The skipped notes of the report, in groups by reason (issue 154).
           * Absent for a publication of an agent: its plan is not the one of
           * the ticks of the view.
           */
          readonly skipped?: readonly {
              readonly reason: string
              readonly paths: readonly string[]
          }[]
          /**
           * The ticked notes that the publication left out, one plain line
           * each (issue 223): a guard refuses it now, it is no longer in the
           * vault. Absent for a publication of an agent.
           */
          readonly leftOut?: readonly string[]
          /**
           * The withheld cards of each canvas of the plan of the view (R129,
           * D27): the view shows them, never the run log. Absent for a
           * publication of an agent.
           */
          readonly withheldCards?: readonly WithheldCards[]
          /** The canvases that the plan of the view held, with the reason (rule 10 of "The cleaned canvas"). */
          readonly heldCanvases?: readonly { readonly path: string; readonly reason: string }[]
          /** Where this publication went, as read at its click (issue 154). */
          readonly destination?: Destination
          /** The notes ticked for a removal that the same click removed (issue 224). */
          readonly removals?: TakedownReport
          /** The refresh of the frozen lists after the run (R84), when it ended. */
          readonly lists?: ListsAfterRun
      }
    | {
          readonly kind: 'takedown'
          readonly report: TakedownReport
          readonly addresses: readonly Address[]
          /** The refresh of the frozen lists after the run (R84), when it ended. */
          readonly lists?: ListsAfterRun
      }

/** The refresh of the frozen lists after a run, while it runs (R84, issue 154). */
export interface ListsRefreshing {
    readonly startedAt: Date
    /** The count of the notes that it asked the serializer to refresh, once it asked. */
    readonly notes?: number
    /** The notes done in the first pass, and the pass that runs (issue 231). */
    readonly done?: number
    readonly pass?: number
}

/**
 * The line of the refresh after a run while it runs (issue 154, issue 231):
 * what it does with its count, and since when. A later pass checks the notes
 * again: the line never shows a count that goes backwards.
 */
export function refreshingText(refreshing: ListsRefreshing, now: Date): string {
    const count = (value: number): string => value.toLocaleString('en-US')
    const what =
        refreshing.notes === undefined
            ? 'Updating the lists in your notes: finding the notes'
            : (refreshing.pass ?? 1) > 1
              ? 'Updating the lists in your notes: checking them again'
              : `Updating the lists in your notes: ${count(refreshing.done ?? 0)} of ${count(refreshing.notes)}`
    const elapsed = Math.max(0, now.getTime() - refreshing.startedAt.getTime())
    return `${what} · ${minutesText(elapsed)}…`
}

function minutesText(milliseconds: number): string {
    const seconds = Math.floor(milliseconds / 1000)
    const minutes = Math.floor(seconds / 60)
    return minutes === 0
        ? `${String(seconds)} s`
        : `${String(minutes)} min${seconds % 60 === 0 ? '' : ` ${String(seconds % 60)} s`}`
}

/**
 * The result of the refresh after a run, in one line (issue 154): the notes
 * that it wrote, and the notes that it did not refresh, by reason.
 */
export function listsAfterRunText(lists: ListsAfterRun): string {
    const count = (value: number): string =>
        `${value.toLocaleString('en-US')} ${value === 1 ? 'note' : 'notes'}`
    // The counts of the rule of the changed lists, when the refresh found its notes (R131).
    const owed =
        lists.owed === true
            ? `${OWED_REFRESH_TEXT} `
            : lists.continued === undefined
              ? ''
              : `${CONTINUED_TEXT(lists.continued)} `
    const asked =
        lists.asked === undefined || lists.leftOut === undefined
            ? ''
            : `Asked the Dataview Serializer about ${count(lists.asked)}; left out ${count(lists.leftOut)} whose lists cannot change. `
    return `${owed}${asked}${refreshedText(lists, count)}`
}

function refreshedText(lists: ListsAfterRun, count: (value: number) => string): string {
    const reasons = new Map<string, number>()
    for (const problem of lists.refreshProblems) {
        reasons.set(problem.message, (reasons.get(problem.message) ?? 0) + 1)
    }
    if (reasons.size === 0) {
        return lists.listsRefreshed.length === 0
            ? 'Lists refreshed: no list needed a change.'
            : `Lists refreshed: ${count(lists.listsRefreshed.length)} written by the Dataview Serializer.`
    }
    const why = [...reasons]
        .map(([message, notes]) =>
            lists.refreshProblems.some((one) => one.path === '' && one.message === message)
                ? message
                : `${message} (${count(notes)})`
        )
        .join('; ')
    return lists.listsRefreshed.length === 0
        ? `Lists not refreshed: ${why}.`
        : `Lists refreshed: ${count(lists.listsRefreshed.length)} written by the Dataview Serializer. Lists not refreshed: ${why}.`
}

export type { ExclusionAction }

/**
 * What a list of paths is, in words: notes, canvases, or both (issue 225).
 * `one` is the singular.
 */
export function exclusionKind(paths: readonly string[]): string {
    const canvases = paths.filter((path) => isCanvasFile(path)).length
    const one = paths.length === 1
    if (canvases === 0) {
        return one ? 'note' : 'notes'
    }
    if (canvases === paths.length) {
        return one ? 'canvas' : 'canvases'
    }
    return 'notes and canvases'
}

/** The title of a menu item that excludes notes and canvases, or lets them be published again (issue 225). */
export function exclusionTitle(action: ExclusionAction, paths: readonly string[]): string {
    const which = paths.length === 1 ? 'this' : 'these'
    const what = exclusionKind(paths)
    return action === 'ignore' ? `Never publish ${which} ${what}` : `Publish ${which} ${what} again`
}

/**
 * The review of an exclusion of notes and canvases (issue 225), with no scan
 * (issue 270, R174): the paths that are not as the action wants them yet,
 * the published ones among them, which leave the site at the next
 * publication, and the attachments that only they use, which leave with
 * them. "Publish again" takes nothing from the site: its review is the paths.
 */
export interface ExclusionReview {
    readonly action: ExclusionAction
    readonly paths: readonly string[]
    readonly published: readonly string[]
    readonly attachments: readonly string[]
}

/**
 * The line of the fold of a row whose changes could not be read (issue 213,
 * rule 23): no action, as a Refresh cannot bring back a published text that
 * the copy does not have. The console has the cause.
 */
export const CHANGES_NOT_SHOWN =
    'The changes of this note cannot be shown here, and the console of Obsidian says why.'

/** The sentence of an exclusion whose review failed (rule 23: no technical text; the console has it). */
export const EXCLUSION_NOT_CHECKED =
    'Vault Publish could not check this change, so nothing was changed. Click Refresh and try again. If it fails again, the console of Obsidian shows the details.'

/** The sentence of an exclusion that failed (rule 23). */
export const EXCLUSION_NOT_DONE =
    'This change was not made. Click Refresh and try again. If it fails again, the console of Obsidian shows the details.'

/**
 * The error that the center shows for a failed exclusion (rule 23): one plain
 * sentence, with the technical text in the console. An error that has a
 * plain text already (the Starter Kit, a push whose result is not known) is
 * kept.
 */
function plainFailure(error: unknown, sentence: string, what: string): unknown {
    if (plainOf(error, { kind: 'change' }).text !== messageOf(error)) {
        return error
    }
    console.warn(`Vault Publish: ${what} failed: ${messageOf(error)}`)
    return new Error(sentence, { cause: error })
}

/** The settings of the content store that the view shows (R114), with the ignored paths of the canvases (issue 164), the home topics (R153) the name patterns (R175) and the excluded note types (R176). */
export interface StoreSettings {
    readonly denyList: readonly string[]
    readonly noindexFolders: readonly string[]
    readonly ignoredPaths: readonly string[]
    readonly homeTopics: readonly string[]
    readonly namePatterns: readonly string[]
    readonly excludedNoteTypes: readonly string[]
    /** The third-party note types (R179): the card "Content of other people" ticks them. */
    readonly thirdPartyNoteTypes: readonly string[]
    /** The all-rights-reserved note types (R182): the card "All rights reserved" ticks them. */
    readonly allRightsReservedNoteTypes: readonly string[]
    /** The private properties (R218): the card "Hidden properties" shows them. */
    readonly privateProperties: readonly string[]
}

/**
 * A change of the deny list that a menu offers for a folder (issue 207): a row
 * of the lists, the folder filter and the file explorer of Obsidian. It is
 * not enabled while another activity runs, as the buttons of the settings.
 */
export interface FolderChoice {
    readonly action: 'deny' | 'allow'
    readonly folder: string
    readonly enabled: boolean
}

/** The title of the item of a folder in the menu of the file explorer (issue 207). */
export function folderMenuTitle(choice: FolderChoice): string {
    return choice.action === 'deny' ? 'Never publish this folder…' : 'Publish this folder again…'
}

/** The title of the item of a folder in the menu of a row of the lists (issue 207). */
export function rowFolderTitle(choice: FolderChoice): string {
    return `Never publish the folder ${isolateName(choice.folder)}…`
}

/** The folders of a vault path, from its own folder to the top: `A/B/c.md` gives `A/B` and `A`. */
export function foldersOf(path: string): string[] {
    const folders: string[] = []
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
        folders.push(path.slice(0, end))
    }
    return folders
}

/** The entry of the deny list that covers the folder: the folder itself, or a parent of it. */
export function denyEntryOf(folder: string, denyList: readonly string[]): string | undefined {
    return denyList.find((entry) => folder === entry || folder.startsWith(`${entry}/`))
}

const VIEW_ORDER = new Intl.Collator(undefined, { numeric: true })

/**
 * A list of the settings of the content store as the view shows it (issue
 * 207): sorted by path in the order of the language, with the order of the
 * code points between two paths that the language sees as equal. The list of
 * the configuration keeps its own order (rule 8 of the edits of the guards).
 */
export function sortedForView(paths: readonly string[]): string[] {
    return [...paths].sort(
        (one, two) => VIEW_ORDER.compare(one, two) || compareCodePoints(one, two)
    )
}

export interface CenterState {
    /** The queue of the last check, or `undefined` before the first one. */
    readonly queue?: PublicationQueue
    /**
     * The settings of the content store at the last check (R114), from the
     * configuration that the check reads (issue 151): also when a deny list
     * entry that names no folder stops the check, so the author can correct
     * it.
     */
    readonly settings?: StoreSettings
    /**
     * The events of the edits of the guards since the last publication, at
     * the last check (R69): the plan shows them, and the publication marks
     * them as shown.
     */
    readonly edits?: readonly EditEvent[]
    /** The published entries whose attachments list a file under a guard, at the last check: the plan names the ones that stay (`guardedAttachments`). */
    readonly guardedEntries?: readonly GuardedEntry[]
    /** True when `configuration.json` changed since the last publication, at the last check (issue 108). */
    readonly configurationChanged?: boolean
    /** The folders of that change, at the last check (R117). */
    readonly configurationFolders?: ConfigurationFolders | undefined
    /** The hashes that each candidate and each changed note lists from a file under no guard, at the last check (issue 108). */
    readonly openHashes?: ReadonlyMap<string, ReadonlySet<string>>
    /** The Obsidian paths of the notes at the last check: the twins and the paths that Obsidian changes (issue 114). */
    readonly obsidianNames?: ObsidianNames
    /** When the last check ended. */
    readonly checkedAt?: Date
    /**
     * When the lists were written, while they are the last known lists of
     * the stored state of the device (issue 151, R121, PERF-01): the view
     * shows them at once with a mark, and no publication is made from them.
     * `undefined` once a check of this load succeeded.
     */
    readonly listsAsOf?: Date
    /** The step of the check that runs now, also a check at the end of a run; `undefined` when none runs (issue 149). */
    readonly progress?: CheckProgress
    /** The refresh of the lists after a run, while it runs (issue 154). */
    readonly refreshing?: ListsRefreshing
    /** Where a publication goes, as the last check read it (issue 154). */
    readonly destination?: Destination
    readonly activity: Activity
    /** The message of the last failure, until the next activity. */
    readonly error?: string
    /**
     * The commit that the author can confirm, when the failure is a state of
     * the content store that the tool did not seal (R104, rule 21): its
     * plain line names no commit (rule 23), and the view offers the
     * confirmation from it.
     */
    readonly confirmHead?: string
    /**
     * The line of the note types that are not ready (issue 219): Obsidian
     * still indexed the notes after every retry of a check. The plugin checks
     * again by itself, and the line goes at the end of a check that succeeds.
     */
    readonly notReady?: string
    /**
     * The message of the last publication, unpublish or takedown that
     * failed, until the author closes it or the next one starts: another
     * activity never takes it away (the run log keeps it too).
     */
    readonly failure?: string
    readonly report?: Report
    /** The last run that has a report or a deploy: its time, its line and its age (issue 265). */
    readonly lastRun?: LastRun
    /** The deploy after the last push, apart from the report of the publication. */
    readonly deployment?: DeploymentState
    /** The step of the deploy that runs, with its count, the time left and the slow step (issue 231). */
    readonly deployProgress?: ProgressView
    /** The plain line after a Stop, or the line that says that a takedown cannot be stopped (issue 231). */
    readonly stopNote?: string
    /** "This publication": one row per ticked note, until the author closes it (issue 231). */
    readonly publication?: { readonly rows: readonly PublicationRow[] }
    /** The notes whose removal runs (issue 224): their rows show among the new notes at once. */
    readonly removing?: readonly string[]
    /** The notes whose removal failed (issue 224): their rows went back, with one plain line. */
    readonly failedRemovals?: readonly string[]
    /** True when something blocked and the author did not open the center since (issue 231): the status bar keeps its line. */
    readonly attention?: true
    /** True when a takedown of this device waits for a deploy that succeeds. */
    readonly takedownWaits?: boolean
    /**
     * The step of the run that works now, or `checking` during the quiet
     * check after a deploy (issue 232): the status bar says it.
     */
    readonly step?: RunStep
    readonly log: readonly LogLine[]
    /**
     * The history of the Log tab (issue 245, R181), oldest first: one group per
     * action that the author or an agent started, with its report and its lines.
     */
    readonly history: readonly LogGroup[]
    /**
     * The last line of the log of the last activity, before the check that
     * ends it: the result that the notice at the end of a run shows.
     */
    readonly outcome?: string
    readonly choices: Choices
}

/**
 * True when `after` differs from `before` only by the progress of a check
 * (issue 149): the view then renders the line of the check alone.
 */
export function onlyProgressChanged(before: CenterState | undefined, after: CenterState): boolean {
    if (before === undefined || before.progress === after.progress) {
        return false
    }
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    keys.delete('progress')
    return [...keys].every(
        (key) =>
            (before as unknown as Record<string, unknown>)[key] ===
            (after as unknown as Record<string, unknown>)[key]
    )
}

/**
 * True when `after` differs from `before` only by the progress of the deploy
 * (issue 231): the view then renders "This publication" alone, so that a count
 * each second never renders the lists.
 */
export function onlyDeployProgressChanged(
    before: CenterState | undefined,
    after: CenterState
): boolean {
    if (before === undefined || before.deployProgress === after.deployProgress) {
        return false
    }
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    keys.delete('deployProgress')
    return [...keys].every(
        (key) =>
            (before as unknown as Record<string, unknown>)[key] ===
            (after as unknown as Record<string, unknown>)[key]
    )
}

/** A deploy that waits for the end of the current one. */
interface PendingDeploy {
    kind: DeployKind
    /** The groups of the actions that asked it (issue 245). */
    groups: ActionGroup[]
    done: Promise<Deployment>
    /** True when the author stopped the deploys before this one started: it starts none. */
    dropped: boolean
}

/** The deploy that waited and that a Stop dropped (issue 231): nothing was deployed. */
function droppedDeployment(kind: DeployKind): Deployment {
    return {
        report: {
            push: kind.push,
            takedown: kind.takedown,
            build: 'skipped',
            deploy: 'skipped',
            live: false,
            uploaded: 0,
            deleted: 0,
            warnings: [],
            error: 'the author stopped the deploys: the next publication deploys'
        },
        output: ''
    }
}

/**
 * The deploy report of a deploy that an earlier load started and that the
 * center followed (issue 231): from the result line that the deploy wrote
 * into the progress file at its end, as for a deploy of this load. With no
 * end in the file, the deploy was stopped by force or killed.
 */
function followedReport(state: ReturnType<typeof foldProgress> | undefined): DeployReport {
    const kind: DeployKind = { push: 'skipped', takedown: state?.takedown ?? false }
    const finished = state?.finished
    if (finished === undefined) {
        return reportOfRun(null, '', kind)
    }
    const line =
        finished.result === undefined ? '' : `${RESULT_PREFIX}${JSON.stringify(finished.result)}\n`
    return reportOfRun(finished.ok ? 0 : 1, line, kind)
}

/**
 * The refusal of a publication from the last known lists (R121):
 * only the lists of a check of this load are ever published.
 */
export const STALE_LISTS =
    'the lists are the last known ones of this device, from the stored state: wait for the end of the check, then try again'

/** The names of the runs in the run log (issue 224). */
const RUN_NAMES: Record<PushedRun, string> = {
    publication: 'Publication',
    unpublish: 'Unpublish',
    takedown: 'Takedown',
    change: 'The last change'
}

/** What a wait gives when another run settled the journal meanwhile: the click goes again. */
const NOTHING_SETTLED: Settled = {
    result: 'undone',
    propertySet: [],
    propertyRemoved: [],
    attachmentsDeleted: [],
    warnings: []
}

/** The report of a publication whose push had no known result, in the error or its causes (issue 224). */
function publicationOf(error: unknown): PublicationReport | undefined {
    const seen = new Set<unknown>()
    for (let current = error; current instanceof Error && !seen.has(current);) {
        if (current instanceof PublicationNotKnown) {
            return current.report
        }
        seen.add(current)
        current = current.cause
    }
    return undefined
}

/** The step of the run journal of the device, or `undefined` when it has none or it cannot be read. */
async function journalStep(device: Device): Promise<unknown> {
    const journal = await device.local.loadJournal().catch(() => undefined)
    try {
        return journal === undefined ? undefined : (JSON.parse(journal) as { step?: unknown }).step
    } catch {
        return undefined
    }
}

/** The most lines that the run log keeps. */
const LOG_LINES = 200

/** The errors whose technical text went to the console already: one line per error. */
const warned = new WeakSet<object>()

/**
 * The message of an error for the view. A Starter Kit that gave no note
 * types gets a plain message (issue 219): its technical text goes to the
 * console only, once.
 */
function messageOf(error: unknown, step: FailedStep = { kind: 'check' }): string {
    return plainOf(error, step).text
}

/**
 * True when a message is the raw text of a program (rule 23, issue 224): it
 * names a git command or a branch, a flag, a commit, an exit code, an error
 * code of the system or a fatal line of git. A message of the tool that says
 * what to fix, also with the folder of a setting, stays as it is.
 */
export function isTechnical(text: string): boolean {
    return /\bgit (?:pull|push|fetch|add|commit|merge|rebase|rev-parse|show|log|status|cat-file|clone)\b|origin\/|(?:^|\s)--[a-z]|\b[0-9a-f]{40}\b|exit code|\bfatal:|ENOENT|EACCES|EPERM/u.test(
        text
    )
}

/** The plain line of a failed step whose message is technical (rule 23, issue 224). */
export const FALLBACK: Record<FailedStep['kind'], string> = {
    check: 'The check of the vault did not finish. Click Refresh to try again; the console of Obsidian shows the details.',
    change: 'The publication did not finish. Click Publish to try again; the console of Obsidian shows the details.',
    after: 'The work is done, but the check after it did not finish. Click Refresh to see the lists again.'
}

/**
 * The plain line of a state of the content store that the tool did not seal
 * (R104, rules 21 and 23): a try again cannot succeed, so it says what to do.
 * The console keeps the difference, and the view the button.
 */
export const NOT_SEALED =
    'The site holds changes that this vault did not publish or confirm (another key, or a change outside the tool). Nothing was changed. The console of Obsidian lists them: if you made or accept them, click Confirm this state; else take them back in the content store.'

/** The state of the content store that a failure asks the author to confirm, for `confirmHead` of the state. */
function confirmHeadOf(error: unknown): { confirmHead?: string } {
    const seen = new Set<unknown>()
    for (let at: unknown = error; at instanceof Error && !seen.has(at); at = at.cause) {
        if (at instanceof SealDiffers) {
            return { confirmHead: at.difference.head }
        }
        seen.add(at)
    }
    return {}
}

/** The plain line of a pull that failed with a technical message (rule 23, issue 224). */
export const PULL_FAILED =
    'The copy of the content store could not be brought up to date. Try again; the console of Obsidian shows the details.'

/**
 * The message of an error for the view, and whether Obsidian still indexes
 * the notes (issue 219). A push whose result is not known gets one plain line
 * too (issue 224).
 */
function plainOf(error: unknown, step: FailedStep, long = false): { text: string; busy: boolean } {
    if (error instanceof Error && confirmHeadOf(error).confirmHead !== undefined) {
        if (!warned.has(error)) {
            warned.add(error)
            console.warn(`Vault Publish: ${error.message}`)
        }
        return { text: NOT_SEALED, busy: false }
    }
    const plain = starterKitText(error, step, long) ?? pushNotKnownText(error)
    if (plain === undefined) {
        const text = error instanceof Error ? error.message : String(error)
        // A technical text never reaches a visible line (rule 23): the
        // console keeps it, and the author gets the plain line of the step.
        if (isTechnical(text)) {
            console.warn(`Vault Publish: ${text}`)
            return { text: FALLBACK[step.kind], busy: false }
        }
        return { text, busy: false }
    }
    if (typeof error === 'object' && error !== null && !warned.has(error)) {
        warned.add(error)
        console.warn(`Vault Publish: ${plain.technical}`)
    }
    return plain
}

/**
 * The line of a change of `configuration.json` since the last publication
 * (issue 108), with the folders that left or joined the deny list and the
 * noindex folders when the tool found the configuration of the last
 * publication (R117).
 */
export function configurationChangeText(folders: ConfigurationFolders | undefined): string {
    const start =
        'configuration.json changed since the last publication, and not only through the edits of the tool'
    if (folders === undefined) {
        return `${start}: read the deny list before the publication`
    }
    const parts = (
        [
            ['joined the deny list', folders.denyListAdded],
            ['left the deny list', folders.denyListRemoved],
            ['joined the name patterns', folders.namePatternsAdded],
            ['left the name patterns', folders.namePatternsRemoved],
            ['joined the excluded note types', folders.excludedNoteTypesAdded],
            ['left the excluded note types', folders.excludedNoteTypesRemoved],
            ['joined the noindex folders', folders.noindexAdded],
            ['left the noindex folders', folders.noindexRemoved]
        ] as const
    )
        .filter(([, paths]) => paths.length > 0)
        .map(([what, paths]) => `${paths.map((path) => `"${path}"`).join(', ')} ${what}`)
    return parts.length === 0
        ? `${start}. The net change of the folders since the last publication, the edits of the tool included: none`
        : `${start}. The net change of the folders since the last publication, the edits of the tool included: ${parts.join('; ')}`
}

/**
 * The live address of a note, or of a canvas: the address that a note
 * `<vault path>.md` would have (point 4 of "The build" of a canvas).
 */
export function addressOf(path: string): string {
    return `${SITE_ORIGIN}${canonicalPath(isCanvasFile(path) ? `${path}.md` : path)}`
}

/** The live addresses of the notes that a publication published, updated or moved (story 92). */
function addressesOf(report: PublicationReport): Address[] {
    return [...report.published, ...report.updated, ...report.moved.map((move) => move.to)]
        .sort()
        .map((path) => ({ path, url: addressOf(path) }))
}

/** The names of the two settings of a deployment in the messages of the deploy (`SETTINGS` of the logic). */
export const SITE_CODE_NAME = 'the folder of the site code'
export const TARGET_NAME = 'the target file of the deployment'

/**
 * The state of a deploy report that deployed nothing because a setting that
 * a deploy needs is not set on this device (issue 154): a state of the
 * device, not a failure, with what to set and where. `undefined` for any
 * other report, a real failure included (a setting that is set but wrong
 * too: the author asked for a deploy).
 */
export function deployNotSetText(report: DeployReport): string | undefined {
    // A takedown that deployed nothing leaves its pages live: an error.
    if (report.takedown || report.build !== 'skipped' || report.deploy !== 'skipped') {
        return undefined
    }
    const found = /^nothing was deployed: (.+) (?:is|are) not set \(/u.exec(report.error ?? '')
    const names = found?.[1]
    // Only a device with no deployment at all: the folder of the site code
    // or the target file is missing. A deployment that is set but misses
    // another part stays an error, as the line of the destination says.
    if (names === undefined || !(names.includes(SITE_CODE_NAME) || names.includes(TARGET_NAME))) {
        return undefined
    }
    return `No deployment is set on this device, so nothing was deployed: the notes are in the content store, and the site shows them after the next deploy. To deploy after each publication, set ${names} in the settings of Vault Publish, section "Deploy after a push".`
}

/**
 * The warnings of a deploy that the center shows (rule 23, issue 224): only
 * the plain lines for the author, today a page that the build left out
 * because its properties cannot be read. Every other warning is technical
 * (a protection, a removal that waits for its deploy, the search engines):
 * it goes to the console, and the report keeps it for an agent.
 */
export function shownWarnings(warnings: readonly string[]): string[] {
    return warnings.filter((warning) => BROKEN_NOTE_LINE.test(warning))
}

/** The line of the deploy report for a page that the build left out (`brokenNoteWarning()` of the site). */
const BROKEN_NOTE_LINE =
    /^The page of ".+" is offline: its properties cannot be read\. Fix the note, then publish it again\.$/u

/** The one line of a deploy that did not put the notes online (rule 23, issue 224). */
export const DEPLOY_FAILED =
    'The site was not updated. Your notes are saved: click "Deploy again" to try now, or the next publication puts them online.'

/** The one line of a deploy that its time limit stopped (rule 23, issue 224). */
export const DEPLOY_TOO_LONG =
    'The deploy took too long and was stopped. Your notes are saved: click "Deploy again" to try now, or the next publication puts them online.'

/** Who stopped a deploy that did not end by itself (`reportOfStop()` of the logic), or `undefined`. */
function stopOf(report: DeployReport): 'time' | 'author' | undefined {
    const error = report.error ?? ''
    if (error.startsWith('the deploy was stopped by the author')) {
        return 'author'
    }
    return error.startsWith('the deploy was stopped after its time limit') ? 'time' : undefined
}

/** The one line of a deploy that is done while the site does not show it yet. */
const NOT_LIVE_YET = 'the site does not show the new version yet.'

/**
 * The one plain line of a deploy for the author (rule 23, issue 224), in the
 * center and in the notice: never the error of the deploy, which names
 * programs, flags, commits and folders of the machine (the console and the
 * output of the deploy keep it). `undefined` for a deploy that is live, and
 * for a device with no deployment (`deployNotSetText()` says what to set).
 */
export function deployText(report: DeployReport): string | undefined {
    if (succeeded(report)) {
        return report.live ? undefined : `The deploy is done, but ${NOT_LIVE_YET}`
    }
    if (deployNotSetText(report) !== undefined) {
        return undefined
    }
    if (stopOf(report) === 'author') {
        return STOPPED
    }
    return stopOf(report) === 'time' ? DEPLOY_TOO_LONG : DEPLOY_FAILED
}

/** The line of the run log at the end of a deploy: plain words, as every line of the center (rule 23). */
export function deployLogLine(report: DeployReport): string {
    if (succeeded(report)) {
        return report.live
            ? `Deploy done: live at ${report.url ?? 'the host'}`
            : `Deploy done: ${NOT_LIVE_YET}`
    }
    if (deployNotSetText(report) !== undefined) {
        return 'Nothing deployed: no deployment is set on this device'
    }
    if (stopOf(report) === 'author') {
        return `Deploy stopped: ${STOPPED}`
    }
    return `Deploy failed: ${deployText(report) ?? DEPLOY_FAILED}`
}

/** The technical text of a deploy, for the console only (rule 23). `undefined` when it has none. */
function deployDetail(report: DeployReport): string | undefined {
    const lines = [
        ...(succeeded(report)
            ? []
            : [`build ${report.build}, deploy ${report.deploy}: ${report.error ?? 'no reason'}`]),
        ...report.warnings
    ]
    return lines.length === 0 ? undefined : lines.join('\n')
}

/** One count with its noun: "1 note", "2 notes". */
function notes(count: number): string {
    return `${count.toLocaleString()} ${count === 1 ? 'note' : 'notes'}`
}

/**
 * The words of a run for the author (issue 265, rule 23): one vocabulary for
 * the line of the Publish tab, the title of the group in the Log tab and the
 * notice at the end of a run. The counts of a publication come first and
 * read as one sentence ("Published 12 notes, updated 3, removed 1.").
 */
export const RUN_WORDS = {
    titles: {
        publication: 'Publication',
        takedown: 'Removal from the site',
        deploy: 'Deploy of the site'
    },
    counts: [
        ['published', 'published'],
        ['updated', 'updated'],
        ['moved', 'moved'],
        ['removed', 'removed']
    ],
    nothing: 'Nothing changed.',
    notPublished: (count: number) =>
        `${notes(count)} ${count === 1 ? 'was' : 'were'} not published.`,
    failed: (count: number) => `${notes(count)} failed.`,
    removed: (count: number) => `Removed ${notes(count)} from the site.`,
    noneRemoved: 'No note was taken down.',
    deployRuns: 'The deploy runs: the site is not updated yet.',
    offline: (count: number) =>
        `${notes(count)} ${count === 1 ? 'stays' : 'stay'} offline: their properties cannot be read. See the report.`
} as const

/**
 * The notes that a publication did not put online, in plain words (issue
 * 265): the ones left out (R177) and the ones that failed. The author must
 * not miss them: the line and the notice both say it. `undefined` when none.
 */
export function problemsText(report: Report | undefined): string | undefined {
    if (report?.kind !== 'publication') {
        return undefined
    }
    const left = report.leftOut?.length ?? 0
    const failed = report.report.failed.length
    const sentences = [
        ...(left > 0 ? [RUN_WORDS.notPublished(left)] : []),
        ...(failed > 0 ? [RUN_WORDS.failed(failed)] : [])
    ]
    return sentences.length === 0 ? undefined : sentences.join(' ')
}

/**
 * The result of the deploy of a run in one or two plain sentences (rule 23):
 * live with its address, runs, done but not live, failed (with what to do
 * next, as the deploy report says it), stopped, not set, and the pages that
 * stay offline. `undefined` with no deploy.
 */
export function deploySentence(deployment: DeploymentState | undefined): string | undefined {
    if (deployment === undefined) {
        return undefined
    }
    if (deployment.running) {
        return RUN_WORDS.deployRuns
    }
    const { report } = deployment
    const main =
        succeeded(report) && report.live
            ? `The site is live (${report.url ?? 'its host'}).`
            : (deployText(report) ?? deployNotSetText(report))
    const offline = shownWarnings(report.warnings).length
    return [main, offline > 0 ? RUN_WORDS.offline(offline) : undefined]
        .filter((part): part is string => part !== undefined)
        .join(' ')
}

/**
 * The plain line of the Publish tab after a run (issue 265, decision of the
 * author): the counts, what was left out or failed, the result of the deploy
 * of the same run, and where the report is. The link to the Log tab is
 * `REPORT_LINK`, which the view adds. Never a technical message (rule 23).
 * `undefined` when no run has a report.
 */
export function runLineText(state: {
    readonly report?: Report | undefined
    readonly deployment?: DeploymentState | undefined
}): string | undefined {
    const { report, deployment } = state
    const deploy = deploySentence(deployment)
    if (report === undefined) {
        return deployment === undefined || deployment.running ? undefined : deploy
    }
    let head: string
    if (report.kind === 'takedown') {
        const gone = report.report.takenDown.length
        head = gone === 0 ? RUN_WORDS.noneRemoved : RUN_WORDS.removed(gone)
    } else {
        const done = report.report
        const sizes: Record<string, number> = {
            published: done.published.length,
            updated: done.updated.length,
            moved: done.moved.length,
            removed:
                done.removed.length +
                done.forcedRemoved.length +
                (report.removals?.takenDown.length ?? 0)
        }
        const counts = RUN_WORDS.counts
            .map(([key, verb]) => [sizes[key] ?? 0, verb] as const)
            .filter(([count]) => count > 0)
            // The first count names the notes: "Published 12 notes, updated 3, removed 1."
            .map(([count, verb], index) =>
                index === 0 ? `${verb} ${notes(count)}` : `${verb} ${count.toLocaleString()}`
            )
        const first = counts[0]
        const problems = problemsText(report)
        head = [
            first === undefined
                ? problems === undefined
                    ? RUN_WORDS.nothing
                    : undefined
                : `${first.charAt(0).toUpperCase()}${first.slice(1)}${counts
                      .slice(1)
                      .map((one) => `, ${one}`)
                      .join('')}.`,
            problems
        ]
            .filter((part): part is string => part !== undefined)
            .join(' ')
    }
    return [head, deploy].filter((part) => part !== undefined).join(' ')
}

/**
 * The notice at the end of a run (issue 265): with the link to the report and
 * the notes not published or failed only when the report is new in this run
 * and not read. A run that stopped or failed before its report says its own
 * text, never the counts of the run before.
 */
export function noticeOf(
    state: { readonly report?: Report | undefined; readonly lastRun?: LastRun | undefined },
    text: string
): { readonly text: string; readonly link: boolean } {
    const { lastRun, report } = state
    if (lastRun?.line !== true || lastRun.older) {
        return { text, link: false }
    }
    const problems = problemsText(report)
    return { text: problems === undefined ? text : `${text} ${problems}`, link: true }
}

/** The link of the line of a run, and of the notice at its end (issue 265). */
export const REPORT_LINK = 'See the report in the Log tab.'

/** The counts of a publication, for the log. */
function countsOf(report: PublicationReport): string {
    return `${String(report.published.length)} new, ${String(report.updated.length)} updated, ${String(report.removed.length)} removed, ${String(report.forcedRemoved.length)} forced, ${String(report.moved.length)} moved, ${String(report.failed.length)} failed`
}

/**
 * The most preparations again that one click makes to hold a note that the
 * author did not tick and that changed meanwhile (issue 223). Leaving out a
 * refused note spends none.
 */
const CLICK_PLANS = 8

/** The notes whose properties a check reads at once (issue 224). */
const PROPERTY_READS = 32

/**
 * The file records of a change of a setting from the index of facts (issue
 * 220): no note is read from its text, since none is ticked.
 */
function recordsOfClick(click: Click | undefined): Pick<EditOptions, 'records'> {
    return click === undefined
        ? {}
        : {
              records: (origin, fingerprintIgnored) =>
                  click.records(origin, fingerprintIgnored, new Set())
          }
}

/** The choices with these notes that the build cannot read, and no key when there is none (issue 224). */
function withBlocked(choices: Choices, blocked: ReadonlyMap<string, string>): Choices {
    const { blocked: _old, ...rest } = choices
    return blocked.size === 0 ? rest : { ...rest, blocked }
}

/** The line of a Cancel that came while the push was on its way (issue 224). */
export const CANCEL_TOO_LATE =
    'Cancel came while the notes were being saved: they are saved, and the site stays as it was until the next publication.'

/** The message of a publication whose ticked notes have nothing left to publish (issue 223). */
const NOTHING_LEFT = 'Nothing was published: the ticked notes have no change to publish any more.'

/**
 * The message of a publication whose notes changed at each of its
 * preparations (issue 223, `CLICK_PLANS`).
 */
const KEPT_CHANGING =
    'Nothing was published: the notes kept changing while the publication was prepared. Publish again once they are still.'

/**
 * The message of a publication whose preparation still named a note that the
 * author did not tick (issue 223): the guard of the ticks stops it. The check
 * after the run refreshes the lists by itself.
 */
const UNTICKED =
    'Nothing was published: a note that you did not tick would have gone online with the others. The lists are refreshed: look at them, then publish again.'

/** The message of a preparation that failed in a way that the tool cannot solve (issue 223). */
const NOT_PREPARED =
    'Nothing was published: the publication could not be prepared. The lists are refreshed: look at them, then publish again. If it fails again, the console of Obsidian shows the details.'

/**
 * The most quiet tries again of a click whose push the content store
 * refused because it moved (decision of the author of 2026-12-11, issue 232).
 */
const MOVED_RETRIES = 3

/** The line of a click whose push was refused after its quiet tries again (decision of the author of 2026-12-11, issue 232). */
export const STORE_MOVED =
    'Another publication changed the site at the same time. Your ticks are kept: click Publish again.'

/** The line of a click whose ticked notes kept getting the ignore property between its preparation and its write (issue 232, rule 4). */
export const TICKS_KEPT_CHANGING =
    'A ticked note changed while it was being published, again and again. Nothing was published, and your ticks are kept: click Publish again when you are done with the note.'

/** True when git refused the push of a run because the content store moved (issue 232): the run left nothing. */
function isStoreMoved(error: unknown): boolean {
    const seen = new Set<unknown>()
    for (let at: unknown = error; at instanceof Error && !seen.has(at); at = at.cause) {
        if (at instanceof StoreMoved) {
            return true
        }
        seen.add(at)
    }
    return false
}

/**
 * The notes and the moves of a selection that Obsidian has not indexed in time
 * (issue 264, R177), with one line each. A move waits whole when one of its two
 * notes is not ready, and its line names the new path. Both the click and the
 * plan of an agent use it.
 */
function leftOutNotReady(
    moves: readonly Move[],
    notes: Iterable<string>,
    notReady: ReadonlySet<string>
): { lines: LeftOut[]; moves: Move[]; notes: string[] } {
    const lines: LeftOut[] = []
    const named = new Set<string>()
    const waitingMoves = moves.filter((move) => {
        if (!notReady.has(move.from) && !notReady.has(move.to)) {
            return false
        }
        named.add(move.from)
        named.add(move.to)
        lines.push({ path: move.to, text: notReadyMoveText(move.from, move.to) })
        return true
    })
    const waitingNotes = sortByCodePoint([...notes]).filter(
        (path, at, all) => notReady.has(path) && !named.has(path) && all[at - 1] !== path
    )
    for (const path of waitingNotes) {
        lines.push({ path, text: notReadyText(path) })
    }
    return { lines, moves: waitingMoves, notes: waitingNotes }
}

/** What a publication that waits for the note types keeps from one try to the next (issue 264, R177). */
interface NoteWait {
    /** The clock of the host when the click or the call began. */
    readonly since: number
    /** The notes that Obsidian has still not indexed after the minute: no question names them. */
    readonly notReady: Set<string>
    /** True once the index of Obsidian was asked for every note of the run, after the minute. */
    listed: boolean
    /** The busy answers that named one more note, after that: at most `EXTRA_BUSY_NOTES`. */
    extra: number
}

/**
 * The busy answers, after the minute, that may still name one more note that
 * the index of Obsidian calls indexed (issue 264, R177): after them, the
 * publication stops as it does for an answer that names no note.
 */
const EXTRA_BUSY_NOTES = 3

/** What the author ticked, at the paths of the notes now (issue 223). */
interface Ticked {
    /** The notes to publish or to update. */
    readonly notes: ReadonlySet<string>
    /** The published notes to unpublish. */
    readonly remove: ReadonlySet<string>
    /** The confirmed pairings, as `from` and `to` on two lines. */
    readonly pairs: ReadonlySet<string>
}

function pairKey(move: Move): string {
    return `${move.from}\n${move.to}`
}

/** The line of a ticked note that is no longer in the vault (issue 223). */
function notInVaultText(path: string): string {
    return `"${path}" was not published: it is no longer in the vault. If you renamed it, tick it under its new name.`
}

/** The line of a ticked note that a guard now takes off the site (issue 223, rule 4). */
function underGuardText(path: string): string {
    return `"${path}" was not published: a rule of the vault now keeps it off the site, so it leaves the site.`
}

/** The line of a ticked note that the vault no longer lets go, from the refusal of its plan (issue 223). */
function refusalText(path: string, error: SelectionError): string {
    switch (error.refusal) {
        case 'denyList':
            return `"${path}" was not published: it is now in a folder that is never published.`
        case 'namePattern':
            return `"${path}" was not published: its name now matches a pattern of names that are never published.`
        case 'ignoreProperty':
            return `"${path}" was not published: it now has the property ${IGNORE_PROPERTY}.`
        case 'ignoredPath':
            return `"${path}" was not published: it is now on the list of files that are never published.`
        case 'noteType':
            return `"${path}" was not published: its note type is now never published.`
        case 'underGuard':
            return underGuardText(path)
        case 'notInVault':
            return notInVaultText(path)
        case 'name':
            // The message names the file and says what to do.
            return `${error.message}.`
        default:
            return `"${path}" was not published: it changed in a way that needs a look. Look at it in the lists, then publish again.`
    }
}

/**
 * The selection without the path that the vault no longer allows (issue
 * 223), and the line of the ticked note that it leaves out. A held note
 * that the vault no longer holds loses its hold with no line: a guard takes
 * it away (rule 4), or there is nothing to hold. `undefined` when the
 * refusal names no path of the selection.
 */
function leaveOut(
    selection: NormalSelection,
    error: SelectionError
): { selection: NormalSelection; left?: LeftOut } | undefined {
    const { path } = error
    if (path === undefined) {
        return undefined
    }
    if (selection.include.includes(path)) {
        return {
            selection: { ...selection, include: selection.include.filter((one) => one !== path) },
            left: { path, text: refusalText(path, error) }
        }
    }
    const pairing = selection.pair.find((one) => one.from === path || one.to === path)
    if (pairing !== undefined) {
        return {
            selection: { ...selection, pair: selection.pair.filter((one) => one !== pairing) },
            left: {
                path: pairing.to,
                text:
                    error.refusal === 'name'
                        ? `${error.message}.`
                        : `"${pairing.to}" was not published as the new name of "${pairing.from}": one of the two notes changed. Look at them in the lists, and pair them again.`
            }
        }
    }
    if (selection.remove.includes(path)) {
        return {
            selection: { ...selection, remove: selection.remove.filter((one) => one !== path) },
            left: {
                path,
                text: `"${path}" was not removed from the site: it was renamed or removed meanwhile. Look at it in the lists, and mark it again if it should go.`
            }
        }
    }
    if (selection.hold.includes(path)) {
        return { selection: { ...selection, hold: selection.hold.filter((one) => one !== path) } }
    }
    return undefined
}

/** The error of a publication that the tool could not solve: plain words, and the technical text in the console (rule 23). */
function notPublished(error: Error, text: string): Error {
    console.warn(`Vault Publish: ${error.message}`)
    return new Error(text, { cause: error })
}

/**
 * The ticks that a rename took from the old path of a note (issue 223), kept
 * at the path of the note now until a check reads that path. Only a tick
 * that existed at the rename moves: a tick given later stays on its path.
 */
interface MovedTicks {
    /** Ticked to go online: a ticked candidate or moved note, or a changed note that the plan of the ticks updated. */
    readonly publish: boolean
    /** Unticked: held. */
    readonly hold: boolean
    /** Marked to leave the site. */
    readonly unpublish: boolean
    /** The published notes that a confirmed pairing names with this note. */
    readonly pairedWith: readonly string[]
    /** What the ticks meant at the path that the author ticked (issue 268, R172). */
    readonly kinds: TickKinds
}

/**
 * The selection of the ticks with the ticks that renames moved, at the
 * paths of their notes now (issue 223). A moved note whose update waits for
 * a tick of its own at the new path (R67) gets it.
 */
/** The selection with no note that the build cannot read: no tick, no pairing (issue 224). */
function withoutBlocked(selection: NormalSelection, blocked: ReadonlySet<string>): NormalSelection {
    if (blocked.size === 0) {
        return selection
    }
    return {
        ...selection,
        include: selection.include.filter((path) => !blocked.has(path)),
        pair: selection.pair.filter((pairing) => !blocked.has(pairing.to))
    }
}

function withMovedTicks(
    selection: NormalSelection,
    moved: ReadonlyMap<string, MovedTicks>
): NormalSelection {
    if (moved.size === 0) {
        return selection
    }
    const unique = (paths: readonly string[]): string[] => sortByCodePoint([...new Set(paths)])
    const entries = [...moved]
    return {
        accept: selection.accept,
        include: unique([
            ...selection.include,
            ...entries
                .filter(([, ticks]) => ticks.publish && ticks.pairedWith.length === 0)
                .map(([path]) => path)
        ]),
        hold: unique([
            ...selection.hold,
            ...entries.filter(([, t]) => t.hold).map(([path]) => path)
        ]),
        remove: unique([
            ...selection.remove,
            ...entries.filter(([, ticks]) => ticks.unpublish).map(([path]) => path)
        ]),
        pair: [
            ...selection.pair,
            ...entries.flatMap(([path, ticks]) =>
                ticks.pairedWith.map((from) => ({ from, to: path }))
            )
        ].sort((one, two) => compareCodePoints(one.from, two.from))
    }
}

/** What the author ticked, at the paths of the notes now (issue 223). */
function tickedOf(
    expected: PublicationPlan,
    selection: NormalSelection,
    moved: ReadonlyMap<string, MovedTicks>
): Ticked {
    return {
        notes: new Set([
            ...expected.publish,
            ...expected.update,
            ...[...moved].filter(([, ticks]) => ticks.publish).map(([path]) => path)
        ]),
        remove: new Set(selection.remove),
        pairs: new Set(selection.pair.map(pairKey))
    }
}

/** True when the plan publishes, updates, removes or pairs a note that the author ticked. */
function keepsATick(plan: PublicationPlan, ticked: Ticked): boolean {
    return (
        plan.publish.length + plan.update.length + plan.remove.length > 0 ||
        plan.move.some((move) => ticked.pairs.has(pairKey(move)))
    )
}

/**
 * The notes of the plan that the author did not tick: none may go (issue
 * 223). The forced removals keep their rule (rule 4), and a move of a rename
 * journal is no tick: every plan holds it.
 */
function untickedOf(plan: PublicationPlan, selection: NormalSelection, ticked: Ticked): string[] {
    const pairs = new Set(selection.pair.map(pairKey))
    return [
        ...[...plan.publish, ...plan.update].filter((path) => !ticked.notes.has(path)),
        ...plan.remove.filter((path) => !ticked.remove.has(path)),
        ...plan.move
            .filter((move) => pairs.has(pairKey(move)) && !ticked.pairs.has(pairKey(move)))
            .map((move) => move.to)
    ]
}

/** The choices with the ticks that renames moved to these paths (issue 223), for a check that read them. */
function withMovedChoices(choices: Choices, moved: ReadonlyMap<string, MovedTicks>): Choices {
    if (moved.size === 0) {
        return choices
    }
    const entries = [...moved]
    const unique = (paths: readonly string[]): string[] => [...new Set(paths)]
    return {
        ...choices,
        include: unique([
            ...choices.include,
            ...entries
                .filter(([, ticks]) => ticks.publish && ticks.pairedWith.length === 0)
                .map(([path]) => path)
        ]),
        hold: unique([...choices.hold, ...entries.filter(([, t]) => t.hold).map(([path]) => path)]),
        unpublish: unique([
            ...choices.unpublish,
            ...entries.filter(([, ticks]) => ticks.unpublish).map(([path]) => path)
        ]),
        pair: [
            ...choices.pair,
            ...entries.flatMap(([path, ticks]) =>
                ticks.pairedWith.map((from) => ({ from, to: path }))
            )
        ]
    }
}

export class PublicationCenter {
    #state: CenterState = { activity: 'idle', log: [], history: [], choices: NO_CHOICES }
    /** The history of the Log tab (issue 245, R181). */
    readonly #history: LogHistory
    /** Above 0 while a change of the history must not call the listeners: the change of the state that follows does. */
    #historyQuiet = 0
    /**
     * The group of the action whose run works now (issue 245): `#run` sets it
     * for its work, one activity at a time. A takedown during a refresh of the
     * lists takes it for its own work (`#sideGroup`).
     */
    #runGroup: ActionGroup | undefined
    #sideGroup: ActionGroup | undefined
    /** The group of the refresh of the lists after a run: the group of its run. */
    #refreshGroup: ActionGroup | undefined
    /** The group whose report is the report of the state: a later change of the report goes there too. */
    #reportGroup: ActionGroup | undefined
    /** The groups of the deploy that runs: its lines and its report go there. */
    #deployGroups: readonly ActionGroup[] = []
    /** The group of the deploy that the removals of a click hold. */
    #heldGroup: ActionGroup | undefined
    readonly #listeners = new Set<() => void>()
    /** The listeners of the events of the notes (issue 213). */
    readonly #noteListeners = new Set<(path: string) => void>()
    /** The notes that changed after the last check began. */
    #changed = new Set<string>()
    /**
     * The writes of the tool that are no edit: the size and the time of each
     * note after the last write of a run. An event of the note with that
     * size and time is that write, however many events it gives and however
     * late they come; any other event is an edit.
     */
    readonly #ownWrites = new Map<string, FileStat>()
    /** The edits that Obsidian reports while a refresh of the lists runs (R71). */
    #duringRefresh: NoteEvent[] | undefined
    /**
     * The ticks that renames moved since the last check (issue 223), by the
     * path of each note now: the click publishes them there, and the check
     * that reads that path puts them into the choices.
     */
    #moved = new Map<string, MovedTicks>()
    /** The old paths that renames took a tick from since the last check: no line says that they are gone. */
    #movedFrom = new Set<string>()
    /**
     * The takedowns that started while the current refresh of the lists
     * runs (issue 111): the refresh returns only after them. `undefined`
     * when no refresh runs.
     */
    #duringRefreshRuns: Promise<void>[] | undefined
    /** The takedowns that wait for the end of an activity: a refresh that starts wakes them. */
    #waitingTakedowns: (() => void)[] = []
    /** The last takedown that runs during a refresh: one takedown at a time holds the copy. */
    #refreshTakedown: Promise<void> = Promise.resolve()
    /** The notes whose state property the run wrote: the refresh after the run is owed (R84). */
    #owed: readonly PropertyWrite[] | undefined
    /** What the check after a run read, while a refresh after the run is owed. */
    #seen: SeenNotes | undefined
    /** True when the current run wrote the state property of a note (R131). */
    #propertyWritten = false
    /** The edits that Obsidian reports while a run that writes into the notes runs: judged after the run recorded its writes. */
    #duringRun: NoteEvent[] | undefined
    /** The activity that runs now, so that a takedown can wait for its end. */
    #current: Promise<void> = Promise.resolve()
    /** The check that the author or a command asked and that runs now: a second request joins it (issue 149). */
    #checking: Promise<RunResult> | undefined
    /** The cancel of the background retry that waits (issue 219). */
    #retry: (() => void) | undefined
    /** True during a background retry: it writes no line in the log, but its success. */
    #quiet = false
    /** True once the plugin unloads: nothing is scheduled any more (issue 219). */
    #stopped = false
    /** The ticks of the first busy answer since the note types were last ready (issue 219). */
    #busySince: number | undefined
    /** Ends the wait of a publication for the index of Obsidian, at the unload. */
    #wake: (() => void) | undefined
    /**
     * The run of this load whose push had no known result (issue 224): its
     * kind, the entry of a takedown in the marker, and the report of a
     * publication, until `#settleUnknown` knows.
     */
    #unknown:
        | {
              readonly run: Exclude<PushedRun, 'change'>
              readonly entry?: { readonly marker: TakedownMarker; readonly id: string }
              readonly report?: PublicationReport
          }
        | undefined
    /** The tick of the last count of a step that the state got (`PROGRESS_INTERVAL`). */
    #progressAt = 0
    /** False after a run changed the copy, until the next check: the queue is old then. */
    #fresh = false
    /**
     * Called when the push of the run that works now arrived (issue 231): it
     * starts the deploy at once. Set by `#pushing` only, so no other push
     * (an edit of the guards) starts a deploy.
     */
    #onPush: (() => void) | undefined
    /** True when the deploy of the run that works now started at its push: its end asks for no other one. */
    #pushDeployed = false
    /** True when the author asked to stop the deploy that runs. */
    #stopRequested = false
    /** True when a deploy that an earlier load started runs and the center follows its progress file (issue 231). */
    #following = false
    /** Ends when the center stops following the deploy of an earlier load: the deploys of this load wait for it. */
    #followed: Promise<void> | undefined
    #endFollowed: (() => void) | undefined
    /** The check of a deploy of an earlier load after a reload, while it runs: a deploy asked meanwhile waits for it. */
    #resuming: Promise<void> | undefined
    /** The pushes of this load, counted (issue 231): a deploy holds the pushes before its start. */
    #pushes = 0
    /** The push of the rows of "This publication": they turn online with a deploy that holds it. */
    #rowsPush: number | undefined
    /** The cancel of the next read of the progress file. */
    #pollCancel: (() => void) | undefined
    /** The deploy that runs now. */
    #deploying: Promise<Deployment> | undefined
    /** The stop of the deploy that runs now. */
    #stopDeploy: AbortController | undefined
    /** Stops the refresh of the lists after a run, while it runs (issue 231). */
    #stopRefresh: AbortController | undefined
    /**
     * True when a takedown wrote the state property while a refresh ran: that
     * refresh does not cover it, so the mark stays set and the next refresh
     * after a run asks every note (review of issue 231).
     */
    #takedownInRefresh = false
    /** When the view last heard of the progress of the refresh: it is told a few times a second. */
    #refreshTold = Number.NEGATIVE_INFINITY
    /** True when the call of an agent that runs failed after its push. */
    readonly #served = { pushed: false }
    /** The deploy that waits for the end of the current one: one for every push that came meanwhile. */
    #pendingDeploy: PendingDeploy | undefined
    /** True when the author cancelled the publication that runs, before its push (issue 224). */
    #cancelAsked = false
    /**
     * True once the publication part of the click pushed (not its removals):
     * Cancel then stops its deploy (issue 224).
     */
    #clickPushed = false
    /** True while a push of the click is on its way: a Cancel then stops the deploy that follows it. */
    #pushInFlight = false
    /** True once the removals of the click pushed. */
    #removalPushed = false
    /** True when Cancel came while a push was on its way. */
    #stopAfterPush = false
    /**
     * The rows that the author changed while a publication ran: a
     * publication of only those follows it, when one is still ticked (issue
     * 224).
     */
    #runTicks: ChangedTicks = NO_CHANGED_TICKS
    /** True while the removals of a click run: the deploy of their push waits (issue 224). */
    #holdingDeploys = false
    /** The deploy that the removals of a click held, for the push of its publication. */
    #heldDeploy: DeployKind | undefined
    /** The plan of the last queue and choices: a render asks for it more than one time. */
    #counted:
        | {
              queue: PublicationQueue
              choices: Choices
              edits: readonly EditEvent[] | undefined
              plan: PublicationPlan
          }
        | undefined

    /**
     * The results of the pushes of the run that works now (issue 232, S4):
     * the lists take them at its end, with no check. `unknown` when a push
     * of the run has no report: the run checks at its end, as before.
     */
    #pushResults: PushResult[] | 'unknown' | undefined
    /** True when a quiet check is owed: after a deploy, or after a quiet check that an action stopped (issue 232, S4). */
    #checkOwed = false
    /** The quiet check that runs now, with its stop. */
    #quietCheck: { readonly stop: AbortController; readonly done: Promise<void> } | undefined
    /** True when the vault statistics are owed: after a deploy, or after a background run that an action stopped (issue 58). */
    #statsOwed = false
    /** The command "Update the stats now" while it waits or runs: no background run starts then. */
    #statsCommand: Promise<StatsOutcome> | undefined
    /** The number of stops of the stats asked by an action of the author, the deploys and the unload. */
    #statsStops = 0
    /** The end of a run of the vault statistics that was stopped: no run starts before it (its git). */
    #statsEnding: Promise<void> | undefined
    /** The write of `stats.json` that runs, if one runs: a publication reads the file after its end. */
    #statsWriting: Promise<void> | undefined
    /** The computation of the vault statistics that runs now: in the background after a deploy, or for the command. */
    #stats:
        | {
              readonly stop: AbortController
              readonly done: Promise<StatsOutcome>
              readonly background: boolean
          }
        | undefined

    /**
     * The index of facts of the vault (issue 232, item 4b), once a check
     * filled it or a click read it from the device. The events of Obsidian
     * keep it up to date, one at a time.
     */
    #index: Promise<FactIndex | undefined> | undefined
    /** The index of facts once it loaded, for the filter chips of the view (issue 248). */
    #loadedNow: FactIndex | undefined
    /**
     * The note types that the Starter Kit gave for notes that the index has no
     * type for, in memory (issue 248); `null` for a note with no type or a
     * question that failed. The next check forgets them.
     */
    readonly #askedTypes = new Map<string, NoteType | null>()
    /** Counts the checks: an answer of the Starter Kit from an older one is dropped (issue 248). */
    #typeGeneration = 0
    /** The last change of the index from an event: the next one waits for it. */
    #indexEvents: Promise<void> = Promise.resolve()

    constructor(private readonly host: CenterHost) {
        const kept = host.history
        this.#history = new LogHistory({
            ...(kept?.storage === undefined ? {} : { storage: kept.storage }),
            ...(kept?.limit === undefined ? {} : { limit: kept.limit }),
            changed: () => {
                if (this.#historyQuiet === 0) {
                    this.#set({})
                }
            },
            // A group that a limit removes goes as a removal does: its line in Publish too.
            removed: (groups) => {
                for (const group of groups) {
                    this.#closeShown(group)
                }
            }
        })
        this.#state = { ...this.#state, history: this.#history.groups }
    }

    /** A change of the history whose listeners the next change of the state calls. */
    #quietly(change: () => void): void {
        this.#historyQuiet += 1
        try {
            change()
        } finally {
            this.#historyQuiet -= 1
        }
    }

    /** The group of the work that runs now, if an action started it. */
    #currentGroup(): ActionGroup | undefined {
        return this.#sideGroup ?? this.#runGroup
    }

    /**
     * The group of an action that the author or an agent starts (issue 245),
     * held once: the caller releases it. It comes into the history with its
     * first line or report: an action that says nothing adds none.
     */
    #start(kind: GroupKind, title: string, by: StartedBy): ActionGroup {
        return this.#history.start(
            { kind, by, title: by === 'agent' ? `${title}, started by an agent` : title },
            () => canonicalTime(this.host.now())
        )
    }

    /**
     * The one place that opens and closes the group of a started action
     * (issue 245): what runs inside it (its check, its deploy, its refresh of
     * the lists, a follow-up) writes into this group, and an action inside
     * another adds none. The group ends when the last of them ends. Every
     * action ends with at least one line (decision 5 of issue 245).
     */
    async #action<T>(
        kind: GroupKind,
        title: string,
        by: StartedBy,
        body: (group: ActionGroup) => Promise<T>
    ): Promise<T> {
        const group = this.#start(kind, title, by)
        try {
            return await body(group)
        } finally {
            if (!group.came()) {
                this.#logTo(group, NOTHING_TO_REPORT)
            }
            group.release()
        }
    }

    /**
     * The review before a dialog of the author (issue 245): the first half of
     * an action. Its group comes only with a refusal or a failure; else the
     * change or the cancel that follows the dialog is the group.
     */
    async #review<T>(
        kind: GroupKind,
        title: string,
        body: (group: ActionGroup) => Promise<T>
    ): Promise<T> {
        const group = this.#start(kind, title, 'author')
        try {
            return await body(group)
        } finally {
            group.release()
        }
    }

    /**
     * The author cancelled the dialog of a review (issue 245): nothing
     * changed, and the log says so, in the group of the action that he
     * started.
     */
    reviewCancelled(review: StoreSettingReview | ProposalReview | ExclusionReview): void {
        const title =
            'proposal' in review
                ? CONFIRM_TITLES.Confirm
                : 'paths' in review
                  ? exclusionTitle(review.action, review.paths)
                  : SETTING_TITLE
        const group = this.#start('setting', title, 'author')
        this.#logTo(group, REVIEW_CANCELLED)
        group.release()
    }

    /**
     * Removes one group of the log (issue 245). False when its action still
     * runs. The group of the last run takes its line in Publish with it, as
     * the close of its report did (issue 265).
     */
    removeLogGroup(id: number): boolean {
        const group = this.#state.history.find((one) => one.id === id)
        if (!this.#history.remove(id)) {
            return false
        }
        this.#closeShown(group)
        return true
    }

    /** Removes every group of the log, but the groups of the actions that still run (issue 245). */
    clearLog(): void {
        const before = this.#state.history
        this.#history.clear()
        const kept = new Set(this.#history.groups.map((group) => group.id))
        for (const group of before) {
            if (!kept.has(group.id)) {
                this.#closeShown(group)
            }
        }
    }

    /** Closes the report and the deploy of the state that a removed group showed. */
    #closeShown(group: LogGroup | undefined): void {
        const { report, deployment } = this.#state
        if (group?.report !== undefined && group.report === report) {
            this.closeReport()
        }
        if (
            group?.deploy !== undefined &&
            deployment?.running === false &&
            group.deploy === deployment.report
        ) {
            this.closeDeployment()
        }
    }

    /** The setting "Actions kept in the log" changed: a lower limit removes the oldest groups at once. */
    logLimitChanged(): void {
        this.#history.trim()
    }

    get state(): CenterState {
        return this.#state
    }

    /**
     * Tells the listener the path of each event of a note that Obsidian
     * reports (the same events as `noteChanged`), until the returned function
     * is called. The view reads the open changes of a note again with it
     * (issue 213).
     */
    onNoteChanged(listener: (path: string) => void): () => void {
        this.#noteListeners.add(listener)
        return () => this.#noteListeners.delete(listener)
    }

    /** Calls the listener after each change of the state. The result removes it. */
    subscribe(listener: () => void): () => void {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }

    #set(change: Partial<CenterState>): void {
        if (change.queue !== undefined) {
            this.#askedTypes.clear()
            this.#typeGeneration += 1
        }
        // A report of a new run replaces the last one, with its time and its line (issue 265).
        // The refresh after the run and the removals of the same click keep the same run.
        if (change.report !== undefined && change.report.report !== this.#state.report?.report) {
            const lastRun = nextRun(
                undefined,
                'new',
                () => canonicalTime(this.host.now()),
                this.#runDeployed
            )
            change = { ...change, ...(lastRun === undefined ? {} : { lastRun }) }
            // The group of the run that made it keeps it (issue 245).
            this.#reportGroup = this.#currentGroup()
        }
        const report = change.report
        if (report !== undefined) {
            this.#quietly(() => {
                this.#reportGroup?.report(report)
            })
        }
        this.#state = { ...this.#state, ...change, history: this.#history.groups }
        for (const listener of this.#listeners) {
            listener()
        }
    }

    /** True when a deploy started since the run began: its result is the one of this run (issue 265). */
    #runDeployed = false

    /** The one place that changes the last run, other than the arrival of a report (issue 265). */
    #markRun(mark: RunMark): void {
        // No run, nothing to mark: no change of the state, no call of the listeners.
        if (this.#state.lastRun === undefined && mark !== 'new') {
            return
        }
        const lastRun = nextRun(
            this.#state.lastRun,
            mark,
            () => canonicalTime(this.host.now()),
            this.#runDeployed
        )
        if (lastRun === undefined) {
            this.#drop('lastRun')
        } else {
            this.#set({ lastRun })
        }
    }

    /** A line of the log, into the group of the work that runs now (issue 245). */
    #log(text: string, time: Date = this.host.now()): void {
        this.#logTo(this.#currentGroup(), text, time)
    }

    /**
     * A line of the log into these groups. A line of no group (what the
     * center does by itself) stays out of the history.
     */
    #logTo(
        groups: ActionGroup | readonly ActionGroup[] | undefined,
        text: string,
        time: Date = this.host.now()
    ): void {
        const line = { time: canonicalTime(time), text }
        this.#quietly(() => {
            for (const group of groups === undefined ? [] : 'line' in groups ? [groups] : groups) {
                group.line(line)
            }
        })
        this.#set({ log: [...this.#state.log, line].slice(-LOG_LINES) })
    }

    /** Changes the choices of the author. Before the first check, nothing can be chosen. */
    choose(change: (queue: PublicationQueue, choices: Choices) => Choices): void {
        const { queue } = this.#state
        if (queue !== undefined) {
            const before = this.#state.choices
            const after = change(queue, before)
            // The lists never lock (issue 224): a row changed during a
            // publication goes out in the publication that follows it by
            // itself, alone.
            if (this.#state.activity === 'publishing') {
                this.#runTicks = changedTicks(before, after, this.#runTicks)
            }
            this.#set({ choices: after })
        }
    }

    /** The plan of the choices, from the last queue: what the publish button states. */
    plan(): PublicationPlan | undefined {
        const { queue, choices, edits, guardedEntries, openHashes } = this.#state
        if (queue === undefined) {
            return undefined
        }
        // The edits and the guarded entries come with the queue, from one check.
        if (
            this.#counted?.queue !== queue ||
            this.#counted.choices !== choices ||
            this.#counted.edits !== edits
        ) {
            this.#counted = {
                queue,
                choices,
                edits,
                plan: planOfChoices(queue, choices, edits ?? [], guardedEntries ?? [], openHashes)
            }
        }
        return this.#counted.plan
    }

    /** The label of the publish button. */
    label(): string {
        const counted = this.plan()
        const { queue, choices } = this.#state
        return counted === undefined || queue === undefined
            ? 'Check first'
            : labelOf(counted, removalsOf(queue, choices))
    }

    /**
     * A note was edited, made or renamed in the vault after the check, with
     * its size and its time after the event (as `stat` of the host reads
     * them). It calls no listener: Obsidian reports every file at its start,
     * and every write of the state property after a publication. An event
     * whose note has the size and the time of the last write of a run is
     * that write, no edit.
     */
    noteChanged(path: string, stat?: FileStat): void {
        // The open changes of the note are read again (issue 213).
        for (const listener of this.#noteListeners) {
            listener(path)
        }
        // A note whose property changed is read by the guard again (issue 225).
        if (this.#guardReads.delete(path) && hasFalseForm(this.host.noteProperties?.(path))) {
            void this.readGuard(path)
        }
        // The box of a note whose properties were fixed comes back at once (issue 224).
        void this.#recheckProperties(path)
        // The index of facts reads the note again (issue 232).
        // Its file record comes from the disk, as a check records it (R121);
        // an event with no stat (a rename) is read the same way.
        this.#reread(path, stat)
        // While the lists are refreshed, the events wait: after the refresh,
        // one event of each write that it reports is that write.
        if (this.#duringRefresh !== undefined) {
            this.#duringRefresh.push({ path, stat })
            return
        }
        // While a run that writes into the notes runs, the events wait too:
        // Obsidian reports a write before the run can record it.
        if (this.#duringRun !== undefined) {
            this.#duringRun.push({ path, stat })
            return
        }
        if (!this.#isOwnWrite(path, stat)) {
            this.#changed.add(path)
        }
    }

    /** The index of facts reads the note again, from the disk, after the events before it. */
    #reread(path: string, stat?: FileStat): void {
        this.#indexEvent(async (index) => {
            const vault = this.host.device().vault
            const recorded = (await vault.stat?.(path)) ?? stat
            const text = recorded === undefined ? undefined : await vault.read(path)
            if (recorded === undefined || text === undefined) {
                index.deleted(path)
            } else {
                index.changed(path, recorded, text)
            }
        })
    }

    /**
     * True when the note has the size and the time of the last write of a
     * run: the event is that write. Another size or time is an edit, and the
     * write is forgotten.
     */
    #isOwnWrite(path: string, stat: FileStat | undefined): boolean {
        const own = this.#ownWrites.get(path)
        if (own === undefined) {
            return false
        }
        if (stat !== undefined && stat.size === own.size && stat.mtime === own.mtime) {
            return true
        }
        this.#ownWrites.delete(path)
        return false
    }

    /**
     * Obsidian renamed a note from one vault path to another (issue 223): a
     * tick of the note follows it to its new path. The click publishes the
     * note there, and the next check keeps the tick at the new path; a note
     * that was online becomes a move, through the rename journal.
     */
    noteRenamed(from: string, to: string): void {
        if (from === to) {
            return
        }
        this.#indexEvent((index) => {
            index.renamed(from, to)
        })
        const before = this.#moved.get(from)
        this.#moved.delete(from)
        const { choices } = this.#state
        const pairs = choices.pair.filter((one) => one.to === from)
        // A changed note that the plan of the ticks updates by default.
        const updated = pairs.length === 0 && this.plan()?.update.includes(from) === true
        const ticks: MovedTicks = {
            publish: before?.publish === true || choices.include.includes(from) || updated,
            hold: before?.hold === true || choices.hold.includes(from),
            unpublish: before?.unpublish === true || choices.unpublish.includes(from),
            pairedWith: [...(before?.pairedWith ?? []), ...pairs.map((one) => one.from)],
            kinds: before?.kinds ?? tickKindOf(this.#state.queue, from)
        }
        if (!ticks.publish && !ticks.hold && !ticks.unpublish && ticks.pairedWith.length === 0) {
            return
        }
        this.#moved.set(to, ticks)
        this.#movedFrom.add(from)
        // The ticks leave the old path at once: a note made there later, and
        // a tick given there later, are another note and another tick. The
        // default tick of a changed note leaves through a hold.
        this.#set({
            choices: {
                ...choices,
                include: choices.include.filter((path) => path !== from),
                hold: [...choices.hold.filter((path) => path !== from), ...(updated ? [from] : [])],
                unpublish: choices.unpublish.filter((path) => path !== from),
                pair: choices.pair.filter((one) => one.to !== from)
            }
        })
    }

    /** Obsidian deleted the note at this vault path: the index of facts forgets it (issue 232). */
    noteDeleted(path: string): void {
        this.#indexEvent((index) => {
            index.deleted(path)
        })
    }

    /**
     * Applies an event of Obsidian to the index of facts, after the events
     * before it, when the device keeps one. An event that fails changes
     * nothing more: the click reads a note whose size or time is not the
     * one of the index.
     */
    #indexEvent(change: (index: FactIndex) => void | Promise<void>): void {
        this.#indexEvents = this.#indexEvents.then(async () => {
            try {
                const index = await this.#loadedIndex()
                if (index !== undefined) {
                    await change(index)
                }
            } catch (error) {
                console.warn(
                    `Vault Publish: the index of the notes was not updated: ${messageOf(error)}`
                )
            }
        })
    }

    /**
     * The note type of a published note, from the index of facts (issue 248):
     * no file is read. `undefined` for a note with no type, a note that was
     * never published, or before the first check.
     */
    noteTypeOf(path: string): NoteType | undefined {
        return this.#loadedNow?.noteType(path) ?? this.#askedTypes.get(path) ?? undefined
    }

    /**
     * The note types that the notes of the last check have, each with its
     * number of notes, sorted by display name (R176): from the types that the
     * check kept in the index of facts (every note when the list of excluded
     * types is not empty, the published notes else) and the types asked since
     * for the new notes (`askNoteTypes`). No question is asked here.
     */
    noteTypeCounts(): { type: NoteType; count: number }[] {
        const counts = new Map<string, { type: NoteType; count: number }>()
        const add = (type: NoteType): void => {
            const known = counts.get(type.name)
            if (known === undefined) {
                counts.set(type.name, { type, count: 1 })
            } else {
                known.count += 1
            }
        }
        for (const type of this.#loadedNow?.noteTypesOfNotes() ?? []) {
            add(type)
        }
        for (const [path, type] of this.#askedTypes) {
            if (type !== null && this.#loadedNow?.knowsNoteType(path) !== true) {
                add(type)
            }
        }
        return [...counts.values()].sort((one, two) =>
            compareCodePoints(one.type.displayName, two.type.displayName)
        )
    }

    /** The display name of a note type that the last check knows, else its name (R176). */
    noteTypeDisplayName(name: string): string {
        return this.noteTypeCounts().find((one) => one.type.name === name)?.type.displayName ?? name
    }

    /** The note types that the index of facts holds, sorted by display name (issue 248). */
    noteTypeList(): NoteType[] {
        const types = new Map(
            (this.#loadedNow?.noteTypeList() ?? []).map((type) => [type.name, type])
        )
        for (const type of this.#askedTypes.values()) {
            if (type !== null && !types.has(type.name)) {
                types.set(type.name, type)
            }
        }
        return [...types.values()].sort((one, two) =>
            compareCodePoints(one.displayName, two.displayName)
        )
    }

    /**
     * Asks the Starter Kit, in one question, for the type of the notes that
     * the index has no type for and that were not asked since the last check
     * (issue 248): the new notes. Memory only, no file read. Without the
     * Starter Kit, or when it fails, the notes keep no type and nothing is
     * said (rule 23). The view is told when answers arrive.
     */
    async askNoteTypes(paths: readonly string[]): Promise<void> {
        const wanted = paths.filter(
            (path) => !this.#askedTypes.has(path) && this.#loadedNow?.knowsNoteType(path) !== true
        )
        if (wanted.length === 0) {
            return
        }
        // Marked first: a second call while the question runs does not ask again.
        for (const path of wanted) {
            this.#askedTypes.set(path, null)
        }
        const generation = this.#typeGeneration
        let answered: Map<string, NoteType>
        try {
            answered = await noteTypesOf(this.host.device().noteTypes, wanted)
        } catch (error) {
            console.warn(`Vault Publish: no note types for the filter: ${messageOf(error)}`)
            // A later render asks again (once per render): the Starter Kit can come back.
            if (generation === this.#typeGeneration) {
                for (const path of wanted) {
                    if (this.#askedTypes.get(path) === null) {
                        this.#askedTypes.delete(path)
                    }
                }
            }
            return
        }
        // The answer of a check that is over is no answer for the new lists.
        if (generation !== this.#typeGeneration) {
            return
        }
        for (const [path, type] of answered) {
            this.#askedTypes.set(path, type)
        }
        if (answered.size > 0) {
            this.#set({})
        }
    }

    /** The index of facts of the device, read once from the copy (issue 232), or `undefined` when the device keeps none. */
    #loadedIndex(): Promise<FactIndex | undefined> {
        this.#index ??= (async () => {
            try {
                const device = this.host.device()
                return device.vaultLocation === undefined
                    ? undefined
                    : await FactIndex.load(device.local, device.vaultLocation)
            } catch {
                return undefined
            }
        })()
        // A device with no settings yet gets its index at the next call.
        void this.#index.then((index) => {
            if (index === undefined) {
                this.#index = undefined
            }
            this.#loadedNow = index
        })
        return this.#index
    }

    /**
     * Obsidian renamed or deleted the file at this Obsidian path: the names of
     * the last check no longer hold it, in both directions (issue 114).
     */
    forgetObsidianPath(path: string): void {
        const { obsidianNames } = this.#state
        const names = forgetPath(obsidianNames, path)
        if (names !== obsidianNames && names !== undefined) {
            this.#set({ obsidianNames: names })
        }
    }

    /** The path of a note in the content store: a note that a move of the queue moved is there at its old path. */
    storePathOf(path: string): string {
        const moves = [...(this.#state.queue?.renamed ?? []), ...this.#state.choices.pair]
        return moves.find((move) => move.to === path)?.from ?? path
    }

    /** Records the size and the time of each note that a run wrote, before the check after the run. */
    async #wrote(paths: Iterable<string>): Promise<void> {
        for (const path of paths) {
            const stat = await this.host.stat?.(path).catch(() => undefined)
            if (stat === undefined) {
                this.#ownWrites.delete(path)
            } else {
                this.#ownWrites.set(path, stat)
            }
        }
    }

    /**
     * The device of the host, whose refresh of the frozen lists (PUB-35, R71)
     * counts its writes as writes of the tool, not as edits: else a note with
     * a list would show as edited since the check. The events
     * of a refresh wait for its end: then the size and the time of each note
     * that it wrote are recorded, one event of each write that it reports is
     * that write, an event of a note as the last write of a run left it is
     * that write too, and every other event is an edit.
     */
    #device(): Device {
        const device = this.#plainDevice()
        const { store } = device
        // The push is the moment of the publication (issue 231): the deploy
        // starts there, while the rest of the run goes on.
        return {
            ...device,
            store: {
                ...store,
                commitAndPush: async (...args) => {
                    // A Cancel before the push (issue 224): nothing leaves the
                    // vault, and the run puts the copy back.
                    if (this.#cancelAsked) {
                        throw new Error('the author cancelled the publication before its push')
                    }
                    this.#pushInFlight = true
                    if (this.#onPush !== undefined) {
                        this.#set({ step: 'pushing' })
                    }
                    try {
                        await store.commitAndPush(...args)
                    } finally {
                        this.#pushInFlight = false
                    }
                    // The push of the removals of a click is not the push of
                    // its publication part, which Cancel can still keep.
                    if (this.#holdingDeploys) {
                        this.#removalPushed = true
                    } else {
                        this.#clickPushed = true
                    }
                    this.#pushes += 1
                    if (this.#onPush === undefined) {
                        this.#pushedOutsideRun()
                    } else {
                        this.#onPush()
                    }
                    // A Cancel that came during the push stops the deploy of it.
                    if (this.#stopAfterPush) {
                        this.#stopAfterPush = false
                        this.#log(CANCEL_TOO_LATE)
                        this.stopDeploy()
                    }
                }
            }
        }
    }

    /**
     * A push that is no publication (an edit of the guards, a confirmation)
     * while a deploy runs: the deploy builds the commit before it, so one
     * more deploy follows, with the kind of a takedown that waits.
     */
    #pushedOutsideRun(): void {
        if (this.#busy() === undefined) {
            return
        }
        void this.#deploy(
            { push: 'ok', takedown: this.#state.takedownWaits === true },
            this.#currentGroup()
        )
    }

    #plainDevice(): Device {
        const given = this.host.device()
        const seen = this.#seen
        const seeing =
            seen === undefined ? given : { ...given, vault: seeingVault(given.vault, seen) }
        const stats = this.host.stats
        // The stats file of the plugin, which a publication seals (issue 58, R166).
        const device: Device =
            stats === undefined
                ? seeing
                : {
                      ...seeing,
                      stats: async () => {
                          // A run of the stats that the publication stopped
                          // can be in its write: the file is read after the
                          // end of that write, never half written. A click
                          // never waits for the rest of a run.
                          await this.#statsWriting?.catch(() => undefined)
                          return await statsToSeal(stats)
                      }
                  }
        const { lists } = device
        if (lists === undefined) {
            return device
        }
        return {
            ...device,
            lists: {
                refresh: async (paths, moment, options) => {
                    const waiting: NoteEvent[] = []
                    this.#duringRefresh = waiting
                    // A takedown never waits for a refresh (issue 111): it
                    // touches no list, and a plan that it makes stale is
                    // refused at its publication.
                    const runs: Promise<void>[] = []
                    this.#duringRefreshRuns = runs
                    for (const wake of this.#waitingTakedowns.splice(0)) {
                        wake()
                    }
                    let result: RefreshResult | undefined
                    try {
                        result = await lists.refresh(paths, moment, options)
                        return result
                    } finally {
                        // The refresh returns after the takedowns that started
                        // during it: the plan is then computed on their copy,
                        // and their writes are recorded before the events are
                        // judged.
                        this.#duringRefreshRuns = undefined
                        await Promise.allSettled(runs)
                        const writes = new Map(result?.written ?? [])
                        // One event for each write of the refresh is that
                        // write; any other event is an edit, unless the note
                        // is as the last write of a run left it.
                        const settle = (events: readonly NoteEvent[]): void => {
                            for (const { path, stat } of events) {
                                const left = writes.get(path) ?? 0
                                if (left > 0) {
                                    writes.set(path, left - 1)
                                } else if (!this.#isOwnWrite(path, stat)) {
                                    this.#changed.add(path)
                                }
                            }
                        }
                        // The events of the refresh are judged before its
                        // writes are recorded: an edit during the refresh is
                        // never taken for its write.
                        settle(waiting.splice(0))
                        await this.#wrote(writes.keys())
                        // The events that came while the notes were read.
                        settle(waiting.splice(0))
                        this.#duringRefresh = undefined
                        if (result !== undefined && result.written.size > 0) {
                            this.#log(
                                `Lists refreshed by the Dataview Serializer: ${[...result.written.keys()].map((path) => `"${path}"`).join(', ')}`
                            )
                        }
                    }
                }
            }
        }
    }

    /**
     * Logs the notes of a plan whose lists were not refreshed, the notes with a
     * live query (R71, REN-14) and the notes held for the size limit of an
     * attachment (issue 72).
     */
    #logLists(stored: StoredPlan): void {
        if (stored.listsNotRefreshed.length > 0) {
            this.#log(
                `Lists not refreshed, published as they are in the note now: ${stored.listsNotRefreshedReasons.map((one) => `"${one.path}": ${one.reason}`).join('; ')}`
            )
        }
        if (stored.configurationChanged) {
            this.#log(configurationChangeText(stored.configurationFolders))
        }
        if (stored.liveQueries.length > 0) {
            this.#log(
                `Live query blocks, not on the page: ${stored.liveQueries.map((path) => `"${path}"`).join(', ')}`
            )
        }
        // One line per note and file above the size limit (issue 72).
        for (const item of stored.tooLarge) {
            this.#log(
                `Held, above the size limit of an attachment: "${item.path}" links "${item.file}" (${String(item.size)} bytes)`
            )
        }
    }

    /**
     * Reads the mark of an owed refresh and sets it, before a publication or
     * a takedown (R131). A mark that cannot be read counts as set: the rule
     * fails to the side of a refresh.
     */
    #markRefreshOwed(): RefreshOwed {
        const mark = this.host.owedRefresh
        if (mark === undefined) {
            return false
        }
        let before: RefreshOwed = true
        try {
            before = mark.load()
            mark.save(true)
        } catch (error) {
            this.#log(
                `The mark of an owed refresh of the lists could not be kept: ${messageOf(error)}`
            )
        }
        return before
    }

    /** Keeps the mark of an owed refresh as it is now: nothing, every note, or these notes (issue 231). */
    #keepOwed(owed: RefreshOwed): void {
        try {
            this.host.owedRefresh?.save(owed)
        } catch (error) {
            this.#log(
                `The mark of an owed refresh of the lists could not be kept: ${messageOf(error)}`
            )
        }
    }

    /** Shows the progress of the refresh of the lists, at most a few times a second (issue 231). */
    #refreshProgress(progress: RefreshProgress): void {
        const { refreshing } = this.#state
        const now = performance.now()
        if (
            refreshing === undefined ||
            (now - this.#refreshTold < 250 && progress.done < progress.total)
        ) {
            return
        }
        this.#refreshTold = now
        this.#set({
            refreshing: {
                ...refreshing,
                notes: progress.notes,
                pass: progress.pass,
                // The first pass counts against the notes of the call; a later pass shows no count.
                ...(progress.pass === 1 ? { done: progress.done } : {})
            }
        })
    }

    /**
     * Stops the refresh of the lists after a run (issue 231): no new note
     * starts, and the notes that it did not reach stay in the mark of an owed
     * refresh, so the next run goes on from there. False when none runs.
     */
    stopRefresh(): boolean {
        const stop = this.#stopRefresh
        if (stop === undefined || stop.signal.aborted) {
            return false
        }
        this.#logTo(this.#refreshGroup, 'Update of the lists stopped by the author')
        stop.abort()
        return true
    }

    /** Records that the run wrote the state property of these notes: the refresh after the run is owed (R84). */
    #oweRefresh(device: Device, set: readonly string[], removed: readonly string[]): void {
        // The mark of an owed refresh stays set when the run wrote the property (R131).
        if (set.length > 0 || removed.length > 0) {
            this.#propertyWritten = true
        }
        // Without a serializer, no refresh is owed.
        if (device.lists === undefined) {
            return
        }
        this.#owed = [
            ...set.map((path) => ({ path, published: true })),
            ...removed.map((path) => ({ path, published: false }))
        ]
    }

    /**
     * Refreshes the frozen lists that read the state property, after a
     * publication, an unpublish or a takedown and the check after it (R84).
     * The report and the log of the run are already there: a restart during
     * the refresh leaves the mark of an owed refresh set (R131), so the next
     * refresh asks every note again. It first waits until Obsidian read
     * the new property of each note that the run wrote, at most
     * `INDEX_LIMIT`. The run is done: a refresh that fails is logged and
     * reported, and fails nothing. The device is the one of `#device`, so
     * the writes of the refresh are no edits and the log names them.
     */
    async #refreshAfter(
        written: readonly PropertyWrite[],
        seen: SeenNotes | undefined,
        owed: RefreshOwed
    ): Promise<void> {
        // A takedown during an earlier refresh is covered now: every note is asked.
        const asked: RefreshOwed = this.#takedownInRefresh ? true : owed
        this.#takedownInRefresh = false
        // The view shows the refresh while it runs, with its progress (issue 154, issue 231).
        this.#set({ refreshing: { startedAt: this.host.now() } })
        const stop = new AbortController()
        this.#stopRefresh = stop
        let lists: ListsAfterRun
        try {
            lists = await this.#refreshOnce(written, seen, asked, stop.signal)
        } catch (error) {
            // Nothing of the refresh fails the run, which is done.
            console.warn(`Vault Publish: the refresh after the run failed: ${messageOf(error)}`)
            const message = 'the update of the lists stopped on an error: they stay as they are'
            this.#logTo(this.#refreshGroup, `Lists not refreshed after the run: ${message}`)
            lists = { listsRefreshed: [], refreshProblems: [{ path: '', message }] }
        } finally {
            this.#stopRefresh = undefined
        }
        // The refresh always ends with its result in the report (issue 154).
        const { refreshing: _ended, ...rest } = this.#state
        this.#state = rest
        const { report } = this.#state
        this.#set(report === undefined ? {} : { report: { ...report, lists } })
        // The notes that the refresh wrote differ from their published text
        // now: a check shows them in their list, so the next click publishes
        // what the author sees (R140, issue 224): the lists take them at once,
        // and the quiet check follows, at the end of the refresh or after the
        // deploy that runs (issue 232, S4).
        if (lists.listsRefreshed.length > 0) {
            const { queue } = this.#state
            if (queue !== undefined) {
                const next = queueAfterRefresh(queue, lists.listsRefreshed)
                this.#set({ queue: next, choices: reconcile(next, this.#state.choices) })
            }
            this.#checkOwed = true
        }
    }

    async #refreshOnce(
        written: readonly PropertyWrite[],
        seen: SeenNotes | undefined,
        owed: RefreshOwed,
        signal: AbortSignal
    ): Promise<ListsAfterRun> {
        let device: Device
        try {
            device = this.#device()
        } catch (error) {
            // Rule 23: a plain line; the detail goes to the console.
            console.warn(
                `Vault Publish: the refresh after the run could not start: ${error instanceof Error ? error.message : String(error)}`
            )
            const message = 'the update of the lists could not start: they stay as they are'
            this.#logTo(this.#refreshGroup, `Lists not refreshed after the run: ${message}`)
            return { listsRefreshed: [], refreshProblems: [{ path: '', message }] }
        }
        if (device.lists === undefined) {
            return { listsRefreshed: [], refreshProblems: [] }
        }
        const indexed = this.host.indexed?.bind(this.host)
        // The Stop of the author ends the wait for Obsidian too (review of issue 231).
        const late =
            written.length > 0 && indexed !== undefined
                ? await untilStopped(indexed(written, INDEX_LIMIT), signal)
                : []
        if (late === 'stopped') {
            // Nothing was asked: the mark stays as it is.
            this.#logTo(this.#refreshGroup, `Lists not refreshed after the run: ${REFRESH_STOPPED}`)
            return { listsRefreshed: [], refreshProblems: [{ path: '', message: REFRESH_STOPPED }] }
        }
        // The notes that are older than the published version, of the same
        // check as `seen`; without that check, the refresh computes them (R108).
        const older = this.#state.queue?.olderThanPublished
        // Only the notes whose list can change are asked (R131). The index of
        // facts gives the notes with a list and the shapes of their lists,
        // with the events of Obsidian until now: only the notes asked are
        // read (issue 186).
        const links = this.host.links?.()
        const index = links === undefined ? undefined : await this.#loadedIndex()
        if (index !== undefined) {
            await this.#indexEvents
        }
        const found = await refreshAfterRun(
            device,
            seen === undefined || older === undefined ? undefined : { seen, older },
            (notes, paths) => {
                const { refreshing } = this.#state
                if (refreshing !== undefined) {
                    this.#set({ refreshing: { ...refreshing, notes } })
                }
                // From here, a refresh that is cut (a crash, a restart) leaves
                // the notes that it asks, not every note (issue 231).
                if (late.length === 0) {
                    this.#keepOwed(paths)
                }
            },
            links === undefined
                ? undefined
                : {
                      written: written.map((one) => one.path),
                      links,
                      owed: owed === true,
                      ...(Array.isArray(owed) ? { owedPaths: owed as readonly string[] } : {}),
                      ...(index === undefined
                          ? {}
                          : { known: (path: string) => index.note(path)?.facts })
                  },
            {
                onProgress: (progress) => {
                    this.#refreshProgress(progress)
                },
                signal
            }
        )
        if (found.asked !== undefined && found.leftOut !== undefined) {
            const count = (value: number): string =>
                `${value.toLocaleString('en-US')} ${value === 1 ? 'note' : 'notes'}`
            // The true reason of the count (R131).
            const why =
                found.owed === true
                    ? `: ${OWED_REFRESH_TEXT}`
                    : found.continued !== undefined
                      ? `: ${CONTINUED_TEXT(found.continued)}`
                      : links === undefined
                        ? ': the links of Obsidian are not given, so every note was asked'
                        : found.linksUnknown === undefined
                          ? ' (no note whose publication state the run changed links to the note that their list names)'
                          : `: Obsidian does not know for sure the links of "${found.linksUnknown}", whose publication state the run changed, so every note was asked`
            this.#logTo(
                this.#refreshGroup,
                `Lists after the run: ${count(found.asked)} asked, ${count(found.leftOut)} left out${why}`
            )
        }
        const lists: ListsAfterRun = {
            ...found,
            listsRefreshed: found.listsRefreshed,
            refreshProblems: [
                ...late.map((path) => ({
                    path,
                    message: `Obsidian had not yet seen the new publication state of this note after ${String(INDEX_LIMIT / 1000)} s, so a list that depends on it can still show the old state: update that list later`
                })),
                ...found.refreshProblems
            ]
        }
        // A refresh that ran to its end clears the mark of an owed refresh
        // (R131): the serializer is there (above), Obsidian read every written
        // note in time, and the serializer answered for every asked note,
        // whatever its answer. A query that always fails does not keep the
        // mark: asking it again would not repair it. A refresh that did not
        // reach some notes (stopped, not settled, timed out) keeps these notes
        // in the mark, and only them (issue 231).
        if (this.#takedownInRefresh) {
            // A takedown wrote the state property during this refresh (review of issue 231).
            this.#keepOwed(true)
        } else if (late.length === 0 && found.ranToEnd === true) {
            this.#keepOwed(false)
        } else if (late.length === 0 && found.remaining !== undefined) {
            this.#keepOwed(found.remaining)
        } else if (late.length > 0) {
            // A written note that Obsidian had not read: a list can still show the old state.
            this.#keepOwed(true)
        }
        if (lists.refreshProblems.length > 0) {
            this.#logTo(
                this.#refreshGroup,
                `Lists not refreshed after the run, they stay as they are in the note: ${lists.refreshProblems.map((one) => (one.path === '' ? one.message : `"${one.path}": ${one.message}`)).join('; ')}`
            )
        }
        return lists
    }

    /**
     * The changes of a note since its publication, for the fold of its row
     * (issue 213): its published text in the copy of the content store, with
     * no fetch, against its text in the vault, both after the removals of the
     * fingerprint (`fingerprintIgnoredProperties` of the configuration of the
     * copy). It reads only when the author asks. A failure throws one plain
     * sentence (rule 23), and its details go to the console.
     */
    async changesOf(path: string): Promise<NoteChanges> {
        const { queue } = this.#state
        const stored = queue === undefined ? path : publishedPathOf(queue, path)
        try {
            const device = this.host.device()
            const [published, text, configuration] = await Promise.all([
                device.store.read(contentFileOf(stored)),
                device.vault.read(path),
                configurationText(device)
            ])
            if (published === undefined) {
                throw new Error(`the copy has no published text at "${contentFileOf(stored)}"`)
            }
            if (text === undefined) {
                throw new Error('the vault has no such note')
            }
            const { fingerprintIgnoredProperties } = parseConfiguration(configuration)
            return noteChanges(published, text, fingerprintIgnoredProperties)
        } catch (error) {
            console.warn(
                `Vault Publish: the changes of "${path}" could not be read: ${messageOf(error)}`
            )
            throw new Error(CHANGES_NOT_SHOWN, { cause: error })
        }
    }

    /** The state of a note at the last check (TOOL-23). */
    stateOf(path: string): NoteState {
        // The last known lists are no state of now (R121): no state until a check ends.
        if (this.#state.listsAsOf !== undefined) {
            return stateOfNote(undefined, this.#state.choices, path, false)
        }
        return stateOfNote(this.#state.queue, this.#state.choices, path, this.#changed.has(path))
    }

    /** Closes the report (PUB-43). */
    closeReport(): void {
        const { report: _closed, ...rest } = this.#state
        this.#state = rest
        // A deploy that stays keeps its group and its time (issue 265).
        this.#markRun(rest.deployment === undefined ? 'cleared' : 'read')
    }

    /** Closes the report of the deploy. A deploy that runs stays. */
    closeDeployment(): void {
        if (this.#state.deployment?.running !== false) {
            return
        }
        const { deployment: _closed, ...rest } = this.#state
        this.#state = rest
        this.#markRun(rest.report === undefined ? 'cleared' : 'read')
    }

    /**
     * Runs the deploy again, with no publication (for example after a
     * failure). It waits for the end of the deploy that runs.
     */
    async deploy(takedown = false, automatic = false): Promise<DeployReport | undefined> {
        const kind: DeployKind = { push: 'skipped', takedown }
        // A deploy that the plugin starts by itself (a takedown that waits) gets no group (issue 245).
        if (automatic) {
            return (await this.#deploy(kind, undefined))?.report
        }
        return await this.#action(
            'deploy',
            RUN_WORDS.titles.deploy,
            'author',
            async (group) => (await this.#deploy(kind, group))?.report
        )
    }

    /**
     * Stops the deploy that runs (issue 231). It asks the deploy with a file:
     * the deploy stops at once during the build and the uploads, and waits
     * for the end of a step that cannot stop safely (the switch to the new
     * version, a removal of images). The programs of the deploy are stopped
     * by force only when the deploy gives no sign (no progress file), or when
     * a step that stops at once did not, after `STOP_GRACE`. The deploy of a
     * removal stops as any deploy (rule 16, issue 224): the next deploy
     * removes its pages again, with no message. After a reload the
     * request and the force go through the record of the device. False when
     * no deploy runs or nothing was stopped.
     */
    stopDeploy(): boolean {
        // One Stop stops the deploy and the refresh of the lists (issue 231).
        this.stopRefresh()
        const stop = this.#stopDeploy
        if ((stop === undefined || stop.signal.aborted) && !this.#following) {
            return false
        }
        if (this.#stopRequested) {
            return false
        }
        const progress = this.#state.deployProgress
        this.#stopRequested = true
        this.#logTo(
            [...this.#deployGroups, ...(this.#pendingDeploy?.groups ?? [])],
            'Deploy stopped by the author'
        )
        // The deploy that waits goes too: the next publication deploys the
        // notes, and the marker of a removal makes it remove them again.
        const pending = this.#pendingDeploy
        if (pending !== undefined) {
            pending.dropped = true
            this.#pendingDeploy = undefined
        }
        const record = this.host.record?.()
        void record?.requestStop?.().catch(() => undefined)
        const current = progress?.state.current
        if (progress === undefined) {
            this.#hardStop()
            this.#set({ stopNote: STOP_ASKED })
            return true
        }
        if (current !== undefined && stopPolicy(current.step) === 'wait') {
            this.#set({
                stopNote: STOP_WAITS,
                deployProgress: { ...progress, stopRequested: true }
            })
            return true
        }
        this.#set({ stopNote: STOP_ASKED, deployProgress: { ...progress, stopRequested: true } })
        // The force after the grace reaches only the deploy that was stopped,
        // never the one that follows it.
        const stopped = this.#deploying ?? this.#followed
        this.host.later?.(STOP_GRACE, () => {
            if (stopped === undefined || (this.#deploying ?? this.#followed) !== stopped) {
                return
            }
            const now = this.#state.deployProgress?.state.current
            if (now === undefined || stopPolicy(now.step) === 'now') {
                this.#hardStop()
            }
        })
        return true
    }

    /** Stops the programs of the deploy by force: by the signal of this load, else by the numbers of the record. */
    #hardStop(): void {
        const stop = this.#stopDeploy
        if (stop !== undefined) {
            stop.abort()
        } else {
            void this.host
                .record?.()
                .killRunning?.()
                .catch(() => undefined)
        }
    }

    /**
     * After a reload of the plugin or of Obsidian (issue 231): when a deploy
     * of the earlier load still runs, the center follows it from the progress
     * file of the device (step, counts, time left), and Stop works. A deploy
     * asked meanwhile waits for its end: one deploy at a time.
     */
    async resume(): Promise<void> {
        if (this.#resuming !== undefined) {
            await this.#resuming
            return
        }
        const resuming = this.#follow()
        this.#resuming = resuming
        try {
            await resuming
        } finally {
            if (this.#resuming === resuming) {
                this.#resuming = undefined
            }
        }
    }

    async #follow(): Promise<void> {
        const record = this.host.record?.()
        if (record === undefined || this.#deploying !== undefined || this.#following) {
            return
        }
        if (!(await record.running().catch(() => false))) {
            return
        }
        this.#following = true
        this.#followed = new Promise((resolve) => {
            this.#endFollowed = resolve
        })
        this.#set({ deployment: { running: true } })
        // The action of an earlier load is over: these lines have no group (issue 245).
        this.#logTo(undefined, 'A deploy of an earlier load of the plugin still runs')
        await this.#poll()
        this.#schedule()
    }

    /** Reads the progress file again, and the history of the last deploys: the step, the count, the time left. */
    async #poll(): Promise<void> {
        const record = this.host.record?.()
        if (record?.progressText === undefined) {
            return
        }
        const text = await record.progressText().catch(() => undefined)
        if (this.#following && !(await record.running().catch(() => true))) {
            await this.#endFollowing(text === undefined ? undefined : foldProgress(eventsOf(text)))
            return
        }
        if (text === undefined) {
            return
        }
        const state = foldProgress(eventsOf(text))
        // The file of the deploy before this one, until the new deploy begins.
        if (state.startedAt === undefined || (state.finished !== undefined && !this.#following)) {
            return
        }
        const history = historyOf(await record.historyText?.().catch(() => undefined))
        const now = this.host.now().getTime()
        const left = timeLeftMs(state, history, now)
        const limit = (this.host.deployLimitMinutes?.() ?? DEFAULT_TIMEOUT_MINUTES) * 60_000
        const slow = slowStep(state, history, now, limit)
        this.#set({
            deployProgress: {
                state,
                ...(left === undefined ? {} : { leftMs: left }),
                ...(slow === undefined ? {} : { slow }),
                stopRequested: this.#stopRequested
            }
        })
    }

    /**
     * The deploy of an earlier load ended: the center stops following it,
     * and ends it as a deploy of this load (its result, the notice, the line
     * of a Stop or of a failure). Then the deploy that waits starts.
     */
    async #endFollowing(state: ReturnType<typeof foldProgress> | undefined): Promise<void> {
        if (!this.#following) {
            return
        }
        // A Stop of the earlier load counts too: the deploy saw its request.
        const asked = this.#stopRequested || state?.stopping === true
        this.#following = false
        this.#logTo(undefined, 'The deploy of an earlier load of the plugin ended')
        try {
            await this.#deployEnded(
                { report: followedReport(state), output: '' },
                asked,
                0,
                false,
                []
            )
        } finally {
            const end = this.#endFollowed
            this.#followed = undefined
            this.#endFollowed = undefined
            end?.()
        }
    }
    /** Reads the progress file again in a second, while a deploy runs. */
    #schedule(): void {
        if (this.host.later === undefined || this.#pollCancel !== undefined || this.#stopped) {
            return
        }
        this.#pollCancel = this.host.later(1000, () => {
            this.#pollCancel = undefined
            void this.#poll().finally(() => {
                if (this.#deploying !== undefined || this.#following) {
                    this.#schedule()
                }
            })
        })
    }

    /** Removes these keys of the state, with one call of the listeners. */
    #drop(...keys: (keyof CenterState)[]): void {
        this.#state = Object.fromEntries(
            Object.entries(this.#state).filter(([key]) => !(keys as string[]).includes(key))
        ) as unknown as CenterState
        this.#set({})
    }

    /** Closes "This publication". */
    closePublication(): void {
        if (this.#state.publication !== undefined) {
            this.#drop('publication')
        }
    }

    /** The author opened the center: the status bar drops its line about what blocked. */
    acknowledge(): void {
        if (this.#state.attention !== undefined) {
            this.#drop('attention')
        }
    }

    /**
     * Starts the deploy of a run at its end, only when the push did not start
     * it already (a run whose push the journal found, issue 231).
     */
    #deployAfterRun(kind: DeployKind, group: ActionGroup | undefined): void {
        const started = this.#pushDeployed
        this.#pushDeployed = false
        if (!started) {
            void this.#deploy(kind, group)
        }
    }

    /** True when the call of an agent failed after its push; it clears the mark. */
    #takeServedPush(): boolean {
        const pushed = this.#served.pushed
        this.#served.pushed = false
        return pushed
    }

    /**
     * Runs a publication, an unpublish or a takedown. When it fails after
     * its push (the run journal says that the correction is owed, and the
     * commit of the copy moved), the push happened: `pushed` is called, so
     * that the deploy still starts, and the message says so. A takedown
     * writes its entry in the marker of the takedowns before its push, with
     * the commit of the copy before it, then the commit of its push after
     * it; the entry goes when nothing was pushed. When the result of the
     * push is not known (issue 224), the entry stays: a deploy with
     * `--takedown` too many is harmless, a lost one breaks business rule 16.
     * The center keeps what it needs to settle the run later, and the error
     * names the kind of the run.
     */
    async #pushing<T>(
        device: Device,
        work: () => Promise<T>,
        pushed: () => void,
        run: Exclude<PushedRun, 'change'>
    ): Promise<T> {
        const before = await device.store.head().catch(() => undefined)
        const entry = run === 'takedown' ? await this.#addTakedown(before) : undefined
        this.#pushDeployed = false
        const settle = async (done: boolean): Promise<void> => {
            if (entry === undefined) {
                return
            }
            try {
                const after = done ? await device.store.head().catch(() => undefined) : undefined
                if (!done) {
                    await entry.marker.remove(entry.id)
                } else if (after !== undefined && after !== before) {
                    await entry.marker.replace(entry.id, { commit: after })
                }
            } catch (error) {
                console.warn(
                    `Vault Publish: the marker of the takedown could not be written: ${messageOf(error)}`
                )
            }
            await this.refreshTakedowns()
        }
        // The timing table of the write (issue 231), for the console.
        this.host.timings?.take()
        const started = performance.now()
        let pushedAt: number | undefined
        this.#set({ step: 'writing' })
        this.#onPush = () => {
            pushedAt = performance.now()
            // The correction of the notes after the push (issue 232).
            this.#set({ step: 'correcting' })
            // The marker of a takedown is written before the push: the deploy
            // of the push runs with --takedown.
            this.#pushDeployed = true
            const rows = this.#state.publication?.rows
            this.#rowsPush = this.#pushes
            if (rows !== undefined) {
                this.#set({ publication: { rows: rowsSaved(rows) } })
            }
            this.#deployAtPush({ push: 'ok', takedown: run === 'takedown' })
        }
        try {
            const result = await work().finally(() => {
                this.#onPush = undefined
                this.#logTimings(started, pushedAt)
            })
            await settle(true)
            return result
        } catch (error) {
            if (pushNotKnownText(error) !== undefined) {
                const report = publicationOf(error)
                this.#unknown = {
                    run,
                    ...(entry === undefined ? {} : { entry }),
                    ...(report === undefined ? {} : { report })
                }
                await this.refreshTakedowns()
                throw new FailedRun(run, error)
            }
            if (!(await this.#pushedAnyway(device, before))) {
                await settle(false)
                throw error
            }
            await settle(true)
            this.#pushes += 1
            this.#rowsPush = this.#pushes
            pushed()
            throw new Error(
                `The push happened, so the deploy starts, but a later step of the run failed: ${messageOf(error)}`,
                { cause: error }
            )
        }
    }

    /**
     * The timing table of a write, in the console only (issue 231): the
     * fetch, the commit and the push of git, and the time before and after
     * the push, so that the next publication gives the split of a slow write.
     */
    #logTimings(started: number, pushedAt: number | undefined): void {
        const ended = performance.now()
        const steps = new Map<string, number>()
        for (const { step, ms } of this.host.timings?.take() ?? []) {
            steps.set(step, (steps.get(step) ?? 0) + ms)
        }
        const lines = [
            `before the push: ${durationText((pushedAt ?? ended) - started)}`,
            ...(pushedAt === undefined
                ? []
                : [`after the push: ${durationText(ended - pushedAt)}`]),
            ...[...steps].map(([step, ms]) => `${step}: ${durationText(ms)}`),
            `the whole write: ${durationText(ended - started)}`
        ]
        console.warn(['Vault Publish: write timings', ...lines].join('\n'))
    }

    /**
     * Starts the deploy of a push (issue 231). While the removals of a click
     * run, their deploy waits for the push of the publication of the same
     * click: one deploy carries both (issue 224).
     */
    #deployAtPush(kind: DeployKind): void {
        const held = this.#heldDeploy
        const merged: DeployKind =
            held === undefined ? kind : { push: 'ok', takedown: held.takedown || kind.takedown }
        if (this.#holdingDeploys) {
            this.#heldDeploy = merged
            this.#heldGroup = this.#currentGroup()
            return
        }
        this.#heldDeploy = undefined
        void this.#deploy(merged, this.#currentGroup())
    }

    /** Starts the deploy that the removals of a click held, when no push of the click started it. */
    #flushHeldDeploy(): void {
        const held = this.#heldDeploy
        const group = this.#heldGroup
        this.#heldDeploy = undefined
        this.#heldGroup = undefined
        this.#holdingDeploys = false
        if (held !== undefined) {
            void this.#deploy(held, group)
        }
    }

    /**
     * The notes of these paths whose properties the build of the site cannot
     * read, with one plain line each (issue 224). A note that cannot be read
     * now is left to the publication, which says why. The technical text goes
     * to the console (rule 23).
     */
    async #blockedOf(
        vault: Device['vault'],
        paths: readonly string[]
    ): Promise<Map<string, string>> {
        const blocked = new Map<string, string>()
        const notes = paths.filter((path) => !isCanvasFile(path))
        for (let at = 0; at < notes.length; at += PROPERTY_READS) {
            await Promise.all(
                notes.slice(at, at + PROPERTY_READS).map(async (path) => {
                    const text = await vault.read(path).catch(() => undefined)
                    const problem = text === undefined ? undefined : propertiesProblem(text)
                    if (problem !== undefined) {
                        console.warn(`Vault Publish: "${path}": ${problem}`)
                        blocked.set(path, problem)
                    }
                })
            )
        }
        return blocked
    }

    /**
     * The ticked notes whose properties the build cannot read at the click
     * (issue 224), with one plain line each: an edit after the check, whose
     * event can come late or never.
     */
    async #brokenTicks(
        queue: PublicationQueue,
        choices: Choices,
        vault: Device['vault']
    ): Promise<Map<string, string>> {
        const { edits, guardedEntries, openHashes } = this.#state
        const plan = planOfChoices(queue, choices, edits ?? [], guardedEntries ?? [], openHashes)
        const known = choices.blocked ?? new Map<string, string>()
        const paths = [
            ...plan.publish,
            ...plan.update,
            ...[...this.#moved].filter(([, ticks]) => ticks.publish).map(([path]) => path)
        ].filter((path) => !known.has(path))
        if (paths.length === 0) {
            return new Map()
        }
        return await this.#blockedOf(vault, sortByCodePoint([...new Set(paths)]))
    }

    /** Reads the properties of a new or changed note again after an edit (issue 224). */
    async #recheckProperties(path: string): Promise<void> {
        const { queue } = this.#state
        if (
            queue === undefined ||
            isCanvasFile(path) ||
            (!queue.new.includes(path) && !queue.changed.includes(path))
        ) {
            return
        }
        let vault: Device['vault']
        try {
            vault = this.host.device().vault
        } catch {
            return
        }
        const found = await this.#blockedOf(vault, [path])
        const { choices } = this.#state
        const problem = found.get(path)
        if (choices.blocked?.get(path) === problem) {
            return
        }
        const next = new Map(choices.blocked ?? [])
        if (problem === undefined) {
            next.delete(path)
        } else {
            next.set(path, problem)
        }
        this.#set({ choices: withBlocked(choices, next) })
    }

    /** Writes the entry of a takedown before its push. A marker that cannot be written is logged. */
    async #addTakedown(
        before: string | undefined
    ): Promise<{ marker: TakedownMarker; id: string } | undefined> {
        const marker = this.host.takedowns?.()
        if (marker === undefined) {
            return undefined
        }
        try {
            return { marker, id: await marker.add({ above: before ?? null }) }
        } catch (error) {
            console.warn(
                `Vault Publish: the marker of the takedown could not be written: ${messageOf(error)}. Deploy with --takedown until a deploy succeeds`
            )
            return undefined
        }
    }

    /** Reads again whether a takedown of this device waits for its deploy (the view shows it). */
    async refreshTakedowns(): Promise<boolean> {
        const marker = this.host.takedowns?.()
        const waits = marker === undefined ? false : await takedownWaits(marker)
        if (this.#state.takedownWaits !== waits) {
            this.#set({ takedownWaits: waits })
        }
        return waits
    }

    /** True when the run journal says that a push happened and the commit of the copy is not the one before the run. */
    async #pushedAnyway(device: Device, before: string | undefined): Promise<boolean> {
        const journal = await device.local.loadJournal().catch(() => undefined)
        let step: unknown
        try {
            step =
                journal === undefined ? undefined : (JSON.parse(journal) as { step?: unknown }).step
        } catch {
            step = undefined
        }
        if (step !== 'correct') {
            return false
        }
        const after = await device.store.head().catch(() => before)
        return after !== before
    }

    /**
     * Starts the deploy after a push (issue 32). It runs outside the lock of
     * the device and outside the activities: the publication is done at the
     * push, the author keeps working, and the push of a takedown never waits
     * for a deploy. One deploy runs at a time, in the order of the pushes: a
     * push during a deploy gets one more deploy after it, which covers every
     * push that came meanwhile (with `--takedown` when one was a takedown), so
     * the last release is the build of the last push. The deploy of a
     * takedown waits behind the deploy that runs (about a minute), and the
     * marker of the takedown keeps it until a deploy with `--takedown`
     * succeeds. `undefined` when the host deploys nothing.
     */
    #deploy(asked: DeployKind, group: ActionGroup | undefined): Promise<Deployment> | undefined {
        const run = this.host.deploy?.bind(this.host)
        if (run === undefined) {
            return undefined
        }
        // The deploy is part of the action that asked it (issue 245): it holds its group until it ends.
        const held = (done: Promise<Deployment>): Promise<Deployment> => {
            if (group !== undefined) {
                group.hold()
                const release = (): void => {
                    group.release()
                }
                void done.then(release, release)
            }
            return done
        }
        const pending = this.#pendingDeploy
        if (pending !== undefined) {
            pending.kind = {
                push: pending.kind.push === 'ok' || asked.push === 'ok' ? 'ok' : 'skipped',
                takedown: pending.kind.takedown || asked.takedown
            }
            if (group !== undefined && !pending.groups.includes(group)) {
                pending.groups.push(group)
                return held(pending.done)
            }
            return pending.done
        }
        if (this.#busy() === undefined) {
            return held(this.#startDeploy(run, asked, group === undefined ? [] : [group]))
        }
        const waiting = {
            kind: asked,
            dropped: false,
            groups: group === undefined ? [] : [group]
        }
        const next: PendingDeploy = Object.assign(waiting, {
            done: (async (): Promise<Deployment> => {
                await this.#idle()
                if (waiting.dropped) {
                    return droppedDeployment(waiting.kind)
                }
                this.#pendingDeploy = undefined
                return await this.#startDeploy(run, waiting.kind, waiting.groups)
            })()
        })
        this.#pendingDeploy = next
        return held(next.done)
    }

    /**
     * What a new deploy waits for (issue 231): the deploy of this load that
     * runs, the deploy of an earlier load that the center follows, or the
     * check after a reload of whether one runs. Never two deploys at once:
     * the deploy script refuses a second one on its lock.
     */
    #busy(): Promise<unknown> | undefined {
        return this.#deploying ?? this.#followed ?? this.#resuming
    }

    /** Waits until no deploy runs, is followed or is looked for. */
    async #idle(): Promise<void> {
        let busy = this.#busy()
        while (busy !== undefined) {
            await busy.catch(() => undefined)
            const again = this.#busy()
            busy = again === busy ? undefined : again
        }
    }

    #startDeploy(
        run: NonNullable<CenterHost['deploy']>,
        kind: DeployKind,
        groups: readonly ActionGroup[]
    ): Promise<Deployment> {
        // Every deploy stops the vault statistics, also one that no activity starts (issue 58).
        this.#stopStats()
        this.#deployGroups = groups
        this.#logTo(groups, kind.takedown ? 'Deploy started, after a takedown' : 'Deploy started')
        this.#quietly(() => {
            for (const group of groups) {
                group.deploying(true)
            }
        })
        this.#drop('stopNote', 'deployProgress')
        // A deploy with no publication is a run of its own: the report of the run before goes (issue 265).
        this.#runDeployed = true
        if (kind.push === 'skipped') {
            this.#drop('report')
            this.#markRun('older')
        } else {
            this.#markRun('deployed')
        }
        this.#set({ deployment: { running: true } })
        this.#stopRequested = false
        // The deploy builds the copy as it is at its start: every push of this load so far.
        const holds = this.#pushes
        const stop = new AbortController()
        this.#stopDeploy = stop
        // The progress file of the deploy, read each second while it runs.
        this.#schedule()
        const running = (async (): Promise<Deployment> => {
            let deployment: Deployment
            try {
                deployment = await run(kind, stop.signal)
            } catch (error) {
                deployment = { report: reportOfStartError(messageOf(error), kind), output: '' }
            }
            const asked = this.#stopRequested
            await this.#deployEnded(deployment, asked, holds, kind.push === 'skipped', groups)
            return deployment
        })()
        this.#deploying = running
        void running.finally(() => {
            if (this.#deploying === running) {
                this.#deploying = undefined
                this.#stopDeploy = undefined
                this.#deployGroups = []
            }
            // The quiet check after the deploy (issue 232, S4), then the stats (issue 58).
            this.#startOwedCheck()
            this.#startOwedStats()
        })
        return running
    }

    /**
     * Starts the quiet check that is owed (issue 232, S4, decision of the
     * author of 2026-12-12), when nothing else runs: no activity, no deploy
     * and no check. It catches an edit whose event Obsidian dropped, so the
     * exception of rule 4 lasts one publication at most. It blocks nothing:
     * it is no activity, the view stays as it is, and any action of the
     * author stops it at once (`#run`). It writes no line and shows no
     * message (rule 23); the status bar says it quietly. Its result updates
     * the lists when it ends.
     */
    #startOwedCheck(): void {
        if (
            !this.#checkOwed ||
            this.#stopped ||
            this.#quietCheck !== undefined ||
            this.#checking !== undefined ||
            this.#state.activity !== 'idle' ||
            this.#busy() !== undefined ||
            this.#pendingDeploy !== undefined
        ) {
            return
        }
        this.#checkOwed = false
        const stop = new AbortController()
        const check = new CheckStop(stop.signal)
        this.#set({ step: 'checking' })
        const done = (async (): Promise<void> => {
            try {
                await this.#check(false, false, check)
            } catch (error) {
                if (error instanceof CheckStopped) {
                    // The action of the author went first: the check goes on after it.
                    this.#checkOwed = true
                } else {
                    // A check that fails blocks nothing: the console only (rule 23).
                    console.warn(
                        `Vault Publish: the check after the deploy failed: ${messageOf(error)}`
                    )
                }
            } finally {
                this.#quietCheck = undefined
                if (this.#state.step === 'checking') {
                    this.#drop('step')
                }
                // The vault statistics after the deploy wait for the check (issue 58).
                this.#startOwedStats()
            }
        })()
        this.#quietCheck = { stop, done }
    }

    /**
     * Updates the vault statistics now (issue 58, slice A, the command
     * "Update the stats now"): `stats.json` in the folder of the plugin. A
     * background run of them stops and this one goes after its end; a
     * second request joins the one that runs. Any action of the author
     * stops it too (`#run`, a deploy, the unload), with no write. It writes
     * nothing in the center: the technical text of a failure goes to the
     * console, and the outcome tells the plugin what to say.
     */
    async updateStats(): Promise<StatsOutcome> {
        const asked = this.#statsCommand
        if (asked !== undefined) {
            return await asked
        }
        const command = this.#commandStats()
        this.#statsCommand = command
        try {
            return await command
        } finally {
            this.#statsCommand = undefined
            // The owed background run waits for the end of the command.
            this.#startOwedStats()
        }
    }

    /**
     * The command of the stats: it stops a background run, waits for the
     * end of a stopped run (its git), then runs, only when nothing stopped it
     * meanwhile and the center is idle. No background run starts while it
     * waits or runs (`#startOwedStats`).
     */
    async #commandStats(): Promise<StatsOutcome> {
        this.#abortStats()
        const stops = this.#statsStops
        for (let ending = this.#statsEnding; ending !== undefined; ending = this.#statsEnding) {
            await ending
        }
        if (
            this.#stopped ||
            this.#statsStops !== stops ||
            this.#state.activity !== 'idle' ||
            this.#busy() !== undefined ||
            this.#pendingDeploy !== undefined
        ) {
            // An action of the author goes first: the stats are owed after it.
            this.#statsOwed = true
            return 'stopped'
        }
        const outcome = await this.#startStats(false)
        if (outcome === 'written') {
            // The run of the command stands for the owed one.
            this.#statsOwed = false
        }
        return outcome
    }

    /**
     * Starts the vault statistics that are owed after a deploy (issue 58),
     * when nothing else runs: no activity, no deploy, no check, and no
     * stopped run of them that still ends (its git). As the quiet check, it
     * blocks nothing, shows nothing, and any action of the author stops it
     * and goes first; it runs again after that action.
     */
    #startOwedStats(): void {
        if (
            !this.#statsOwed ||
            this.host.stats === undefined ||
            this.#stopped ||
            this.#stats !== undefined ||
            this.#statsEnding !== undefined ||
            this.#statsCommand !== undefined ||
            this.#quietCheck !== undefined ||
            this.#checking !== undefined ||
            this.#state.activity !== 'idle' ||
            this.#busy() !== undefined ||
            this.#pendingDeploy !== undefined
        ) {
            return
        }
        this.#statsOwed = false
        void this.#startStats(true)
    }

    /**
     * Stops the run of the vault statistics, of the background or of the
     * command, with no wait: it holds nothing, and a stopped run writes
     * nothing. They are owed again, and the next run starts only after the
     * end of the stopped one.
     */
    #stopStats(): void {
        this.#statsStops += 1
        this.#abortStats()
    }

    /** Aborts the run of the stats that runs, if one runs (`#stopStats`). */
    #abortStats(): void {
        const running = this.#stats
        if (running === undefined) {
            return
        }
        running.stop.abort()
        this.#stats = undefined
        this.#statsOwed = true
        const ending = running.done.then(() => undefined)
        this.#statsEnding = ending
        void ending.then(() => {
            if (this.#statsEnding === ending) {
                this.#statsEnding = undefined
                this.#startOwedStats()
            }
        })
    }

    /** Computes the vault statistics and writes them, all or nothing. */
    #startStats(background: boolean): Promise<StatsOutcome> {
        const stats = this.host.stats
        if (stats === undefined) {
            return Promise.resolve('failed')
        }
        const stop = new AbortController()
        // A stop, or the unload of the plugin, ends the run at its next step.
        const stopped = (): void => {
            if (stop.signal.aborted || this.#stopped) {
                throw new StatsStopped()
            }
        }
        const done = (async (): Promise<StatsOutcome> => {
            try {
                const device = this.host.device()
                const manifest = await readManifest(device.store)
                stopped()
                const configuration = parseConfiguration(await configurationText(device))
                stopped()
                const site = {
                    published: publishedPaths(manifest),
                    denyList: configuration.denyList
                }
                const text = statsText(await vaultStats(stats.source(), site, stop.signal))
                stopped()
                // A stop after this point lets the write end: the file is never half written.
                const writing = stats.write(text)
                this.#statsWriting = writing
                try {
                    await writing
                } finally {
                    if (this.#statsWriting === writing) {
                        this.#statsWriting = undefined
                    }
                }
                return 'written'
            } catch (error) {
                if (error instanceof StatsStopped || stop.signal.aborted || this.#stopped) {
                    return 'stopped'
                }
                // No message in the center (rule 23): the console only.
                console.warn(`Vault Publish: the stats were not updated: ${messageOf(error)}`)
                return 'failed'
            } finally {
                if (this.#stats?.stop === stop) {
                    this.#stats = undefined
                }
            }
        })()
        this.#stats = { stop, done, background }
        return done
    }

    /** Stops the quiet check that runs, and waits for its end: nothing of it stays half done. */
    async #stopQuietCheck(): Promise<void> {
        const quiet = this.#quietCheck
        if (quiet === undefined) {
            return
        }
        quiet.stop.abort()
        await quiet.done
    }

    /**
     * The notes whose list can read the state property, for the refresh after
     * a run with no check (issue 232, S4): from the index of facts, with the
     * notes edited since the last check; a note that the index does not hold
     * is read. `undefined` with no index: the refresh reads every note.
     */
    async #seenOfIndex(): Promise<SeenNotes | undefined> {
        const index = await this.#loadedIndex()
        if (index === undefined || index.notes === 0) {
            return undefined
        }
        const seen = new SeenNotes()
        // Every note that the index does not hold is read, also when it holds none.
        seen.known = new Set()
        for (const [path, entry] of index.entries()) {
            if (entry.facts !== undefined) {
                seen.indexed(path, entry.facts.readsPublication)
            }
        }
        // The refresh reads each of these again, and keeps only the readers.
        for (const path of this.#changed) {
            seen.reader(path)
        }
        return seen
    }

    /**
     * The end of a deploy, of this load or of an earlier one that the center
     * followed (issue 231): the result, the rows, the line of a Stop or the
     * attention of a failure, and the log. `holds` counts the pushes of this
     * load that the deploy built: the rows of a later push stay saved.
     */
    async #deployEnded(
        deployment: Deployment,
        asked: boolean,
        holds: number,
        deployOnly: boolean,
        groups: readonly ActionGroup[]
    ): Promise<void> {
        const { report, output } = deployment
        this.#stopRequested = false
        this.#pollCancel?.()
        this.#pollCancel = undefined
        this.#quietly(() => {
            for (const group of groups) {
                group.deploying(false)
            }
        })
        this.#drop('deployProgress')
        // A push came during this deploy, so a newer one follows it: a
        // failure of this one (the copy moved under it) is no news for
        // the author, and the deploy after it says the result.
        if (this.#pendingDeploy !== undefined && !asked && !succeeded(report)) {
            this.#logTo(
                groups,
                'A newer version was pushed during this deploy, so a new deploy follows'
            )
            await this.refreshTakedowns()
            return
        }
        // A deploy with no publication is a run of its own: its group and its line come with its result.
        if (deployOnly) {
            this.#markRun('new')
        }
        this.#set({ deployment: { running: false, report, output } })
        const rows = this.#state.publication?.rows
        const pushed = this.#rowsPush
        if (succeeded(report) && rows !== undefined && pushed !== undefined && holds >= pushed) {
            // Until the build is incremental, every note turns online together.
            this.#set({ publication: { rows: rowsDone(rows) } })
        }
        if (asked && !succeeded(report)) {
            this.#set({ stopNote: STOPPED })
        } else if (!succeeded(report) && report.deploy !== 'skipped') {
            this.#set({ attention: true })
        }
        const detail = deployDetail(report)
        if (detail !== undefined) {
            console.warn(`Vault Publish: the deploy ended:\n${detail}`)
        }
        // The report of the deploy goes into the group of its action, without its output (issue 245).
        this.#quietly(() => {
            for (const group of groups) {
                group.deploy(report)
            }
        })
        this.#logTo(groups, deployLogLine(report))
        await this.refreshTakedowns()
        // A quiet check follows the deploy, once it is over (issue 232, S4).
        this.#checkOwed = true
        // The vault statistics too, after the check (issue 58).
        this.#statsOwed = true
    }

    /**
     * Runs one activity, when no other one runs. It refuses the activity
     * with a line of the log otherwise. A request of an agent that only
     * reads is waited for: it never holds the author back (issue 41).
     *
     * With `after`, the lists take the results of the pushes of the run at
     * its end, with no check of the vault (issue 232, S4): the quiet check
     * after the deploy reads the vault again. A run that failed, or whose
     * push has no report, or that pushed nothing (an edit of an agent),
     * checks at the end instead, in the same activity: no other activity may
     * start between the run and its check. A check that fails keeps the
     * failure of the run when there is one. After a run of an agent, the
     * check keeps the marks of the ticked notes. A quiet check that runs is
     * stopped first: the action of the author goes first.
     *
     * `group` is the group of the action in the log (issue 245): the lines of
     * the run, its refusal and its failure go there, and the run holds it.
     */
    async #run(
        activity: Activity,
        name: string,
        work: () => Promise<void>,
        after: 'none' | 'author' | 'agent' = 'none',
        group?: ActionGroup
    ): Promise<RunResult> {
        group?.hold()
        try {
            return await this.#runIn(activity, name, work, after, group)
        } finally {
            group?.release()
        }
    }

    async #runIn(
        activity: Activity,
        name: string,
        work: () => Promise<void>,
        after: 'none' | 'author' | 'agent',
        group: ActionGroup | undefined
    ): Promise<RunResult> {
        // The quiet check after a deploy blocks nothing (issue 232, S4), nor do the stats, whoever asked them (issue 58).
        this.#stopStats()
        while (this.#quietCheck !== undefined) {
            await this.#stopQuietCheck()
        }
        while (this.#state.activity === 'answering' && activity !== 'answering') {
            await this.#current
        }
        if (this.#state.activity !== 'idle') {
            const text = `${name} refused: a ${ACTIVITY_NAMES[this.#state.activity]} runs already`
            this.#logTo(group, text)
            // A check that another activity refuses is no failure: every
            // activity checks again at its end.
            if (activity !== 'checking') {
                this.#set({ error: `${text}. Try again when it ends.` })
            }
            return { refused: text }
        }
        // A request of an agent that only reads leaves the error of the
        // author: only its own failure replaces it. The failure of a
        // publication or a takedown stays until the next one starts.
        const pushes = activity === 'publishing' || activity === 'taking down'
        // The refresh after a run keeps the error of its run too (R84).
        // A background check keeps the error of an earlier run (issue 219).
        const background = this.#quiet && activity === 'checking'
        // The report before stays in the Log tab, marked as the run before (issue 265).
        if (pushes) {
            this.#runDeployed = false
            this.#markRun('older')
        }
        if (activity !== 'answering' && activity !== 'refreshing the lists' && !background) {
            const { error: _old, confirmHead: _head, failure: kept, ...rest } = this.#state
            this.#state = pushes || kept === undefined ? rest : { ...rest, failure: kept }
        }
        // The lines of the work go into the group of its action (issue 245).
        this.#runGroup = group
        this.#set(pushes ? { activity, step: 'preparing' } : { activity })
        this.#pushResults = pushes ? [] : undefined
        let failure: string | undefined
        // A publication, a takedown and an edit of the guards write into the
        // notes: the events of their writes wait for the end of the work,
        // when the writes are recorded (review of issue 106).
        const waiting: NoteEvent[] | undefined = pushes || activity === 'editing' ? [] : undefined
        // A run that wrote the state property owes the refresh of the lists
        // that read it (R84), after the check, which reads the notes.
        let owed: readonly PropertyWrite[] | undefined
        let seen: SeenNotes | undefined
        // The mark of an owed refresh (R131), as it was before this run: it is
        // set before the run can write public_note, so a crash or a restart
        // between the write and the end of the refresh leaves it set.
        const owedBefore: RefreshOwed = pushes ? this.#markRefreshOwed() : false
        this.#propertyWritten = false
        this.#duringRun = waiting
        const running = (async () => {
            try {
                try {
                    await work()
                    // A run that wrote no public_note owes nothing more than before.
                    if (pushes && !this.#propertyWritten) {
                        // The mark as it was: the set before the run was only for a cut run.
                        this.#keepOwed(owedBefore)
                    }
                } catch (error) {
                    // A Cancel of the author before the push is no failure (issue 224).
                    if (activity === 'publishing' && this.#cancelAsked && !this.#clickPushed) {
                        console.warn(
                            `Vault Publish: the publication was cancelled: ${messageOf(error)}`
                        )
                        this.#log(
                            this.#removalPushed
                                ? 'Publication cancelled: the removals are done, and nothing else left the vault'
                                : 'Publication cancelled: nothing left the vault'
                        )
                    } else {
                        // A check only reads; every other step could publish or change something.
                        const reads = activity === 'checking' || activity === 'answering'
                        const found = this.#plain(error, { kind: reads ? 'check' : 'change' })
                        // A pull has a plain line of its own (rule 23).
                        const plain =
                            activity === 'pulling' && found.text === FALLBACK.change
                                ? { ...found, text: PULL_FAILED }
                                : found
                        failure = plain.text
                        if (plain.busy && reads) {
                            // A busy answer is no failure: the check is postponed (issue 219).
                            this.#notReady(`${name} postponed: ${failure}`, plain)
                        } else {
                            // Another error of a check replaces the line of the note types (issue 219).
                            if (activity === 'checking') {
                                this.#ready()
                            }
                            this.#log(`${name} failed: ${failure}`)
                            this.#set(
                                pushes
                                    ? {
                                          error: failure,
                                          ...confirmHeadOf(error),
                                          failure,
                                          attention: true
                                      }
                                    : { error: failure, ...confirmHeadOf(error) }
                            )
                            // The lists refresh by themselves meanwhile.
                            if (plain.busy) {
                                this.#notReady(undefined, this.#plain(error, { kind: 'check' }))
                            }
                        }
                    }
                } finally {
                    if (waiting !== undefined) {
                        this.#duringRun = undefined
                        for (const { path, stat } of waiting) {
                            if (!this.#isOwnWrite(path, stat)) {
                                this.#changed.add(path)
                            }
                        }
                    }
                }
                const outcome = this.#state.log.at(-1)?.text
                if (outcome !== undefined) {
                    this.#set({ outcome })
                }
                owed = this.#owed
                this.#owed = undefined
                const results = this.#pushResults
                this.#pushResults = undefined
                const { queue } = this.#state
                if (
                    after !== 'none' &&
                    failure === undefined &&
                    Array.isArray(results) &&
                    results.length > 0 &&
                    queue !== undefined
                ) {
                    // No check after a run (issue 232, S4): the lists take its result at once.
                    const next = queueAfterRun(queue, results)
                    // A publication marks the edits of the guards as shown, and keeps
                    // the hash of the configuration (R69, issue 108).
                    const published = results.some((result) => result.kind === 'publication')
                    this.#set({
                        queue: next,
                        choices: reconcile(next, this.#state.choices),
                        ...(published
                            ? {
                                  edits: [],
                                  configurationChanged: false,
                                  configurationFolders: undefined
                              }
                            : {})
                    })
                    this.#fresh = true
                    if (owed !== undefined) {
                        seen = await this.#seenOfIndex()
                    }
                } else if (after !== 'none') {
                    this.#seen = owed === undefined ? undefined : new SeenNotes()
                    try {
                        await this.#check(after === 'agent')
                        seen = this.#seen
                    } catch (error) {
                        // After a run that succeeded, the message says that it is done (issue 219).
                        const done = failure === undefined ? DONE[activity] : undefined
                        const plain = this.#plain(
                            error,
                            done === undefined ? { kind: 'check' } : { kind: 'after', done }
                        )
                        if (plain.busy) {
                            this.#notReady(`Check postponed: ${plain.text}`, plain)
                        } else {
                            this.#log(`Check failed: ${plain.text}`)
                            failure ??= plain.text
                            if (this.#state.error === undefined) {
                                this.#set({ error: plain.text, ...confirmHeadOf(error) })
                            }
                        }
                    } finally {
                        this.#seen = undefined
                    }
                }
            } finally {
                // A check asked once the activity is idle is a new check.
                if (activity === 'checking') {
                    this.#checking = undefined
                }
                this.#pushResults = undefined
                // The text of the step ends with the run (issue 232).
                if (pushes) {
                    this.#drop('step')
                }
                if (this.#runGroup === group) {
                    this.#runGroup = undefined
                }
                this.#set({ activity: 'idle' })
            }
            // The refresh after the run is its own activity: the deploy and
            // the answer of an agent do not wait for it. Its lines stay in
            // the group of the run (issue 245).
            const written = owed
            if (written !== undefined) {
                void this.#run(
                    'refreshing the lists',
                    'Refresh of the lists after the run',
                    async () => {
                        this.#refreshGroup = group
                        try {
                            await this.#refreshAfter(written, seen, owedBefore)
                        } finally {
                            this.#refreshGroup = undefined
                        }
                    },
                    'none',
                    group
                )
            }
            // A quiet check that an action stopped goes on when it ended, and so do the stats.
            this.#startOwedCheck()
            this.#startOwedStats()
        })()
        this.#current = running
        await running
        return failure === undefined ? {} : { failure }
    }

    /**
     * Reads where a publication goes again (issue 154), at a check and at the
     * click of a publication, so a setting changed meanwhile
     * never leaves a stale place on the screen. A read that fails keeps the
     * last one.
     */
    async #readDestination(): Promise<Destination | undefined> {
        const where = await this.host.destination?.().catch(() => undefined)
        if (where !== undefined) {
            this.#set({ destination: where })
        }
        return where ?? this.#state.destination
    }

    /** Closes the message of the last publication or takedown that failed. */
    closeFailure(): void {
        const { failure: _closed, ...rest } = this.#state
        this.#state = rest
        this.#set({})
    }

    /**
     * The check of the vault and of the copy: the four lists, the moves and
     * the pairings. The edits before it are no marks after it. With
     * `keepTicked` (a check after a run of an agent, issue 41), the new
     * notes, the moved notes whose text changed, the notes that are older
     * than the published version and the notes that the author ticked stay
     * marked as edited since the check: the author did not look at the
     * lists. With `stop`, it is the quiet check after a deploy (issue 232,
     * S4): no line, no progress, and an action of the author stops it.
     */
    async #check(keepTicked = false, full = false, stop?: CheckStop): Promise<void> {
        const startedAt = this.host.now()
        if (!this.#quiet && stop === undefined) {
            this.#log(full ? 'Full check started' : 'Check started', startedAt)
        }
        // The edits before this check: they are marks again when it fails.
        const before = this.#changed
        this.#changed = new Set()
        // Where a publication goes, read again at each check (issue 154).
        const destination = this.host.destination?.().catch(() => undefined)
        try {
            await this.#checkWith(
                undefined,
                stop === undefined
                    ? (progress) => {
                          this.#progress(progress, startedAt)
                      }
                    : () => {},
                full,
                stop
            )
        } catch (error) {
            for (const path of before) {
                this.#changed.add(path)
            }
            throw error
        } finally {
            // The listeners are told, so no view keeps the line of the check.
            const { progress: _ended, ...rest } = this.#state
            this.#state = rest
            const where = await destination
            this.#set(where === undefined ? {} : { destination: where })
        }
        if (!keepTicked) {
            return
        }
        const { choices, queue } = this.#state
        const kept = new Set([
            ...choices.include,
            ...choices.pair.map((one) => one.to),
            ...(queue?.new ?? []),
            ...(queue?.movedEdited ?? []),
            ...(queue?.olderThanPublished ?? [])
        ])
        for (const path of before) {
            if (kept.has(path)) {
                this.#changed.add(path)
            }
        }
    }

    /**
     * The message of an error for the view (issue 219). A busy answer starts
     * the count of the long wait: after `LONG_WAIT_MINUTES`, the message names
     * the note that Obsidian does not index, and what the author can do.
     */
    #plain(error: unknown, step: FailedStep): { text: string; busy: boolean; long: boolean } {
        const plain = plainOf(error, step)
        if (!plain.busy) {
            return { ...plain, long: false }
        }
        const now = this.host.ticks?.() ?? performance.now()
        this.#busySince ??= now
        return now - this.#busySince < LONG_WAIT
            ? { ...plain, long: false }
            : { ...plainOf(error, step, true), long: true }
    }

    /**
     * Shows the line of the note types that are not ready (issue 219), and
     * asks for a retry in the background. A background retry that finds them
     * still not ready writes nothing in the log and keeps the line, which
     * after a run says that the run is done; a new run sets its own line.
     */
    #notReady(line: string | undefined, plain: { text: string; long: boolean }): void {
        if (!this.#quiet && line !== undefined) {
            this.#log(line)
        }
        const kept = this.#quiet && !plain.long ? this.#state.notReady : undefined
        this.#set({ notReady: kept ?? plain.text })
        this.#scheduleRetry()
    }

    /**
     * Checks again in `NOT_READY_RETRY` milliseconds while the line of the
     * note types that are not ready shows and the publication center is
     * open (issue 219). A closed view needs none: its opening checks again.
     * Nothing is scheduled after the unload.
     */
    #scheduleRetry(): void {
        if (this.host.later === undefined || this.#retry !== undefined || this.#stopped) {
            return
        }
        this.#retry = this.host.later(NOT_READY_RETRY, () => {
            this.#retry = undefined
            if (
                this.#stopped ||
                this.#state.notReady === undefined ||
                this.host.viewOpen?.() === false
            ) {
                return
            }
            if (this.#state.activity !== 'idle') {
                this.#scheduleRetry()
                return
            }
            this.#quiet = true
            void this.check().finally(() => {
                this.#quiet = false
            })
        })
    }

    /** A new wait for the note types, from now (issue 264). */
    #newWait(): NoteWait {
        return {
            since: this.host.ticks?.() ?? performance.now(),
            notReady: new Set(),
            listed: false,
            extra: 0
        }
    }

    /** The paths of the notes of the lists, for the question to the index of Obsidian. */
    #pathsOfRun(extra: readonly string[] = []): string[] {
        const { queue } = this.#state
        return [
            ...new Set([
                ...(queue === undefined
                    ? []
                    : [
                          ...queue.new,
                          ...queue.changed,
                          ...queue.unchanged,
                          ...queue.olderThanPublished
                      ]),
                ...extra
            ])
        ].filter((path) => path.endsWith('.md'))
    }

    /** The device with the notes that are not ready kept out of its questions, and what is left of the minute for asking again (issue 264). */
    #deviceFor(device: Device, wait: NoteWait): Device {
        const limit = PUBLICATION_WAIT_SECONDS * 1000
        const budget = (): number =>
            Math.max(0, limit - ((this.host.ticks?.() ?? performance.now()) - wait.since))
        return { ...device, noteTypes: withNotReady(device.noteTypes, wait.notReady, budget) }
    }

    /**
     * Waits for the index of Obsidian after a busy answer of a publication
     * (issue 219, rule of issue 224, issue 264): the publication does not
     * stop, it shows a plain line and goes on after `NOT_READY_RETRY`
     * milliseconds, for `PUBLICATION_WAIT_SECONDS` at most from the start of
     * `wait`. After that, the note that the busy answer names is left out (it
     * goes into `wait.notReady`) and the publication goes on at once with the
     * others, each question asked once. False when it must stop: another
     * error, no scheduler, the unload, a busy answer that names no note or a
     * note left out already.
     */
    async #afterBusy(
        error: unknown,
        wait: NoteWait,
        device: Device,
        extra: readonly string[] = []
    ): Promise<boolean> {
        const later = this.host.later?.bind(this.host)
        if (starterKitProblemOf(error) !== 'busy' || later === undefined || this.#stopped) {
            return false
        }
        this.#toConsole(error)
        const left = (this.host.ticks?.() ?? performance.now()) - wait.since
        const limit = PUBLICATION_WAIT_SECONDS * 1000
        if (left < limit) {
            return await this.#waitWith(PUBLICATION_WAITS, Math.min(NOT_READY_RETRY, limit - left))
        }
        // After the minute: the index of Obsidian names every note that it has not
        // indexed, once, so the wait does not grow with their number.
        if (!wait.listed) {
            wait.listed = true
            const before = wait.notReady.size
            for (const path of device.noteTypes.unindexed?.(this.#pathsOfRun(extra)) ?? []) {
                wait.notReady.add(path)
            }
            if (wait.notReady.size > before) {
                return true
            }
        }
        // A note that the index calls indexed and the Starter Kit calls busy: one at a time, with a cap.
        const note = busyNoteOfError(error)
        if (note === undefined || wait.notReady.has(note) || wait.extra >= EXTRA_BUSY_NOTES) {
            return false
        }
        wait.extra += 1
        wait.notReady.add(note)
        return true
    }

    /** Writes the technical text of an error to the console, once (business rule 23). */
    #toConsole(error: unknown): void {
        void plainOf(error, { kind: 'change' })
    }

    /**
     * Shows the line of a publication that waits, and waits
     * `NOT_READY_RETRY` milliseconds. False when the wait was stopped (the
     * unload) or there is no scheduler.
     */
    async #waitWith(line: string, ms = NOT_READY_RETRY): Promise<boolean> {
        const later = this.host.later?.bind(this.host)
        if (later === undefined || this.#stopped) {
            return false
        }
        if (this.#state.notReady !== line) {
            this.#log(`Publication waits: ${line}`)
            this.#set({ notReady: line })
        }
        return await new Promise<boolean>((resolve) => {
            const cancel = later(ms, () => {
                this.#wake = undefined
                resolve(true)
            })
            this.#wake = () => {
                this.#wake = undefined
                cancel()
                resolve(false)
            }
        })
    }

    /**
     * Waits for the content store after a push whose result is not known
     * (issue 224), as a publication waits for the index of Obsidian: one
     * plain line, and the content store is asked again every
     * `NOT_READY_RETRY` milliseconds, for `LONG_WAIT_MINUTES` at most, until
     * `#settleUnknown` knows. It throws the error when it must stop: no
     * scheduler, the unload, or the end of the wait. The next check or
     * publication then settles it.
     */
    async #waitForStore(
        device: Device,
        error: unknown,
        show: (report: PublicationReport) => Promise<void>
    ): Promise<Settled> {
        // The technical text goes to the console, once (business rule 23).
        plainOf(error, { kind: 'change' })
        const since = this.host.ticks?.() ?? performance.now()
        for (;;) {
            if (!(await this.#waitWith(PUSH_WAITS))) {
                this.#endWait()
                throw error
            }
            try {
                const settled = await this.#settleUnknown(device, show)
                this.#endWait()
                return settled ?? NOTHING_SETTLED
            } catch (next) {
                const now = this.host.ticks?.() ?? performance.now()
                if (pushNotKnownText(next) === undefined || now - since >= LONG_WAIT) {
                    this.#endWait()
                    throw next
                }
                plainOf(next, { kind: 'change' })
            }
        }
    }

    /** Removes the line of the wait for the content store (issue 224). */
    #endWait(): void {
        if (this.#state.notReady === PUSH_WAITS) {
            const { notReady: _waited, ...rest } = this.#state
            this.#state = rest
            this.#set({})
        }
    }

    /**
     * Settles a run of this device whose push had no known result (issue
     * 224), or any run that stopped halfway, before a check or a click. When
     * the commit arrived, the run ends as after its push: the vault is
     * corrected, the report of a publication shows (through `show` when
     * given), the entry of a takedown in the marker gets its commit, and the
     * deploy starts. When it did not, the copy is as before the run, and the
     * entry of a takedown goes. `undefined` when no run stopped halfway. It
     * throws while the content store cannot be reached, with the plain line
     * of the run.
     */
    async #settleUnknown(
        device: Device,
        show?: (report: PublicationReport) => Promise<void>
    ): Promise<Settled | undefined> {
        if ((await journalStep(device)) !== 'write') {
            this.#unknown = undefined
            return undefined
        }
        const unknown = this.#unknown
        const name = RUN_NAMES[unknown?.run ?? 'change']
        let settled: Settled | undefined
        try {
            settled = await settle(device, this.#pluginRun())
        } catch (error) {
            throw pushNotKnownText(error) === undefined
                ? error
                : new FailedRun(unknown?.run ?? 'change', error)
        }
        this.#unknown = undefined
        if (settled === undefined) {
            return undefined
        }
        if (unknown?.entry !== undefined) {
            const { marker, id } = unknown.entry
            try {
                const head = await device.store.head()
                await (settled.result === 'pushed' && head !== undefined
                    ? marker.replace(id, { commit: head })
                    : marker.remove(id))
            } catch (error) {
                console.warn(
                    `Vault Publish: the marker of the takedown could not be written: ${messageOf(error)}`
                )
            }
        }
        if (settled.result === 'undone') {
            this.#log(`${name}: the content store did not get it, so nothing changed`)
            await this.refreshTakedowns()
            return settled
        }
        const pending = unknown?.report
        if (pending !== undefined) {
            const report: PublicationReport = {
                ...pending,
                attachmentsDeleted: settled.attachmentsDeleted,
                propertyRemoved: settled.propertyRemoved,
                propertySet: settled.propertySet,
                warnings: [...pending.warnings, ...settled.warnings].sort((one, two) =>
                    compareCodePoints(one.path, two.path)
                )
            }
            if (show !== undefined) {
                await show(report)
            } else {
                await this.#wrote([...report.propertySet, ...report.propertyRemoved])
                this.#set({
                    report: { kind: 'publication', report, addresses: addressesOf(report) }
                })
                this.#log(`${name} done: ${countsOf(report)}`)
                this.#oweRefresh(device, report.propertySet, report.propertyRemoved)
                this.#pushed({ kind: 'publication', report })
            }
        } else {
            await this.#wrote([...settled.propertySet, ...settled.propertyRemoved])
            this.#log(`${name} done: the content store has it`)
            this.#oweRefresh(device, settled.propertySet, settled.propertyRemoved)
            // No report of what it did: the run checks at its end.
            this.#pushed('unknown')
        }
        // A takedown that waits makes the deploy a takedown (business rule 16).
        const takedown = unknown?.run === 'takedown' || (await this.refreshTakedowns())
        void this.#deploy({ push: 'ok', takedown }, this.#currentGroup())
        return settled
    }

    /** Removes the line of the note types that are not ready, and its retry (issue 219). */
    #ready(): void {
        if (this.#state.notReady !== undefined) {
            const { notReady: _ready, ...rest } = this.#state
            this.#state = rest
        }
        this.#busySince = undefined
        this.#retry?.()
        this.#retry = undefined
    }

    /**
     * At the unload of the plugin (issue 219): cancels the retry that waits,
     * stops the wait of a publication, and schedules nothing any more.
     */
    stopRetries(): void {
        this.#stopped = true
        this.#quietCheck?.stop.abort()
        this.#stopStats()
        this.#retry?.()
        this.#retry = undefined
        this.#wake?.()
        // The edits of the events since the last save, for the next start (issue 232).
        void this.#saveIndex()
    }

    /** Writes the index of facts for the next start, after the events that wait. */
    async #saveIndex(): Promise<void> {
        await this.#indexEvents
        await (await this.#index)?.save()
    }

    /**
     * Gives the state a step of the check that runs (issue 149): a new step
     * at once, a new count of the same step at most every
     * `PROGRESS_INTERVAL` milliseconds, so the view renders little.
     */
    #progress(progress: Progress, startedAt: Date): void {
        const ticks = this.host.ticks?.() ?? performance.now()
        if (
            this.#state.progress?.step === progress.step &&
            ticks - this.#progressAt < PROGRESS_INTERVAL
        ) {
            return
        }
        this.#progressAt = ticks
        this.#set({ progress: { ...progress, startedAt } })
    }

    /**
     * With no device, the check takes the device of the settings, as its
     * first prerequisite. With `stop`, it reads through ports that stop when
     * an action of the author asks (issue 232, S4); a stop before its save
     * leaves the stored state and the index of facts as they were.
     */
    async #checkWith(
        given: Device | undefined,
        progress: ProgressListener = () => {},
        full = false,
        stop?: CheckStop
    ): Promise<void> {
        // The prerequisites first (issue 149): the settings of the device,
        // then the Starter Kit, before the fetch and the read of the vault.
        progress({ step: 'testing the prerequisites' })
        const plain = given ?? this.#device()
        const device = stop === undefined ? plain : stop.device(plain)
        // The first check of this load shows the last known lists at once,
        // marked, while it runs (R121, PERF-01).
        if (this.#state.queue === undefined) {
            await this.#showLastKnown(device)
        }
        await rereadMissed(this.host.missedChanges, stop)
        await noteTypesReady(device.noteTypes)
        await device.attachments.ready?.()
        // The copy is fetched first, when the network allows it, so that
        // `behind` is the state of now (PUB-30, PERF-16), in the one check of
        // the copy of the check (issue 151). The settings of the view come
        // from the configuration that the check reads (R114).
        const read = { settings: false }
        let status: Awaited<ReturnType<typeof statusWithEdits>>
        // The check fills the index of facts (issue 232): the facts of its
        // file records, with the note types that they keep (S6).
        const index = await this.#loadedIndex()
        try {
            // A push of an earlier run whose result was not known is settled
            // first (issue 224): the check reads the copy as it is after it.
            // A settle writes: no stop cuts it.
            await this.#settleUnknown(plain)
            status = await statusWithEdits(index === undefined ? device : index.recording(device), {
                fetch: 'try',
                full,
                progress,
                settings: (settings) => {
                    read.settings = true
                    this.#set({ settings })
                }
            })
            // A stop asked during the reads: nothing was saved (issue 232, S4).
            stop?.check()
        } catch (error) {
            // The stop can come wrapped in the error of a step of the check.
            if (error instanceof CheckStopped || stop?.stopped === true) {
                index?.abandon()
                throw error instanceof CheckStopped ? error : new CheckStopped()
            }
            // A check that stopped before it read the configuration (a run
            // that stopped halfway, a rename journal that is not valid)
            // still shows the settings, read as the guards read them.
            if (!read.settings) {
                await this.#readSettings(plain)
            }
            throw error
        }
        // A check that ends pays the quiet check that was owed.
        this.#checkOwed = false
        if (index !== undefined) {
            await index.fill()
            await this.#saveIndex()
        }
        const {
            queue,
            reached,
            edits,
            guardedEntries,
            configurationChanged,
            configurationFolders,
            openHashes,
            twins,
            changedByObsidian,
            publicationReaders
        } = status
        // The check after a run gives the refresh after the run the notes
        // whose list reads the publication, also the ones that it did not
        // read: their facts came from the stored state (R84, R121).
        for (const path of publicationReaders) {
            this.#seen?.reader(path)
        }
        // The new and changed notes whose properties the build of the site
        // cannot read: they cannot be ticked (issue 224).
        const blocked = await this.#blockedOf(plain.vault, [...queue.new, ...queue.changed])
        this.#fresh = true
        // The note types are ready again: the line goes, and so does the retry (issue 219).
        this.#ready()
        // A tick follows its renamed note (issue 223): a check that read the
        // new path puts the tick there; a rename after the read of the note
        // waits for the click or the next check.
        const vaultNotes = new Set([...queue.new, ...queue.changed, ...queue.unchanged])
        const arrived = new Map<string, MovedTicks>()
        const waiting = new Map<string, MovedTicks>()
        for (const [path, moved] of this.#moved) {
            ;(vaultNotes.has(path) ? arrived : waiting).set(path, moved)
        }
        const ticks = withMovedChoices(this.#state.choices, arrived)
        this.#moved = waiting
        this.#movedFrom.clear()
        this.#set({
            queue,
            edits,
            guardedEntries,
            configurationChanged,
            configurationFolders,
            openHashes,
            obsidianNames: obsidianNamesOf(changedByObsidian, twins),
            checkedAt: this.host.now(),
            // The choices that the author made on the last known lists too.
            choices: withBlocked(this.#ticksAfterCheck(queue, ticks, arrived), blocked)
        })
        if (this.#state.listsAsOf !== undefined) {
            const { listsAsOf: _known, ...rest } = this.#state
            this.#state = rest
            this.#set({})
        }
        // The quiet check after a deploy writes no line (rule 23).
        if (stop !== undefined) {
            return
        }
        const { counts } = queue
        this.#log(
            `Check done: ${String(counts.new)} new, ${String(counts.changed)} changed, ${String(counts.toRemove)} to remove, ${String(counts.unchanged)} unchanged${reached ? '' : ' (no network: the last fetch)'}`
        )
    }

    /**
     * The ticks of the author made before and during a check, on the lists
     * of the check (issue 268, R172): each one stays on its note while a list
     * takes it, and a tick that no longer makes sense is forgotten with no
     * message in the center, and one line in the console (rule 23).
     */
    #ticksAfterCheck(
        queue: PublicationQueue,
        ticks: Choices,
        moved: ReadonlyMap<string, MovedTicks> = new Map()
    ): Choices {
        const kinds = new Map([...moved].map(([path, one]) => [path, one.kinds]))
        const after = reconcile(queue, ticks, this.#state.queue, kinds)
        const forgotten = forgottenTicks(queue, ticks, after)
        if (forgotten.length > 0) {
            console.warn(forgottenTicksLine(forgotten))
        }
        return after
    }

    /**
     * Shows the last known lists of the stored state of the device (R121,
     * PERF-01), marked with the time of their write. Lists that cannot be
     * read are no lists: the view waits for the check.
     */
    async #showLastKnown(device: Device): Promise<void> {
        let last: Awaited<ReturnType<typeof lastKnownStatus>>
        try {
            last = await lastKnownStatus(device)
        } catch {
            return
        }
        if (last === undefined || this.#state.queue !== undefined) {
            return
        }
        const { status, written } = last
        this.#set({
            queue: status.queue,
            edits: status.edits,
            guardedEntries: status.guardedEntries,
            configurationChanged: status.configurationChanged,
            configurationFolders: status.configurationFolders,
            openHashes: status.openHashes,
            obsidianNames: obsidianNamesOf(status.changedByObsidian, status.twins),
            listsAsOf: new Date(written),
            choices: reconcile(status.queue, this.#state.choices)
        })
    }

    /**
     * Reads the settings of the content store for the view (R114), after a
     * check that stopped before it read the configuration. A copy that
     * cannot be read keeps the last settings: the error of the check says
     * why.
     */
    async #readSettings(device: Device): Promise<void> {
        try {
            const {
                denyList,
                noindexFolders,
                ignoredPaths,
                homeTopics,
                namePatterns,
                excludedNoteTypes
            } = await guards(device)
            // No guard, so not in the report of the guards (R179, R182, R218).
            const { thirdPartyNoteTypes, allRightsReservedNoteTypes, privateProperties } =
                parseConfiguration(await configurationText(device))
            this.#set({
                settings: {
                    denyList,
                    noindexFolders,
                    ignoredPaths,
                    homeTopics,
                    namePatterns,
                    excludedNoteTypes,
                    thirdPartyNoteTypes,
                    allRightsReservedNoteTypes,
                    privateProperties
                }
            })
        } catch {
            // The error of the check names the cause.
        }
    }

    /**
     * Checks the vault (PUB-30, PUB-31). The result says when another
     * activity refused it, or why it failed. A request while a check that
     * was asked runs joins that check and gets its result (issue 149). With
     * `fresh`, it waits for that check and then checks again: the settings
     * tab asks for a check with the settings of now.
     */
    check(fresh = false, automatic = false): Promise<RunResult> {
        const running = this.#checking
        if (running !== undefined) {
            return fresh ? running.then(() => this.check(false, automatic)) : running
        }
        return this.#startCheck(false, automatic)
    }

    /**
     * A full check (R121): the stored state of the device is removed, and
     * every file of the vault is read. A check that runs is waited for first.
     */
    async fullCheck(): Promise<RunResult> {
        const running = this.#checking
        if (running !== undefined) {
            await running
            return await this.fullCheck()
        }
        return await this.#startCheck(true)
    }

    #startCheck(full: boolean, automatic = false): Promise<RunResult> {
        const name = full ? 'Full check' : 'Check'
        // A check that the center starts by itself gets no group in the log (issue 245).
        const group = this.#quiet || automatic ? undefined : this.#start('check', name, 'author')
        const started = this.#run(
            'checking',
            name,
            () => {
                // The line of the last run goes when a check that the author asks for really starts
                // (issue 265): a check that is refused because the center is busy keeps it.
                if (!this.#quiet && !automatic) {
                    this.#markRun('read')
                }
                return this.#check(false, full)
            },
            'none',
            group
        )
        this.#checking = started
        // A refused check never reaches the end of `#run`.
        void started.finally(() => {
            group?.release()
            if (this.#checking === started) {
                this.#checking = undefined
            }
        })
        return started
    }

    /**
     * Publishes the plan of the label (PUB-34). The plan is made again from
     * the vault first: when it is not the plan that the label states, nothing
     * is published, and the view shows the new plan. `only` is the publication
     * that follows a run (issue 224): it takes only the rows that the author
     * changed during that run, and the other ticks stay in the lists.
     */
    async publish(clickedAt?: number, only?: ChangedTicks): Promise<void> {
        await this.#action('publication', RUN_WORDS.titles.publication, 'author', (group) =>
            this.#publish(clickedAt, only, group)
        )
    }

    /** A click on Publish, in the group of its action: the publication of the ticks made during it too (issue 245). */
    async #publish(
        clickedAt: number | undefined,
        only: ChangedTicks | undefined,
        group: ActionGroup
    ): Promise<void> {
        // Set by the work of the run: the push succeeded.
        const done = { pushed: false }
        const removed = { pushed: false }
        this.#cancelAsked = false
        this.#clickPushed = false
        this.#stopAfterPush = false
        this.#removalPushed = false
        this.#runTicks = NO_CHANGED_TICKS
        const result = await this.#run(
            'publishing',
            'Publication',
            async () => {
                // The notes ticked for a removal leave first, in the same run
                // (issue 224): the publication then sees them as never
                // published, and one deploy carries both.
                // The ticks of the click: a tick given while the removals run
                // waits for the next publication.
                const { queue } = this.#state
                const clicked =
                    only === undefined || queue === undefined
                        ? this.#state.choices
                        : onlyChangedTicks(queue, this.#state.choices, only)
                const publishes =
                    only === undefined ? this.#publicationTicked() : this.#ticksPublish(clicked)
                const ticked = queue === undefined ? [] : removalsOf(queue, clicked)
                const removals =
                    ticked.length === 0 ? undefined : await this.#removeTicked(ticked, removed)
                if (removals !== undefined && !publishes) {
                    this.#dropRemovals(removals.paths)
                    return
                }
                // A publication waits by itself while Obsidian indexes the
                // notes (issue 219): nothing was written before the question.
                // The ticks of the removals stay during it: they keep the
                // removed notes out of its plan.
                // After a minute, the ticked notes that Obsidian has still not
                // indexed are left out, and the others are published (issue 264).
                const wait = this.#newWait()
                try {
                    for (;;) {
                        try {
                            await this.#publishOnce(
                                done,
                                clickedAt,
                                removals === undefined && only === undefined ? undefined : clicked,
                                only,
                                wait
                            )
                            // The note types answered: the line of a wait goes (issue 232, S4).
                            if (this.#state.notReady === PUBLICATION_WAITS) {
                                this.#ready()
                                this.#set({})
                            }
                            break
                        } catch (error) {
                            if (!(await this.#afterBusy(error, wait, this.#device()))) {
                                throw error
                            }
                        }
                    }
                } finally {
                    this.#dropRemovals(removals?.paths ?? [])
                }
                const { report } = this.#state
                if (removals !== undefined && report?.kind === 'publication') {
                    this.#set({ report: { ...report, removals: removals.report } })
                }
            },
            'author',
            group
        ).finally(() => {
            this.#flushHeldDeploy()
        })
        if (done.pushed || removed.pushed) {
            this.#deployAfterRun({ push: 'ok', takedown: removed.pushed }, group)
        }
        const { cancelled, follow } = this.#endOfClick()
        // The ticks made during the run go out by themselves, with no second
        // click (issue 224), when the run ended well and one of the rows that
        // the author changed during it is still ticked. Only those go: every
        // other row keeps its tick for later (decision of the author).
        const { queue } = this.#state
        if (
            !cancelled &&
            result.refused === undefined &&
            result.failure === undefined &&
            this.#state.activity === 'idle' &&
            queue !== undefined &&
            followsUp(queue, onlyChangedTicks(queue, this.#state.choices, follow), follow)
        ) {
            this.#logTo(group, 'The ticks made during the publication go out now')
            await this.#publish(undefined, follow, group)
        }
    }

    /** What the end of a click owes (issue 224): whether it was cancelled, and the rows changed during it. */
    #endOfClick(): { cancelled: boolean; follow: ChangedTicks } {
        const ended = { cancelled: this.#cancelAsked, follow: this.#runTicks }
        this.#cancelAsked = false
        this.#clickPushed = false
        this.#stopAfterPush = false
        this.#removalPushed = false
        this.#runTicks = NO_CHANGED_TICKS
        return ended
    }

    /**
     * Cancel during a publication (issue 224). Until the push, nothing has
     * left the vault: the run puts the copy back, and the lists come back
     * with the ticks intact. After the push, it is the Stop of the deploy.
     * False when nothing could be cancelled or stopped.
     */
    cancel(): boolean {
        if (this.#state.activity === 'publishing' && this.#pushInFlight) {
            // The push is on its way: its notes are saved, and the deploy
            // that follows it stops at its start.
            this.#stopAfterPush = true
            return true
        }
        if (this.#state.activity === 'publishing' && !this.#clickPushed) {
            if (!this.#cancelAsked) {
                this.#cancelAsked = true
                this.#log('Cancel asked: nothing leaves the vault')
            }
            return true
        }
        return this.stopDeploy()
    }

    /** True when the ticks of the author publish, update, unpublish or move a note: the plan of the label is not empty. */
    #publicationTicked(): boolean {
        const counted = this.plan()
        return counted !== undefined && !isEmptyPlan(counted)
    }

    /** True when the plan of these choices, from the last queue, is not empty. */
    #ticksPublish(choices: Choices): boolean {
        const { queue, edits, guardedEntries, openHashes } = this.#state
        return (
            queue !== undefined &&
            !isEmptyPlan(
                planOfChoices(queue, choices, edits ?? [], guardedEntries ?? [], openHashes)
            )
        )
    }

    /**
     * The removals that the author ticked from the row menu (issue 224):
     * each note leaves the content store with everything derived from it,
     * as a takedown. Their deploy waits for the push of the publication of
     * the same click. The ticks go once the removal is done. `undefined`
     * when no removal is ticked.
     */
    async #removeTicked(
        removals: readonly string[],
        removed: { pushed: boolean }
    ): Promise<{ report: TakedownReport; paths: readonly string[] }> {
        this.#holdingDeploys = true
        // The rows move at once, with a mark, until the work confirms them.
        const gone = new Set(removals)
        this.#set({
            removing: removals,
            failedRemovals: (this.#state.failedRemovals ?? []).filter((path) => !gone.has(path))
        })
        try {
            const report = await this.#takedownWork(removals, undefined, removed, true)
            return { report, paths: removals }
        } catch (error) {
            // The rows go back, each with one plain line; the detail goes to the console.
            console.warn(`Vault Publish: the removal failed: ${messageOf(error)}`)
            if (this.#cancelAsked && !this.#clickPushed) {
                throw error
            }
            this.#set({ failedRemovals: [...(this.#state.failedRemovals ?? []), ...removals] })
            throw new Error(REMOVAL_FAILED, { cause: error })
        } finally {
            this.#holdingDeploys = false
            this.#drop('removing')
        }
    }

    /**
     * The actions of the author whose work runs, for the rows of the view
     * (issue 224). A saved note waits for its deploy; with no deploy on this
     * device (none in the host, or none set in the settings), its work ends
     * at the save, and its row loses the mark.
     */
    rowsInProgress(): RowsInProgress {
        const rows = this.#state.publication?.rows ?? []
        const { deployment } = this.#state
        const deploys =
            this.host.deploy !== undefined &&
            !(deployment?.running === false && deployNotSetText(deployment.report) !== undefined)
        return {
            removing: new Set(this.#state.removing ?? []),
            publishing: new Set(
                rows
                    .filter((row) => row.state === 'waiting' || (row.state === 'saved' && deploys))
                    .map((row) => row.path)
            ),
            failed: new Set(this.#state.failedRemovals ?? [])
        }
    }

    /** The ticks of the removals that are done go (issue 224). */
    #dropRemovals(removed: readonly string[]): void {
        const gone = new Set(removed)
        const { choices } = this.#state
        if (choices.takeDown === undefined || removed.length === 0) {
            return
        }
        this.#set({
            choices: { ...choices, takeDown: choices.takeDown.filter((path) => !gone.has(path)) }
        })
    }

    /**
     * One try of a publication from the lists and the ticks of now (issue
     * 223): the ticked notes go with their text at the click, each at the
     * path of its note now. A ticked note that can no longer go is left out
     * with a plain line, and a note that the author did not tick waits for
     * the next publication.
     */
    async #publishOnce(
        done: { pushed: boolean },
        clickedAt: number | undefined,
        atClick?: Choices,
        only?: ChangedTicks,
        wait: NoteWait = this.#newWait()
    ): Promise<void> {
        const { queue, edits, guardedEntries, openHashes } = this.#state
        if (queue === undefined) {
            throw new Error('check the vault first')
        }
        // The choices of the click, when the removals of the click ran first (issue 224).
        const clicked = atClick === undefined ? this.#state.choices : reconcile(queue, atClick)
        // The publication that follows a run takes only the renames of the
        // rows that the author changed during it (issue 224).
        const moved = new Map(
            [...this.#moved].filter(([path]) => only === undefined || only.paths.has(path))
        )
        // The click reads only the ticked notes (issue 232, item 4b): the
        // facts of the other notes come from the index of facts, and each
        // ticked note is read once.
        const click = await this.#click(clicked, moved)
        const opened = click?.device ?? this.#device()
        // The notes that Obsidian has still not indexed after a minute are not
        // asked for their type in this run (issue 264, R177).
        const device = this.#deviceFor(opened, wait)
        const { notReady } = wait
        // A ticked note whose properties the build cannot read at the click
        // is left out with one plain line; the others go (issue 224).
        const brokenAtClick = await this.#brokenTicks(queue, clicked, device.vault)
        // A ticked note that is not ready is left out too, with its tick kept:
        // the block is of this run only, and a move waits whole (issue 264).
        const waiting = this.#leftOutOfClick(queue, clicked, moved, notReady)
        const choices =
            brokenAtClick.size === 0 && notReady.size === 0
                ? clicked
                : withBlocked(
                      clicked,
                      new Map([
                          ...(clicked.blocked ?? []),
                          ...brokenAtClick,
                          ...[...waiting.blocked].map((path) => [path, NOT_READY_REASON] as const)
                      ])
                  )
        if (brokenAtClick.size > 0) {
            this.#set({
                choices: withBlocked(
                    this.#state.choices,
                    new Map([...(clicked.blocked ?? []), ...brokenAtClick])
                )
            })
        }
        const unreadable: LeftOut[] = [
            ...[...brokenAtClick].map(([path, problem]) => ({
                path,
                text: `"${path}" was not published. ${problem}`
            })),
            ...waiting.lines
        ]
        // A publication never runs from the last known lists (R121).
        if (this.#state.listsAsOf !== undefined) {
            throw new Error(STALE_LISTS)
        }
        // The plan that the label states: what the author ticked.
        const expected = planOfChoices(
            queue,
            choices,
            edits ?? [],
            guardedEntries ?? [],
            openHashes
        )
        const movedFrom = new Set(this.#movedFrom)
        // A note that the build cannot read never goes, also through a rename (issue 224).
        const first = withoutBlocked(
            withMovedTicks(selectionOf(queue, choices), moved),
            new Set(choices.blocked?.keys() ?? [])
        )
        const ticked = tickedOf(expected, first, moved)
        // A push of an earlier run whose result was not known is settled
        // first (issue 224): when it arrived, it is done, and its deploy
        // starts.
        const earlier = await this.#settleUnknown(device)
        // The place of this run, read at the click (issue 154): the
        // report names it.
        const destination = await this.#readDestination()
        // One budget of preparations again for the click, for the holds.
        const tries = { left: CLICK_PLANS }
        // The pushes that the content store refused because it moved.
        let refused = 0
        // The writes stopped because a ticked note changed after the preparation.
        let changedTicks = 0
        let started = false
        for (;;) {
            this.#set({ step: 'preparing' })
            const { prepared, selection, left } = await this.#planAtClick(
                device,
                first,
                ticked,
                tries,
                click
            )
            const { stored } = prepared
            left.unshift(...unreadable)
            left.push(...(await this.#gone(ticked, stored, left, movedFrom)))
            const leftOut = left.map((one) => one.text)
            for (const line of leftOut) {
                this.#log(`Publication: left out: ${line}`)
            }
            // When no ticked note can go, nothing is published: the lines say why.
            // A forced removal of another note goes on when the ticked notes
            // that Obsidian has not indexed were all that was left out
            // (issue 264): it needs no note type.
            const removalGoesOn =
                waiting.lines.length > 0 &&
                waiting.lines.length === left.length &&
                stored.plan.forcedRemove.length > 0
            if (leftOut.length > 0 && !keepsATick(stored.plan, ticked) && !removalGoesOn) {
                throw new Error(leftOut.join(' '))
            }
            if (isEmptyPlan(stored.plan) && !isEmptyPlan(expected)) {
                // The earlier run that arrived published the ticked notes.
                if (earlier?.result === 'pushed') {
                    return
                }
                throw new Error(NOTHING_LEFT)
            }
            this.#logLists(stored)
            this.#log(`Publication started: ${describePlan(stored.plan)}`)
            this.#rowsPush = undefined
            this.#set({ publication: { rows: rowsOfPlan(stored.plan) } })
            if (!started) {
                started = true
                this.host.started?.(describePlan(stored.plan), clickedAt)
            }
            this.#fresh = false
            let report: PublicationReport
            try {
                report = await this.#pushing(
                    device,
                    () =>
                        publishPrepared(device, prepared, {
                            time: canonicalTime(this.host.now()),
                            device: this.host.deviceName,
                            face: 'plugin'
                        }),
                    () => {
                        done.pushed = true
                    },
                    'publication'
                )
            } catch (error) {
                // A push whose result is not known (issue 224): the click
                // waits for the content store. When the commit arrived, the
                // publication is done as after its push; when it did not,
                // the click prepares again, and nothing goes twice.
                if (!done.pushed && pushNotKnownText(error) !== undefined) {
                    const settled = await this.#waitForStore(device, error, (report) =>
                        this.#published(
                            device,
                            report,
                            queue,
                            selection,
                            stored,
                            leftOut,
                            destination
                        )
                    )
                    if (settled.result === 'pushed') {
                        return
                    }
                    continue
                }
                // A ticked note got the ignore property after the
                // preparation (issue 232, rule 4): nothing was written, and
                // the click prepares again from its text of now, with its guards.
                if (!done.pushed && error instanceof TicksChanged) {
                    console.warn(`Vault Publish: ${error.message}`)
                    if (changedTicks === MOVED_RETRIES) {
                        throw new Error(TICKS_KEPT_CHANGING, { cause: error })
                    }
                    changedTicks += 1
                    continue
                }
                // The push is the conditional write (issue 232, item 4b):
                // another publication moved the content store first. The
                // click brings the copy up to date (its fetch), prepares the
                // same ticks again on the sealed state of now, and pushes
                // again, with no message (rule 23).
                if (done.pushed || !isStoreMoved(error)) {
                    throw error
                }
                console.warn(`Vault Publish: ${messageOf(error)}`)
                if (refused === MOVED_RETRIES) {
                    throw new Error(STORE_MOVED, { cause: error })
                }
                refused += 1
                // The state of the other device is used only when the tool
                // sealed it (rule 21): the copy moves to the commit that was
                // checked, never to one that a later fetch would bring.
                await this.host.pull(await checkFetchedState(device))
                continue
            }
            done.pushed = true
            await this.#published(device, report, queue, selection, stored, leftOut, destination)
            return
        }
    }

    /**
     * The plan of an agent without the notes that Obsidian has still not
     * indexed (issue 264, R177): the stored selection, with each such note out
     * of `include`, each move that names one out of `pair`, and a changed note
     * held. A removal of the selection goes on: it needs no type. The lines
     * are for the answer of the tool. A note left out that the plan did not
     * name has no line. The plan is made with the notes kept out of its
     * questions, so it does not ask about them again.
     */
    async #planWithout(
        device: Device,
        id: string,
        wait: NoteWait,
        run: Run
    ): Promise<{ id: string; left: LeftOut[] }> {
        const { selection, update } = await storedPlanOf(device, id)
        const out = leftOutNotReady(
            selection.pair,
            [...selection.include, ...update],
            wait.notReady
        )
        const leaving = new Set(out.notes)
        const include = selection.include.filter((path) => !leaving.has(path))
        const held = out.notes.filter((path) => !selection.include.includes(path))
        const stored = await plan(
            this.#deviceFor(device, wait),
            {
                ...selection,
                include,
                hold: sortByCodePoint([...new Set([...selection.hold, ...held])]),
                pair: selection.pair.filter((move) => !out.moves.includes(move))
            },
            run
        )
        return {
            id: stored.id,
            left: out.lines.sort((one, two) => compareCodePoints(one.path, two.path))
        }
    }

    /**
     * The notes and the moves of a click that a publication leaves out because
     * Obsidian has still not indexed them (issue 264, R177): one plain line
     * each. `blocked` holds the paths that this run never publishes, the ticked
     * notes and the others that are not ready; the ticks of the author are not
     * changed.
     */
    #leftOutOfClick(
        queue: PublicationQueue,
        choices: Choices,
        moved: ReadonlyMap<string, MovedTicks>,
        notReady: ReadonlySet<string>
    ): { blocked: Set<string>; lines: LeftOut[] } {
        if (notReady.size === 0) {
            return { blocked: new Set(), lines: [] }
        }
        const { edits, guardedEntries, openHashes } = this.#state
        const selection = withMovedTicks(selectionOf(queue, choices), moved)
        const wanted = tickedOf(
            planOfChoices(queue, choices, edits ?? [], guardedEntries ?? [], openHashes),
            selection,
            moved
        )
        const out = leftOutNotReady(selection.pair, wanted.notes, notReady)
        return {
            blocked: new Set([...out.moves.map((move) => move.to), ...out.notes, ...notReady]),
            lines: out.lines
        }
    }

    /** The report of a publication of the view, and what follows its push. */
    async #published(
        device: Device,
        report: PublicationReport,
        queue: PublicationQueue,
        selection: NormalSelection,
        stored: StoredPlan,
        leftOut: readonly string[],
        destination: Destination | undefined
    ): Promise<void> {
        await this.#wrote([...report.propertySet, ...report.propertyRemoved])
        this.#set({
            report: {
                kind: 'publication',
                report,
                addresses: addressesOf(report),
                // Why each skipped note stays as it is live (issue 154).
                skipped: skippedReasons(queue, selection, stored.tooLarge, report.skipped),
                leftOut,
                withheldCards: stored.withheldCards,
                heldCanvases: stored.heldCanvases,
                ...(destination === undefined ? {} : { destination })
            }
        })
        this.#log(`Publication done: ${countsOf(report)}`)
        this.#oweRefresh(device, report.propertySet, report.propertyRemoved)
        this.#pushed({ kind: 'publication', report })
    }

    /** Keeps the result of a push of the run that works now, for its lists (issue 232, S4). */
    #pushed(result: PushResult | 'unknown'): void {
        const results = this.#pushResults
        if (results === undefined || results === 'unknown') {
            return
        }
        if (result === 'unknown') {
            this.#pushResults = 'unknown'
        } else {
            results.push(result)
        }
    }

    /**
     * Takes notes down at once, with no plan (PUB-81, TOOL-25). `shown` is
     * the path of each note in the content store as its dialog named it: the
     * takedown stops when a check finds another one.
     */
    async takedown(paths: readonly string[], shown?: readonly string[]): Promise<void> {
        await this.#action('takedown', RUN_WORDS.titles.takedown, 'author', (group) =>
            this.#takedown(paths, shown, group)
        )
    }

    async #takedown(
        paths: readonly string[],
        shown: readonly string[] | undefined,
        group: ActionGroup
    ): Promise<void> {
        // A takedown does not wait for a publication (PUB-99), but one run
        // at a time holds the copy: it runs at the end of the current one,
        // or at once while the current one waits for a refresh of the lists
        // (issue 111).
        while (this.#state.activity !== 'idle') {
            const runs = this.#duringRefreshRuns
            if (runs !== undefined) {
                await this.#takedownDuringRefresh(runs, paths, shown, group)
                return
            }
            let wake = (): void => undefined
            const woken = new Promise<void>((resolve) => {
                wake = resolve
                this.#waitingTakedowns.push(resolve)
            })
            await Promise.race([this.#current, woken])
            // An activity that ends with no refresh leaves no waiting wake.
            const index = this.#waitingTakedowns.indexOf(wake)
            if (index >= 0) {
                this.#waitingTakedowns.splice(index, 1)
            }
        }
        // Set by the work of the run: the push succeeded.
        const done = { pushed: false }
        await this.#run(
            'taking down',
            'Takedown',
            async () => {
                await this.#takedownWork(paths, shown, done)
            },
            'author',
            group
        )
        if (done.pushed) {
            this.#deployAfterRun({ push: 'ok', takedown: true }, group)
        }
    }

    /**
     * A takedown that starts while a refresh of the lists runs (issue 111),
     * inside the activity that waits for the refresh: the refresh returns
     * after it. It checks again at its end, as every run that changed the
     * copy, and one such takedown runs at a time.
     */
    async #takedownDuringRefresh(
        runs: Promise<void>[],
        paths: readonly string[],
        shown: readonly string[] | undefined,
        group: ActionGroup
    ): Promise<void> {
        const done = { pushed: false }
        const before = this.#refreshTakedown
        const run = (async () => {
            await before
            // Its lines and its report go into its own group, not into the group of the refresh (issue 245).
            this.#sideGroup = group
            try {
                await this.#takedownInsideRefresh(paths, shown, done)
            } finally {
                this.#sideGroup = undefined
            }
        })()
        this.#refreshTakedown = run
        runs.push(run)
        await run
        if (done.pushed) {
            this.#deployAfterRun({ push: 'ok', takedown: true }, group)
        }
    }

    /** The work of a takedown that runs during a refresh of the lists (issue 111). */
    async #takedownInsideRefresh(
        paths: readonly string[],
        shown: readonly string[] | undefined,
        done: { pushed: boolean }
    ): Promise<void> {
        const { error: _old, confirmHead: _head, failure: _kept, ...rest } = this.#state
        this.#state = rest
        this.#log('Takedown started while the lists are refreshed')
        // The takedown can write the state property, and the refresh that
        // runs does not cover it: the mark stays set (R131, review of issue 231).
        this.#takedownInRefresh = true
        this.#keepOwed(true)
        try {
            await this.#takedownWork(paths, shown, done)
        } catch (error) {
            const failure = messageOf(error, { kind: 'change' })
            this.#log(`Takedown failed: ${failure}`)
            this.#set({ error: failure, ...confirmHeadOf(error), failure })
        }
        const marks = new Set(this.#changed)
        try {
            await this.#check()
        } catch (error) {
            this.#log(`Check failed: ${plainOf(error, { kind: 'check' }).text}`)
        }
        for (const path of marks) {
            this.#changed.add(path)
        }
        // The steps of this takedown were shown during the refresh: they end with it.
        this.#drop('step')
    }

    /** The work of a takedown (PUB-81): the check when the queue is old, the takedown, its report. */
    async #takedownWork(
        paths: readonly string[],
        shown: readonly string[] | undefined,
        done: { pushed: boolean },
        ticked = false
    ): Promise<TakedownReport> {
        const device = this.#device()
        // The queue tells where a note is in the content store: after a
        // run that changed the copy, it is checked again first.
        if (!this.#fresh || this.#changed.size > 0) {
            // Nothing but the copy stops a takedown (PUB-99): a check that
            // fails (a deny list entry that names no folder, a stopped
            // run) leaves the last check.
            try {
                await this.#checkWith(device)
            } catch (error) {
                this.#log(
                    `Takedown: the check before it failed, so it uses the last check (${messageOf(error)})`
                )
            }
        }
        // A note that a move of the queue moved is still at its old path
        // in the content store until the next publication.
        const stored = paths.map((path) => this.storePathOf(path))
        if (shown !== undefined && stored.some((path, index) => path !== shown[index])) {
            throw new Error(
                `The note moved in the content store since its dialog opened, so nothing was taken down: open its dialog again (${stored.map((path) => `"${path}"`).join(', ')})`
            )
        }
        this.#log(`Takedown started: ${stored.map((path) => `"${path}"`).join(', ')}`)
        this.#fresh = false
        const report = await this.#pushing(
            device,
            () =>
                takedown(device, stored, {
                    time: canonicalTime(this.host.now()),
                    device: this.host.deviceName,
                    face: 'plugin'
                }),
            () => {
                done.pushed = true
            },
            'takedown'
        )
        done.pushed = true
        await this.#wrote(report.propertyRemoved)
        this.#set({ report: { kind: 'takedown', report, addresses: [] } })
        this.#log(`Takedown done: ${String(report.takenDown.length)} taken down`)
        this.#oweRefresh(device, [], report.propertyRemoved)
        this.#pushed({ kind: 'takedown', report })
        if (ticked) {
            // A removal of a click says nothing of the storage (rule 23):
            // every deploy deletes the files of every removal again.
            for (const warning of report.storageWarnings) {
                console.warn(`Vault Publish: ${warning.path}: ${warning.message}`)
            }
            return report
        }
        if (report.storageWarnings.length > 0) {
            // A file that stays in the storage can still be public (issue 38).
            throw new Error(
                `The note was taken down, but the attachment storage gave warnings: a file can still be public. Take the note down again, or delete these files by hand: ${report.storageWarnings.map((one) => `${one.path}: ${one.message}`).join('. ')}`
            )
        }
        return report
    }

    /**
     * Runs a call of a tool of the MCP server (issue 41, TOOL-03), as the
     * command of the same name of the command line program does, with the
     * face "mcp-server". It waits for the end of the current activity, so one
     * run at a time holds the copy. The log, the report and the error show
     * what the agent did, and a call that changed the copy checks again. A
     * failure throws, with its message for the agent.
     */
    async serve(call: ToolCall): Promise<ToolOutcome> {
        // A read of an agent is no action: it opens no group (issue 245).
        const reads =
            call.tool === 'deploy' ? call.last === true : TOOL_ACTIVITIES[call.tool] === 'answering'
        if (reads) {
            return await this.#serveIn(call, undefined)
        }
        const [kind, title] = TOOL_GROUPS[call.tool]
        return await this.#action(kind, title, 'agent', (group) => this.#serveIn(call, group))
    }

    /** A call of a tool, in the group of its action, or of none for a read (issue 245). */
    async #serveIn(call: ToolCall, group: ActionGroup | undefined): Promise<ToolOutcome> {
        if (call.tool === 'deploy') {
            return await this.#serveDeploy(call.takedown === true, call.last === true, group)
        }
        let outcome: ToolOutcome | undefined
        let failure: unknown
        const activity = TOOL_ACTIVITIES[call.tool]
        this.#served.pushed = false
        // The loop and the start of the run are one step: no other activity
        // starts between them.
        while (this.#state.activity !== 'idle') {
            await this.#current
        }
        await this.#run(
            activity,
            `Agent ${call.tool}`,
            async () => {
                try {
                    outcome = await this.#serve(call)
                } catch (error) {
                    failure = error
                    throw error
                }
                if (outcome.failure !== undefined) {
                    // The report is written: the view shows what failed too.
                    throw new Error(outcome.failure)
                }
            },
            // A call that changed the copy checks again, in its own activity.
            activity === 'answering' ? 'none' : 'agent',
            group
        )
        const pushedThenFailed = this.#takeServedPush()
        if (outcome === undefined && pushedThenFailed) {
            this.#deployAfterRun({ push: 'ok', takedown: call.tool === 'takedown' }, group)
        }
        if (outcome !== undefined) {
            // A push that succeeded starts the deploy, after the check of the
            // run. The agent never waits for a build: it gets the report of
            // a deploy that started, and reads the result later with the
            // tool deploy and last (PUB-42).
            const pushed =
                call.tool === 'publish' || call.tool === 'unpublish' || call.tool === 'takedown'
            const kind: DeployKind = { push: 'ok', takedown: call.tool === 'takedown' }
            if (pushed) {
                this.#deployAfterRun(kind, group)
            }
            return pushed && this.host.deploy !== undefined
                ? { ...outcome, deploy: startedText(kind) }
                : outcome
        }
        if (!(failure instanceof Error)) {
            throw new Error(`a ${ACTIVITY_NAMES[this.#state.activity]} runs already: try again`)
        }
        // An agent gets the plain message and the technical details (issue 219).
        const plain =
            starterKitText(failure, {
                kind: activity === 'answering' ? 'check' : 'change'
            }) ?? pushNotKnownText(failure)
        throw plain === undefined
            ? failure
            : new Error(`${plain.text}\n\nDetails: ${plain.technical}`, { cause: failure })
    }

    /**
     * The `deploy` tool. With `last`, the last deploy report of the record
     * and whether a deploy runs, with no new deploy. Else the deploy again,
     * in the background: the answer is the report of a deploy that started.
     */
    async #serveDeploy(
        takedown: boolean,
        last: boolean,
        group: ActionGroup | undefined
    ): Promise<ToolOutcome> {
        if (last) {
            const record = this.host.record?.()
            const stored = await record?.last().catch(() => undefined)
            const running =
                this.#deploying !== undefined ||
                (await record?.running().catch(() => false)) === true
            const waits = await this.refreshTakedowns()
            return { output: lastText(stored, running, waits) }
        }
        this.#logTo(group, 'Agent deploy')
        const kind: DeployKind = { push: 'skipped', takedown }
        if (this.#deploy(kind, group) === undefined) {
            throw new Error('this face deploys nothing')
        }
        return { output: startedText(kind) }
    }

    /** The run of a plan of the view, which the lock of a recovery names (issue 107). */
    #pluginRun(): Run {
        return {
            time: canonicalTime(this.host.now()),
            device: this.host.deviceName,
            face: 'plugin'
        }
    }

    async #serve(call: Exclude<ToolCall, { tool: 'deploy' }>): Promise<ToolOutcome> {
        const device = this.#device()
        const run: Run = {
            time: canonicalTime(this.host.now()),
            device: this.host.deviceName,
            face: 'mcp-server'
        }
        switch (call.tool) {
            case 'status': {
                this.#log('Agent status')
                const output = toCanonicalJson(await status(device))
                // A takedown that waits is said after the report, outside it.
                return (await this.refreshTakedowns())
                    ? { output, deploy: takedownWaitsText() }
                    : { output }
            }
            case 'plan': {
                this.#log('Agent plan')
                // A plan can put back a publication that stopped halfway,
                // which writes the copy: a takedown checks again first.
                this.#fresh = false
                const stored = await plan(
                    device,
                    {
                        include: call.include,
                        hold: call.hold,
                        remove: call.remove,
                        pair: call.pair,
                        accept: call.accept ?? []
                    },
                    run
                )
                this.#log(`Agent plan ${stored.id}: ${describePlan(stored.plan)}`)
                this.#logLists(stored)
                return outcomeOfPlan(stored)
            }
            case 'publish':
            case 'unpublish': {
                this.#log(
                    call.tool === 'publish'
                        ? `Agent publication started: plan ${call.plan}`
                        : `Agent unpublish started: ${call.paths.map((path) => `"${path}"`).join(', ')}`
                )
                this.#fresh = false
                // An agent waits for the index of Obsidian as a click does, and
                // after a minute the notes that it has still not indexed are
                // left out of the plan: the others go (issue 264, R177).
                const wait = this.#newWait()
                let planId = call.tool === 'publish' ? call.plan : ''
                const left: LeftOut[] = []
                let report: PublicationReport
                // The plan is made again, inside the try, so a busy answer of that
                // plan is handled as the one of the publication (issue 264).
                let replan = false
                for (;;) {
                    const used = this.#deviceFor(device, wait)
                    try {
                        if (replan) {
                            const next = await this.#planWithout(device, planId, wait, run)
                            planId = next.id
                            left.push(...next.left)
                            replan = false
                        }
                        report = await this.#pushing(
                            used,
                            () =>
                                call.tool === 'publish'
                                    ? publish(used, planId, run)
                                    : unpublish(used, call.paths, run, call.accept ?? []),
                            () => {
                                this.#served.pushed = true
                            },
                            call.tool === 'publish' ? 'publication' : 'unpublish'
                        )
                        break
                    } catch (error) {
                        if (call.tool !== 'publish') {
                            throw error
                        }
                        const before = wait.notReady.size
                        const stored = await storedPlanOf(device, planId)
                        const named = [
                            ...stored.selection.include,
                            ...stored.update,
                            ...stored.selection.pair.flatMap((move) => [move.from, move.to])
                        ]
                        if (!(await this.#afterBusy(error, wait, device, named))) {
                            throw error
                        }
                        replan ||= wait.notReady.size > before
                    }
                }
                if (this.#state.notReady === PUBLICATION_WAITS) {
                    this.#ready()
                    this.#set({})
                }
                await this.#wrote([...report.propertySet, ...report.propertyRemoved])
                this.#set({
                    report: {
                        kind: 'publication',
                        report,
                        addresses: addressesOf(report),
                        ...(left.length === 0 ? {} : { leftOut: left.map((one) => one.text) })
                    }
                })
                this.#log(`Agent publication done: ${countsOf(report)}`)
                this.#oweRefresh(device, report.propertySet, report.propertyRemoved)
                this.#pushed({ kind: 'publication', report })
                return outcomeOfPublication(report, left)
            }
            case 'takedown': {
                this.#log(
                    `Agent takedown started: ${call.paths.map((path) => `"${path}"`).join(', ')}`
                )
                this.#fresh = false
                const report = await this.#pushing(
                    device,
                    () => takedown(device, call.paths, run),
                    () => {
                        this.#served.pushed = true
                    },
                    'takedown'
                )
                await this.#wrote(report.propertyRemoved)
                this.#set({ report: { kind: 'takedown', report, addresses: [] } })
                this.#oweRefresh(device, [], report.propertyRemoved)
                this.#pushed({ kind: 'takedown', report })
                this.#log(`Agent takedown done: ${String(report.takenDown.length)} taken down`)
                return outcomeOfTakedown(report)
            }
            case 'guards': {
                this.#log('Agent guards')
                return outcomeOfGuards(await guards(device))
            }
            case 'deny':
            case 'allow':
            case 'ignore':
            case 'unignore':
            case 'noindex':
            case 'index':
            case 'topic':
            case 'untopic':
            case 'raise':
            case 'pattern':
            case 'unpattern':
            case 'type':
            case 'untype':
            case 'thirdparty':
            case 'unthirdparty':
            case 'reserved':
            case 'unreserved':
            case 'hide':
            case 'show': {
                this.#log(`Agent edit started: ${call.tool} "${call.path}"`)
                this.#fresh = false
                const event = await edit(device, { action: call.tool, path: call.path }, run)
                if (event.state === 'applied' && call.tool === 'ignore') {
                    await this.#wrote([call.path])
                }
                this.#log(`Agent edit done: ${call.tool} "${call.path}" (${event.state})`)
                return outcomeOfEdit(event)
            }
            case 'confirm_store_state': {
                this.#log(`Agent confirmation of the state started: ${call.head}`)
                this.#fresh = false
                const confirmed = await confirmState(device, call.head, run)
                this.#log(`Agent confirmation of the state done: ${call.head}`)
                return { output: toCanonicalJson(confirmed) }
            }
            case 'unlock': {
                this.#fresh = false
                const removed = await unlock(device)
                this.#log(
                    removed
                        ? 'Agent unlock done: the lock was removed'
                        : 'Agent unlock done: there was no lock'
                )
                return { output: toCanonicalJson({ removed }) }
            }
        }
    }

    /**
     * The proposal with the entries that it takes away now (rule 7): the
     * dialog of a confirmation opens with this list, computed again when it
     * opens. `undefined` when the review failed: the error says why.
     */
    async reviewProposal(proposal: EditEvent): Promise<ProposalReview | undefined> {
        let review: ProposalReview | undefined
        await this.#review('setting', CONFIRM_TITLES.Confirm, async (group) => {
            await this.#run(
                'reviewing',
                'Review',
                async () => {
                    review = await this.#scanning((options) =>
                        reviewProposal(this.#device(), proposal.id, options)
                    )
                },
                'none',
                group
            )
        })
        return review
    }

    /**
     * The author confirms an open proposal of an edit of the guards (R69),
     * then checks again, with the lists of the review that the dialog
     * showed: when the edit would take other entries or attachments away
     * now, nothing is applied.
     */
    async confirmProposal(review: ProposalReview): Promise<void> {
        await this.#decide(review.proposal, 'Confirm', (device, run, options) =>
            confirmProposal(
                device,
                {
                    proposal: review.proposal.id,
                    removes: review.removes,
                    affects: review.affects,
                    opens: review.opens
                },
                run,
                options
            )
        )
    }

    /**
     * What a change of a setting of the content store does now (R114): the
     * dialog opens with this review. `undefined` when the review failed (the
     * edit is refused, or the copy cannot be read): the error says why.
     */
    async reviewSetting(request: EditRequest): Promise<StoreSettingReview | undefined> {
        return await this.#review('setting', SETTING_TITLE, (group) =>
            this.#reviewSetting(request, group)
        )
    }

    async #reviewSetting(
        request: EditRequest,
        group: ActionGroup
    ): Promise<StoreSettingReview | undefined> {
        let review: StoreSettingReview | undefined
        await this.#run(
            'reviewing',
            'Review',
            async () => {
                // The review takes the notes from the index of facts (issue 220).
                const click = await this.#settingClick()
                review = await this.#scanning((options) =>
                    reviewStoreSetting(click?.device ?? this.#device(), request, {
                        ...options,
                        ...recordsOfClick(click)
                    })
                )
                click?.learn()
            },
            'none',
            group
        )
        return review
    }

    /**
     * A change of a setting that needs the word of the author only when it
     * takes something away (issue 262, R175): its review, then the change at
     * once when no entry leaves and no published note loses an attachment.
     * Else the review comes back, for the dialog. `undefined` when the change
     * is made, or when the review failed (the error says why). A second list
     * of guards uses it as it is.
     */
    async reviewOrChangeSetting(request: EditRequest): Promise<StoreSettingReview | undefined> {
        const review = await this.reviewSetting(request)
        if (review === undefined) {
            return undefined
        }
        // Only the published notes that leave need the word of the author (issue 262): an
        // entry that is not live leaves at the next publication with no dialog.
        if (
            leavingLive(this.#state.queue, review.removes).length > 0 ||
            review.affects.length > 0
        ) {
            return review
        }
        await this.changeSetting(review)
        return undefined
    }

    /**
     * What a change of a setting of the content store takes from the index of
     * facts (issue 220), as a click with no tick: every note with facts in the
     * index is taken with no stat, and the folders are listed from the file
     * tree of Obsidian. `undefined` when the device keeps no index or no
     * check of this load made the lists: the scans then take the stored
     * state, with a stat of each note.
     */
    async #settingClick(fresh: Iterable<string> = []): Promise<Click | undefined> {
        if (this.#state.queue === undefined || this.#state.listsAsOf !== undefined) {
            return undefined
        }
        const index = await this.#loadedIndex()
        if (index === undefined) {
            return undefined
        }
        await this.#indexEvents
        return index.click(this.#device(), this.host.files, fresh)
    }

    /**
     * The lists after a change of a setting of the content store (issue 220):
     * computed from the copy after the change and from the index of facts,
     * with no check of the vault. Only the notes that join the new or the
     * changed notes are read, for the properties that the build cannot read
     * (issue 224). With no index, or when the lists cannot be made so, the
     * quiet check makes them (issue 232, S4). It never throws: a failure is
     * the line of a check after a run (`done` when the change succeeded).
     */
    async #listsAfterSetting(click: Click | undefined, done: boolean): Promise<void> {
        try {
            if (click !== undefined && (await this.#listsFromIndex(click))) {
                return
            }
            // No check after a run (issue 232, S4): the quiet check makes the
            // lists, at the end of this run, or when the deploy that runs ended.
            this.#checkOwed = true
        } catch (error) {
            const text = done ? DONE.editing : undefined
            const plain = this.#plain(
                error,
                text === undefined ? { kind: 'check' } : { kind: 'after', done: text }
            )
            if (plain.busy) {
                this.#notReady(`Check postponed: ${plain.text}`, plain)
            } else {
                this.#log(`Check failed: ${plain.text}`)
                if (this.#state.error === undefined) {
                    this.#set({ error: plain.text, ...confirmHeadOf(error) })
                }
            }
        }
    }

    /**
     * The lists after a change of a setting, from the index of facts (issue
     * 220). False when they cannot be made so; a busy Starter Kit throws, as
     * for a check.
     */
    async #listsFromIndex(click: Click): Promise<boolean> {
        let status: Awaited<ReturnType<typeof statusWithEdits>>
        try {
            status = await statusWithEdits(click.device, {
                ...recordsOfClick(click),
                settings: (settings) => {
                    this.#set({ settings })
                }
            })
        } catch (error) {
            if (plainOf(error, { kind: 'check' }).busy) {
                throw error
            }
            // A check makes the lists: the technical text goes to the console only (rule 23).
            console.warn(
                `Vault Publish: the lists after the change of the settings come from a check: ${messageOf(error)}`
            )
            return false
        }
        const { queue } = status
        const before = this.#state.queue
        const shown = new Set([...(before?.new ?? []), ...(before?.changed ?? [])])
        const now = new Set([...queue.new, ...queue.changed])
        const blocked = new Map(
            [...(this.#state.choices.blocked ?? [])].filter(([path]) => now.has(path))
        )
        const joined = [...now].filter((path) => !shown.has(path))
        for (const [path, problem] of await this.#blockedOf(click.device.vault, joined)) {
            blocked.set(path, problem)
        }
        this.#fresh = true
        // The note types are ready: the line of a wait goes (issue 219).
        this.#ready()
        this.#set({
            queue,
            edits: status.edits,
            guardedEntries: status.guardedEntries,
            configurationChanged: status.configurationChanged,
            configurationFolders: status.configurationFolders,
            openHashes: status.openHashes,
            obsidianNames: obsidianNamesOf(status.changedByObsidian, status.twins),
            choices: withBlocked(this.#ticksAfterCheck(queue, this.#state.choices), blocked)
        })
        // The index takes what the change read: the notes of a folder that came back.
        click.learn()
        return true
    }

    /**
     * The folders of a note that its menu offers to never publish (issue
     * 207): its folder and each parent, deepest first, none of them on the
     * deny list or inside a folder of it. Before the first check the deny
     * list is not known: `reviewFolder` reads it before the review.
     */
    denyChoices(path: string): readonly FolderChoice[] {
        const denyList = this.#state.settings?.denyList ?? []
        const enabled = this.#state.activity === 'idle'
        return foldersOf(path)
            .filter((folder) => denyEntryOf(folder, denyList) === undefined)
            .map((folder) => ({ action: 'deny', folder, enabled }))
    }

    /**
     * What the menu of a folder of the file explorer offers (issue 207): an
     * allow for an entry of the deny list, nothing for a folder inside one,
     * and a deny for any other folder. Nothing for the top of the vault.
     */
    folderChoice(folder: string): FolderChoice | undefined {
        if (folder === '' || folder === '/') {
            return undefined
        }
        const enabled = this.#state.activity === 'idle'
        const entry = denyEntryOf(folder, this.#state.settings?.denyList ?? [])
        if (entry === undefined) {
            return { action: 'deny', folder, enabled }
        }
        return entry === folder ? { action: 'allow', folder, enabled } : undefined
    }

    /**
     * The deny that the folder filter offers (issue 207): the folder that the
     * filter names (a slash at its end is no part of it), when it is a folder
     * of the vault that the deny list does not cover.
     */
    filterChoice(filter: string, isFolder: (path: string) => boolean): FolderChoice | undefined {
        const folder = filter.trim().replace(/\/+$/u, '')
        if (folder === '' || !isFolder(folder)) {
            return undefined
        }
        const choice = this.folderChoice(folder)
        return choice?.action === 'deny' ? choice : undefined
    }

    /**
     * Reads the settings of the content store when no check read them yet
     * (issue 207), so the menus of a folder know the deny list: as `guards`
     * reads them, with no lock, no network and no read of the vault. A copy
     * that cannot be read leaves them unknown, with no error.
     */
    knowSettings(): Promise<void> {
        if (this.#state.settings !== undefined) {
            return Promise.resolve()
        }
        // One read at a time: a menu opened during it waits for it.
        this.#knowing ??= (async () => {
            try {
                await this.#readSettings(this.#device())
            } catch {
                // No device yet: the settings stay unknown.
            } finally {
                this.#knowing = undefined
            }
        })()
        return this.#knowing
    }

    /** The read of the settings of `knowSettings` that runs. */
    #knowing: Promise<void> | undefined

    /**
     * The review of a choice of a menu of a folder (issue 207): the review of
     * the same edit of the deny list as the settings of the content store
     * (R114), with the same dialog. With no settings yet, it reads them
     * first. A folder that the deny list covers by a parent gets no review:
     * the error names the entry.
     */
    async reviewFolder(choice: FolderChoice): Promise<StoreSettingReview | undefined> {
        if (this.#state.settings === undefined && this.#state.activity === 'idle') {
            try {
                await this.#readSettings(this.#device())
            } catch (error) {
                this.#set({ error: messageOf(error) })
                return undefined
            }
        }
        const denyList = this.#state.settings?.denyList ?? []
        const entry = denyEntryOf(choice.folder, denyList)
        if (choice.action === 'deny' && entry !== undefined) {
            this.#set({
                error: `"${choice.folder}" is never published already: the deny list holds "${entry}"`
            })
            return undefined
        }
        return await this.reviewSetting({ action: choice.action, path: choice.folder })
    }

    /**
     * True when a guard of the author excludes the note or the canvas (issue
     * 225). The one reading that the menus, the commands, the review, the
     * lock mark and the dialog use: the properties of the note in the
     * metadata cache of Obsidian (`host.noteProperties`, read as the guard
     * reads them, `ignoredByProperties`), and the ignored paths of the
     * settings of the content store for a canvas (`knowSettings`).
     */
    isExcluded(path: string): boolean {
        if (isCanvasFile(path)) {
            return this.#state.settings?.ignoredPaths.includes(path) === true
        }
        const properties = this.host.noteProperties?.(path)
        if (hasFalseForm(properties)) {
            // The cache cannot tell `false` from `False`: the guard reads the text.
            const known = this.#guardReads.get(path)
            if (known !== undefined) {
                return known
            }
            void this.readGuard(path)
        }
        return ignoredByProperties(properties)
    }

    /** What the guard says of the text of a note whose cache holds a form of false, by vault path (issue 225). */
    readonly #guardReads = new Map<string, boolean>()

    /**
     * Reads the text of a note whose properties hold a form of false, and
     * keeps what the guard says of it, so that `isExcluded` agrees with the
     * guard (issue 225). The plugin asks it for such notes at the start and at
     * each change of a note.
     */
    async readGuard(path: string): Promise<void> {
        try {
            const text = await this.host.device().vault.read(path)
            if (text !== undefined) {
                this.#guardReads.set(path, namesInProperties(text, IGNORE_PROPERTY))
            }
        } catch {
            // The review reads the text and has the last word.
        }
    }

    /**
     * What the review of the exclusion of notes and canvases says (issue 225),
     * with no scan of the vault (issue 270, R174): the paths that are not as
     * the action wants them yet, and for an exclusion, the published ones
     * among them and the attachments that only they use, from the manifest.
     * A note that the lists show as not published needs no read at all, and
     * "Publish again" takes nothing from the site. A failure shows one plain
     * sentence; the details go to the console (rule 23).
     */
    async reviewExclusion(
        action: ExclusionAction,
        paths: readonly string[]
    ): Promise<ExclusionReview | undefined> {
        return await this.#review('setting', exclusionTitle(action, paths), (group) =>
            this.#reviewExclusion(action, paths, group)
        )
    }

    async #reviewExclusion(
        action: ExclusionAction,
        paths: readonly string[],
        group: ActionGroup
    ): Promise<ExclusionReview | undefined> {
        // The ignored paths of the canvases, before the first check too.
        await this.knowSettings()
        const wanted = sortByCodePoint(paths).filter(
            (path) => this.isExcluded(path) === (action === 'unignore')
        )
        const review: ExclusionReview = { action, paths: wanted, published: [], attachments: [] }
        if (action === 'unignore' || wanted.length === 0) {
            return review
        }
        const { queue } = this.#state
        if (
            queue !== undefined &&
            !wanted.some((path) => queue.changed.includes(path) || queue.unchanged.includes(path))
        ) {
            return review
        }
        try {
            const { published, attachments } = await exclusionFacts(this.#device(), wanted)
            return { ...review, published, attachments }
        } catch (error) {
            const failure = plainFailure(error, EXCLUSION_NOT_CHECKED, 'the review of an exclusion')
            this.#logTo(group, `Review failed: ${messageOf(failure)}`)
            this.#set({ error: messageOf(failure) })
            return undefined
        }
    }

    /**
     * Applies a reviewed exclusion, after the author confirmed what it takes
     * away (issue 225). A note gets or loses its property `publish_ignore`,
     * written through Obsidian, and nothing else: no scan, no commit, no
     * event in the log of the edits, no check (issue 270, R174). A canvas goes
     * on or off the ignored paths in one sealed commit and one push (R129),
     * with no scan either. Nothing is published or deployed, and nothing
     * leaves the site before Publish (rules 4 and 19). The lists follow for
     * these paths only, and the index of facts reads the written notes again.
     */
    async applyExclusion(review: ExclusionReview): Promise<void> {
        if (review.paths.length === 0) {
            return
        }
        await this.#action(
            'setting',
            exclusionTitle(review.action, review.paths),
            'author',
            (group) => this.#applyExclusion(review, group)
        )
    }

    async #applyExclusion(review: ExclusionReview, group: ActionGroup): Promise<void> {
        await this.#run(
            'editing',
            'Exclusion',
            async () => {
                const { action } = review
                const device = this.#device()
                const done: string[] = []
                this.#log(`Exclusion started: ${action} ${String(review.paths.length)} path(s)`)
                try {
                    for (const path of review.paths.filter((one) => !isCanvasFile(one))) {
                        await writeExclusionProperty(device, action, path)
                        done.push(path)
                    }
                    const canvases = review.paths.filter((one) => isCanvasFile(one))
                    if (canvases.length > 0) {
                        // The commit changes the copy: a takedown checks it again first.
                        this.#fresh = false
                        const run = {
                            time: canonicalTime(this.host.now()),
                            device: this.host.deviceName,
                            face: 'plugin'
                        } as const
                        await changeCanvasExclusions(
                            device,
                            canvases.map((path) => ({ action, path })),
                            run
                        )
                        done.push(...canvases)
                    }
                    this.#log(`Exclusion done: ${action} ${String(review.paths.length)} path(s)`)
                } catch (error) {
                    throw plainFailure(error, EXCLUSION_NOT_DONE, 'the exclusion')
                } finally {
                    // The notes that were written: writes of the tool, no edits.
                    const notes = done.filter((one) => !isCanvasFile(one))
                    await this.#wrote(notes)
                    for (const path of notes) {
                        this.#reread(path)
                    }
                    await this.#listsAfterExclusion(device, action, done)
                }
            },
            'none',
            group
        )
    }

    /**
     * The lists after an exclusion from the menus (issue 270): only the rows
     * of its paths change, with no check. A published note that is published
     * again is unchanged when its file has the published text, from its
     * manifest entry; when that cannot be read, it is a changed note until
     * the next check. The ignored paths of the settings follow the canvases.
     */
    async #listsAfterExclusion(
        device: Device,
        action: ExclusionAction,
        paths: readonly string[]
    ): Promise<void> {
        if (paths.length === 0) {
            return
        }
        const { settings } = this.#state
        const canvases = paths.filter((one) => isCanvasFile(one))
        if (settings !== undefined && canvases.length > 0) {
            const ignoredPaths =
                action === 'ignore'
                    ? [...settings.ignoredPaths, ...canvases]
                    : settings.ignoredPaths.filter((one) => !canvases.includes(one))
            this.#set({ settings: { ...settings, ignoredPaths } })
        }
        const before = this.#state.queue
        if (before === undefined) {
            return
        }
        let publishedText: readonly string[] = []
        const leaving = paths.filter((one) => before.toRemove.includes(one))
        if (action === 'unignore' && leaving.length > 0) {
            try {
                publishedText = (await exclusionFacts(device, leaving, true)).publishedText
            } catch (error) {
                console.warn(
                    `Vault Publish: the lists show the notes published again as changed until the next check: ${messageOf(error)}`
                )
            }
        }
        const queue = this.#state.queue ?? before
        const next = queueAfterExclusion(
            queue,
            paths.map((path) => ({ path, action, publishedText: publishedText.includes(path) }))
        )
        this.#set({ queue: next, choices: this.#ticksAfterCheck(next, this.#state.choices) })
    }

    /**
     * The author changes a setting of the content store with the review that
     * the dialog showed (R114): when the change would do something else now,
     * nothing is applied. The lists then follow the change, from the index of
     * facts, with no scan of the vault (issue 220); without an index, or
     * when they cannot be made so, the quiet check makes them (issue 232, S4).
     */
    async changeSetting(review: StoreSettingReview): Promise<void> {
        await this.#action('setting', SETTING_TITLE, 'author', (group) =>
            this.#changeSetting(review, group)
        )
    }

    async #changeSetting(review: StoreSettingReview, group: ActionGroup): Promise<void> {
        await this.#run(
            'editing',
            'Settings',
            async () => {
                const click = await this.#settingClick()
                const device = click?.device ?? this.#device()
                this.#log(`Settings started: ${review.action} "${review.path}"`)
                this.#fresh = false
                const run = {
                    time: canonicalTime(this.host.now()),
                    device: this.host.deviceName,
                    face: 'plugin'
                } as const
                let done = false
                try {
                    const events = await this.#scanning((options) =>
                        changeStoreSetting(device, review, run, {
                            ...options,
                            ...recordsOfClick(click)
                        })
                    )
                    done = true
                    const last = events.at(-1)
                    this.#log(
                        `Settings done: ${review.action} "${review.path}" (${last?.state ?? 'applied'})`
                    )
                } finally {
                    // Also after a refusal: the copy is as the change left it.
                    await this.#listsAfterSetting(click, done)
                }
            },
            'none',
            group
        )
    }

    /**
     * A change of the home topics (R153): `topic` adds a tag at the end,
     * `untopic` removes it, `raise` moves it one place up (so a move down of
     * a tag is a `raise` of the next one). It publishes nothing and takes
     * nothing away, so it needs no dialog: its review and its change run one
     * after the other, as a change of the noindex folders that the author
     * confirms. When the review refuses it, the error says why.
     */
    async changeHomeTopic(action: 'topic' | 'untopic' | 'raise', tag: string): Promise<void> {
        await this.#reviewThenChange({ action, path: tag })
    }

    /** A review and its change at once, with no dialog: the change is the group of the log (issue 245). */
    async #reviewThenChange(request: EditRequest): Promise<void> {
        const review = await this.reviewSetting(request)
        if (review !== undefined) {
            await this.changeSetting(review)
        }
    }

    /**
     * A change of the third-party note types (R179): `thirdparty` adds a note
     * type, `unthirdparty` removes it. It is no guard: it publishes nothing and
     * takes nothing away, so it needs no dialog, as a change of the home
     * topics. The change is live at the next deploy.
     */
    async changeThirdParty(action: 'thirdparty' | 'unthirdparty', name: string): Promise<void> {
        await this.#reviewThenChange({ action, path: name })
    }

    /**
     * A change of the all-rights-reserved note types (R182): `reserved` adds a
     * note type, `unreserved` removes it, as a change of the third-party note
     * types: no guard, no dialog, live at the next deploy.
     */
    async changeReserved(action: 'reserved' | 'unreserved', name: string): Promise<void> {
        await this.#reviewThenChange({ action, path: name })
    }

    /**
     * Hides a property on the site (R218): the name joins the private
     * properties at once, with no dialog, as it takes nothing away but what
     * the author names. To show a property again has a dialog, so it goes
     * through `reviewSetting` and `changeSetting`. Live at the next deploy.
     */
    async hideProperty(name: string): Promise<void> {
        await this.#reviewThenChange({ action: 'hide', path: name })
    }

    /** The author rejects an open proposal of an edit of the guards (R69), then checks again. */
    async rejectProposal(proposal: EditEvent): Promise<void> {
        await this.#decide(proposal, 'Reject', (device, run, options) =>
            rejectProposal(device, proposal.id, run, options)
        )
    }

    /**
     * Runs the scans of an edit of the guards with the line of their progress
     * (issue 207): the header shows what the review or the edit does, as for
     * a check, and the line goes at the end.
     */
    async #scanning<T>(work: (options: EditOptions) => Promise<T>): Promise<T> {
        const startedAt = this.host.now()
        try {
            return await work({
                progress: (progress) => {
                    this.#progress(progress, startedAt)
                }
            })
        } finally {
            if (this.#state.progress !== undefined) {
                const { progress: _ended, ...rest } = this.#state
                this.#state = rest
                this.#set({})
            }
        }
    }

    async #decide(
        proposal: EditEvent,
        name: 'Confirm' | 'Reject',
        work: (device: Device, run: Run, options: EditOptions) => Promise<EditEvent>
    ): Promise<void> {
        await this.#action('setting', CONFIRM_TITLES[name], 'author', (group) =>
            this.#decideIn(proposal, name, work, group)
        )
    }

    async #decideIn(
        proposal: EditEvent,
        name: 'Confirm' | 'Reject',
        work: (device: Device, run: Run, options: EditOptions) => Promise<EditEvent>,
        group: ActionGroup
    ): Promise<void> {
        await this.#run(
            'editing',
            name,
            async () => {
                const device = this.#device()
                this.#log(`${name} started: ${proposal.action} "${proposal.path}"`)
                this.#fresh = false
                const run = {
                    time: canonicalTime(this.host.now()),
                    device: this.host.deviceName,
                    face: 'plugin'
                } as const
                const event = await this.#scanning((options) => work(device, run, options))
                // The edit of a canvas writes no file of the vault (R129).
                if (
                    event.state === 'confirmed' &&
                    isNoteEdit(event.action) &&
                    !isCanvasFile(event.path)
                ) {
                    await this.#wrote([event.path])
                }
                this.#log(`${name} done: ${event.action} "${event.path}" (${event.state})`)
            },
            'author',
            group
        )
    }

    /**
     * The author confirms the state of the content store at this commit,
     * after the difference that an error named (R104), then checks again.
     */
    async confirmState(head: string): Promise<void> {
        await this.#action('setting', TOOL_GROUPS.confirm_store_state[1], 'author', (group) =>
            this.#confirmState(head, group)
        )
    }

    async #confirmState(head: string, group: ActionGroup): Promise<void> {
        await this.#run(
            'editing',
            'Confirmation of the state',
            async () => {
                this.#log(`Confirmation of the state started: ${head}`)
                this.#fresh = false
                const { confirmed } = await confirmState(this.#device(), head, {
                    time: canonicalTime(this.host.now()),
                    device: this.host.deviceName,
                    face: 'plugin'
                })
                this.#log(
                    confirmed
                        ? `Confirmation of the state done: ${head} is sealed`
                        : 'Confirmation of the state done: the state was sealed already'
                )
            },
            'author',
            group
        )
    }

    /** Pulls the content store into the copy, on a click of the author (R67), then checks again. */
    async pull(): Promise<void> {
        await this.#action('other', 'Pull', 'author', (group) =>
            this.#run(
                'pulling',
                'Pull',
                async () => {
                    this.#log('Pull started')
                    this.#fresh = false
                    await this.host.pull()
                    this.#log('Pull done')
                },
                'author',
                group
            )
        )
    }

    /**
     * The plan at the click (issue 223): made from the vault, again with
     * each path left out that the vault no longer allows (`leaveOut`), and
     * with each note held that it adds and that the author did not tick.
     * Nothing that the author did not tick is published: a plan that still
     * names one stops the publication. A leaving out takes one path out of
     * the selection, so it ends by itself and spends none of `tries`; a
     * preparation again for notes that changed spends one.
     */
    async #planAtClick(
        device: Device,
        first: NormalSelection,
        ticked: Ticked,
        tries: { left: number },
        click: Click | undefined
    ): Promise<{ prepared: Prepared; selection: NormalSelection; left: LeftOut[] }> {
        let selection = first
        const left: LeftOut[] = []
        // The holds that the vault refused: a note that comes back is no
        // change that a hold solves.
        const refusedHolds = new Set<string>()
        for (;;) {
            let prepared: Prepared
            try {
                prepared = await prepare(
                    device,
                    selection,
                    this.#pluginRun(),
                    click === undefined ? {} : { records: click.records }
                )
            } catch (error) {
                if (!(error instanceof SelectionError)) {
                    throw error
                }
                const next = leaveOut(selection, error)
                if (next === undefined) {
                    throw notPublished(error, NOT_PREPARED)
                }
                // The technical text goes to the console only (rule 23).
                console.warn(`Vault Publish: left out of the publication: ${error.message}`)
                if (
                    next.selection.hold.length < selection.hold.length &&
                    error.path !== undefined
                ) {
                    refusedHolds.add(error.path)
                }
                selection = next.selection
                if (next.left !== undefined) {
                    left.push(next.left)
                }
                continue
            }
            const { stored } = prepared
            // A note that the author did not tick waits for the next publication.
            const unticked = [...stored.plan.publish, ...stored.plan.update].filter(
                (path) => !ticked.notes.has(path)
            )
            if (unticked.length > 0) {
                if (unticked.some((path) => refusedHolds.has(path))) {
                    throw notPublished(
                        new Error(
                            `a note that the author did not tick cannot be held: ${unticked.join(', ')}`
                        ),
                        UNTICKED
                    )
                }
                if (tries.left === 0) {
                    throw notPublished(
                        new Error(
                            `the plan of the click still changed after ${String(CLICK_PLANS)} plans`
                        ),
                        KEPT_CHANGING
                    )
                }
                tries.left -= 1
                const waits = new Set(unticked)
                const included = new Set(selection.include)
                selection = {
                    ...selection,
                    include: selection.include.filter((path) => !waits.has(path)),
                    hold: sortByCodePoint([
                        ...new Set([
                            ...selection.hold,
                            ...unticked.filter((path) => !included.has(path))
                        ])
                    ])
                }
                this.#log(
                    `Publication: changed since the lists were refreshed, so it waits for the next publication: ${unticked.map((path) => `"${path}"`).join(', ')}`
                )
                continue
            }
            const extra = untickedOf(stored.plan, selection, ticked)
            if (extra.length > 0) {
                throw notPublished(
                    new Error(
                        `the plan names notes that the author did not tick: ${extra.join(', ')}`
                    ),
                    UNTICKED
                )
            }
            // The index takes what the click read (issue 232).
            click?.learn()
            return { prepared, selection, left }
        }
    }

    /**
     * What a click takes from the index of facts (issue 232, item 4b), or
     * `undefined` when the device keeps none: the ticked notes, at their
     * paths now, are always read.
     */
    async #click(
        choices: Choices,
        moved: ReadonlyMap<string, MovedTicks>
    ): Promise<Click | undefined> {
        const index = await this.#loadedIndex()
        if (index === undefined) {
            return undefined
        }
        // A published note whose change on disk Obsidian missed (issue 246):
        // Obsidian reads it again, and the click takes its guards from its
        // text, so a dropped event never hides a guard (rule 4).
        const lists = this.#state.queue
        const published = new Set([...(lists?.changed ?? []), ...(lists?.unchanged ?? [])])
        const missed = await rereadMissed(this.host.missedChanges, undefined, (path) =>
            published.has(path)
        )
        await this.#indexEvents
        const { queue, edits, guardedEntries, openHashes } = this.#state
        const fresh =
            queue === undefined
                ? [...moved.keys()]
                : clickReads(
                      queue,
                      choices,
                      edits ?? [],
                      guardedEntries ?? [],
                      openHashes ?? new Map(),
                      moved.keys()
                  )
        return index.click(this.#device(), this.host.files, [...fresh, ...missed])
    }

    /**
     * The ticked notes that the plan at the click does not publish and that
     * no line names yet (issue 223): a note that a guard now takes off the
     * site, and a note that is no longer in the vault. Nothing is removed
     * from the site for a deleted note (rule 19). A note held for another
     * reason (a file above the size limit, a canvas that is held) is in the
     * skipped notes of the report.
     */
    async #gone(
        ticked: Ticked,
        stored: StoredPlan,
        left: readonly LeftOut[],
        movedFrom: ReadonlySet<string>
    ): Promise<LeftOut[]> {
        // A path that a rename took the tick from is no gone note.
        const named = new Set([...left.map((one) => one.path), ...movedFrom])
        const planned = new Set([...stored.plan.publish, ...stored.plan.update])
        const forced = new Set(stored.plan.forcedRemove)
        const stat = this.host.stat?.bind(this.host)
        const gone: LeftOut[] = []
        for (const path of sortByCodePoint([...ticked.notes])) {
            if (named.has(path) || planned.has(path)) {
                continue
            }
            if (forced.has(path)) {
                gone.push({ path, text: underGuardText(path) })
            } else if (
                stat !== undefined &&
                (await stat(path).catch(() => undefined)) === undefined
            ) {
                gone.push({ path, text: notInVaultText(path) })
            }
        }
        return gone
    }

    /**
     * The text of the lock of the device, for the confirmation of its
     * removal: `undefined` when there is none, or when the settings name no
     * device.
     */
    async lockText(): Promise<string | undefined> {
        try {
            return await this.host.device().local.readLock()
        } catch {
            return undefined
        }
    }

    /**
     * Removes the lock that a run left when it stopped halfway (a crash, a
     * power cut, Obsidian closed during a run), then checks again. The next
     * publication, takedown or plan of an agent puts the copy back (PUB-27,
     * PUB-94).
     * Only when no run of any face runs on this device.
     */
    async unlock(): Promise<void> {
        await this.#action('other', TOOL_GROUPS.unlock[1], 'author', (group) =>
            this.#run(
                'unlocking',
                'Unlock',
                async () => {
                    this.#fresh = false
                    const removed = await unlock(this.#device())
                    this.#log(
                        removed
                            ? 'Unlock done: the lock was removed'
                            : 'Unlock done: there was no lock'
                    )
                },
                'author',
                group
            )
        )
    }
}
