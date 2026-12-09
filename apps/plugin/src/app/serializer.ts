import type {
    ListRefresh,
    RefreshMoment,
    RefreshOptions,
    RefreshResult
} from '../publishing/ports.ts'
import type { PluginHost } from './starter-kit.ts'
import { isChangedByObsidian } from '../publishing/names.ts'

// The Dataview Serializer inside Obsidian, as the publishing logic needs it:
// the refresh of the frozen lists of the notes of a plan (PUB-35, decision
// R71). The plugin answers through its API, `refreshNotes(paths, options)`,
// with one outcome per note (version 3.10.0 or later: it reports its progress
// and stops at a signal, issue 231). The face reads the answer strictly: an
// answer that it cannot read refreshes no note. Every text that it gives is
// plain: the technical detail goes to the console only (rule 23).

/** The id of the Dataview Serializer plugin in Obsidian. */
export const SERIALIZER_ID = 'dataview-serializer'

/**
 * The longest time without progress: a refresh that moves is never cut, one
 * that does not report a note for this long is stopped through its signal and
 * its notes stay owed (issue 231).
 */
export const IDLE_LIMIT = 2 * 60 * 1000

/** The longest wait for the answer of a serializer that was told to stop. */
const STOP_GRACE = 30 * 1000

/** The first version of the Dataview Serializer with progress and stop (issue 231). */
const MINIMUM_VERSION = [3, 10, 0] as const

/** The line for the author when the plugin has no progress and no stop. */
export const SERIALIZER_TOO_OLD =
    'the Dataview Serializer plugin needs an update: update it in the community plugins of Obsidian, then publish again. The lists are published as saved'

/** The outcomes of a note that count as refreshed (rule 7 of "The frozen lists of a note"). */
const REFRESHED: ReadonlySet<string> = new Set(['updated', 'unchanged'])

/** Why a note with another outcome is not refreshed. */
const NOT_REFRESHED: ReadonlyMap<string, string> = new Map([
    ['no-queries', 'the Dataview Serializer found no list to update in this note'],
    [
        'ignored',
        'the Dataview Serializer ignores this note (it has the ignore property of the Dataview Serializer, or it is an Excalidraw drawing or a note named Canvas): its lists are published as saved'
    ],
    ['not-found', 'the Dataview Serializer found no note at this path'],
    ['conflict', 'the note changed during the refresh: its lists are published as saved'],
    ['failed', 'a list of this note could not be updated'],
    ['not-run', 'the refresh did not run'],
    // The words of a stopped note come with the moment and the reason (`stoppedText`).
    ['stopped', 'the update was stopped before this note']
])

/** Why no note is refreshed, for each state of the answer that is not `ready`. */
const STATES: ReadonlyMap<string, string> = new Map([
    [
        'disabled-on-device',
        'the Dataview Serializer is turned off on this device: the lists are published as saved'
    ],
    ['dataview-not-loaded', 'Dataview is not loaded: the lists are published as saved'],
    [
        'dataview-index-not-ready',
        'the index of Dataview is not ready yet (Obsidian just started): the lists are published as saved. Make the plan again in a moment'
    ],
    [
        'dataview-index-busy',
        'Dataview is still indexing recent edits: the lists are published as saved. Make the plan again in a moment'
    ]
])

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
}

/** True when the value is a list of objects whose given keys are texts. */
function isListOf(value: unknown, keys: readonly string[]): value is Record<string, string>[] {
    return (
        Array.isArray(value) &&
        value.every((item) => isRecord(item) && keys.every((key) => typeof item[key] === 'string'))
    )
}

/**
 * True when Obsidian gives this path another form: its own `normalizePath`
 * changes it, or the rule of the tool says so (`isChangedByObsidian`, also
 * when the face has no Obsidian). The serializer would then refresh another
 * file, maybe a note that is not in the plan (issue 110): such a path is not
 * asked. A plan never publishes such a note (decision R72).
 */
function changedByObsidian(path: string, normalize: (path: string) => string): boolean {
    return normalize(path) !== path || isChangedByObsidian(path)
}

/** The same message for every path: no note is refreshed. */
function noneRefreshed(paths: readonly string[], message: string, wrote: boolean): RefreshResult {
    return {
        refreshed: new Set(),
        written: new Map(),
        wrote,
        problems: paths.map((path) => ({ path, message }))
    }
}

/** The notes that Dataview has not indexed yet, when the answer names them (`stalePaths`). */
function staleOf(answer: Record<string, unknown>): string {
    const stale = answer['stalePaths']
    return Array.isArray(stale) &&
        stale.length > 0 &&
        stale.every((path) => typeof path === 'string')
        ? ` (not indexed yet: ${stale.map((path: string) => `"${path}"`).join(', ')})`
        : ''
}

/** What a stopped refresh says about a note that it did not reach (issue 231). */
interface Stop {
    readonly moment: RefreshMoment
    /** The refresh made no progress for the limit (else the author stopped it). */
    readonly stalled: boolean
    readonly limit: number
}

function waitText(limit: number): string {
    return limit >= 60_000
        ? `${String(Math.round(limit / 60_000))} min`
        : `${String(Math.max(1, Math.round(limit / 1000)))} s`
}

/** The line of a note that a stopped refresh did not reach, or that did not settle. */
function stoppedText(stop: Stop, settled = true): string {
    const why = stop.stalled
        ? `the Dataview Serializer made no progress for ${waitText(stop.limit)}, so the update was stopped`
        : 'the update of the lists was stopped'
    const what = settled
        ? `${why} before this note`
        : `${why}, and the lists of this note may not show the last change of another note yet`
    return stop.moment === 'after-run'
        ? `${what}: it goes on at the next publication`
        : `${what}: the lists are published as saved`
}

/** The technical detail of a note goes to the console. */
function detailOf(path: string, text: string): void {
    console.warn(`Vault Publish: Dataview Serializer, "${path}": ${text}`)
}

/** Reads the answer of `refreshNotes` for these paths, or gives `undefined` when it cannot. */
function readAnswer(
    paths: readonly string[],
    answer: unknown,
    stop: Stop
): RefreshResult | undefined {
    if (!isRecord(answer) || !Array.isArray(answer['notes'])) {
        return undefined
    }
    const state = answer['state']
    const notes: unknown[] = answer['notes']
    if (typeof state !== 'string' || (state !== 'ready' && !STATES.has(state))) {
        return undefined
    }
    if (notes.length !== paths.length) {
        return undefined
    }
    // The notes of a stop that wrote before it: they ran, and may not be settled.
    const unsettledList = answer['unsettledPaths']
    const unsettled = new Set<string>(
        Array.isArray(unsettledList)
            ? unsettledList.filter((one): one is string => typeof one === 'string')
            : []
    )
    const refreshed = new Set<string>()
    const written = new Map<string, number>()
    const problems: { path: string; message: string }[] = []
    // A note of a ready answer was reached, whatever its outcome, but a note
    // whose refresh did not run (R131).
    const answered = new Set<string>()
    let wrote = false
    for (const [index, path] of paths.entries()) {
        const entry = notes[index]
        if (
            !isRecord(entry) ||
            entry['path'] !== path ||
            (entry['resolvedPath'] !== null && typeof entry['resolvedPath'] !== 'string') ||
            !Number.isSafeInteger(entry['writes']) ||
            (entry['writes'] as number) < 0 ||
            typeof entry['outcome'] !== 'string' ||
            !isListOf(entry['errors'], ['query', 'message']) ||
            !isListOf(entry['skipped'], ['query', 'reason'])
        ) {
            return undefined
        }
        const { outcome, errors, skipped } = entry
        if (!REFRESHED.has(outcome) && !NOT_REFRESHED.has(outcome)) {
            return undefined
        }
        // `writes`: how many times the serializer wrote the note in this call
        // (one pass or more), also when a later pass failed.
        const writes = entry['writes'] as number
        if (writes > 0 || outcome === 'updated' || outcome === 'conflict') {
            // `updated` with no write: another program brought the refreshed
            // text during the refresh. A conflict: another write changed the
            // note. Either way the text is not the one of the first scan.
            wrote = true
        }
        if (writes > 0 && typeof entry['resolvedPath'] === 'string') {
            written.set(entry['resolvedPath'], writes)
        }
        const notSettled =
            unsettled.has(path) ||
            (typeof entry['resolvedPath'] === 'string' && unsettled.has(entry['resolvedPath']))
        // A note that was stopped, or that did not settle, is still owed (issue 231).
        if (state === 'ready' && outcome !== 'not-run' && outcome !== 'stopped' && !notSettled) {
            answered.add(path)
        }
        if (state === 'ready' && notSettled && outcome !== 'stopped') {
            problems.push({ path, message: stoppedText(stop, false) })
        } else if (state === 'ready' && outcome === 'stopped') {
            problems.push({ path, message: stoppedText(stop) })
        } else if (state !== 'ready') {
            problems.push({ path, message: `${STATES.get(state) ?? state}${staleOf(answer)}` })
        } else if (REFRESHED.has(outcome) && entry['resolvedPath'] !== path) {
            // The serializer processed another file than the one of this path.
            problems.push({
                path,
                message:
                    'the Dataview Serializer refreshed another file than this one: its lists are published as saved'
            })
        } else if (REFRESHED.has(outcome) && errors.length === 0 && skipped.length === 0) {
            refreshed.add(path)
        } else if (errors.length > 0) {
            detailOf(
                path,
                `a query failed: ${errors.map((error) => (error['query'] === '' ? String(error['message']) : `${String(error['query'])}: ${String(error['message'])}`)).join('; ')}`
            )
            problems.push({
                path,
                message:
                    'a list of this note could not be updated: its lists are published as saved'
            })
        } else if (skipped.length > 0) {
            detailOf(
                path,
                `a query kept its old output: ${skipped.map((query) => `${String(query['query'])}: ${String(query['reason'])}`).join('; ')}`
            )
            problems.push({
                path,
                message:
                    'a list of this note kept its old content: its lists are published as saved'
            })
        } else {
            problems.push({ path, message: NOT_REFRESHED.get(outcome) ?? outcome })
        }
    }
    return { refreshed, written, wrote, problems, answered }
}

/**
 * The words of a problem after a run (R84): no plan follows, so the lists
 * are not published as saved, they stay as they are in the note.
 */
function afterRun(message: string): string {
    return message
        .replaceAll('the lists are published as saved', 'the lists stay as they are')
        .replaceAll('its lists are published as saved', 'its lists stay as they are')
        .replaceAll(
            'then publish again. The lists are published as saved',
            'then publish again. The lists stay as they are'
        )
        .replaceAll(
            'Make the plan again in a moment',
            'Publish again later, or run the Dataview Serializer on the note later'
        )
}

/** The same result, with the words of `moment`. */
function worded(result: RefreshResult, moment: RefreshMoment): RefreshResult {
    return moment === 'after-run'
        ? {
              ...result,
              problems: result.problems.map((one) => ({ ...one, message: afterRun(one.message) }))
          }
        : result
}

/**
 * The Dataview Serializer of a running Obsidian. Each refresh finds the
 * plugin again: it can be turned off, updated or turned on between two runs.
 * It never throws: a plugin that is not enabled, too old, that makes no
 * progress for the limit, or that gives an answer that cannot be read
 * refreshes no note, and says why.
 *
 * The limit is a time without progress (issue 231): the serializer reports
 * each note that it does, and a refresh that moves is never cut. One that
 * reports nothing for `limit` is stopped through its signal, and the notes
 * that it did not reach are not in `answered`: the caller keeps them owed.
 *
 * A refresh that is still running after its stop is not asked again: the
 * next refresh waits for it first, at most `limit` in all (issue 151).
 *
 * @param normalize `normalizePath` of Obsidian
 * @param limit the longest time without progress, in milliseconds
 */
export function serializerLists(
    app: PluginHost,
    normalize: (path: string) => string,
    limit = IDLE_LIMIT
): ListRefresh {
    let running: Promise<unknown> = Promise.resolve()
    return {
        async refresh(given, moment = 'before-plan', options) {
            return worded(await refreshOnce(given, moment, options), moment)
        }
    }

    async function refreshOnce(
        given: readonly string[],
        moment: RefreshMoment,
        options: RefreshOptions | undefined
    ): Promise<RefreshResult> {
        const changed = given.filter((path) => changedByObsidian(path, normalize))
        const paths = given.filter((path) => !changedByObsidian(path, normalize))
        const started = performance.now()
        // The Stop of the author ends the wait too (review of issue 231).
        const waited = await settledWithin(running, limit, options?.signal)
        if (waited === 'stopped') {
            // The earlier call can still write: the plan is computed again. No
            // note was reached: every note stays owed.
            return {
                ...noneRefreshed(given, stoppedText({ moment, stalled: false, limit }), true),
                answered: new Set()
            }
        }
        if (waited === 'late') {
            return noneRefreshed(
                given,
                'the Dataview Serializer still runs an earlier refresh: the lists are published as saved',
                true
            )
        }
        // The wait for an earlier call and the first note of this one share one limit (issue 151).
        const left = Math.max(0, limit - (performance.now() - started))
        const { result, call } = await refreshOf(app, paths, limit, left, moment, options)
        running = call
        return {
            ...result,
            // A path that is never asked: asking it again changes nothing (R131).
            answered: new Set([...(result.answered ?? []), ...changed]),
            problems: [
                ...result.problems,
                ...changed.map((path) => ({
                    path,
                    message:
                        'the name of this file has a character that Obsidian changes (a no-break space or a backslash, for example): its lists are published as saved'
                }))
            ]
        }
    }
}

/** Waits for a promise, at most `limit` milliseconds, and until `signal` aborts. */
async function settledWithin(
    promise: Promise<unknown>,
    limit: number,
    signal: AbortSignal | undefined
): Promise<'done' | 'late' | 'stopped'> {
    if (signal?.aborted === true) {
        return 'stopped'
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort = (): void => undefined
    const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => {
            resolve('late')
        }, limit)
    })
    const stopped = new Promise<'stopped'>((resolve) => {
        onAbort = () => {
            resolve('stopped')
        }
        signal?.addEventListener('abort', onAbort, { once: true })
    })
    try {
        return await Promise.race([
            promise.then(
                () => 'done' as const,
                () => 'done' as const
            ),
            late,
            stopped
        ])
    } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
    }
}

/** True when the plugin reports a version of `MINIMUM_VERSION` or later. */
function isNewEnough(plugin: unknown): boolean {
    const manifest = isRecord(plugin) ? plugin['manifest'] : undefined
    const version = isRecord(manifest) ? manifest['version'] : undefined
    const found = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)/u.exec(version) : null
    if (found === null) {
        return false
    }
    const numbers = [Number(found[1]), Number(found[2]), Number(found[3])]
    for (const [index, minimum] of MINIMUM_VERSION.entries()) {
        const number = numbers[index] ?? 0
        if (number !== minimum) {
            return number > minimum
        }
    }
    return true
}

type RefreshNotes = (this: unknown, paths: string[], options: unknown) => unknown

/**
 * Asks the serializer for these paths. The refresh is stopped through a
 * signal when it makes no progress for `limit` (or when the caller aborts
 * `options.signal`), and the serializer then answers for the notes that it
 * did not reach. A serializer that does not answer after the stop either, for
 * the grace, gives no answer: no note is refreshed. `call` is the call
 * itself, which can run after that.
 */
async function refreshOf(
    app: PluginHost,
    paths: readonly string[],
    limit: number,
    left: number,
    moment: RefreshMoment,
    options: RefreshOptions | undefined
): Promise<{ result: RefreshResult; call: Promise<unknown> }> {
    const done = (result: RefreshResult): { result: RefreshResult; call: Promise<unknown> } => ({
        result,
        call: Promise.resolve()
    })
    if (paths.length === 0) {
        return done(noneRefreshed([], '', false))
    }
    const plugin = app.plugins.plugins[SERIALIZER_ID]
    const api = isRecord(plugin) ? plugin['api'] : undefined
    const refreshNotes = isRecord(api) ? api['refreshNotes'] : undefined
    if (plugin === undefined) {
        return done(
            noneRefreshed(
                paths,
                'the Dataview Serializer plugin is not enabled in this vault: the lists are published as saved',
                false
            )
        )
    }
    if (typeof refreshNotes !== 'function' || !isNewEnough(plugin)) {
        return done(noneRefreshed(paths, SERIALIZER_TOO_OLD, false))
    }
    const own = new AbortController()
    const grace = Math.min(limit, STOP_GRACE)
    let stalled = false
    let idle: ReturnType<typeof setTimeout> | undefined
    let gone: ReturnType<typeof setTimeout> | undefined
    // Resolves when the refresh was told to stop and did not answer in time.
    const lost = new Promise<'lost'>((resolve) => {
        own.signal.addEventListener(
            'abort',
            () => {
                gone = setTimeout(() => {
                    resolve('lost')
                }, grace)
            },
            { once: true }
        )
    })
    const arm = (wait = limit): void => {
        clearTimeout(idle)
        idle = setTimeout(() => {
            // After a Stop of the author, the time limit says nothing (review of issue 231).
            if (!own.signal.aborted) {
                stalled = true
                own.abort()
            }
        }, wait)
    }
    const outer = options?.signal
    const relay = (): void => {
        own.abort()
    }
    if (outer?.aborted === true) {
        own.abort()
    } else {
        outer?.addEventListener('abort', relay, { once: true })
    }
    arm(left)
    // A throw of the API becomes a rejection of the call.
    const call: Promise<unknown> = Promise.resolve().then(() =>
        (refreshNotes as RefreshNotes).call(api, [...paths], {
            onProgress: (progress: Parameters<NonNullable<RefreshOptions['onProgress']>>[0]) => {
                arm()
                try {
                    options?.onProgress?.(progress)
                } catch (error) {
                    console.warn(
                        `Vault Publish: the progress of the refresh failed: ${String(error)}`
                    )
                }
            },
            signal: own.signal
        })
    )
    let answer: unknown
    try {
        answer = await Promise.race([call, lost])
    } catch (error) {
        console.warn(
            `Vault Publish: the refresh of the Dataview Serializer failed: ${error instanceof Error ? error.message : String(error)}`
        )
        // A note can have been written before the error: the plan is
        // computed again.
        return {
            result: noneRefreshed(
                paths,
                'the Dataview Serializer failed: the lists are published as saved',
                true
            ),
            call
        }
    } finally {
        clearTimeout(idle)
        clearTimeout(gone)
        outer?.removeEventListener('abort', relay)
    }
    const stop: Stop = { moment, stalled, limit }
    if (answer === 'lost') {
        return {
            result: noneRefreshed(paths, stoppedText(stop), true),
            call
        }
    }
    return {
        result:
            readAnswer(paths, answer, stop) ??
            noneRefreshed(
                paths,
                'the Dataview Serializer gave an answer that could not be understood: the lists are published as saved',
                true
            ),
        call
    }
}
