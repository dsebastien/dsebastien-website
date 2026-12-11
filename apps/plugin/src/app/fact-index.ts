import { isNoteType, readNoteTypes } from '../publishing/note-types.ts'
import type { NoteType } from '../publishing/note-types.ts'
import type { Device, FileStat, LocalStore, NoteTypes, Vault } from '../publishing/ports.ts'
import {
    CheckRecords,
    isFileFacts,
    isNoteFacts,
    noteFactsOf,
    storedFileRecords,
    STORED_STATE_VERSION
} from '../publishing/stored-state.ts'
import type { FileRecord, NoteFacts, StoredFileFacts } from '../publishing/stored-state.ts'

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

/**
 * True when both say the same size and time, to the millisecond: Obsidian,
 * Node and the file records can round the same time of the file system to
 * two numbers less than a millisecond apart.
 */
export function sameStat(one: IndexStat, two: IndexStat): boolean {
    return one.size === two.size && Math.abs(one.mtime - two.mtime) < 1
}

/**
 * The stat of a file of the click, as the file records of the click hold it:
 * its size and its time only (the file tree of Obsidian gives no file
 * number), so a record is taken when both are the ones of the index.
 */
function clickStat(stat: IndexStat): FileStat {
    return { size: stat.size, mtime: Math.floor(stat.mtime), ctime: 1, file: 'index' }
}

function sameList(one: readonly string[], two: readonly string[]): boolean {
    return one.length === two.length && one.every((item, at) => item === two[at])
}

/**
 * What a click on Publish takes from the index (issue 232, item 4b): the
 * device whose vault reads each note once per click and gives the size and
 * the time of each file from the file tree of Obsidian, whose Starter Kit
 * answers from the index for the notes whose size and time did not change;
 * and the file records of the notes that the click does not read.
 */
export interface Click {
    readonly device: Device
    /** The file records of the click, for `prepare` of `tool.ts`: `undefined` when the index is of another content store or another list of the fingerprint. */
    readonly records: (
        origin: string,
        fingerprintIgnored: readonly string[]
    ) => Promise<CheckRecords | undefined>
    /** Takes into the index what the click read: the facts of the notes that it read, and their note types. */
    readonly learn: () => void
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
     * What a click on Publish takes from the index (issue 232, item 4b).
     * `tree` gives the size and the time of a file from the file tree of
     * Obsidian, with no read of the disk; without it, or for a file that it
     * does not know, the vault of the device gives them. The notes of `fresh`
     * (the ticked notes) are always read: their facts come from their text
     * at the click (R140), never from the index.
     */
    click(
        given: Device,
        tree: ((path: string) => IndexStat | undefined) | undefined,
        fresh: Iterable<string>
    ): Click {
        const seen = new Map<string, FileStat>()
        const vault = clickVault(
            given.vault,
            tree,
            seen,
            (path) => this.note(path) ?? this.file(path)
        )
        const always = new Set(fresh)
        let last: CheckRecords | undefined
        /** The note type of the index for a note whose size and time are the ones of the index at this click. */
        const usable = (path: string): NoteType | null | undefined => {
            const entry = this.note(path)
            const now = seen.get(path)
            return entry === undefined ||
                now === undefined ||
                always.has(path) ||
                !sameStat(entry, now)
                ? undefined
                : entry.noteType
        }
        return {
            device: { ...given, vault, noteTypes: this.#answering(given.noteTypes, usable) },
            records: async (origin, fingerprintIgnored) => {
                const data = this.#data
                if (
                    data === undefined ||
                    data.origin !== origin ||
                    !sameList(data.fingerprintIgnored, fingerprintIgnored)
                ) {
                    return undefined
                }
                let start: number
                try {
                    start = (await given.local.fileClock?.()) ?? Date.now()
                } catch {
                    return undefined
                }
                const notes = new Map<string, FileRecord<NoteFacts>>()
                for (const [path, entry] of data.notes) {
                    if (entry.facts !== undefined) {
                        notes.set(path, { stat: clickStat(entry), facts: entry.facts })
                    }
                }
                const files = new Map<string, FileRecord<StoredFileFacts>>()
                for (const [path, entry] of data.files) {
                    files.set(path, {
                        stat: clickStat(entry),
                        ...(entry.facts === undefined ? {} : { facts: entry.facts })
                    })
                }
                const records = new CheckRecords(
                    { vault: this.vault, origin },
                    fingerprintIgnored,
                    start,
                    { notes, files, start }
                )
                for (const path of always) {
                    records.readFromText(path)
                }
                last = records
                return records
            },
            learn: () => {
                if (last !== undefined) {
                    this.#learn(last)
                }
            }
        }
    }

    /** Takes the records of a click into the index: the facts of each note and file that it looked at, with the size and the time that it saw. */
    #learn(records: CheckRecords): void {
        const data = this.#data
        if (data === undefined || data.origin !== records.place.origin) {
            return
        }
        const kept = records.kept()
        for (const [path, record] of kept.notes) {
            const old = data.notes.get(path)
            const entry = { size: record.stat.size, mtime: record.stat.mtime }
            const noteType = this.#types.has(path)
                ? this.#types.get(path)
                : old !== undefined && sameStat(old, entry)
                  ? old.noteType
                  : undefined
            if (
                old !== undefined &&
                sameStat(old, entry) &&
                old.facts === record.facts &&
                old.noteType === noteType
            ) {
                continue
            }
            data.notes.set(path, {
                ...entry,
                ...(record.facts === undefined ? {} : { facts: record.facts }),
                ...(noteType === undefined ? {} : { noteType })
            })
            this.#dirty = true
        }
        for (const [path, record] of kept.files) {
            const old = data.files.get(path)
            const entry = { size: record.stat.size, mtime: record.stat.mtime }
            if (old !== undefined && sameStat(old, entry) && old.facts === record.facts) {
                continue
            }
            data.files.set(path, {
                ...entry,
                ...(record.facts === undefined ? {} : { facts: record.facts })
            })
            this.#dirty = true
        }
        this.#types.clear()
    }

    /**
     * The port of the note types of a click: the index answers for each note
     * of a question whose type it knows for its size and time of now; the
     * Starter Kit is asked for the others, in one question, and its answers
     * are recorded. The answer is one document for the whole question, as the
     * Starter Kit gives it.
     */
    #answering(port: NoteTypes, usable: (path: string) => NoteType | null | undefined): NoteTypes {
        return {
            ...(port.ready === undefined
                ? {}
                : { ready: () => port.ready?.() ?? Promise.resolve() }),
            recognize: async (question) => {
                const known = new Map<string, NoteType | null>()
                const ask: string[] = []
                for (const path of question) {
                    const noteType = usable(path)
                    if (noteType === undefined) {
                        ask.push(path)
                    } else {
                        known.set(path, noteType)
                    }
                }
                if (known.size === 0) {
                    const answer = await port.recognize(question)
                    this.#record(question, answer)
                    return answer
                }
                let asked = new Map<string, NoteType>()
                if (ask.length > 0) {
                    const answer = await port.recognize(ask)
                    // An answer that cannot be read is given as it is: the logic refuses it.
                    try {
                        asked = readNoteTypes(ask, answer)
                    } catch {
                        return answer
                    }
                    this.#record(ask, answer)
                }
                // The types of the answer of now win over the ones that the index keeps.
                const definitions = new Map<string, NoteType>()
                for (const noteType of [...known.values(), ...asked.values()]) {
                    if (noteType !== null) {
                        definitions.set(noteType.name, noteType)
                    }
                }
                return {
                    noteTypes: [...definitions.values()].map((noteType) => ({
                        name: noteType.name,
                        displayName: noteType.displayName,
                        prefix: noteType.prefix ?? '',
                        suffix: noteType.suffix ?? ''
                    })),
                    notes: question.map((path) => ({
                        path,
                        noteType: (asked.get(path) ?? known.get(path) ?? null)?.name ?? null
                    }))
                }
            }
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

/**
 * The vault of one click (issue 232, item 4b): each note is read once while
 * its size and time stay the same, so the check of the properties of the
 * ticked notes, the facts of the scan and the read of the plan take one read;
 * the size and the time of a file come from the file tree of Obsidian when it
 * knows the file. Every stat that it gives is kept in `seen`.
 */
function clickVault(
    given: Vault,
    tree: ((path: string) => IndexStat | undefined) | undefined,
    seen: Map<string, FileStat>,
    known: (path: string) => IndexStat | undefined
): Vault {
    const run = given.forRun()
    const runStat = run.stat?.bind(run)
    const texts = new Map<
        string,
        { stat: FileStat | undefined; text: Promise<string | undefined> }
    >()
    const statOf = async (path: string): Promise<FileStat | undefined> => {
        const found = tree?.(path) ?? (await runStat?.(path))
        if (found === undefined) {
            seen.delete(path)
            return undefined
        }
        // The size and the time of the index when they are the same: the
        // file record of the index is then taken.
        const entry = known(path)
        const stat = clickStat(entry !== undefined && sameStat(entry, found) ? entry : found)
        seen.set(path, stat)
        return stat
    }
    const vault: Vault = {
        list: (folder) => run.list(folder),
        listNames: (folder) => run.listNames(folder),
        readBytes: (path) => run.readBytes(path),
        size: (path) => run.size(path),
        hasFolder: (path) => run.hasFolder(path),
        async read(path) {
            const now = runStat === undefined ? undefined : await statOf(path)
            const kept = texts.get(path)
            if (
                kept?.stat !== undefined &&
                now !== undefined &&
                kept.stat.size === now.size &&
                kept.stat.mtime === now.mtime
            ) {
                return await kept.text
            }
            const text = run.read(path)
            texts.set(path, { stat: now, text })
            return await text
        },
        async write(path, text, before) {
            texts.delete(path)
            return await run.write(path, text, before)
        },
        forRun: () => vault
    }
    // A vault with no stat has no file records: every note is read (R121).
    if (runStat !== undefined) {
        vault.stat = statOf
    }
    return vault
}
