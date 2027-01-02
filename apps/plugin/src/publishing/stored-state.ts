import { createHash } from 'node:crypto'
import type { FileFacts } from './attachments.ts'
import { isListShapes, listShapesOf } from './changed-lists.ts'
import type { ListShapes } from './changed-lists.ts'
import { CLEANING_VERSION, fingerprintOf, sourceOf, STATE_PROPERTY } from './clean.ts'
import { readsPublication } from './frozen.ts'
import { namesInProperties, removeProperty, setProperty } from './frontmatter.ts'
import { IGNORE_PROPERTY } from './guards.ts'
import { contentHash, sha256Hex } from './hash.ts'
import { linkPathsOf } from './links.ts'
import type { ManifestTexts } from './manifest.ts'
import { postPropertiesOf } from './originals.ts'
import type { PostProperties } from './originals.ts'
import { isNoteType } from './note-types.ts'
import type { NoteType } from './note-types.ts'
import type { FileStat, LocalStore } from './ports.ts'
import type { Status } from './tool.ts'
import { Parts, WINDOW_TURNS } from './turns.ts'
import type { Turns } from './turns.ts'

// The stored state of a check (issue 151, decision R121): on this device,
// for each file of the vault that a check read, its size, its times, its
// identity on the file system and what the scan derives from its bytes; the
// note type of each published note with its text and the matching rules of
// the Starter Kit that gave it (issue 232); the manifest of the last commit of
// the copy that a check found clean; and the lists of that check. A check
// reads a file again unless all of these are the same. It is outside the
// parity rule: the Rust program keeps no stored state (it stays the full
// check of R97). Nothing here changes what a check gives: only what it reads.

/**
 * The version of the rules of the scan that a file record holds: raise it
 * with every change of what `noteFactsOf` or `factsOf` derive from the same
 * bytes (a new fact, a fact that is gone, another reading of a fact).
 * `stored-state.spec.ts` fails when the derived records of the notes of the
 * fixture vault change and the version does not. 2: the post of a note
 * reads `public_ghost_blog_news_ignore` (issue 191). 3: a note whose line
 * ends mix has the state property set when its line is right (issue 239).
 * 4: a note keeps the shapes of the lists that read the state property
 * (issue 186). 5: an alias whose first part is `fr` or `en` is a reserved one
 * (issue 311).
 */
export const SCAN_RULES_VERSION = 5

/**
 * The version of the form of the files of the stored state. 3: the stored
 * manifest is one line per file (R124).
 */
const STATE_FORM = 3

// The build of the plugin, which `scripts/build.ts` gives as a hash of the
// sources of the plugin: each new build checks every file one time. When the
// sources run with no build (the tests, a script), it is `source`.
declare const __VAULT_PUBLISH_BUILD__: string | undefined
const BUILD = typeof __VAULT_PUBLISH_BUILD__ === 'string' ? __VAULT_PUBLISH_BUILD__ : 'source'

/**
 * The version that the stored state holds: the form of its files, the
 * rules of the scan, the version of the cleaning step and the build of the
 * plugin. Another one is dropped.
 */
export const STORED_STATE_VERSION = `${String(STATE_FORM)}.${String(SCAN_RULES_VERSION)}.${String(CLEANING_VERSION)}.${BUILD}`

/**
 * The version of the stored state but the build: the last known lists of
 * another build with it are shown, marked (R124). Nothing else of a state of
 * another build is taken.
 */
const VERSION_OF_ANY_BUILD = STORED_STATE_VERSION.slice(
    0,
    STORED_STATE_VERSION.length - BUILD.length
)

/**
 * The rule of git for a racy time: a file whose time of change (of its
 * content or of any kind) is not older than the start of the check by this
 * many milliseconds gets no record, and is read again by the next check. Its
 * bytes can have changed in the same tick of the clock as its read.
 */
export const RACY_MARGIN = 2000

/**
 * The key of the shorter margin of a racy time of a test device (`testDevice()`
 * of packages/testing, R121): a symbol of the global registry that no port
 * declares, so no device of the plugin or of the program sets it.
 */
const TEST_RACY_MARGIN_KEY = Symbol.for('vault-publish.test-racy-margin')

/** The margin of a racy time of this local store: `RACY_MARGIN`, but on a test device. */
export function racyMarginOf(local: LocalStore): number {
    const margin = (local as unknown as Partial<Record<symbol, unknown>>)[TEST_RACY_MARGIN_KEY]
    return typeof margin === 'number' && Number.isFinite(margin) && margin >= 0
        ? margin
        : RACY_MARGIN
}

/** Everything that the scan reads from the text of a note: the facts of the file record of a note. */
// A type alias: the stored state is data.
export type NoteFacts = {
    /** The hash of the whole text. */
    readonly textHash: string
    /** The hash of the source (the text without the state property). */
    readonly sourceHash: string
    /** The note has the state property in the exact form that the tool writes. */
    readonly stateIsSet: boolean
    /** The note names the state property, in any form. */
    readonly namesState: boolean
    /** The note names the ignore property (a guard, unless its value is exactly `false`). */
    readonly ignoreProperty: boolean
    /** The fingerprint of R108, with the list `fingerprintIgnoredProperties` of the state. */
    readonly fingerprint: string
    /** The link paths of the source. */
    readonly linkPaths: readonly string[]
    /** What the post on the main site reads of the properties (issue 55). */
    readonly post: PostProperties
    /** The note has a list to refresh whose query names a property of the publication (R84). */
    readonly readsPublication: boolean
    /**
     * The shapes of its lists, as the rule of the changed lists reads them
     * (R131, issue 186), when `readsPublication`; else none.
     */
    readonly lists: ListShapes
}

/** What the scan derives from the text of a note: the same function for a read and for the stored state. */
export function noteFactsOf(text: string, fingerprintIgnored: readonly string[]): NoteFacts {
    const source = sourceOf(text)
    const reads = readsPublication(text)
    return {
        textHash: contentHash(text),
        sourceHash: contentHash(source),
        stateIsSet: setProperty(text, STATE_PROPERTY, 'true') === text,
        namesState: removeProperty(text, STATE_PROPERTY) !== text,
        ignoreProperty: namesInProperties(text, IGNORE_PROPERTY),
        fingerprint: fingerprintOf(text, fingerprintIgnored),
        linkPaths: linkPathsOf(source),
        post: postPropertiesOf(source),
        readsPublication: reads,
        lists: reads ? listShapesOf(text) : []
    }
}

/** What the stored state keeps of the bytes of a file that is not a note: its facts but its path and its size. */
export type StoredFileFacts = Omit<FileFacts, 'path' | 'size'>

/** The record of one file: what the file system said of it, and the facts of its bytes when a check derived them. */
export interface FileRecord<Facts> {
    readonly stat: FileStat
    readonly facts?: Facts
}

/** The note type that the Starter Kit gave a note with this text (issue 232): `undefined` for no type. */
export interface KnownNoteType {
    readonly textHash: string
    readonly noteType: NoteType | undefined
}

/** The note types of a check, with the hash of the text of the matching rules of the Starter Kit that gave them. */
export interface StoredNoteTypes {
    /** The hash (SHA-256, hexadecimal) of the text of the matching rules. */
    readonly matchingRulesHash: string
    readonly notes: ReadonlyMap<string, KnownNoteType>
}

/** Where a stored state belongs: another vault or another content store is not it. */
export interface StatePlace {
    /** The absolute path of the vault. */
    readonly vault: string
    /** The address of the origin of the copy. */
    readonly origin: string
}

/** True when the file system says the same of the file as the record. */
function sameStat(one: FileStat, two: FileStat): boolean {
    return (
        one.size === two.size &&
        one.mtime === two.mtime &&
        one.ctime === two.ctime &&
        one.file === two.file
    )
}

/**
 * The file records of one check: the usable records of the stored state,
 * and the records that this check gives the next one.
 */
export class CheckRecords {
    readonly #notes: ReadonlyMap<string, FileRecord<NoteFacts>>
    readonly #files: ReadonlyMap<string, FileRecord<StoredFileFacts>>
    /** The time before which a time of a file is not racy: the start of the stored check and of this one, less the margin. */
    readonly #settled: number
    /** The margin of a racy time, in milliseconds: `RACY_MARGIN` but in a test. */
    readonly #margin: number
    readonly #nextNotes = new Map<string, FileRecord<NoteFacts>>()
    readonly #nextFiles = new Map<string, FileRecord<StoredFileFacts>>()
    /** The note types of the stored check, with the hash of the matching rules that gave them (issue 232). */
    readonly #noteTypes: StoredNoteTypes | undefined
    #nextNoteTypes: StoredNoteTypes | undefined
    /** The files that this check read, and the ones that it took from the stored state. */
    readonly counts = { read: 0, stored: 0 }

    constructor(
        readonly place: StatePlace,
        readonly fingerprintIgnored: readonly string[],
        /** The start of this check, on the clock of the file system. */
        readonly start: number,
        stored?: {
            readonly notes: ReadonlyMap<string, FileRecord<NoteFacts>>
            readonly files: ReadonlyMap<string, FileRecord<StoredFileFacts>>
            readonly noteTypes?: StoredNoteTypes
            /** The start of the check that wrote them. */
            readonly start: number
        },
        /** The margin of a racy time (`racyMarginOf()` of the local store): `RACY_MARGIN` by default. */
        margin: number = RACY_MARGIN
    ) {
        this.#margin = margin
        this.#notes = stored?.notes ?? new Map()
        this.#files = stored?.files ?? new Map()
        this.#noteTypes = stored?.noteTypes
        this.#settled =
            stored === undefined ? Number.NEGATIVE_INFINITY : Math.min(stored.start, start) - margin
    }

    /** True when the times of the file are older than the start of both checks by the margin: never a time of the future. */
    #settledStat(stat: FileStat): boolean {
        return stat.mtime < this.#settled && stat.ctime < this.#settled
    }

    /** The stored facts when the file system says the same of the file, and its times are settled. */
    #usable<Facts>(record: FileRecord<Facts> | undefined, stat: FileStat): Facts | undefined {
        // A file system that gives no file number or no change time cannot
        // show a file that was replaced with its size and its time kept: such
        // a file is always read.
        if (stat.file === '' || stat.ctime <= 0) {
            return undefined
        }
        if (record === undefined || !sameStat(record.stat, stat) || !this.#settledStat(stat)) {
            return undefined
        }
        return record.facts
    }

    /** The notes whose stored facts this check never takes: their text differs from the file (issue 207). */
    readonly #unrecorded = new Set<string>()

    /**
     * Takes no stored facts for this note: a scan of an edit of the guards
     * reads it in another form (the note with or without the ignore
     * property), so its facts come from that text (issue 207). A click takes
     * none for a ticked note, nor for a note or a file whose record it found
     * wrong (issue 232).
     */
    readFromText(path: string): this {
        this.#unrecorded.add(path)
        return this
    }

    /** True when this run takes no stored facts for the note or the file (`readFromText`). */
    readsFromText(path: string): boolean {
        return this.#unrecorded.has(path)
    }

    /** The stored facts of a note with this stat, or `undefined`: the note is read. */
    note(path: string, stat: FileStat): NoteFacts | undefined {
        if (this.#unrecorded.has(path)) {
            return undefined
        }
        return this.#usable(this.#notes.get(path), stat)
    }

    /** Records the facts of a note for the next check, and counts where they came from. */
    keepNote(path: string, stat: FileStat, facts: NoteFacts, stored: boolean): void {
        this.#nextNotes.set(path, { stat, facts })
        if (stored) {
            this.counts.stored += 1
        } else {
            this.counts.read += 1
        }
    }

    /** The stored facts of a file with this stat, or `undefined`: the file is read. */
    file(path: string, stat: FileStat): StoredFileFacts | undefined {
        // A file whose record a click found wrong is read (issue 232).
        if (this.#unrecorded.has(path)) {
            return undefined
        }
        return this.#usable(this.#files.get(path), stat)
    }

    /**
     * Records a file for the next check: with the facts of its bytes when
     * this check has them, else with the usable stored ones.
     */
    keepFile(path: string, stat: FileStat, facts?: StoredFileFacts): void {
        const kept = facts ?? this.file(path, stat) ?? this.#nextFiles.get(path)?.facts
        this.#nextFiles.set(path, { stat, ...(kept === undefined ? {} : { facts: kept }) })
    }

    /**
     * The note types of the stored check, when the Starter Kit gave them with
     * these matching rules, else none (issue 232): a note whose text is the
     * text of its entry keeps its type, every other note is asked.
     */
    knownNoteTypes(matchingRules: string): ReadonlyMap<string, KnownNoteType> {
        const stored = this.#noteTypes
        return stored !== undefined && stored.matchingRulesHash === sha256Hex(matchingRules)
            ? stored.notes
            : new Map<string, KnownNoteType>()
    }

    /** Records the note types of this check for the next one, with the matching rules that gave them. */
    keepNoteTypes(matchingRules: string, notes: ReadonlyMap<string, KnownNoteType>): void {
        this.#nextNoteTypes = { matchingRulesHash: sha256Hex(matchingRules), notes }
    }

    /** True when a record of this check can be kept: its times are older than the start of this check by the margin. */
    #keepable(stat: FileStat): boolean {
        return stat.mtime < this.start - this.#margin && stat.ctime < this.start - this.#margin
    }

    /**
     * The records of this check that the next one can take: the notes and
     * the files that it looked at, but the ones whose time is racy against
     * its start (the index of facts learns them, issue 232).
     */
    kept(): {
        readonly notes: ReadonlyMap<string, FileRecord<NoteFacts>>
        readonly files: ReadonlyMap<string, FileRecord<StoredFileFacts>>
        readonly noteTypes?: StoredNoteTypes
    } {
        const keepable = <Facts>(records: ReadonlyMap<string, FileRecord<Facts>>) =>
            new Map([...records].filter(([, one]) => this.#keepable(one.stat)))
        const notes = keepable(this.#nextNotes)
        const noteTypes = this.#keptNoteTypes(notes)
        return {
            notes,
            files: keepable(this.#nextFiles),
            ...(noteTypes === undefined ? {} : { noteTypes })
        }
    }

    /**
     * The note types of this check for the next one. A note type is kept only
     * with the record of its note, for the same text: a note whose text
     * changed meanwhile is asked again.
     */
    #keptNoteTypes(notes: ReadonlyMap<string, FileRecord<NoteFacts>>): StoredNoteTypes | undefined {
        const types = this.#nextNoteTypes
        return types === undefined
            ? undefined
            : {
                  matchingRulesHash: types.matchingRulesHash,
                  notes: new Map(
                      [...types.notes].filter(
                          ([path, known]) => notes.get(path)?.facts?.textHash === known.textHash
                      )
                  )
              }
    }

    /**
     * The text of the file records for the next check. No record of a file
     * whose time is racy against the start of this check. The usable stored
     * records of the files of `others` that this check did not look at stay:
     * a file that a later check compares can still be taken from them.
     */
    text(others: Iterable<string>): string {
        const files = new Map(this.#nextFiles)
        for (const path of others) {
            const record = this.#files.get(path)
            if (
                !files.has(path) &&
                record !== undefined &&
                this.#usable(record, record.stat) !== undefined
            ) {
                files.set(path, record)
            }
        }
        const row = <Facts>([path, record]: [string, FileRecord<Facts>]): unknown[] => [
            path,
            record.stat.size,
            record.stat.mtime,
            record.stat.ctime,
            record.stat.file,
            record.facts ?? null
        ]
        const notes = [...this.#nextNotes].filter(([, one]) => this.#keepable(one.stat))
        const types = this.#keptNoteTypes(new Map(notes))
        return JSON.stringify({
            fingerprintIgnored: this.fingerprintIgnored,
            notes: notes.map(row),
            files: [...files].filter(([, one]) => this.#keepable(one.stat)).map(row),
            ...(types === undefined ? {} : { noteTypes: noteTypesData(types) })
        })
    }
}

/** True for a plain object of JSON: not `null`, not a list. */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** True for a list of texts. */
export function isTexts(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isHash(value: unknown): value is string {
    return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value)
}

function isTime(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
}

function isSize(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPost(value: unknown): value is PostProperties {
    if (!isRecord(value) || typeof value['ghostNamed'] !== 'boolean') {
        return false
    }
    return Object.entries(value).every(
        ([key, item]) =>
            key === 'ghostNamed' ||
            (key === 'newsIgnored' && item === true) ||
            ((key === 'ghostUrl' || key === 'url') && typeof item === 'string')
    )
}

const NOTE_FACT_KEYS = [
    'fingerprint',
    'ignoreProperty',
    'linkPaths',
    'lists',
    'namesState',
    'post',
    'readsPublication',
    'sourceHash',
    'stateIsSet',
    'textHash'
]

export function isNoteFacts(value: unknown): value is NoteFacts {
    return (
        isRecord(value) &&
        Object.keys(value).length === NOTE_FACT_KEYS.length &&
        NOTE_FACT_KEYS.every((key) => key in value) &&
        isHash(value['textHash']) &&
        isHash(value['sourceHash']) &&
        isHash(value['fingerprint']) &&
        typeof value['stateIsSet'] === 'boolean' &&
        typeof value['namesState'] === 'boolean' &&
        typeof value['ignoreProperty'] === 'boolean' &&
        typeof value['readsPublication'] === 'boolean' &&
        isTexts(value['linkPaths']) &&
        isListShapes(value['lists']) &&
        isPost(value['post'])
    )
}

export function isFileFacts(value: unknown): value is StoredFileFacts {
    if (!isRecord(value) || !isHash(value['hash'])) {
        return false
    }
    const { height, width } = value
    const sized = height !== undefined || width !== undefined
    return (
        Object.keys(value).every((key) => ['hash', 'height', 'width'].includes(key)) &&
        (!sized || (isSize(height) && isSize(width) && height > 0 && width > 0))
    )
}

function parsed(text: string): unknown {
    try {
        return JSON.parse(text) as unknown
    } catch {
        return undefined
    }
}

/** The records of the rows of a text of the file records, or `undefined` when a row is not one. */
function rowsOf<Facts>(
    rows: unknown,
    isFacts: (value: unknown) => value is Facts,
    factsRequired: boolean
): Map<string, FileRecord<Facts>> | undefined {
    if (!Array.isArray(rows)) {
        return undefined
    }
    const records = new Map<string, FileRecord<Facts>>()
    for (const item of rows as unknown[]) {
        if (!Array.isArray(item) || item.length !== 6) {
            return undefined
        }
        const [path, size, mtime, ctime, file, facts] = item as unknown[]
        if (
            typeof path !== 'string' ||
            !isSize(size) ||
            !isTime(mtime) ||
            !isTime(ctime) ||
            typeof file !== 'string' ||
            (facts === null ? factsRequired : !isFacts(facts))
        ) {
            return undefined
        }
        const stat = { size, mtime, ctime, file }
        records.set(path, facts === null ? { stat } : { stat, facts: facts as Facts })
    }
    return records
}

/** The stored form of note types: the hash of the matching rules and a row per note (issue 232). */
export function noteTypesData(types: StoredNoteTypes): unknown {
    return {
        matchingRulesHash: types.matchingRulesHash,
        notes: [...types.notes].map(([path, known]) => [
            path,
            known.textHash,
            known.noteType ?? null
        ])
    }
}

/** The stored note types of a text of the file records, or none when they cannot be read (issue 232). */
export function storedNoteTypesOf(value: unknown): StoredNoteTypes | undefined {
    if (!isRecord(value)) {
        return undefined
    }
    const { matchingRulesHash, notes: rows } = value
    if (typeof matchingRulesHash !== 'string' || !/^[0-9a-f]{64}$/u.test(matchingRulesHash)) {
        return undefined
    }
    if (!Array.isArray(rows)) {
        return undefined
    }
    const notes = new Map<string, KnownNoteType>()
    for (const item of rows as unknown[]) {
        if (!Array.isArray(item) || item.length !== 3) {
            return undefined
        }
        const [path, textHash, noteType] = item as unknown[]
        if (
            typeof path !== 'string' ||
            !isHash(textHash) ||
            (noteType !== null && !isNoteType(noteType))
        ) {
            return undefined
        }
        notes.set(path, { textHash, noteType: noteType ?? undefined })
    }
    return { matchingRulesHash, notes }
}

/**
 * The records of a text of the file records, or `undefined` when it cannot
 * be read: it is dropped, with no error. The records of the notes are
 * dropped too when the list of the fingerprint is not the list of the
 * configuration of now: their fingerprints were computed with the other list
 * (R108).
 */
function recordsOf(
    text: string,
    fingerprintIgnored: readonly string[]
):
    | {
          notes: Map<string, FileRecord<NoteFacts>>
          files: Map<string, FileRecord<StoredFileFacts>>
          noteTypes?: StoredNoteTypes
      }
    | undefined {
    const value = parsed(text)
    if (!isRecord(value)) {
        return undefined
    }
    const notes = rowsOf(value['notes'], isNoteFacts, true)
    const files = rowsOf(value['files'], isFileFacts, false)
    if (notes === undefined || files === undefined) {
        return undefined
    }
    const sameList =
        isTexts(value['fingerprintIgnored']) &&
        value['fingerprintIgnored'].length === fingerprintIgnored.length &&
        value['fingerprintIgnored'].every((name, index) => name === fingerprintIgnored[index])
    const noteTypes = storedNoteTypesOf(value['noteTypes'])
    return {
        notes: sameList ? notes : new Map<string, FileRecord<NoteFacts>>(),
        files,
        ...(noteTypes === undefined ? {} : { noteTypes })
    }
}

/** The parts of the stored state that the header names by the hashes of their texts. */
const PARTS = ['files', 'manifest', 'lists'] as const
type Part = (typeof PARTS)[number]

/**
 * The header of the stored state (`state`): its version, its place, the
 * start of the check that wrote it, and the hash of the text of each part.
 * The parts are one set: a part whose text has another hash than the one of
 * the header is a part of another check, and the whole set is dropped.
 */
interface Header {
    readonly version: string
    readonly vault: string
    readonly origin: string
    readonly start: number
    readonly parts: Readonly<Record<Part, string | null>>
}

/**
 * The header of a text, or `undefined` when it is not one of this version.
 * With `anyBuild`, a header of another build of the plugin is one too (R124).
 */
function headerOf(text: string | undefined, anyBuild = false): Header | undefined {
    const value = text === undefined ? undefined : parsed(text)
    if (!isRecord(value) || !isRecord(value['parts'])) {
        return undefined
    }
    const { version, vault, origin, start, parts } = value
    if (
        typeof version !== 'string' ||
        (version !== STORED_STATE_VERSION &&
            !(anyBuild && version.startsWith(VERSION_OF_ANY_BUILD) && !version.endsWith('.'))) ||
        typeof vault !== 'string' ||
        typeof origin !== 'string' ||
        !isTime(start) ||
        !PARTS.every((part) => parts[part] === null || typeof parts[part] === 'string')
    ) {
        return undefined
    }
    return {
        version,
        vault,
        origin,
        start,
        parts: parts as Record<Part, string | null>
    }
}

/** The texts of the parts of a set, when each one has the hash that the header gives. */
async function setOf(
    local: LocalStore,
    header: Header,
    names: readonly Part[]
): Promise<Partial<Record<Part, string>> | undefined> {
    const texts: Partial<Record<Part, string>> = {}
    for (const name of names) {
        const hash = header.parts[name]
        if (hash === null) {
            continue
        }
        const text = await local.loadCheckState?.(name)
        if (text === undefined || sha256Hex(text) !== hash) {
            return undefined
        }
        texts[name] = text
    }
    return texts
}

/** The git object id of a text as the copy holds it: `sha1` or `sha256` of `blob <size>\0<bytes>`. */
function blobIdOf(text: string, length: number): string {
    const bytes = Buffer.from(text, 'utf8')
    return createHash(length === 64 ? 'sha256' : 'sha1')
        .update(`blob ${String(bytes.length)}\0`)
        .update(bytes)
        .digest('hex')
}

/**
 * The stored state of a check on this device (R121), as one run reads and
 * writes it: the file records, the manifest of a commit, and the lists of
 * the last check that succeeded.
 */
export class StoredState {
    #manifest: { readonly commit: string; readonly texts: ManifestTexts } | undefined

    private constructor(
        readonly local: LocalStore,
        readonly vault: string,
        /** The start of this check, on the clock of the file system. */
        readonly start: number,
        readonly header: Header | undefined,
        readonly texts: Partial<Record<Part, string>>
    ) {}

    /**
     * The stored state of the device, or `undefined` when the device keeps
     * none (a face with no local store of it, a vault with no stat of its
     * files). With `full`, it holds nothing: a full check reads every file.
     * Call it at the start of the check: it reads the clock of the file
     * system there.
     */
    static async open(
        device: {
            readonly local: LocalStore
            readonly vaultLocation?: string
            readonly vault: { readonly stat?: unknown }
        },
        full = false
    ): Promise<StoredState | undefined> {
        const { local, vaultLocation } = device
        if (
            vaultLocation === undefined ||
            device.vault.stat === undefined ||
            local.loadCheckState === undefined ||
            local.saveCheckState === undefined ||
            local.fileClock === undefined
        ) {
            return undefined
        }
        let start: number
        try {
            start = await local.fileClock()
        } catch {
            return undefined
        }
        let header: Header | undefined
        let texts: Partial<Record<Part, string>> = {}
        try {
            const read = headerOf(await local.loadCheckState('state'))
            const set =
                read === undefined || read.vault !== vaultLocation
                    ? undefined
                    : await setOf(local, read, ['files', 'manifest'])
            if (read !== undefined && set !== undefined) {
                header = read
                texts = full ? {} : set
            }
        } catch {
            header = undefined
        }
        return new StoredState(local, vaultLocation, start, header, texts)
    }

    placeOf(origin: string): StatePlace {
        return { vault: this.vault, origin }
    }

    /** True when the stored set belongs to the copy of this origin. */
    #ofOrigin(origin: string): boolean {
        return this.header?.origin === origin
    }

    /** The file records of this check: the stored ones that belong to it, and none else. */
    records(origin: string, fingerprintIgnored: readonly string[]): CheckRecords {
        const place = this.placeOf(origin)
        const text = this.texts.files
        const stored =
            text === undefined || !this.#ofOrigin(origin)
                ? undefined
                : recordsOf(text, fingerprintIgnored)
        return new CheckRecords(
            place,
            fingerprintIgnored,
            this.start,
            stored === undefined || this.header === undefined
                ? undefined
                : { ...stored, start: this.header.start },
            racyMarginOf(this.local)
        )
    }

    /**
     * The stored manifest of this commit of the copy, or `undefined`: the
     * manifest is read. It is used only when each of its texts has the git
     * object id of the file of the commit, and it has every file of the
     * folder of the commit, no more (`blobs`, from the check of the copy).
     * The window gets its turn after each part of the texts (R124).
     */
    async manifestOf(
        origin: string,
        commit: string,
        blobs: ReadonlyMap<string, string> | undefined,
        turns: Turns = WINDOW_TURNS
    ): Promise<ManifestTexts | undefined> {
        const text = this.texts.manifest
        if (text === undefined || blobs === undefined || !this.#ofOrigin(origin)) {
            return undefined
        }
        // One line of JSON per file after the line of the commit: each one
        // is parsed and hashed in its turn, so the window gets its turn after
        // each part (R124), and no parse holds the whole manifest at once.
        const lines = text.split('\n')
        const head = parsed(lines[0] ?? '')
        if (!isRecord(head) || head['commit'] !== commit) {
            return undefined
        }
        const texts: (readonly [string, string | undefined])[] = []
        const parts = new Parts(turns)
        for (const line of lines.slice(1)) {
            const item = parsed(line)
            if (!Array.isArray(item) || item.length !== 2) {
                return undefined
            }
            const [file, content] = item as unknown[]
            const blob = typeof file === 'string' ? blobs.get(file) : undefined
            if (
                typeof file !== 'string' ||
                typeof content !== 'string' ||
                blob === undefined ||
                blobIdOf(content, blob.length) !== blob
            ) {
                return undefined
            }
            texts.push([file, content])
            await parts.item()
        }
        return texts.length === blobs.size &&
            new Set(texts.map(([file]) => file)).size === blobs.size
            ? texts
            : undefined
    }

    /** Keeps the manifest that this check read from the files of a clean copy at this commit. */
    keepManifest(commit: string, texts: ManifestTexts): void {
        // A file that went away during the read is no state of the commit.
        if (texts.every(([, text]) => text !== undefined)) {
            this.#manifest = { commit, texts }
        }
    }

    /**
     * Writes the stored state at the end of a check that succeeded, with the
     * lock of the check: the file records, the lists, and the manifest when
     * this check read it (and `manifest` allows it). A part whose text did not
     * change is not written again; the header comes last, with the hash of
     * each part, so the parts stay one set.
     */
    async save(
        records: CheckRecords,
        others: Iterable<string>,
        lists: unknown,
        manifest: boolean
    ): Promise<void> {
        const old = this.header?.vault === this.vault ? this.header : undefined
        const sameOrigin = old?.origin === records.place.origin
        const kept = this.#manifest
        const texts: Record<Part, string | undefined> = {
            files: records.text(others),
            lists: JSON.stringify(lists),
            manifest:
                manifest && kept !== undefined
                    ? [
                          JSON.stringify({ commit: kept.commit }),
                          ...kept.texts.map((item) => JSON.stringify(item))
                      ].join('\n')
                    : undefined
        }
        const parts: Record<Part, string | null> = { files: null, manifest: null, lists: null }
        for (const part of PARTS) {
            const text = texts[part]
            if (text === undefined) {
                // The stored manifest stays when this check did not read one.
                parts[part] = sameOrigin ? old.parts[part] : null
                continue
            }
            const hash = sha256Hex(text)
            parts[part] = hash
            if (!sameOrigin || old.parts[part] !== hash) {
                await this.local.saveCheckState?.(part, text)
            }
        }
        const header: Header = {
            version: STORED_STATE_VERSION,
            ...records.place,
            start: records.start,
            parts
        }
        await this.local.saveCheckState?.('state', JSON.stringify(header))
    }
}

/**
 * The lists of the last check that succeeded on this device, with the start
 * of that check, for the view while a check runs (PERF-01). `undefined`
 * when there are none, or they are not of the set of the header, of this
 * vault or of this version. The lists of another build of the plugin are
 * shown too (R124): `statusOfLists` drops lists of another form. The
 * content store is not known before the check: the lists of another origin
 * are shown, and the check replaces them.
 */
export async function lastLists(device: {
    readonly local: LocalStore
    readonly vaultLocation?: string
}): Promise<{ readonly lists: unknown; readonly written: number } | undefined> {
    const { local } = device
    try {
        const header = headerOf(await local.loadCheckState?.('state'), true)
        if (header === undefined || header.vault !== device.vaultLocation) {
            return undefined
        }
        const set = await setOf(local, header, ['lists'])
        const text = set?.lists
        return text === undefined ? undefined : { lists: parsed(text), written: header.start }
    } catch {
        return undefined
    }
}

/**
 * The file records of the last check that succeeded on this device, with
 * the content store and the list of the fingerprint that they belong to,
 * and the note types that it kept: what the index of facts takes from a
 * check (issue 232). `undefined` when
 * there are none, or they are not of the set of the header, of this vault or
 * of this version.
 */
export async function storedFileRecords(
    local: LocalStore,
    vault: string
): Promise<
    | {
          readonly origin: string
          readonly fingerprintIgnored: readonly string[]
          readonly notes: ReadonlyMap<string, FileRecord<NoteFacts>>
          readonly files: ReadonlyMap<string, FileRecord<StoredFileFacts>>
          readonly noteTypes?: StoredNoteTypes
          /** The start of the check that wrote them, on the clock of the file system. */
          readonly start: number
      }
    | undefined
> {
    try {
        const header = headerOf(await local.loadCheckState?.('state'))
        if (header === undefined || header.vault !== vault) {
            return undefined
        }
        const text = (await setOf(local, header, ['files']))?.files
        const value = text === undefined ? undefined : parsed(text)
        if (!isRecord(value) || !isTexts(value['fingerprintIgnored'])) {
            return undefined
        }
        const fingerprintIgnored = value['fingerprintIgnored']
        const records = recordsOf(text ?? '', fingerprintIgnored)
        return records === undefined
            ? undefined
            : { origin: header.origin, start: header.start, fingerprintIgnored, ...records }
    } catch {
        return undefined
    }
}

const LIST_KEYS = [
    'changed',
    'missing',
    'movedEdited',
    'olderThanPublished',
    'new',
    'technicalUpdates',
    'toRemove',
    'unchanged',
    'unpublished',
    'unpublishedUnderGuard'
] as const

function isMoves(value: unknown): boolean {
    return (
        Array.isArray(value) &&
        value.every(
            (move: unknown) =>
                isRecord(move) &&
                Object.keys(move).length === 2 &&
                typeof move['from'] === 'string' &&
                typeof move['to'] === 'string'
        )
    )
}

/** The keys of an event of the edits of the guards, and the ones that hold a list of paths. */
const EVENT_TEXTS = ['action', 'device', 'face', 'id', 'path', 'proposal', 'state', 'time']
const EVENT_LISTS = ['affects', 'removes']

function isEvents(value: unknown): boolean {
    return (
        Array.isArray(value) &&
        value.every(
            (event: unknown) =>
                isRecord(event) &&
                ['action', 'device', 'face', 'id', 'path', 'state', 'time'].every(
                    (key) => key in event
                ) &&
                Object.entries(event).every(
                    ([key, item]) =>
                        (EVENT_TEXTS.includes(key) && typeof item === 'string') ||
                        (EVENT_LISTS.includes(key) && isTexts(item))
                )
        )
    )
}

function isPairs(value: unknown, isSecond: (item: unknown) => boolean): boolean {
    return (
        Array.isArray(value) &&
        value.every(
            (pair: unknown) =>
                Array.isArray(pair) &&
                pair.length === 2 &&
                typeof pair[0] === 'string' &&
                isSecond(pair[1])
        )
    )
}

/** The keys of the queue of the lists, and of the lists: a field more or less is lists of another form (R124). */
const QUEUE_KEYS = [
    ...LIST_KEYS,
    'behind',
    'counts',
    'pairings',
    'proposals',
    'renamed',
    'tooLarge'
]
const COUNT_KEYS = ['changed', 'new', 'toRemove', 'unchanged']
const FOLDER_KEYS = [
    'denyListAdded',
    'denyListRemoved',
    'excludedNoteTypesAdded',
    'excludedNoteTypesRemoved',
    'namePatternsAdded',
    'namePatternsRemoved',
    'noindexAdded',
    'noindexRemoved'
]
const STATUS_KEYS = [
    'changedByObsidian',
    'configurationChanged',
    'edits',
    'guardedEntries',
    'openHashes',
    'publicationReaders',
    'queue',
    'reached',
    'sources',
    'twins'
]

/** True when the record has each key of `keys`, and no other but `optional`. */
function hasKeys(
    value: Record<string, unknown>,
    keys: readonly string[],
    optional: readonly string[] = []
): boolean {
    return (
        keys.every((key) => key in value) &&
        Object.keys(value).every((key) => keys.includes(key) || optional.includes(key))
    )
}

function isQueue(value: unknown): boolean {
    if (!isRecord(value) || !hasKeys(value, QUEUE_KEYS) || !isSize(value['behind'])) {
        return false
    }
    const { counts } = value
    return (
        LIST_KEYS.every((key) => isTexts(value[key])) &&
        isRecord(counts) &&
        hasKeys(counts, COUNT_KEYS) &&
        COUNT_KEYS.every((key) => isSize(counts[key])) &&
        isMoves(value['pairings']) &&
        isMoves(value['renamed']) &&
        isEvents(value['proposals']) &&
        Array.isArray(value['tooLarge']) &&
        value['tooLarge'].every(
            (item: unknown) =>
                isRecord(item) &&
                hasKeys(item, ['file', 'path', 'size']) &&
                typeof item['file'] === 'string' &&
                typeof item['path'] === 'string' &&
                isSize(item['size'])
        )
    )
}

function isGuardedEntries(value: unknown): boolean {
    return (
        Array.isArray(value) &&
        value.every(
            (entry: unknown) =>
                isRecord(entry) &&
                hasKeys(entry, ['hashes', 'path']) &&
                typeof entry['path'] === 'string' &&
                Array.isArray(entry['hashes']) &&
                entry['hashes'].every(
                    (item: unknown) =>
                        isRecord(item) &&
                        hasKeys(item, ['hash', 'openlyUsedBy']) &&
                        typeof item['hash'] === 'string' &&
                        isTexts(item['openlyUsedBy'])
                )
        )
    )
}

function isFolders(value: unknown): boolean {
    return (
        value === undefined ||
        (isRecord(value) &&
            hasKeys(value, FOLDER_KEYS) &&
            FOLDER_KEYS.every((key) => isTexts(value[key])))
    )
}

/**
 * The status of the lists that the stored state keeps (`listsOf` of
 * `tool.ts`), or `undefined` when they do not have its form: they are
 * dropped with no error, and the view waits for the check.
 */
export function statusOfLists(value: unknown): Status | undefined {
    if (
        !isRecord(value) ||
        !hasKeys(value, STATUS_KEYS, ['configurationFolders']) ||
        !isQueue(value['queue']) ||
        typeof value['reached'] !== 'boolean' ||
        !isEvents(value['edits']) ||
        !isGuardedEntries(value['guardedEntries']) ||
        !isPairs(value['sources'], (item) => typeof item === 'string') ||
        typeof value['configurationChanged'] !== 'boolean' ||
        !isFolders(value['configurationFolders']) ||
        !isPairs(value['openHashes'], isTexts) ||
        !isPairs(value['twins'], (item) => typeof item === 'string') ||
        !isTexts(value['changedByObsidian']) ||
        !isTexts(value['publicationReaders'])
    ) {
        return undefined
    }
    const pairs = (key: string): [string, unknown][] => value[key] as [string, unknown][]
    // The form is checked above: the casts give the types of that form.
    return {
        ...(value as unknown as Status),
        sources: new Map(pairs('sources') as [string, string][]),
        openHashes: new Map(
            (pairs('openHashes') as [string, string[]][]).map(([path, hashes]) => [
                path,
                new Set(hashes)
            ])
        ),
        twins: new Map(pairs('twins') as [string, string][])
    }
}
