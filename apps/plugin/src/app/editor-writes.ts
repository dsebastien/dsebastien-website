import type { Vault } from '../publishing/ports.ts'

// The writes of the tool into the notes of the vault, in Obsidian (issue 106):
// the state property after a publication and the ignore property of an edit
// of the guards go through the vault of Obsidian (`app.vault.process`), as an
// edit in its editor. A write through Node, beside Obsidian, can race with a
// save of the editor: the editor can then write its older text over it, or
// lose what the author typed. It imports no Obsidian: the plugin gives it the
// two methods of the vault of Obsidian that it uses.

/** What the writes need of the vault of Obsidian. */
export interface EditorVault<File> {
    /** The note of Obsidian for this vault path (by its Obsidian path, issue 114), or `null` when Obsidian does not know it or it has a twin (R72). */
    getFileByPath(path: string): File | null
    /** Saves each open editor of the note, so that text that the author typed is in the note. */
    saveOpenEditors(file: File): Promise<void>
    /** Reads the note, changes its text and saves it, in one step for the editor of Obsidian. */
    process(file: File, change: (text: string) => string): Promise<string>
}

/** The longest wait for a save of an open editor or a write of Obsidian (issue 151). */
export const EDITOR_LIMIT = 60 * 1000

/** Waits at most `limit` milliseconds for the step, then throws with the message. */
async function within<T>(step: Promise<T>, limit: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error(message))
        }, limit)
    })
    try {
        return await Promise.race([step, late])
    } finally {
        clearTimeout(timer)
    }
}

/** Waits at most `limit` milliseconds for the step: `false` when the limit ends first. */
async function endsWithin(step: Promise<unknown>, limit: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => {
        timer = setTimeout(() => {
            resolve(false)
        }, limit)
    })
    try {
        return await Promise.race([step.then(() => true as const), late])
    } finally {
        clearTimeout(timer)
    }
}

/**
 * The vault of the logic, whose writes go through the vault of Obsidian. A
 * note that Obsidian does not know is written through the vault of the logic.
 * Every wait for Obsidian ends after `limit` milliseconds and stops the run
 * with the name of the note (issue 151).
 */
export function editorWrites<File>(
    vault: Vault,
    editor: EditorVault<File>,
    limit = EDITOR_LIMIT
): Vault {
    const seconds = String(Math.round(limit / 1000))
    return {
        ...vault,
        async write(path, text, before) {
            const file = editor.getFileByPath(path)
            if (file === null) {
                return await vault.write(path, text, before)
            }
            // The typing that an open editor did not save yet goes into the
            // note first: it makes the note another text than the one that
            // the tool read, so the write does not happen.
            await within(
                editor.saveOpenEditors(file),
                limit,
                `Obsidian did not save the open editor of "${path}" within ${seconds} s: the note was not written`
            )
            // The text of the note in Obsidian, at the moment of the write:
            // a note that changed since the tool read it stays as it is.
            // Obsidian runs the change in one queue with the writes of every
            // plugin (issue 272): a change that it runs after the limit
            // writes nothing, so a stopped write is never written later.
            const write = { ran: false, stopped: false, wrote: false }
            const step = editor.process(file, (now) => {
                write.ran = true
                if (write.stopped || now !== before) {
                    return now
                }
                write.wrote = true
                return text
            })
            if (!(await endsWithin(step, limit))) {
                if (!write.ran) {
                    write.stopped = true
                    throw new Error(
                        `Obsidian did not reach the write of "${path}" within ${seconds} s (its writes wait in one queue, and the disk can be slow): the note was not written, so try again`
                    )
                }
                // The note changed since the tool read it: nothing is written.
                if (!write.wrote) {
                    return false
                }
                // Obsidian ran the change: its write to the disk is under way.
                if (!(await endsWithin(step, limit))) {
                    if ((await textOnDisk(vault, path)) === text) {
                        // The end of the write of Obsidian can still fail: the console says so.
                        step.catch((error: unknown) => {
                            console.warn(
                                `Vault Publish: Obsidian ended the write of "${path}" late, with an error; the note on disk has the new text`,
                                error
                            )
                        })
                        return true
                    }
                    throw new Error(
                        `the write of "${path}" through Obsidian did not end within ${String(Math.round((2 * limit) / 1000))} s: Obsidian can still write it later, so check the note`
                    )
                }
            }
            await step
            return write.wrote
        },
        forRun: () => editorWrites(vault.forRun(), editor, limit)
    }
}

/** The text of the note on the disk, read beside Obsidian, or `undefined` when it cannot be read. */
async function textOnDisk(vault: Vault, path: string): Promise<string | undefined> {
    try {
        return await vault.read(path)
    } catch {
        return undefined
    }
}

/** What a save needs of an open editor of Obsidian (`MarkdownView`). */
export interface OpenEditor<File> {
    readonly file: File | null
    /** The text of the note as the editor last loaded or saved it. */
    readonly data: string
    /** The text in the editor now. */
    getViewData(): string
    save(): Promise<void>
}

/**
 * Saves each open editor of the note whose text is not saved yet, so that
 * what the author typed is in the note before a write of the tool. An
 * editor with no change is not saved: its buffer can be older than the note
 * (another program wrote it), and a save would write it over the newer text.
 */
export async function saveUnsavedEditors<File>(
    editors: readonly OpenEditor<File>[],
    file: File
): Promise<void> {
    for (const editor of editors) {
        if (editor.file === file && editor.getViewData() !== editor.data) {
            await editor.save()
        }
    }
}

/** What a re-read of a note from the disk needs of Obsidian (issue 260). */
export interface RereadFace {
    /** True when the file of this vault path is on disk now. */
    onDisk(path: string): boolean
    /** The adapter of the vault of Obsidian, whose internal `reconcileFile` reads a file again. */
    readonly adapter: unknown
}

/**
 * Makes Obsidian read a note again from the disk, as its file watcher does
 * (issue 260), through `reconcileFile` of its adapter, internal to Obsidian:
 * without it, this throws, and the check goes on as before. A note gone from
 * the disk since the list is left alone: a reconcile of a missing file
 * removes it from the vault.
 */
export async function rereadFromDisk(path: string, face: RereadFace): Promise<void> {
    const { adapter } = face
    const reconcile =
        typeof adapter === 'object' && adapter !== null
            ? (adapter as { reconcileFile?: unknown }).reconcileFile
            : undefined
    if (typeof reconcile !== 'function') {
        throw new Error('Obsidian has no reconcileFile')
    }
    if (!face.onDisk(path)) {
        return
    }
    await (reconcile as (this: unknown, normalized: string, path: string) => unknown).call(
        adapter,
        path,
        path
    )
}
