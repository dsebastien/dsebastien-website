import type { FileFacts } from './attachments.ts'
import { fingerprintOf, sourceOf, STATE_PROPERTY } from './clean.ts'
import { readsPublication } from './frozen.ts'
import { namesInProperties, removeProperty, setProperty } from './frontmatter.ts'
import { IGNORE_PROPERTY } from './guards.ts'
import { contentHash } from './hash.ts'
import { linkPathsOf } from './links.ts'
import type { ManifestTexts } from './manifest.ts'
import { postPropertiesOf } from './originals.ts'
import type { PostProperties } from './originals.ts'
import type { CheckStateFile, FileStat, LocalStore } from './ports.ts'
import type { Status } from './tool.ts'

// The stored state of a check (issue 151, decision R121): on this device,
// for each file of the vault that a check read, its size, its time and what
// the scan derives from its bytes; and the manifest of the last commit of
// the copy that a check found clean. A check reads a file again only when
// its size or its time changed. It is outside the parity rule: the Rust
// program keeps no stored state (it stays the full check of R97). Nothing
// here changes what a check gives: only what it reads.

/**
 * The version of the rules of the scan that a file record holds: raise it
 * with every change of what `noteFactsOf` or `factsOf` derive from the same
 * bytes (a new fact, a fact that is gone, another reading of a fact).
 * `stored-state.spec.ts` fails when the derived records of its sample notes
 * change and the version does not.
 */
export const SCAN_RULES_VERSION = 1

/** The version of the form of the files of the stored state. */
const STATE_FORM = 1

/** The version that a file of the stored state holds: another one is dropped. */
export const STORED_STATE_VERSION = `${String(STATE_FORM)}.${String(SCAN_RULES_VERSION)}`

/**
 * The rule of git for a racy time: a file whose time is not older than the
 * write of the stored state by this many milliseconds is read again. Its
 * bytes can have changed in the same tick of the clock as its read.
 */
export const RACY_MARGIN = 2000

/** Everything that the scan reads from the text of a note: the file record of a note. */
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
}

/** What the scan derives from the text of a note: the same function for a read and for the stored state. */
export function noteFactsOf(text: string, fingerprintIgnored: readonly string[]): NoteFacts {
    const source = sourceOf(text)
    return {
        textHash: contentHash(text),
        sourceHash: contentHash(source),
        stateIsSet: setProperty(text, STATE_PROPERTY, 'true') === text,
        namesState: removeProperty(text, STATE_PROPERTY) !== text,
        ignoreProperty: namesInProperties(text, IGNORE_PROPERTY),
        fingerprint: fingerprintOf(text, fingerprintIgnored),
        linkPaths: linkPathsOf(source),
        post: postPropertiesOf(source),
        readsPublication: readsPublication(text)
    }
}

/** What the stored state keeps of the bytes of a file that is not a note: its facts but its path and its size. */
export type StoredFileFacts = Omit<FileFacts, 'path' | 'size'>

/** The record of one file: its size and its time, and the facts of its bytes when a check derived them. */
interface FileRecord<Facts> {
    readonly size: number
    readonly mtime: number
    readonly facts?: Facts
}

/** Where a stored state belongs: another vault, another content store or another list of the fingerprint is not it. */
export interface StatePlace {
    /** The absolute path of the vault. */
    readonly vault: string
    /** The address of the origin of the copy. */
    readonly origin: string
}

/**
 * The file records of one check: the usable records of the stored state,
 * and the records that this check gives the next one.
 */
export class CheckRecords {
    readonly #notes: ReadonlyMap<string, FileRecord<NoteFacts>>
    readonly #files: ReadonlyMap<string, FileRecord<StoredFileFacts>>
    /** When the stored state was written, from the file system. */
    readonly #written: number
    readonly #nextNotes = new Map<string, FileRecord<NoteFacts>>()
    readonly #nextFiles = new Map<string, FileRecord<StoredFileFacts>>()
    /** The files that this check read, and the ones that it took from the stored state. */
    readonly counts = { read: 0, stored: 0 }

    constructor(
        readonly place: StatePlace,
        readonly fingerprintIgnored: readonly string[],
        stored?: {
            readonly notes: ReadonlyMap<string, FileRecord<NoteFacts>>
            readonly files: ReadonlyMap<string, FileRecord<StoredFileFacts>>
            readonly written: number
        }
    ) {
        this.#notes = stored?.notes ?? new Map()
        this.#files = stored?.files ?? new Map()
        this.#written = stored?.written ?? Number.NEGATIVE_INFINITY
    }

    /** The stored record when the file has its size and its time, and that time is not racy. */
    #usable<Facts>(record: FileRecord<Facts> | undefined, stat: FileStat): Facts | undefined {
        if (
            record === undefined ||
            record.size !== stat.size ||
            record.mtime !== stat.mtime ||
            !(this.#written - stat.mtime >= RACY_MARGIN)
        ) {
            return undefined
        }
        return record.facts
    }

    /** The stored facts of a note with this size and time, or `undefined`: the note is read. */
    note(path: string, stat: FileStat): NoteFacts | undefined {
        return this.#usable(this.#notes.get(path), stat)
    }

    /** Records the facts of a note for the next check, and counts where they came from. */
    keepNote(path: string, stat: FileStat, facts: NoteFacts, stored: boolean): void {
        this.#nextNotes.set(path, { size: stat.size, mtime: stat.mtime, facts })
        if (stored) {
            this.counts.stored += 1
        } else {
            this.counts.read += 1
        }
    }

    /** The stored facts of a file with this size and time, or `undefined`: the file is read. */
    file(path: string, stat: FileStat): StoredFileFacts | undefined {
        return this.#usable(this.#files.get(path), stat)
    }

    /**
     * Records a file for the next check: with the facts of its bytes when
     * this check has them, else with the usable stored ones.
     */
    keepFile(path: string, stat: FileStat, facts?: StoredFileFacts): void {
        const kept = facts ?? this.file(path, stat) ?? this.#nextFiles.get(path)?.facts
        this.#nextFiles.set(path, {
            size: stat.size,
            mtime: stat.mtime,
            ...(kept === undefined ? {} : { facts: kept })
        })
    }

    /**
     * The text of the file records for the next check. The usable stored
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
                this.#usable(record, record) !== undefined
            ) {
                files.set(path, record)
            }
        }
        return JSON.stringify({
            version: STORED_STATE_VERSION,
            ...this.place,
            fingerprintIgnored: this.fingerprintIgnored,
            notes: [...this.#nextNotes].map(([path, record]) => [
                path,
                record.size,
                record.mtime,
                record.facts
            ]),
            files: [...files].map(([path, record]) => [
                path,
                record.size,
                record.mtime,
                record.facts ?? null
            ])
        })
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTexts(value: unknown): value is string[] {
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
            ((key === 'ghostUrl' || key === 'url') && typeof item === 'string')
    )
}

const NOTE_FACT_KEYS = [
    'fingerprint',
    'ignoreProperty',
    'linkPaths',
    'namesState',
    'post',
    'readsPublication',
    'sourceHash',
    'stateIsSet',
    'textHash'
]

function isNoteFacts(value: unknown): value is NoteFacts {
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
        isPost(value['post'])
    )
}

function isFileFacts(value: unknown): value is StoredFileFacts {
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

/** The header of a file of the stored state: its version and its place. */
function isOfPlace(value: Record<string, unknown>, place: StatePlace): boolean {
    return (
        value['version'] === STORED_STATE_VERSION &&
        value['vault'] === place.vault &&
        value['origin'] === place.origin
    )
}

function parsed(text: string): unknown {
    try {
        return JSON.parse(text) as unknown
    } catch {
        return undefined
    }
}

/**
 * The records of a text of the stored state, or `undefined` when it cannot
 * be read, has another version, or belongs to another place: it is dropped,
 * with no error. The records of the notes are dropped too when the list of
 * the fingerprint is not the list of the configuration of now: their
 * fingerprints were computed with the other list (R108).
 */
function recordsOf(
    text: string,
    place: StatePlace,
    fingerprintIgnored: readonly string[]
): ConstructorParameters<typeof CheckRecords>[2] {
    const value = parsed(text)
    if (!isRecord(value) || !isOfPlace(value, place)) {
        return undefined
    }
    const { notes, files } = value
    if (!Array.isArray(notes) || !Array.isArray(files)) {
        return undefined
    }
    const sameList =
        isTexts(value['fingerprintIgnored']) &&
        value['fingerprintIgnored'].length === fingerprintIgnored.length &&
        value['fingerprintIgnored'].every((name, index) => name === fingerprintIgnored[index])
    const noteRecords = new Map<string, FileRecord<NoteFacts>>()
    if (sameList) {
        for (const item of notes as unknown[]) {
            if (!Array.isArray(item) || item.length !== 4) {
                return undefined
            }
            const [path, size, mtime, facts] = item as unknown[]
            if (
                typeof path !== 'string' ||
                !isSize(size) ||
                !isTime(mtime) ||
                !isNoteFacts(facts)
            ) {
                return undefined
            }
            noteRecords.set(path, { size, mtime, facts })
        }
    }
    const fileRecords = new Map<string, FileRecord<StoredFileFacts>>()
    for (const item of files as unknown[]) {
        if (!Array.isArray(item) || item.length !== 4) {
            return undefined
        }
        const [path, size, mtime, facts] = item as unknown[]
        if (
            typeof path !== 'string' ||
            !isSize(size) ||
            !isTime(mtime) ||
            (facts !== null && !isFileFacts(facts))
        ) {
            return undefined
        }
        fileRecords.set(path, facts === null ? { size, mtime } : { size, mtime, facts })
    }
    return { notes: noteRecords, files: fileRecords, written: 0 }
}

/** A file of the stored state as the local store gave it. */
interface Loaded {
    readonly text: string
    readonly written: number
}

/**
 * The stored state of a check on this device (R121), as one run reads and
 * writes it: the file records, the manifest of a commit, and the lists of
 * the last check that succeeded.
 */
export class StoredState {
    #manifest: { readonly commit: string; readonly texts: ManifestTexts } | undefined
    #manifestChanged = false

    private constructor(
        readonly local: LocalStore,
        readonly vault: string,
        readonly files: Loaded | undefined,
        readonly manifest: Loaded | undefined
    ) {}

    /**
     * The stored state of the device, or `undefined` when the device keeps
     * none (a face with no local store of it, a vault with no time of its
     * files). With `full`, it holds nothing: a full check reads every file.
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
            local.saveCheckState === undefined
        ) {
            return undefined
        }
        const load = async (name: CheckStateFile): Promise<Loaded | undefined> =>
            full ? undefined : await local.loadCheckState?.(name).catch(() => undefined)
        return new StoredState(local, vaultLocation, await load('files'), await load('manifest'))
    }

    /** The place of the state of a copy with this origin. */
    placeOf(origin: string): StatePlace {
        return { vault: this.vault, origin }
    }

    /** The file records of this check: the stored ones that belong to it, and none else. */
    records(origin: string, fingerprintIgnored: readonly string[]): CheckRecords {
        const place = this.placeOf(origin)
        const stored =
            this.files === undefined
                ? undefined
                : recordsOf(this.files.text, place, fingerprintIgnored)
        return new CheckRecords(
            place,
            fingerprintIgnored,
            stored === undefined ? undefined : { ...stored, written: this.files?.written ?? 0 }
        )
    }

    /** The stored manifest of this commit of the copy, or `undefined`: the manifest is read. */
    manifestOf(origin: string, commit: string): ManifestTexts | undefined {
        if (this.manifest === undefined) {
            return undefined
        }
        const value = parsed(this.manifest.text)
        if (!isRecord(value) || !isOfPlace(value, this.placeOf(origin))) {
            return undefined
        }
        const { files } = value
        if (value['commit'] !== commit || !Array.isArray(files)) {
            return undefined
        }
        const texts: (readonly [string, string | undefined])[] = []
        for (const item of files as unknown[]) {
            if (!Array.isArray(item) || item.length !== 2) {
                return undefined
            }
            const [file, text] = item as unknown[]
            if (typeof file !== 'string' || (text !== null && typeof text !== 'string')) {
                return undefined
            }
            texts.push([file, text ?? undefined])
        }
        return texts
    }

    /** Keeps the manifest that this check read from the files of a clean copy at this commit. */
    keepManifest(commit: string, texts: ManifestTexts): void {
        this.#manifest = { commit, texts }
        this.#manifestChanged = true
    }

    /**
     * Writes the stored state at the end of a check that succeeded, with the
     * lock of the check: the file records, the lists, and the manifest when
     * this check read it (and `manifest` allows it).
     */
    async save(
        records: CheckRecords,
        others: Iterable<string>,
        lists: unknown,
        manifest: boolean
    ): Promise<void> {
        const save = async (name: CheckStateFile, text: string): Promise<void> => {
            await this.local.saveCheckState?.(name, text)
        }
        const kept = this.#manifest
        if (manifest && this.#manifestChanged && kept !== undefined) {
            await save(
                'manifest',
                JSON.stringify({
                    version: STORED_STATE_VERSION,
                    ...records.place,
                    commit: kept.commit,
                    files: kept.texts.map(([file, text]) => [file, text ?? null])
                })
            )
        }
        await save('files', records.text(others))
        await save(
            'lists',
            JSON.stringify({ version: STORED_STATE_VERSION, ...records.place, lists })
        )
    }
}

/**
 * The lists of the last check that succeeded on this device, with the time
 * of their write, for the view while a check runs (PERF-01). `undefined`
 * when there are none, or they belong to another vault or another version.
 * The content store is not known before the check: the lists of another
 * origin are shown, and the check replaces them.
 */
export async function lastLists(device: {
    readonly local: LocalStore
    readonly vaultLocation?: string
}): Promise<{ readonly lists: unknown; readonly written: number } | undefined> {
    const loaded = await device.local.loadCheckState?.('lists').catch(() => undefined)
    if (loaded === undefined || device.vaultLocation === undefined) {
        return undefined
    }
    const value = parsed(loaded.text)
    if (
        !isRecord(value) ||
        value['version'] !== STORED_STATE_VERSION ||
        value['vault'] !== device.vaultLocation
    ) {
        return undefined
    }
    return { lists: value['lists'], written: loaded.written }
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

function isQueue(value: unknown): boolean {
    if (!isRecord(value) || !isSize(value['behind'])) {
        return false
    }
    const { counts } = value
    return (
        LIST_KEYS.every((key) => isTexts(value[key])) &&
        isRecord(counts) &&
        ['changed', 'new', 'toRemove', 'unchanged'].every((key) => isSize(counts[key])) &&
        isMoves(value['pairings']) &&
        isMoves(value['renamed']) &&
        isEvents(value['proposals']) &&
        Array.isArray(value['tooLarge']) &&
        value['tooLarge'].every(
            (item: unknown) =>
                isRecord(item) &&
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
                typeof entry['path'] === 'string' &&
                Array.isArray(entry['hashes']) &&
                entry['hashes'].every(
                    (item: unknown) =>
                        isRecord(item) &&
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
            ['denyListAdded', 'denyListRemoved', 'noindexAdded', 'noindexRemoved'].every((key) =>
                isTexts(value[key])
            ))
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
