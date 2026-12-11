import { isCanvasFile } from '../publishing/canvas.ts'
import { isNoteType, readNoteTypes } from '../publishing/note-types.ts'
import type { NoteType } from '../publishing/note-types.ts'
import type {
    Device,
    FileStat,
    LocalStore,
    NoteTypes,
    Vault,
    VaultEntry
} from '../publishing/ports.ts'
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
// vault, its file record (size, times, file number) and what the scan derives
// from its text (the hash of the text, the state property, the ignore
// property, the link names and the other facts of `noteFactsOf`), with its
// note type; for each canvas, its bytes; for each other file that a check
// looked at, its file record and the facts of its bytes. A check fills it,
// and the events of Obsidian keep it up to date (an edit, a new note, a
// rename, a delete). The device keeps it with the copy of the content store
// (`.git/vault-publish/check-index.json`), never in the vault. It is outside
// the parity rule, as the stored state of a check: the click on Publish reads
// only the ticked notes (R140), and takes the facts of every other note from
// it (decision of the author of 2026-12-11: an event that Obsidian drops
// delays a guard until the next check, business rule 4).

/** The form of the file of the index. Another form, or another build of the plugin, is dropped. */
const INDEX_FORM = 2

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
    /** Its note type (`null`: none), when the Starter Kit gave it for this text. */
    readonly noteType?: NoteType | null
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

function sameList(one: readonly string[], two: readonly string[]): boolean {
    return one.length === two.length && one.every((item, at) => item === two[at])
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
 * not change, whose Starter Kit answers from the index; and the file records
 * of the notes that the click does not read.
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

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTexts(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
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
        if (!Array.isArray(row) || row.length !== 8) {
            return undefined
        }
        const [path, size, mtime, ctime, file, facts, noteType, bytes] = row as unknown[]
        const stat = statOfRow(size, mtime, ctime, file)
        if (
            typeof path !== 'string' ||
            stat === undefined ||
            (facts !== null && !isNoteFacts(facts)) ||
            (noteType !== false && noteType !== null && !isNoteType(noteType)) ||
            (bytes !== null && typeof bytes !== 'string')
        ) {
            return undefined
        }
        notes.set(path, {
            ...stat,
            ...(facts === null ? {} : { facts }),
            ...(noteType === false ? {} : { noteType }),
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
        files
    }
}

/** A port of the note types with the `ready` of the port that it wraps, and another question. */
function withQuestion(
    port: NoteTypes,
    recognize: (paths: readonly string[]) => Promise<unknown>
): NoteTypes {
    return port.ready === undefined
        ? { recognize }
        : { recognize, ready: () => port.ready?.() ?? Promise.resolve() }
}

/** The index of facts of one vault on this device (issue 232, item 4b). */
export class FactIndex {
    #data: IndexData | undefined
    /** The note types that the Starter Kit gave since the last fill, by path: the next fill takes them. */
    readonly #types = new Map<string, NoteType | null>()
    /** The canvases that the check read whole, with the stat of their read: the next fill takes them. */
    readonly #canvases = new Map<string, { stat: IndexStat; bytes: string }>()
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

    /** What the index knows of a file that is not a note. */
    file(path: string): IndexedFile | undefined {
        return this.#data?.files.get(path)
    }

    /** Every note of the index, with its entry. */
    entries(): IterableIterator<[string, IndexedNote]> {
        return (this.#data?.notes ?? new Map<string, IndexedNote>()).entries()
    }

    /**
     * The note type of a note with this stat: the one that the Starter Kit
     * gave since the last fill, else the one of its entry of before while
     * the stat is the same, else none known.
     */
    #typeOf(
        path: string,
        stat: IndexStat,
        old: IndexedNote | undefined
    ): NoteType | null | undefined {
        if (this.#types.has(path)) {
            return this.#types.get(path)
        }
        return old !== undefined && sameStat(old, stat) ? old.noteType : undefined
    }

    /** The entry of a note with this stat and these facts, with its note type. */
    #noteEntry(
        path: string,
        stat: IndexStat,
        facts: NoteFacts | undefined,
        old: IndexedNote | undefined
    ): IndexedNote {
        const noteType = this.#typeOf(path, stat, old)
        return {
            ...indexStatOf(stat),
            ...(facts === undefined ? {} : { facts }),
            ...(noteType === undefined ? {} : { noteType })
        }
    }

    /**
     * Fills the index from the file records of the last check of the device
     * (R121): the notes and the files that it looked at, but the ones whose
     * time was racy against its start, which the next read gives, and the
     * canvases that it read whole. A note keeps the note type that the
     * Starter Kit gave in the meantime, or its type of before while its file
     * record is the same.
     */
    async fill(): Promise<void> {
        const stored = await storedFileRecords(this.local, this.vault)
        if (stored === undefined) {
            return
        }
        const before = this.#data
        const notes = new Map<string, IndexedNote>()
        for (const [path, record] of stored.notes) {
            notes.set(
                path,
                this.#noteEntry(path, record.stat, record.facts, before?.notes.get(path))
            )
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
        this.#types.clear()
        this.#canvases.clear()
        this.#data = {
            origin: stored.origin,
            fingerprintIgnored: stored.fingerprintIgnored,
            notes,
            files
        }
        this.#dirty = true
    }

    /**
     * An event of Obsidian: the note or the canvas was edited or made, and
     * has this text now, with this stat. Its entry gets the facts of the
     * text (a canvas: its bytes), and loses its note type: the Starter Kit is
     * asked again.
     */
    changed(path: string, stat: IndexStat, text: string): void {
        const data = this.#data
        if (data === undefined) {
            return
        }
        this.#types.delete(path)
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
     * The device of a check that fills the index: its Starter Kit records each
     * answer, and its vault records each canvas that it reads whole, with
     * its stat when the read did not race with a write. The next fill takes
     * them.
     */
    recording(device: Device): Device {
        const port = device.noteTypes
        return {
            ...device,
            noteTypes: withQuestion(port, async (paths) => {
                const answer = await port.recognize(paths)
                this.#record(paths, answer)
                return answer
            }),
            vault: this.#recordingVault(device.vault)
        }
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
     * What a click on Publish takes from the index (issue 232, item 4b). The
     * notes of `fresh` (the ticked notes) are always read: their facts come
     * from their text at the click (R140), never from the index. Every other
     * note with facts in the index is taken from it, with no stat (decision
     * of the author of 2026-12-11): the events of Obsidian keep it. A canvas
     * is read only when it is ticked, or when the file tree says that it
     * changed; a file that is not a note is taken when the file tree, or the
     * disk, says the same of it as its file record.
     */
    click(given: Device, tree: FileTree | undefined, fresh: Iterable<string>): Click {
        const always = new Set(fresh)
        const vault = clickVault(given.vault, tree, (path) => this.#clickEntry(path, always))
        let last: CheckRecords | undefined
        /** The note type that the index takes for a note of the click. */
        const usable = (path: string): NoteType | null | undefined =>
            always.has(path) ? undefined : this.note(path)?.noteType
        return {
            device: { ...given, vault, noteTypes: this.#answering(given.noteTypes, usable) },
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
    #learn(records: CheckRecords): void {
        const data = this.#data
        if (data === undefined || data.origin !== records.place.origin) {
            return
        }
        const kept = records.kept()
        for (const [path, record] of kept.notes) {
            const old = data.notes.get(path)
            const entry = this.#noteEntry(path, record.stat, record.facts, old)
            if (
                old !== undefined &&
                sameStat(old, entry) &&
                old.facts === entry.facts &&
                old.noteType === entry.noteType
            ) {
                continue
            }
            data.notes.set(path, entry)
            this.#dirty = true
        }
        for (const [path, record] of kept.files) {
            const old = data.files.get(path)
            if (old !== undefined && sameStat(old, record.stat) && old.facts === record.facts) {
                continue
            }
            data.files.set(path, {
                ...indexStatOf(record.stat),
                ...(record.facts === undefined ? {} : { facts: record.facts })
            })
            this.#dirty = true
        }
        this.#types.clear()
    }

    /**
     * The port of the note types of a click: the index answers for each note
     * of a question whose type it knows; the Starter Kit is asked for the
     * others, in one question, and its answers are recorded. The answer is
     * one document for the whole question, as the Starter Kit gives it.
     */
    #answering(port: NoteTypes, usable: (path: string) => NoteType | null | undefined): NoteTypes {
        return withQuestion(port, async (question) => {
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
        })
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
                entry.noteType === undefined ? false : entry.noteType,
                entry.bytes ?? null
            ]),
            files: [...data.files].map(([path, entry]) => [
                path,
                ...row(entry),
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
    known: (path: string) => ClickEntry | undefined
): Vault {
    const run = given.forRun()
    const runStat = run.stat?.bind(run)
    const texts = new Map<
        string,
        { stat: FileStat | undefined; text: Promise<string | undefined> }
    >()
    /** The stat of now of a file, from the file tree, else from the disk. */
    const currentStat = async (path: string): Promise<IndexStat | undefined> =>
        tree?.stat(path) ?? (await runStat?.(path))
    const statOf = async (path: string): Promise<FileStat | undefined> => {
        const index = known(path)
        if (index?.trusted === true) {
            return fileStatOf(index.entry)
        }
        const found = await currentStat(path)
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
