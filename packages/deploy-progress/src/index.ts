// The progress of a deploy (issue 231). The deploy script writes one event
// per step start, count and end, and the plugin reads them: from the output
// of the script (a line with a prefix) and from a progress file of the
// device that the script writes itself, so that the progress survives a
// reload of Obsidian. From the events and the lengths of the last deploys,
// this module gives the state, the time left and the slow step. It reads no
// clock and no file: the callers give the time and the text.

/** The start of a line of the standard output of the deploy that is an event. */
export const PROGRESS_PREFIX = 'DEPLOY-PROGRESS '

/** The variable of the environment that gives the deploy the path of its progress file. The files beside it are named below. */
export const PROGRESS_VARIABLE = 'DEPLOY_PROGRESS_FILE'

/** The progress file of the deploy that runs or ran last, one event per line. */
export const PROGRESS_FILE = 'deploy-progress.jsonl'

/** The file of the lengths of the steps of the last deploys. */
export const HISTORY_FILE = 'deploy-history.json'

/** The file that the plugin makes to ask the deploy to stop. */
export const STOP_FILE = 'deploy-stop'

/** The steps of a deploy, in the order that they run. */
export const STEP_IDS = [
    'check',
    'removal',
    'upload',
    'images',
    'build',
    'switch',
    'live',
    'cleanup',
    'search'
] as const

export type StepId = (typeof STEP_IDS)[number]

interface StepInfo {
    /** What the step does, for a sentence: "building". */
    readonly doing: string
    /** What its count counts. */
    readonly unit?: string
    /** `now`: a stop ends it at once. `wait`: a stop waits for its end, because it cannot stop safely. */
    readonly stop: 'now' | 'wait'
}

const STEPS: Record<StepId, StepInfo> = {
    check: { doing: 'checking the release', stop: 'now' },
    removal: { doing: 'removing images that must leave', unit: 'images', stop: 'wait' },
    upload: { doing: 'uploading', unit: 'files', stop: 'now' },
    images: { doing: 'preparing image sizes', unit: 'images', stop: 'now' },
    build: { doing: 'building', unit: 'pages', stop: 'now' },
    switch: { doing: 'putting the new version online', stop: 'wait' },
    live: { doing: 'waiting for the site to show the new version', stop: 'wait' },
    cleanup: { doing: 'cleaning up old files', stop: 'wait' },
    search: { doing: 'telling the search engines', stop: 'wait' }
}

/** Whether a stop ends the step at once, or waits for its end. */
export function stopPolicy(step: StepId): 'now' | 'wait' {
    return STEPS[step].stop
}

/** What the sentence about a step says it does, for example "building". */
export function doingOf(step: StepId): string {
    return STEPS[step].doing
}

/** One event of a deploy. Times are canonical UTC texts. */
export type ProgressEvent =
    | { readonly kind: 'begin'; readonly at: string; readonly takedown: boolean }
    | {
          readonly kind: 'start'
          readonly step: StepId
          readonly at: string
          readonly total?: number
      }
    | {
          readonly kind: 'count'
          readonly step: StepId
          readonly at: string
          readonly done: number
          readonly total?: number
      }
    | { readonly kind: 'end'; readonly step: StepId; readonly at: string }
    | { readonly kind: 'takedown'; readonly at: string }
    | { readonly kind: 'stopping'; readonly at: string }
    | {
          readonly kind: 'finish'
          readonly at: string
          readonly ok: boolean
          /** The result line of the deploy, as an object: a later load of the plugin reads it from the file. */
          readonly result?: Readonly<Record<string, unknown>>
      }

/** The line of the standard output for an event. */
export function progressLine(event: ProgressEvent): string {
    return `${PROGRESS_PREFIX}${JSON.stringify(event)}`
}

function isStep(value: unknown): value is StepId {
    return typeof value === 'string' && (STEP_IDS as readonly string[]).includes(value)
}

function isCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isTime(value: unknown): value is string {
    return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

/**
 * The event of a line, from the standard output (with the prefix) or from the
 * progress file (without it), or `undefined` for any other line.
 */
export function eventOf(line: string): ProgressEvent | undefined {
    const text = line.replace(/\r$/u, '').replace(/^\uFEFF/u, '')
    const json = text.startsWith(PROGRESS_PREFIX) ? text.slice(PROGRESS_PREFIX.length) : text
    if (!json.startsWith('{')) {
        return undefined
    }
    let value: unknown
    try {
        value = JSON.parse(json)
    } catch {
        return undefined
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined
    }
    const event = value as Record<string, unknown>
    const { kind, at, step, done, total } = event
    if (!isTime(at)) {
        return undefined
    }
    const totalPart = isCount(total) ? { total } : {}
    switch (kind) {
        case 'begin':
            return typeof event['takedown'] === 'boolean'
                ? { kind, at, takedown: event['takedown'] }
                : undefined
        case 'start':
            return isStep(step) ? { kind, step, at, ...totalPart } : undefined
        case 'count':
            return isStep(step) && isCount(done)
                ? { kind, step, at, done, ...totalPart }
                : undefined
        case 'end':
            return isStep(step) ? { kind, step, at } : undefined
        case 'takedown':
        case 'stopping':
            return { kind, at }
        case 'finish': {
            const result = event['result']
            const kept =
                typeof result === 'object' && result !== null && !Array.isArray(result)
                    ? { result: result as Readonly<Record<string, unknown>> }
                    : {}
            return typeof event['ok'] === 'boolean'
                ? { kind, at, ok: event['ok'], ...kept }
                : undefined
        }
        default:
            return undefined
    }
}

/** The events of a text of lines (the progress file, or the output of the deploy), in order. */
export function eventsOf(text: string): ProgressEvent[] {
    return text
        .split('\n')
        .map(eventOf)
        .filter((event): event is ProgressEvent => event !== undefined)
}

/** A step of a deploy, with its times in milliseconds and its count. */
export interface StepState {
    readonly step: StepId
    readonly startedAt: number
    readonly endedAt?: number
    readonly done?: number
    readonly total?: number
}

/** What the events of one deploy say. */
export interface ProgressState {
    /** When the deploy began, in milliseconds. Absent before its first event. */
    readonly startedAt?: number
    readonly takedown: boolean
    /** The steps that started, in order. */
    readonly steps: readonly StepState[]
    /** The step that runs now: absent between two steps and after the end. */
    readonly current?: StepState
    readonly finished?: {
        readonly at: number
        readonly ok: boolean
        /** The result line of the deploy, when the deploy wrote it. */
        readonly result?: Readonly<Record<string, unknown>>
    }
    /** True when the deploy saw the request to stop. */
    readonly stopping: boolean
}

/** The state of the last deploy of the events: a `begin` starts a new one. */
export function foldProgress(events: readonly ProgressEvent[]): ProgressState {
    let startedAt: number | undefined
    let takedown = false
    let steps: StepState[] = []
    let finished: ProgressState['finished']
    let stopping = false
    for (const event of events) {
        const time = Date.parse(event.at)
        switch (event.kind) {
            case 'begin':
                startedAt = time
                takedown = event.takedown
                steps = []
                finished = undefined
                stopping = false
                break
            case 'start':
                startedAt ??= time
                steps.push({
                    step: event.step,
                    startedAt: time,
                    ...(event.total === undefined ? {} : { total: event.total })
                })
                break
            case 'count': {
                const last = steps.at(-1)
                if (last?.step === event.step && last.endedAt === undefined) {
                    steps[steps.length - 1] = {
                        ...last,
                        done: event.done,
                        ...(event.total === undefined ? {} : { total: event.total })
                    }
                }
                break
            }
            case 'end': {
                const last = steps.at(-1)
                if (last?.step === event.step && last.endedAt === undefined) {
                    steps[steps.length - 1] = { ...last, endedAt: time }
                }
                break
            }
            case 'takedown':
                takedown = true
                break
            case 'stopping':
                stopping = true
                break
            case 'finish':
                finished = {
                    at: time,
                    ok: event.ok,
                    ...(event.result === undefined ? {} : { result: event.result })
                }
                break
        }
    }
    const last = steps.at(-1)
    const current = finished === undefined && last?.endedAt === undefined ? last : undefined
    return {
        ...(startedAt === undefined ? {} : { startedAt }),
        takedown,
        steps,
        ...(current === undefined ? {} : { current }),
        ...(finished === undefined ? {} : { finished }),
        stopping
    }
}

/** How many deploys the history keeps. */
export const HISTORY_SIZE = 5

/** The length of each step of one deploy, in milliseconds. */
export type DeployTimes = Partial<Record<StepId, number>>

/** The lengths of the steps of the last deploys of this device, the newest last. */
export interface History {
    readonly deploys: readonly DeployTimes[]
}

/** The history of its file, or an empty one when the text is missing or broken. */
export function historyOf(text: string | undefined): History {
    if (text === undefined) {
        return { deploys: [] }
    }
    try {
        const value: unknown = JSON.parse(text)
        if (typeof value !== 'object' || value === null) {
            return { deploys: [] }
        }
        const deploys = (value as { deploys?: unknown }).deploys
        if (!Array.isArray(deploys)) {
            return { deploys: [] }
        }
        const kept: DeployTimes[] = []
        for (const one of deploys as unknown[]) {
            if (typeof one !== 'object' || one === null || Array.isArray(one)) {
                return { deploys: [] }
            }
            const times: Record<string, number> = {}
            for (const [name, length] of Object.entries(one)) {
                if (!isStep(name) || !isCount(length)) {
                    return { deploys: [] }
                }
                times[name] = length
            }
            kept.push(times)
        }
        return { deploys: kept.slice(-HISTORY_SIZE) }
    } catch {
        return { deploys: [] }
    }
}

/** The text of the history file. */
export function historyText(history: History): string {
    return `${JSON.stringify({ deploys: history.deploys.slice(-HISTORY_SIZE) }, null, 4)}\n`
}

/**
 * The history with the deploy of the state added, when it went live (a
 * deploy that failed or stopped says nothing of the usual length). A step
 * that ran twice counts its time together.
 */
export function withDeploy(history: History, state: ProgressState): History {
    if (state.finished?.ok !== true) {
        return history
    }
    const times: Record<string, number> = {}
    for (const one of state.steps) {
        if (one.endedAt !== undefined) {
            times[one.step] = (times[one.step] ?? 0) + (one.endedAt - one.startedAt)
        }
    }
    return { deploys: [...history.deploys, times as DeployTimes].slice(-HISTORY_SIZE) }
}

/** The median length of a step over the deploys of the history that ran it. */
export function medianMs(history: History, step: StepId): number | undefined {
    const lengths = history.deploys
        .map((one) => one[step])
        .filter((one): one is number => one !== undefined)
        .sort((one, two) => one - two)
    if (lengths.length === 0) {
        return undefined
    }
    const middle = Math.floor(lengths.length / 2)
    const high = lengths[middle] ?? 0
    return lengths.length % 2 === 1 ? high : ((lengths[middle - 1] ?? 0) + high) / 2
}

/**
 * The time left in milliseconds, or `undefined` when nothing says it: the
 * rest of the current step (from its count rate when it has a count, else
 * its median minus the time spent) plus the medians of the steps still to
 * run. A step with no history counts for nothing.
 */
export function timeLeftMs(
    state: ProgressState,
    history: History,
    nowMs: number
): number | undefined {
    if (state.finished !== undefined || state.startedAt === undefined) {
        return undefined
    }
    let left = 0
    let known = false
    const { current } = state
    if (current !== undefined) {
        const spent = Math.max(nowMs - current.startedAt, 0)
        const median = medianMs(history, current.step)
        if (current.done !== undefined && current.total !== undefined && current.done > 0) {
            left += Math.max(current.total - current.done, 0) * (spent / current.done)
            known = true
        } else if (median !== undefined) {
            left += Math.max(median - spent, 0)
            known = true
        }
    }
    const started = new Set(state.steps.map((one) => one.step))
    const from = current === undefined ? -1 : STEP_IDS.indexOf(current.step)
    for (const [index, step] of STEP_IDS.entries()) {
        const median = medianMs(history, step)
        if (index > from && !started.has(step) && median !== undefined) {
            left += median
            known = true
        }
    }
    return known ? Math.round(left) : undefined
}

/** The least extra time of a slow step, in milliseconds: 2 minutes more than its median. */
export const SLOW_EXTRA_MS = 2 * 60_000

/**
 * The step that is slow now, if one is: it runs more than twice its median
 * and at least 2 minutes more than its median. With no history for the step,
 * the deploy is slow only after the time limit of the settings.
 */
export function slowStep(
    state: ProgressState,
    history: History,
    nowMs: number,
    limitMs: number
): StepId | undefined {
    const { current } = state
    if (current === undefined || state.startedAt === undefined) {
        return undefined
    }
    const median = medianMs(history, current.step)
    if (median === undefined) {
        return nowMs - state.startedAt >= limitMs ? current.step : undefined
    }
    const spent = nowMs - current.startedAt
    return spent > 2 * median && spent - median >= SLOW_EXTRA_MS ? current.step : undefined
}

function capital(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1)
}

function numberText(value: number): string {
    return value.toLocaleString('en-US')
}

/**
 * What the step says it does, with its count: "Building 8,400 of 20,777
 * pages", "Building: 120 pages so far" (no total), "Putting the new version
 * online" (no count).
 */
export function stepText(step: StepState, lower = false): string {
    const { doing, unit } = STEPS[step.step]
    const say = (text: string): string => (lower ? text : capital(text))
    if (step.done === undefined || unit === undefined) {
        return say(doing)
    }
    return step.total === undefined
        ? `${say(doing)}: ${numberText(step.done)} ${unit} so far`
        : `${say(doing)} ${numberText(step.done)} of ${numberText(step.total)} ${unit}`
}

/** "6 min left", "1 h 5 min left", "less than 1 min left". */
export function leftText(ms: number): string {
    const minutes = Math.ceil(ms / 60_000)
    if (ms < 60_000) {
        return 'less than 1 min left'
    }
    if (minutes < 60) {
        return `${String(minutes)} min left`
    }
    const rest = minutes % 60
    return `${String(Math.floor(minutes / 60))} h${rest === 0 ? '' : ` ${String(rest)} min`} left`
}
