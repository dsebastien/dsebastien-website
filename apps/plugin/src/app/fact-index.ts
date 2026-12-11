import { isNoteType, readNoteTypes } from '../publishing/note-types.ts'
import type { NoteType } from '../publishing/note-types.ts'
import type { LocalStore, NoteTypes } from '../publishing/ports.ts'
import {
    isFileFacts,
    isNoteFacts,
    noteFactsOf,
    storedFileRecords,
    STORED_STATE_VERSION
} from '../publishing/stored-state.ts'
import type { NoteFacts, StoredFileFacts } from '../publishing/stored-state.ts'

// The index of facts of the plugin (issue 232, item 4b): for each note of the
// vault, its size, its time and what the scan derives from its text (the
// hash of the text, the state property, the ignore property, the link names
// and the other facts of `noteFactsOf`), with its note type; for each other
// file that a check looked at, its size, its time and the facts of its
// bytes. A check fills it, and the events of Obsidian keep it up to date
// (an edit, a new note, a rename, a delete). The device keeps it with the
// copy of the content store (`.git/vault-publish/check-index.json`), never
// in the vault. It is outside the parity rule, as the stored state of a check:
// the click on Publish takes the facts of the notes that it does not read
// from it, and reads only the ticked notes (R140).

/** The form of the file of the index. Another form, or another build of the plugin, is dropped. */
const INDEX_FORM = 1

/**
 * The version that the stored index holds: its form, and the version of the
 * stored state (the rules of the scan, the cleaning step and the build of the
 * plugin). Another one is dropped: each build of the plugin fills it again.
 */
export const FACT_INDEX_VERSION = `${String(INDEX_FORM)}.${STORED_STATE_VERSION}`

/** The size and the time of a file, as Obsidian and the file system give them. */
export interface IndexStat {
    readonly size: number
    /** The time of the last change of the content, in milliseconds since 1970. */
    readonly mtime: number
}

/** What the index knows of a note. */
// A type alias: the index is data.
export type IndexedNote = IndexStat & {
    /** The facts of its text, when the index has them for this size and time. */
    readonly facts?: NoteFacts
    /** Its note type (`null`: none), when the Starter Kit gave it for this text. */
    readonly noteType?: NoteType | null
}

/** What the index knows of a file that is not a note. */
export type IndexedFile = IndexStat & { readonly facts?: StoredFileFacts }

/** True when both say the same size and time, to the millisecond. */
export function sameStat(one: IndexStat, two: IndexStat): boolean {
    return one.size === two.size && Math.floor(one.mtime) === Math.floor(two.mtime)
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTexts(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isStat(size: unknown, mtime: unknown): boolean {
    return (
        typeof size === 'number' &&
        Number.isSafeInteger(size) &&
        size >= 0 &&
        typeof mtime === 'number' &&
        Number.isFinite(mtime)
    )
}

/** The data of an index: the place that it belongs to and its entries. */
interface IndexData {
    /** The address of the origin of the copy that the check read. */
    readonly origin: string
    /** The list of the fingerprint of the facts (R108). */
    readonly fingerprintIgnored: readonly string[]
    readonly notes: Map<string, IndexedNote>
    readonly files: Map<string, IndexedFile>
}

/** The data of the text of a stored index of this version and this vault, or `undefined`. */
function dataOf(text: string | undefined, version: string, vault: string): IndexData | undefined {
    let value: unknown
    try {
        value = text === undefined ? undefined : (JSON.parse(text) as unknown)
    } catch {
        return undefined
    }
    if (
        !isRecord(value) ||
        value['version'] !== version ||
        value['vault'] !== vault ||
        typeof value['origin'] !== 'string' ||
        !isTexts(value['fingerprintIgnored']) ||
        !Array.isArray(value['notes']) ||
        !Array.isArray(value['files'])
    ) {
        return undefined
    }
    const notes = new Map<string, IndexedNote>()
    for (const row of value['notes'] as unknown[]) {
        if (!Array.isArray(row) || row.length !== 5) {
            return undefined
        }
        const [path, size, mtime, facts, noteType] = row as unknown[]
        if (
            typeof path !== 'string' ||
            !isStat(size, mtime) ||
            (facts !== null && !isNoteFacts(facts)) ||
            (noteType !== false && noteType !== null && !isNoteType(noteType))
        ) {
            return undefined
        }
        notes.set(path, {
            size: size as number,
            mtime: mtime as number,
            ...(facts === null ? {} : { facts: facts }),
            ...(noteType === false ? {} : { noteType: noteType })
        })
    }
    const files = new Map<string, IndexedFile>()
    for (const row of value['files'] as unknown[]) {
        if (!Array.isArray(row) || row.length !== 4) {
            return undefined
        }
        const [path, size, mtime, facts] = row as unknown[]
        if (
            typeof path !== 'string' ||
            !isStat(size, mtime) ||
            (facts !== null && !isFileFacts(facts))
        ) {
            return undefined
        }
        files.set(path, {
            size: size as number,
            mtime: mtime as number,
            ...(facts === null ? {} : { facts: facts })
        })
    }
    return {
        origin: value['origin'],
        fingerprintIgnored: value['fingerprintIgnored'],
        notes,
        files
    }
}

/** The index of facts of one vault on this device (issue 232, item 4b). */
export class FactIndex {
    #data: IndexData | undefined
    /** The note types that the Starter Kit gave since the last fill, by path: the next fill takes them. */
    readonly #types = new Map<string, NoteType | null>()
    /** True when the index changed since its last save. */
    #dirty = false

    private constructor(
        readonly local: LocalStore,
        readonly vault: string,
        readonly version: string,
        data: IndexData | undefined
    ) {
        this.#data = data
    }

    /**
     * The index that the device keeps for this vault, or an empty one when it
     * keeps none, or one of another vault or another version (another build
     * of the plugin). It never throws: an index that cannot be read is none.
     */
    static async load(
        local: LocalStore,
        vault: string,
        version: string = FACT_INDEX_VERSION
    ): Promise<FactIndex> {
        let text: string | undefined
        try {
            text = await local.loadCheckState?.('index')
        } catch {
            text = undefined
        }
        return new FactIndex(local, vault, version, dataOf(text, version, vault))
    }

    /** The number of notes of the index. */
    get notes(): number {
        return this.#data?.notes.size ?? 0
    }

    /** The content store and the list of the fingerprint that the facts belong to, when the index has any. */
    get place():
        { readonly origin: string; readonly fingerprintIgnored: readonly string[] } | undefined {
        const data = this.#data
        return data === undefined
            ? undefined
            : { origin: data.origin, fingerprintIgnored: data.fingerprintIgnored }
    }

    /** What the index knows of a note. */
    note(path: string): IndexedNote | undefined {
        return this.#data?.notes.get(path)
    }

    /** What the index knows of a file that is not a note. */
    file(path: string): IndexedFile | undefined {
        return this.#data?.files.get(path)
    }

    /** Every note of the index, with its entry. */
    entries(): IterableIterator<[string, IndexedNote]> {
        return (this.#data?.notes ?? new Map<string, IndexedNote>()).entries()
    }

    /**
     * Fills the index from the file records of the last check of the device
     * (R121): the notes and the files that it looked at, but the ones whose
     * time was racy against its start, which the next read gives. A note
     * keeps the note type that the Starter Kit gave in the meantime, or its
     * type of before while its size and time are the same.
     */
    async fill(): Promise<void> {
        const stored = await storedFileRecords(this.local, this.vault)
        if (stored === undefined) {
            return
        }
        const before = this.#data
        const notes = new Map<string, IndexedNote>()
        for (const [path, record] of stored.notes) {
            const entry = { size: record.stat.size, mtime: record.stat.mtime }
            const old = before?.notes.get(path)
            const noteType = this.#types.has(path)
                ? this.#types.get(path)
                : old !== undefined && sameStat(old, entry)
                  ? old.noteType
                  : undefined
            notes.set(path, {
                ...entry,
                ...(record.facts === undefined ? {} : { facts: record.facts }),
                ...(noteType === undefined ? {} : { noteType })
            })
        }
        const files = new Map<string, IndexedFile>()
        for (const [path, record] of stored.files) {
            files.set(path, {
                size: record.stat.size,
                mtime: record.stat.mtime,
                ...(record.facts === undefined ? {} : { facts: record.facts })
            })
        }
        this.#types.clear()
        this.#data = {
            origin: stored.origin,
            fingerprintIgnored: stored.fingerprintIgnored,
            notes,
            files
        }
        this.#dirty = true
    }

    /**
     * An event of Obsidian: the note was edited or made, and has this text
     * now, with this size and time. Its entry gets the facts of the text, and
     * loses its note type: the Starter Kit is asked again.
     */
    changed(path: string, stat: IndexStat, text: string): void {
        const data = this.#data
        if (data === undefined) {
            return
        }
        this.#types.delete(path)
        data.notes.set(path, {
            size: stat.size,
            mtime: stat.mtime,
            facts: noteFactsOf(text, data.fingerprintIgnored)
        })
        this.#dirty = true
    }

    /**
     * An event of Obsidian: the note moved. Its facts follow it; its note
     * type, which can follow its folder, goes.
     */
    renamed(from: string, to: string): void {
        const data = this.#data
        const entry = data?.notes.get(from)
        if (data === undefined || entry === undefined || from === to) {
            return
        }
        const { noteType: _type, ...kept } = entry
        data.notes.delete(from)
        data.notes.set(to, kept)
        this.#types.delete(from)
        this.#types.delete(to)
        this.#dirty = true
    }

    /** An event of Obsidian: the note is gone. */
    deleted(path: string): void {
        this.#types.delete(path)
        if (this.#data?.notes.delete(path) === true) {
            this.#dirty = true
        }
    }

    /**
     * The port of the note types that records each answer of the Starter
     * Kit: the next fill keeps the type of each note that it names.
     */
    recording(port: NoteTypes): NoteTypes {
        return {
            ...(port.ready === undefined
                ? {}
                : { ready: () => port.ready?.() ?? Promise.resolve() }),
            recognize: async (paths) => {
                const answer = await port.recognize(paths)
                this.#record(paths, answer)
                return answer
            }
        }
    }

    /** Keeps the type of each note of a question that the answer gives; an answer that cannot be read keeps nothing. */
    #record(question: readonly string[], answer: unknown): void {
        let types: Map<string, NoteType>
        try {
            types = readNoteTypes(question, answer)
        } catch {
            return
        }
        for (const path of question) {
            this.#types.set(path, types.get(path) ?? null)
        }
    }

    /**
     * Writes the index for the next start, when it changed. A write that
     * fails keeps the index of before: the next check fills it again.
     */
    async save(): Promise<void> {
        const data = this.#data
        if (data === undefined || !this.#dirty) {
            return
        }
        const text = JSON.stringify({
            version: this.version,
            vault: this.vault,
            origin: data.origin,
            fingerprintIgnored: data.fingerprintIgnored,
            notes: [...data.notes].map(([path, entry]) => [
                path,
                entry.size,
                entry.mtime,
                entry.facts ?? null,
                entry.noteType === undefined ? false : entry.noteType
            ]),
            files: [...data.files].map(([path, entry]) => [
                path,
                entry.size,
                entry.mtime,
                entry.facts ?? null
            ])
        })
        try {
            await this.local.saveCheckState?.('index', text)
            this.#dirty = false
        } catch {
            // The next check fills it again.
        }
    }
}
