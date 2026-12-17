import type { NoteTypes } from '../publishing/ports.ts'

// The Obsidian Starter Kit plugin inside Obsidian, as the publishing logic
// needs it: the note type of each note (decision R61). The plugin of the
// Starter Kit answers through its API, `recognizeNoteTypes(paths)`, with the
// same document as its command line program (`osk-cli recognize`), which the
// Rust implementation runs. The logic reads the document strictly.

/** The id of the Starter Kit plugin in Obsidian. */
export const STARTER_KIT_ID = 'obsidian-starter-kit'

/** What this face reads of `app`: the plugins that Obsidian loaded. */
export interface PluginHost {
    readonly plugins: { readonly plugins: Readonly<Record<string, unknown>> }
    /** The index of Obsidian, which says what it has not indexed yet (issue 264). */
    readonly metadataCache?: { getFileCache(file: unknown): unknown }
    readonly vault?: { getFileByPath(path: string): unknown }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
}

/**
 * The API of the Starter Kit plugin and its `recognizeNoteTypes`, found again
 * at each call. It throws when the plugin is not enabled, or when it has no
 * `recognizeNoteTypes` (a version before the batch API).
 */
type Recognize = (this: unknown, paths: string[]) => unknown

function recognizerOf(app: PluginHost): { api: unknown; recognize: Recognize } {
    const plugin = app.plugins.plugins[STARTER_KIT_ID]
    const api = isRecord(plugin) ? plugin['api'] : undefined
    const recognize = isRecord(api) ? api['recognizeNoteTypes'] : undefined
    if (typeof recognize !== 'function') {
        throw plugin === undefined
            ? new StarterKitProblem(
                  'not enabled',
                  'the Obsidian Starter Kit plugin is not enabled in this vault'
              )
            : new StarterKitProblem(
                  'too old',
                  'the Obsidian Starter Kit plugin has no recognizeNoteTypes: it needs a newer version'
              )
    }
    return { api, recognize: recognize as Recognize }
}

/**
 * Why the Starter Kit gave no note types (issue 219): it is not enabled, it
 * is too old, Obsidian still indexed the notes after every retry, or another
 * error. The view shows a plain message for each kind.
 */
export type StarterKitProblemKind = 'not enabled' | 'too old' | 'busy' | 'failed'

/** An error of the Starter Kit in Obsidian, with its kind. Its message is the technical text. */
export class StarterKitProblem extends Error {
    readonly kind: StarterKitProblemKind
    /** For a busy answer: the note that Obsidian has not indexed, when the answer names it. */
    readonly note: string | undefined

    constructor(kind: StarterKitProblemKind, message: string, note?: string) {
        super(message)
        this.name = 'StarterKitProblem'
        this.kind = kind
        this.note = note
    }
}

/** The kind of the error of the Starter Kit in this error or in its causes, if one is there. */
export function starterKitProblemOf(error: unknown): StarterKitProblemKind | undefined {
    const seen = new Set<unknown>()
    let current = error
    while (current instanceof Error && !seen.has(current)) {
        if (current instanceof StarterKitProblem) {
            return current.kind
        }
        seen.add(current)
        current = current.cause
    }
    return undefined
}

/**
 * The note that a busy answer of the Starter Kit names, in this error or in
 * its causes (issue 264): `undefined` for any other error, and for a busy
 * answer that names no note.
 */
export function busyNoteOfError(error: unknown): string | undefined {
    const seen = new Set<unknown>()
    let current = error
    while (current instanceof Error && !seen.has(current)) {
        if (current instanceof StarterKitProblem) {
            return current.kind === 'busy' ? current.note : undefined
        }
        seen.add(current)
        current = current.cause
    }
    return undefined
}

/**
 * The answers of the Starter Kit that say "busy, ask again later" (issue
 * 219): a later question can succeed. Each one is the start of its error
 * text, as the plugin of the Starter Kit gives it. Every other error is final.
 */
const BUSY_ANSWERS: readonly string[] = ['Obsidian has not indexed the note yet']

/** True when this error text of the Starter Kit says that a later question can succeed. */
export function isBusyAnswer(error: string): boolean {
    return BUSY_ANSWERS.some((start) => error.startsWith(start))
}

/** The note that a busy answer names: `Obsidian has not indexed the note yet: "<path>" (…`. */
export function busyNoteOf(error: string): string | undefined {
    return /^Obsidian has not indexed the note yet: "(.+?)" \(/u.exec(error)?.[1]
}

/** The first wait before the Starter Kit is asked again after a busy answer. Each next wait is twice as long. */
export const NOTE_TYPES_RETRY_FIRST = 1000

/**
 * The longest time from the first question to the start of the last retry
 * (issue 219). The Starter Kit waits up to 10 s for the metadata of a note in
 * each question, so a question that is busy every time ends in less than a
 * minute.
 */
export const NOTE_TYPES_RETRY_BOUND = 45 * 1000

/** The clock of the retries: the tests give one that does not sleep. */
export interface RetryClock {
    /** Milliseconds of a clock that only goes forward. */
    now(): number
    wait(ms: number): Promise<void>
}

const REAL_CLOCK: RetryClock = {
    now: () => performance.now(),
    wait: (ms) =>
        new Promise((resolve) => {
            setTimeout(resolve, ms)
        })
}

/**
 * The longest wait for the answer of the Starter Kit to one question. The
 * question of a check of 20,000 notes took about 12 s in Obsidian.
 */
export const NOTE_TYPES_LIMIT = 5 * 60 * 1000

/**
 * The Starter Kit of a running Obsidian. Each question finds the plugin
 * again: it can be turned off, updated or turned on between two runs. It
 * throws when the plugin is not enabled, when it has no `recognizeNoteTypes`
 * (a version before the batch API), when it gives no success, and when it
 * does not answer within `limit` milliseconds: every wait of a run has an end
 * (issue 151). An answer that says that Obsidian still indexes a note is no
 * failure (issue 219): the question is asked again after 1 s, 2 s, 4 s and
 * so on, until `NOTE_TYPES_RETRY_BOUND`. `ready` makes the same first two
 * tests, with no question (issue 149). `matchingRules` gives the matching rules of
 * the plugin, for the note types of the stored state (issue 232).
 */
export function starterKitNoteTypes(
    app: PluginHost,
    limit = NOTE_TYPES_LIMIT,
    clock: RetryClock = REAL_CLOCK
): NoteTypes {
    return {
        // A throw in the executor rejects the promise.
        ready: () =>
            new Promise((resolve) => {
                recognizerOf(app)
                resolve()
            }),
        matchingRules: () => matchingRulesOf(app),
        unindexed: (paths) => unindexedOf(app, paths),
        async recognize(paths, options) {
            const started = clock.now()
            let wait = NOTE_TYPES_RETRY_FIRST
            let asked = 0
            for (;;) {
                const result = await askOnce(app, paths, limit)
                asked += 1
                if (isRecord(result) && result['success'] === true) {
                    return result['data']
                }
                const error = isRecord(result) ? result['error'] : undefined
                const text = `the Obsidian Starter Kit plugin gave an error: ${typeof error === 'string' ? error : 'no message'}`
                if (typeof error !== 'string' || !isBusyAnswer(error)) {
                    throw new StarterKitProblem('failed', text)
                }
                const elapsed = clock.now() - started
                // The bound of a publication that waits for a minute only (issue 264).
                const bound = Math.min(NOTE_TYPES_RETRY_BOUND, options?.within ?? Infinity)
                if (elapsed + wait > bound) {
                    throw new StarterKitProblem(
                        'busy',
                        `${text} (asked ${String(asked)} times in ${String(Math.round(elapsed / 1000))} s)`,
                        busyNoteOf(error)
                    )
                }
                await clock.wait(wait)
                wait *= 2
            }
        }
    }
}

/**
 * The paths that Obsidian has not indexed: a file that exists and has no
 * cache entry yet (issue 264). A path with no file, or a host that does not
 * show its index, gives none.
 */
function unindexedOf(app: PluginHost, paths: readonly string[]): string[] {
    const { metadataCache, vault } = app
    if (metadataCache === undefined || vault === undefined) {
        return []
    }
    return paths.filter((path) => {
        const file = vault.getFileByPath(path)
        return file !== null && file !== undefined && !isRecord(metadataCache.getFileCache(file))
    })
}

/**
 * The matching rules of the Starter Kit, as a text (issue 232, item 4b): the
 * note types that its API lists (`listNoteTypes`, with their mappings, in
 * their order) and the version of the plugin. The type of a note comes from
 * them, its path and its properties only. `undefined` when the plugin cannot
 * list them: every note is asked.
 */
async function matchingRulesOf(app: PluginHost): Promise<string | undefined> {
    try {
        const plugin = app.plugins.plugins[STARTER_KIT_ID]
        const api = isRecord(plugin) ? plugin['api'] : undefined
        const list = isRecord(api) ? api['listNoteTypes'] : undefined
        if (typeof list !== 'function') {
            return undefined
        }
        const answer: unknown = await (list as (this: unknown) => unknown).call(api)
        if (!isRecord(answer) || answer['success'] !== true || !Array.isArray(answer['data'])) {
            return undefined
        }
        const manifest = isRecord(plugin) ? plugin['manifest'] : undefined
        const version = isRecord(manifest) ? manifest['version'] : undefined
        return JSON.stringify({
            version: typeof version === 'string' ? version : null,
            noteTypes: answer['data']
        })
    } catch {
        return undefined
    }
}

/** One question to the Starter Kit, with its time limit: the answer as the plugin gives it. */
async function askOnce(app: PluginHost, paths: readonly string[], limit: number): Promise<unknown> {
    const { api, recognize } = recognizerOf(app)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(
                new StarterKitProblem(
                    'failed',
                    `the Obsidian Starter Kit plugin did not answer within ${String(Math.round(limit / 1000))} s`
                )
            )
        }, limit)
    })
    try {
        // A throw of the API becomes a rejection of the question.
        return await Promise.race([
            Promise.resolve().then<unknown>(() => recognize.call(api, [...paths])),
            late
        ])
    } finally {
        clearTimeout(timer)
    }
}
