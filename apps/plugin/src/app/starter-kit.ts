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
        throw new Error(
            plugin === undefined
                ? 'the Obsidian Starter Kit plugin is not enabled in this vault'
                : 'the Obsidian Starter Kit plugin has no recognizeNoteTypes: it needs a newer version'
        )
    }
    return { api, recognize: recognize as Recognize }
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
 * (issue 151). `ready` makes the same first two tests, with no question
 * (issue 149).
 */
export function starterKitNoteTypes(app: PluginHost, limit = NOTE_TYPES_LIMIT): NoteTypes {
    return {
        // A throw in the executor rejects the promise.
        ready: () =>
            new Promise((resolve) => {
                recognizerOf(app)
                resolve()
            }),
        async recognize(paths) {
            const { api, recognize } = recognizerOf(app)
            let timer: ReturnType<typeof setTimeout> | undefined
            const late = new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(
                        new Error(
                            `the Obsidian Starter Kit plugin did not answer within ${String(Math.round(limit / 1000))} s`
                        )
                    )
                }, limit)
            })
            let result: unknown
            try {
                // A throw of the API becomes a rejection of the question.
                result = await Promise.race([
                    Promise.resolve().then<unknown>(() => recognize.call(api, [...paths])),
                    late
                ])
            } finally {
                clearTimeout(timer)
            }
            if (!isRecord(result) || result['success'] !== true) {
                const error = isRecord(result) ? result['error'] : undefined
                throw new Error(
                    `the Obsidian Starter Kit plugin gave an error: ${typeof error === 'string' ? error : 'no message'}`
                )
            }
            return result['data']
        }
    }
}
