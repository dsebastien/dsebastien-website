import { isCanvasFile } from '../publishing/canvas.ts'
import type { NoteType } from '../publishing/note-types.ts'
import { compareCodePoints } from '../publishing/order.ts'
import type { Device, FileStat, LocalStore, Vault, VaultEntry } from '../publishing/ports.ts'
import {
    CheckRecords,
    isFileFacts,
    isNoteFacts,
    isRecord,
    isTexts,
    noteFactsOf,
    noteTypesData,
    racyMarginOf,
    storedFileRecords,
    storedNoteTypesOf,
    STORED_STATE_VERSION
} from '../publishing/stored-state.ts'
import type {
    FileRecord,
    NoteFacts,
    StoredFileFacts,
    StoredNoteTypes
} from '../publishing/stored-state.ts'
import { sameList } from '../publishing/tool.ts'

// The index of facts of the plugin (issue 232, item 4b): for each note of the
// vault, its file record (size, times, file number) and what the scan derives
// from its text (the hash of the text, the state property, the ignore
// property, the link names and the other facts of `noteFactsOf`); for each
// canvas, its bytes; for each other file that a check looked at, its file
// record and the facts of its bytes; and the note types of the stored state
// of a check (S6), which a click gives `CheckRecords`. A check fills it,
// and the events of Obsidian keep it up to date (an edit, a new note, a
// rename, a delete). The device keeps it with the copy of the content store
// (`.git/vault-publish/check-index.json`), never in the vault. It is outside
// the parity rule, as the stored state of a check: the click on Publish reads
// the ticked notes (R140), and takes the facts of every other note from it
// (decision of the author of 2026-12-11), but for a published note whose
// size or time in Obsidian differs from the disk, which it reads too: an
// event that Obsidian drops never hides a guard (issue 246, business rule 4).

/** The form of the file of the index. Another form, or another build of the plugin, is dropped. */
const INDEX_FORM = 3

/**
 * The version that the stored index holds: its form, and the version of the
 * stored state (the rules of the scan, the cleaning step and the build of the
 * plugin). Another one is dropped: each build of the plugin fills it again.
 */
export const FACT_INDEX_VERSION = `${String(INDEX_FORM)}.${STORED_STATE_VERSION}`

/**
 * What the file system or the file tree of Obsidian says of a file: its
 * size and its time of change of content, and when the source gives them,
 * its time of change of any kind and its file number (R121).
 */
export interface IndexStat {
    readonly size: number
    /** The time of the last change of the content, in milliseconds since 1970. */
    readonly mtime: number
    readonly ctime?: number
    readonly file?: string
}

/** What the index knows of a note or of a canvas. */
// A type alias: the index is data.
export type IndexedNote = IndexStat & {
    /** The facts of its text, for a note. */
    readonly facts?: NoteFacts
    /** Its bytes in base 64, for a canvas. */
    readonly bytes?: string
}

/** What the index knows of a file that is not a note. */
export type IndexedFile = IndexStat & { readonly facts?: StoredFileFacts }

/**
 * The file tree of Obsidian (issue 232, item 4b): the files and the folders
 * of the vault as Obsidian keeps them, with no read of the disk. `undefined`
 * for a path or a folder that it does not hold as this vault path: the disk
 * gives it then.
 */
export interface FileTree {
    stat(path: string): IndexStat | undefined
    list(folder: string): VaultEntry[] | undefined
}

/**
 * True when both say the same of the file, as a file record of R121: the
 * same size, the same times and the same file number, each time to the
 * millisecond (Obsidian, Node and the records round the same time of the
 * file system to numbers less than a millisecond apart). A time of change of
 * any kind or a file number that one of them does not give is not compared.
 */
export function sameStat(one: IndexStat, two: IndexStat): boolean {
    return (
        one.size === two.size &&
        Math.abs(one.mtime - two.mtime) < 1 &&
        (one.ctime === undefined ||
            two.ctime === undefined ||
            Math.abs(one.ctime - two.ctime) < 1) &&
        (one.file === undefined || two.file === undefined || one.file === two.file)
    )
}

/** The stat of a file record: a time or a number that is not known takes no stored record (R121). */
function fileStatOf(stat: IndexStat): FileStat {
    return { size: stat.size, mtime: stat.mtime, ctime: stat.ctime ?? 0, file: stat.file ?? '' }
}

/** The stat of a file record, as the index keeps it. */
function indexStatOf(stat: IndexStat): IndexStat {
    return {
        size: stat.size,
        mtime: stat.mtime,
        ...(stat.ctime === undefined ? {} : { ctime: stat.ctime }),
        ...(stat.file === undefined || stat.file === '' ? {} : { file: stat.file })
    }
}

/** The start of the check of the text of a stored state, or `undefined`. */
function startOf(text: string): number | undefined {
    try {
        const value: unknown = JSON.parse(text)
        return isRecord(value) && typeof value['start'] === 'number' ? value['start'] : undefined
    } catch {
        return undefined
    }
}

/** The entry of a note from its file record. */
function noteEntryOf(record: FileRecord<NoteFacts>): IndexedNote {
    return {
        ...indexStatOf(record.stat),
        ...(record.facts === undefined ? {} : { facts: record.facts })
    }
}

function bytesOf(base64: string): Uint8Array {
    return new Uint8Array(Buffer.from(base64, 'base64'))
}

function base64Of(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString('base64')
}

/**
 * What a click on Publish takes from the index (issue 232, item 4b): the
 * device whose vault lists the folders from the file tree of Obsidian, reads
 * each note once per click, and gives a canvas from the index while it did
 * not change; and the file records of the notes that the click does not
 * read, with the note types of the index (S6).
 */
export interface Click {
    readonly device: Device
    /**
     * The file records of the click, for `prepare` of `tool.ts`: `undefined`
     * when the index is of another content store or another list of the
     * fingerprint. The notes and the files of `fresh` are read too: their
     * records were not their bytes (R121).
     */
    readonly records: (
        origin: string,
        fingerprintIgnored: readonly string[],
        fresh: ReadonlySet<string>
    ) => Promise<CheckRecords | undefined>
    /** Takes into the index what the click read: the facts of the notes that it read, and their note types. */
    readonly learn: () => void
}

/** The stat of a row of the stored index, or `undefined` when it is not one. */
function statOfRow(
    size: unknown,
    mtime: unknown,
    ctime: unknown,
    file: unknown
): IndexStat | undefined {
    if (
        typeof size !== 'number' ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        typeof mtime !== 'number' ||
        !Number.isFinite(mtime) ||
        (ctime !== null && (typeof ctime !== 'number' || !Number.isFinite(ctime))) ||
        (file !== null && typeof file !== 'string')
    ) {
        return undefined
    }
    return {
        size,
        mtime,
        ...(ctime === null ? {} : { ctime }),
        ...(file === null ? {} : { file })
    }
}

/** The data of an index: the place that it belongs to and its entries. */
interface IndexData {
    /** The address of the origin of the copy that the check read. */
    readonly origin: string
    /** The list of the fingerprint of the facts (R108). */
    readonly fingerprintIgnored: readonly string[]
    readonly notes: Map<string, IndexedNote>
    readonly files: Map<string, IndexedFile>
    /**
     * The note types of the last check or click, by the hash of the text of
     * each note and of the matching rules of the Starter Kit (issue 232, S6):
     * one cache with the stored state of a check, which `CheckRecords` uses.
     */
    readonly noteTypes?: StoredNoteTypes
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
    const noteTypes =
        value['noteTypes'] === null ? undefined : storedNoteTypesOf(value['noteTypes'])
    if (value['noteTypes'] !== null && noteTypes === undefined) {
        return undefined
    }
    const notes = new Map<string, IndexedNote>()
    for (const row of value['notes'] as unknown[]) {
        if (!Array.isArray(row) || row.length !== 7) {
            return undefined
        }
        const [path, size, mtime, ctime, file, facts, bytes] = row as unknown[]
        const stat = statOfRow(size, mtime, ctime, file)
        if (
            typeof path !== 'string' ||
            stat === undefined ||
            (facts !== null && !isNoteFacts(facts)) ||
            (bytes !== null && typeof bytes !== 'string')
        ) {
            return undefined
        }
        notes.set(path, {
            ...stat,
            ...(facts === null ? {} : { facts }),
            ...(bytes === null ? {} : { bytes })
        })
    }
    const files = new Map<string, IndexedFile>()
    for (const row of value['files'] as unknown[]) {
        if (!Array.isArray(row) || row.length !== 6) {
            return undefined
        }
        const [path, size, mtime, ctime, file, facts] = row as unknown[]
        const stat = statOfRow(size, mtime, ctime, file)
        if (
            typeof path !== 'string' ||
            stat === undefined ||
            (facts !== null && !isFileFacts(facts))
        ) {
            return undefined
        }
        files.set(path, { ...stat, ...(facts === null ? {} : { facts }) })
    }
    return {
        origin: value['origin'],
        fingerprintIgnored: value['fingerprintIgnored'],
        notes,
        files,
        ...(noteTypes === undefined ? {} : { noteTypes })
    }
}

/** The index of facts of one vault on this device (issue 232, item 4b). */
export class FactIndex {
    #data: IndexData | undefined
    /** The canvases that the check read whole, with the stat of their read: the next fill takes them. */
    readonly #canvases = new Map<string, { stat: IndexStat; bytes: string }>()
    /**
     * The notes of the events of Obsidian since the start of the last check
     * (`recording()`), or since the last fill: the fill keeps what the events
     * gave them, never the older read of the check.
     */
    readonly #events = new Set<string>()
    /**
     * The check that runs (`recording()`), with the start of the stored state
     * that it saved: the fill takes only that one.
     */
    #check: { start: number | undefined } | undefined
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

    /** What the index knows of a note or of a canvas. */
    note(path: string): IndexedNote | undefined {
        return this.#data?.notes.get(path)
    }

    /**
     * The note type that the index holds for a note (issue 248, S6), or
     * `undefined`: a note with no type, a note that was never asked (only a
     * published note is asked), or an index with no types. No file is read.
     */
    noteType(path: string): NoteType | undefined {
        return this.#data?.noteTypes?.notes.get(path)?.noteType
    }

    /**
     * The note type of each note of the index that has one, one item per
     * note, in no order (R176): the card of the note types counts them. Only
     * the notes that the index holds now count.
     */
    noteTypesOfNotes(): NoteType[] {
        const found: NoteType[] = []
        for (const [path, known] of this.#data?.noteTypes?.notes ?? []) {
            if (known.noteType !== undefined && this.#data?.notes.has(path) === true) {
                found.push(known.noteType)
            }
        }
        return found
    }

    /** True when the index asked the Starter Kit for this note: with or without a type (issue 248). */
    knowsNoteType(path: string): boolean {
        return this.#data?.noteTypes?.notes.has(path) ?? false
    }

    /** The distinct note types that the index holds, sorted by display name (issue 248). */
    noteTypeList(): NoteType[] {
        const types = new Map<string, NoteType>()
        for (const known of this.#data?.noteTypes?.notes.values() ?? []) {
            if (known.noteType !== undefined) {
                types.set(known.noteType.name, known.noteType)
            }
        }
        return [...types.values()].sort((one, two) =>
            compareCodePoints(one.displayName, two.displayName)
        )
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
     * time was racy against its start, which the next read gives, and the
     * canvases that it read whole, with the note types that the check kept
     * (issue 232, S6). A note of an event since the start of the check keeps
     * the entry of its event: the check can have read it before the event.
     * When there is none, or it holds facts of another list of the
     * fingerprint, the note has no entry, and a click reads it.
     */
    async fill(): Promise<void> {
        const stored = await storedFileRecords(this.local, this.vault)
        const check = this.#check
        this.#check = undefined
        // The stored state of an older check, or none: a check that could
        // not save its own leaves no index, and a click compares the stat of
        // each note with the stored state.
        if (stored === undefined || (check !== undefined && check.start !== stored.start)) {
            if (check !== undefined) {
                this.#drop()
            }
            return
        }
        const notes = new Map<string, IndexedNote>()
        for (const [path, record] of stored.notes) {
            notes.set(path, noteEntryOf(record))
        }
        for (const [path, canvas] of this.#canvases) {
            notes.set(path, { ...indexStatOf(canvas.stat), bytes: canvas.bytes })
        }
        const files = new Map<string, IndexedFile>()
        for (const [path, record] of stored.files) {
            files.set(path, {
                ...indexStatOf(record.stat),
                ...(record.facts === undefined ? {} : { facts: record.facts })
            })
        }
        const before = this.#data
        const kept =
            before !== undefined &&
            before.origin === stored.origin &&
            sameList(before.fingerprintIgnored, stored.fingerprintIgnored)
        for (const path of this.#events) {
            const entry = kept ? before.notes.get(path) : undefined
            if (entry === undefined) {
                notes.delete(path)
            } else {
                notes.set(path, entry)
            }
        }
        this.#events.clear()
        this.#canvases.clear()
        this.#data = {
            origin: stored.origin,
            fingerprintIgnored: stored.fingerprintIgnored,
            notes,
            files,
            ...(stored.noteTypes === undefined ? {} : { noteTypes: stored.noteTypes })
        }
        this.#dirty = true
    }

    /**
     * An event of Obsidian: the note or the canvas was edited or made, and
     * has this text now, with this stat. Its entry gets the facts of the
     * text (a canvas: its bytes). Its note type is kept for its text of
     * before: a text that changed is asked again (S6).
     */
    changed(path: string, stat: IndexStat, text: string): void {
        this.#events.add(path)
        const data = this.#data
        if (data === undefined) {
            return
        }
        data.notes.set(
            path,
            isCanvasFile(path)
                ? { ...indexStatOf(stat), bytes: base64Of(new TextEncoder().encode(text)) }
                : { ...indexStatOf(stat), facts: noteFactsOf(text, data.fingerprintIgnored) }
        )
        this.#dirty = true
    }

    /**
     * An event of Obsidian: the note moved. Its facts follow it; its note
     * type, which can follow its folder, is kept for its old path only: the
     * new path is asked.
     */
    renamed(from: string, to: string): void {
        this.#events.add(from)
        this.#events.add(to)
        const data = this.#data
        const entry = data?.notes.get(from)
        if (data === undefined || entry === undefined || from === to) {
            return
        }
        data.notes.delete(from)
        data.notes.set(to, entry)
        this.#dirty = true
    }

    /** An event of Obsidian: the note is gone. */
    deleted(path: string): void {
        this.#events.add(path)
        if (this.#data?.notes.delete(path) === true) {
            this.#dirty = true
        }
    }

    /**
     * The device of a check that fills the index: its vault records each
     * canvas that it reads whole, with its stat when the read did not race
     * with a write. The next fill takes them. The note types are the ones of
     * the stored state of the check, which the fill takes. It starts the
     * check: the fill keeps the entries of the events from now on.
     */
    recording(device: Device): Device {
        this.#events.clear()
        const check: { start: number | undefined } = { start: undefined }
        this.#check = check
        const { local } = device
        const save = local.saveCheckState?.bind(local)
        return {
            ...device,
            vault: this.#recordingVault(device.vault),
            local:
                save === undefined
                    ? local
                    : {
                          ...local,
                          saveCheckState: async (name, text) => {
                              await save(name, text)
                              if (name === 'state') {
                                  check.start = startOf(text)
                              }
                          }
                      }
        }
    }

    /**
     * The check of `recording()` stopped before it saved anything (issue
     * 232, S4): the index stays as it was, and the canvases that it read go.
     */
    abandon(): void {
        this.#check = undefined
        this.#canvases.clear()
    }

    /** No index: the click takes the stored state with a stat of each note, until the next check. */
    #drop(): void {
        this.#data = undefined
        this.#events.clear()
        this.#canvases.clear()
        this.#dirty = true
    }

    #recordingVault(vault: Vault): Vault {
        const stat = vault.stat?.bind(vault)
        return {
            ...vault,
            list: (folder) => vault.list(folder),
            listNames: (folder) => vault.listNames(folder),
            read: (path) => vault.read(path),
            size: (path) => vault.size(path),
            hasFolder: (path) => vault.hasFolder(path),
            write: (path, text, before) => vault.write(path, text, before),
            readBytes: async (path) => {
                const before = isCanvasFile(path) ? await stat?.(path) : undefined
                const bytes = await vault.readBytes(path)
                const after = before === undefined ? undefined : await stat?.(path)
                if (
                    bytes !== undefined &&
                    before !== undefined &&
                    after !== undefined &&
                    sameStat(before, after)
                ) {
                    this.#canvases.set(path, { stat: before, bytes: base64Of(bytes) })
                }
                return bytes
            },
            forRun: () => this.#recordingVault(vault.forRun())
        }
    }

    /**
     * What a click on Publish takes from the index (issue 232, item 4b). The
     * notes of `fresh` (the ticked notes, and the published notes whose change
     * Obsidian missed, issue 246) are always read: their facts come from their
     * text at the click (R140), never from the index. Every other
     * note with facts in the index is taken from it, with no stat (decision
     * of the author of 2026-12-11): the events of Obsidian keep it. A canvas
     * is read only when it is ticked, or when the file tree says that it
     * changed; a file that is not a note is taken when the file tree, or the
     * disk, says the same of it as its file record.
     */
    click(given: Device, tree: FileTree | undefined, fresh: Iterable<string>): Click {
        const always = new Set(fresh)
        const vault = clickVault(
            given.vault,
            tree,
            (path) => this.#clickEntry(path, always),
            (path) => always.has(path),
            // With no index, the records of the click are the stored state,
            // which takes a stat with a change time and a file number only:
            // the stat of the disk, not of the file tree.
            this.#data !== undefined
        )
        let last: { records: CheckRecords; copied: Copied } | undefined
        return {
            device: { ...given, vault },
            records: async (origin, fingerprintIgnored, also) => {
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
                for (const path of also) {
                    always.add(path)
                }
                const notes = new Map<string, FileRecord<NoteFacts>>()
                for (const [path, entry] of data.notes) {
                    if (entry.facts !== undefined) {
                        notes.set(path, { stat: fileStatOf(entry), facts: entry.facts })
                    }
                }
                const files = new Map<string, FileRecord<StoredFileFacts>>()
                for (const [path, entry] of data.files) {
                    files.set(path, {
                        stat: fileStatOf(entry),
                        ...(entry.facts === undefined ? {} : { facts: entry.facts })
                    })
                }
                // The note types of the index: a note whose text is the
                // text of its entry keeps its type, while the matching rules
                // of the Starter Kit are the same (S6).
                const { noteTypes } = data
                const records = new CheckRecords(
                    { vault: this.vault, origin },
                    fingerprintIgnored,
                    start,
                    { notes, files, start, ...(noteTypes === undefined ? {} : { noteTypes }) },
                    racyMarginOf(given.local)
                )
                for (const path of always) {
                    records.readFromText(path)
                }
                // What the records took from the index: learn() writes a
                // path back only while its entry is still this one.
                last = {
                    records,
                    copied: { data, notes: new Map(data.notes), files: new Map(data.files) }
                }
                return records
            },
            learn: () => {
                if (last !== undefined) {
                    this.#learn(last.records, last.copied)
                }
            }
        }
    }

    /** What the vault of a click takes from the index for a path: a note taken with no stat, or an entry to compare. */
    #clickEntry(path: string, always: ReadonlySet<string>): ClickEntry | undefined {
        const ticked = always.has(path)
        const note = this.note(path)
        if (note !== undefined) {
            return { trusted: note.facts !== undefined && !ticked, ticked, entry: note }
        }
        const file = this.file(path)
        return file === undefined ? undefined : { trusted: false, ticked, entry: file }
    }

    /** Takes the records of a click into the index: the facts of each note and file that it looked at, with the stat that it saw. */
    #learn(records: CheckRecords, copied: Copied): void {
        const data = this.#data
        if (data === undefined || data !== copied.data || data.origin !== records.place.origin) {
            return
        }
        const kept = records.kept()
        for (const [path, record] of kept.notes) {
            const old = data.notes.get(path)
            // An event during the click gave the note a newer entry: it stays.
            if (old !== copied.notes.get(path)) {
                continue
            }
            if (old !== undefined && sameStat(old, record.stat) && old.facts === record.facts) {
                continue
            }
            data.notes.set(path, noteEntryOf(record))
            this.#dirty = true
        }
        for (const [path, record] of kept.files) {
            const old = data.files.get(path)
            if (old !== copied.files.get(path)) {
                continue
            }
            if (old !== undefined && sameStat(old, record.stat) && old.facts === record.facts) {
                continue
            }
            data.files.set(path, {
                ...indexStatOf(record.stat),
                ...(record.facts === undefined ? {} : { facts: record.facts })
            })
            this.#dirty = true
        }
        // The note types of the click, when it kept some (S6).
        if (kept.noteTypes !== undefined) {
            this.#data = { ...data, noteTypes: kept.noteTypes }
            this.#dirty = true
        }
    }

    /**
     * Writes the index for the next start, when it changed. A write that
     * fails keeps the index of before: the next check fills it again.
     */
    async save(): Promise<void> {
        const data = this.#data
        if (!this.#dirty) {
            return
        }
        if (data === undefined) {
            // A dropped index: the stored one goes too.
            try {
                await this.local.saveCheckState?.('index', '')
                this.#dirty = false
            } catch {
                // The next check fills it again.
            }
            return
        }
        const row = (entry: IndexStat): unknown[] => [
            entry.size,
            entry.mtime,
            entry.ctime ?? null,
            entry.file ?? null
        ]
        const text = JSON.stringify({
            version: this.version,
            vault: this.vault,
            origin: data.origin,
            fingerprintIgnored: data.fingerprintIgnored,
            notes: [...data.notes].map(([path, entry]) => [
                path,
                ...row(entry),
                entry.facts ?? null,
                entry.bytes ?? null
            ]),
            files: [...data.files].map(([path, entry]) => [
                path,
                ...row(entry),
                entry.facts ?? null
            ]),
            noteTypes: data.noteTypes === undefined ? null : noteTypesData(data.noteTypes)
        })
        try {
            await this.local.saveCheckState?.('index', text)
            this.#dirty = false
        } catch {
            // The next check fills it again.
        }
    }
}

/** The entries of the index that the records of a click copied, with the data that held them. */
interface Copied {
    readonly data: IndexData
    readonly notes: ReadonlyMap<string, IndexedNote>
    readonly files: ReadonlyMap<string, IndexedFile>
}

/**
 * What the vault of a click takes from the index for a path: `trusted`, a
 * note taken with no stat; `ticked`, a path that the click reads from the
 * disk; and the entry to compare.
 */
interface ClickEntry {
    readonly trusted: boolean
    readonly ticked: boolean
    readonly entry: IndexedNote | IndexedFile
}

/**
 * The vault of one click (issue 232, item 4b). It lists a folder from the
 * file tree of Obsidian when the tree holds it. A note that the index takes
 * with no stat gets the stat of its file record; any other file gets the
 * stat of the file tree, else of the disk, and the stat of its file record
 * when both say the same. A canvas comes from the index while it did not
 * change and is not ticked. Each note is read once while its stat stays the
 * same, so the check of the properties of the ticked notes, the facts of the
 * scan and the read of the plan take one read.
 */
function clickVault(
    given: Vault,
    tree: FileTree | undefined,
    known: (path: string) => ClickEntry | undefined,
    /** True for a ticked note: its stat comes from the disk, never from the file tree, which can lag. */
    ticked: (path: string) => boolean,
    /** False: every stat comes from the disk; the file tree only lists the folders. */
    treeStats: boolean
): Vault {
    const run = given.forRun()
    const runStat = run.stat?.bind(run)
    const texts = new Map<
        string,
        { stat: FileStat | undefined; text: Promise<string | undefined> }
    >()
    /** The stat of now of a file, from the file tree, else from the disk. */
    const currentStat = async (path: string): Promise<IndexStat | undefined> =>
        (treeStats ? tree?.stat(path) : undefined) ?? (await runStat?.(path))
    const statOf = async (path: string): Promise<FileStat | undefined> => {
        const index = known(path)
        if (index?.trusted === true) {
            return fileStatOf(index.entry)
        }
        const found = ticked(path) ? await runStat?.(path) : await currentStat(path)
        if (found === undefined) {
            return undefined
        }
        return fileStatOf(index !== undefined && sameStat(index.entry, found) ? index.entry : found)
    }
    const vault: Vault = {
        list: async (folder) => tree?.list(folder) ?? (await run.list(folder)),
        listNames: async (folder) => tree?.list(folder) ?? (await run.listNames(folder)),
        readBytes: async (path) => {
            // A ticked canvas is read from the disk (R140), as one that changed.
            const index = known(path)
            const bytes =
                index !== undefined && 'bytes' in index.entry ? index.entry.bytes : undefined
            if (bytes !== undefined && index?.ticked === false && isCanvasFile(path)) {
                const now = await currentStat(path)
                if (now !== undefined && sameStat(index.entry, now)) {
                    return bytesOf(bytes)
                }
            }
            return await run.readBytes(path)
        },
        size: (path) => run.size(path),
        hasFolder: (path) => run.hasFolder(path),
        async read(path) {
            const now = runStat === undefined ? undefined : await statOf(path)
            const kept = texts.get(path)
            if (kept?.stat !== undefined && now !== undefined && sameStat(kept.stat, now)) {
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
