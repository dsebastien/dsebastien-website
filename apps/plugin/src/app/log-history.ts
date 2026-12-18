import type { DeployReport } from '../publishing/deploy.ts'
import type { LogLine, Report } from './center.ts'
import type { DeviceStorage } from './rename-journal.ts'

// The history of the Log tab (issue 245, decision R181): one group per action
// that the author or an agent started (a publication, a takedown, a deploy, a
// check, a change of a setting), with its title, its time, its report and its
// lines. What runs inside an action stays in its group; what the center does
// by itself gets none. It is kept in the local storage of Obsidian on this
// device only, as the device settings: nothing in the vault, nothing in the
// content store. It holds paths and counts, never the text of a note.

/** The key of the history in the local storage of Obsidian. */
export const HISTORY_KEY = 'dsebastien-vault-publish-log-history'

/** The version of the form of the kept history: another version reads as an empty history. */
export const HISTORY_VERSION = 1

/** The groups that the log keeps when the setting is empty. */
export const DEFAULT_KEPT_GROUPS = 50

/** The most groups that the setting allows. */
export const MAX_KEPT_GROUPS = 500

/** The most lines of one group: the lines after it are counted, not kept. */
export const GROUP_LINES = 200

/** What an action is. */
export type GroupKind = 'publication' | 'takedown' | 'deploy' | 'check' | 'setting' | 'other'

const KINDS: readonly GroupKind[] = [
    'publication',
    'takedown',
    'deploy',
    'check',
    'setting',
    'other'
]

/** Who started an action. */
export type StartedBy = 'author' | 'agent'

/** What an action is: its kind, who started it, its title. */
export interface GroupStart {
    readonly kind: GroupKind
    readonly by: StartedBy
    readonly title: string
}

/** One group of the log: one action, with its report and its lines. */
export interface LogGroup extends GroupStart {
    /** Unique in the history of this device. */
    readonly id: number
    /** The time of its start, in the canonical form: the time of its first line. */
    readonly at: string
    readonly lines: readonly LogLine[]
    /** The lines after the cap of `GROUP_LINES`, counted only. */
    readonly dropped?: number
    /** The report of a publication or a takedown of the action. */
    readonly report?: Report
    /** The report of the deploy of the action, without the output of the deploy. */
    readonly deploy?: DeployReport
    /** True while the action, its deploy or its refresh of the lists runs. Memory only. */
    readonly running?: true
    /** True while the deploy of the action runs. Memory only. */
    readonly deploying?: true
}

/**
 * The group of one started action, as the controller writes it. The group
 * comes into the history with its first line, report or deploy: an action
 * that says nothing adds no group. It runs while one hold is left: the
 * action holds it from its start, its deploy and its refresh of the lists
 * hold it too.
 */
export interface ActionGroup {
    line(line: LogLine): void
    report(report: Report): void
    deploy(report: DeployReport): void
    deploying(on: boolean): void
    hold(): void
    release(): void
    /** True once the group came into the history (it may have been removed since). */
    came(): boolean
}

/** The number of groups to keep, from the text of the setting: empty or not a whole number gives 50, more than 500 gives 500. */
export function keptGroupsOf(text: string): number {
    const value = text.trim()
    if (!/^\d+$/u.test(value)) {
        return DEFAULT_KEPT_GROUPS
    }
    const count = Number(value)
    if (count < 1) {
        return DEFAULT_KEPT_GROUPS
    }
    return Math.min(count, MAX_KEPT_GROUPS)
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isArrayOf(value: unknown, item: (one: unknown) => boolean): boolean {
    return Array.isArray(value) && value.every(item)
}

const isText = (value: unknown): boolean => typeof value === 'string'

const isObject = (value: unknown): boolean => isRecord(value)

/** The lists of a publication report that the view reads. */
const PUBLICATION_LISTS = [
    'published',
    'updated',
    'removed',
    'forcedRemoved',
    'attachmentsRemoved',
    'moved',
    'skipped',
    'failed',
    'originalsNotVerified',
    'warnings'
] as const

function isReport(value: unknown): value is Report {
    if (!isRecord(value) || !isRecord(value['report'])) {
        return false
    }
    const inner = value['report']
    const addresses = isArrayOf(
        value['addresses'],
        (one) => isRecord(one) && isText(one['path']) && isText(one['url'])
    )
    const optional = (key: string, check: (one: unknown) => boolean): boolean =>
        value[key] === undefined || check(value[key])
    if (value['kind'] === 'takedown') {
        return (
            addresses &&
            isArrayOf(inner['takenDown'], isText) &&
            isArrayOf(inner['warnings'], isObject) &&
            optional('lists', isObject)
        )
    }
    return (
        value['kind'] === 'publication' &&
        addresses &&
        PUBLICATION_LISTS.every((key) => Array.isArray(inner[key])) &&
        optional('leftOut', (one) => isArrayOf(one, isText)) &&
        optional('skipped', (one) => isArrayOf(one, isObject)) &&
        optional('withheldCards', (one) => isArrayOf(one, isObject)) &&
        optional('heldCanvases', (one) => isArrayOf(one, isObject)) &&
        optional('destination', isObject) &&
        optional('removals', isObject) &&
        optional('lists', isObject)
    )
}

function isDeployReport(value: unknown): value is DeployReport {
    return (
        isRecord(value) &&
        isText(value['push']) &&
        isText(value['build']) &&
        isText(value['deploy']) &&
        typeof value['live'] === 'boolean' &&
        typeof value['uploaded'] === 'number' &&
        typeof value['deleted'] === 'number' &&
        isArrayOf(value['warnings'], isText)
    )
}

function isGroup(value: unknown): value is LogGroup {
    return (
        isRecord(value) &&
        Number.isSafeInteger(value['id']) &&
        isText(value['at']) &&
        KINDS.includes(value['kind'] as GroupKind) &&
        (value['by'] === 'author' || value['by'] === 'agent') &&
        isText(value['title']) &&
        isArrayOf(
            value['lines'],
            (one) => isRecord(one) && isText(one['time']) && isText(one['text'])
        ) &&
        (value['dropped'] === undefined || Number.isSafeInteger(value['dropped'])) &&
        (value['report'] === undefined || isReport(value['report'])) &&
        (value['deploy'] === undefined || isDeployReport(value['deploy']))
    )
}

/** The kept groups, or the reason why they cannot be read. */
function readKept(kept: unknown): LogGroup[] | string {
    if (kept === null || kept === undefined) {
        return []
    }
    if (!isRecord(kept)) {
        return 'it is not an object'
    }
    if (kept['version'] !== HISTORY_VERSION) {
        const version = kept['version']
        return `its version is ${version === undefined ? 'missing' : JSON.stringify(version)}, not ${String(HISTORY_VERSION)}`
    }
    const groups = kept['groups']
    if (!Array.isArray(groups)) {
        return 'it has no list of groups'
    }
    const bad = groups.findIndex((group) => !isGroup(group))
    if (bad >= 0) {
        return `its group ${String(bad)} has another form`
    }
    // Nothing runs after a load: the memory marks are dropped.
    return (groups as LogGroup[]).map(
        ({ running: _running, deploying: _deploying, ...group }) => group
    )
}

/** A group without its memory marks, as it is kept. */
function keptForm(group: LogGroup): LogGroup {
    const { running: _running, deploying: _deploying, ...kept } = group
    return kept
}

/** What the history needs: where it is kept, the limit of groups, and who hears its changes. */
export interface HistoryOptions {
    /** The local storage of Obsidian; none keeps the history in memory. */
    readonly storage?: DeviceStorage
    /** The number of groups to keep, read at each new group and at `trim`. */
    readonly limit?: () => number
    /** Called after each change of the groups. */
    readonly changed?: () => void
    /**
     * Called with the groups that a limit or a full storage removed, after the
     * change: the controller closes what they showed, as for a removal.
     */
    readonly removed?: (groups: readonly LogGroup[]) => void
}

/** True for the error of a local storage that is full, in any browser. */
function isQuotaError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
        return false
    }
    const { name, message } = error as { name?: unknown; message?: unknown }
    return name === 'QuotaExceededError' || (typeof message === 'string' && /quota/iu.test(message))
}

/**
 * The history of the Log tab of this device. Each change makes a new list and
 * a new object for the changed group only, so a view keeps the others as they
 * are (a selection in them stays, issue 196). Each change is saved at once.
 */
export class LogHistory {
    #groups: readonly LogGroup[]
    #nextId: number
    readonly #options: HistoryOptions
    /** The groups that a limit or a full storage removed, told after the change. */
    #dropped: LogGroup[] = []

    constructor(options: HistoryOptions) {
        this.#options = options
        let read: LogGroup[] | string
        try {
            read = readKept(options.storage?.loadLocalStorage(HISTORY_KEY) ?? null)
        } catch (error) {
            read = error instanceof Error ? error.message : String(error)
        }
        if (typeof read === 'string') {
            console.warn(
                `Vault Publish: the history of the log cannot be read, so it starts empty: ${read}`
            )
        }
        this.#groups = typeof read === 'string' ? [] : read
        this.#nextId = Math.max(0, ...this.#groups.map((group) => group.id)) + 1
    }

    /** The groups, oldest first. */
    get groups(): readonly LogGroup[] {
        return this.#groups
    }

    /**
     * The group of a new action, held once: the action releases it at its
     * end. `now` gives the time of a group whose first news is no line.
     */
    start(start: GroupStart, now: () => string): ActionGroup {
        let id: number | undefined
        let holds = 1
        let deploying = false
        const change = (edit: (group: LogGroup) => LogGroup, at?: string): void => {
            if (id === undefined) {
                id = this.#nextId
                this.#nextId += 1
                // A group whose first news comes after its last release does not run.
                const group: LogGroup = {
                    ...start,
                    id,
                    at: at ?? now(),
                    lines: [],
                    ...(holds > 0 ? { running: true as const } : {})
                }
                this.#groups = [...this.#groups, group]
            }
            const own = id
            this.#groups = this.#groups.map((group) => (group.id === own ? edit(group) : group))
            // A new group, and a group that ends, can bring the history over the limit.
            this.#trim()
            this.#changed()
        }
        const marks = (group: LogGroup): LogGroup => {
            const { running: _running, deploying: _deploying, ...rest } = group
            return {
                ...rest,
                ...(holds > 0 ? { running: true as const } : {}),
                ...(deploying ? { deploying: true as const } : {})
            }
        }
        return {
            line: (line) => {
                change(
                    (group) =>
                        group.lines.length < GROUP_LINES
                            ? { ...group, lines: [...group.lines, line] }
                            : { ...group, dropped: (group.dropped ?? 0) + 1 },
                    line.time
                )
            },
            report: (report) => {
                change((group) => ({ ...group, report }))
            },
            deploy: (report) => {
                change((group) => ({ ...group, deploy: report }))
            },
            deploying: (on) => {
                deploying = on
                change(marks)
            },
            hold: () => {
                holds += 1
            },
            release: () => {
                holds = Math.max(0, holds - 1)
                // The group ends with its last hold; a group that never came stays away.
                if (holds === 0 && id !== undefined && this.#groups.some((one) => one.id === id)) {
                    change(marks)
                }
            },
            came: () => id !== undefined
        }
    }

    /** Removes one group. False when it runs or is not there. */
    remove(id: number): boolean {
        const group = this.#groups.find((one) => one.id === id)
        if (group === undefined || group.running === true) {
            return false
        }
        this.#groups = this.#groups.filter((one) => one.id !== id)
        this.#changed()
        return true
    }

    /** Removes every group, but the groups of the actions that still run. */
    clear(): void {
        const kept = this.#groups.filter((group) => group.running === true)
        if (kept.length === this.#groups.length) {
            return
        }
        this.#groups = kept
        this.#changed()
    }

    /** Applies the limit at once: the oldest groups go first, an action that runs stays. */
    trim(): void {
        if (this.#trim()) {
            this.#changed()
        }
    }

    /** True when it removed groups. */
    #trim(): boolean {
        const limit = this.#options.limit?.() ?? DEFAULT_KEPT_GROUPS
        const before = this.#groups.length
        while (this.#groups.length > limit && this.#dropOldest()) {
            // One more group goes.
        }
        return this.#groups.length !== before
    }

    /** Drops the oldest group that does not run. False when every group runs. */
    #dropOldest(): boolean {
        const oldest = this.#groups.findIndex((group) => group.running !== true)
        if (oldest < 0) {
            return false
        }
        const group = this.#groups[oldest]
        if (group !== undefined) {
            this.#dropped.push(group)
        }
        this.#groups = this.#groups.filter((_, index) => index !== oldest)
        return true
    }

    #changed(): void {
        this.#save()
        this.#options.changed?.()
        const dropped = this.#dropped
        if (dropped.length > 0) {
            this.#dropped = []
            this.#options.removed?.(dropped)
        }
    }

    /**
     * Saves the history. Only a storage that is full drops the oldest groups,
     * until it fits; any other failure keeps every group in memory, with the
     * technical text in the console only (rule 23).
     */
    #save(): void {
        const storage = this.#options.storage
        if (storage === undefined) {
            return
        }
        for (;;) {
            try {
                storage.saveLocalStorage(HISTORY_KEY, {
                    version: HISTORY_VERSION,
                    groups: this.#groups.map(keptForm)
                })
                return
            } catch (error) {
                const text = error instanceof Error ? error.message : String(error)
                if (!isQuotaError(error)) {
                    console.warn(
                        `Vault Publish: the history of the log could not be saved, it stays in memory: ${text}`
                    )
                    return
                }
                console.warn(
                    `Vault Publish: the history of the log could not be saved, so its oldest group goes: ${text}`
                )
                if (!this.#dropOldest()) {
                    return
                }
            }
        }
    }
}
