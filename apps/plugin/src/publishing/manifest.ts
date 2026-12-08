import type { FormerPath } from '@dsebastien-website/resolver'
import { ATTACHMENT_HASH, isAttachmentList } from './attachments.ts'
import { isCanvasFile } from './canvas.ts'
import type { Attachment } from './attachments.ts'
import { isVaultPath } from './configuration.ts'
import { contentHash, sha256Hex } from './hash.ts'
import { parseJson } from './json.ts'
import type { NoteLink } from './links.ts'
import { isNoteType } from './note-types.ts'
import type { NoteType } from './note-types.ts'
import { compareCodePoints } from './order.ts'
import type { Original } from './originals.ts'
import { eachInPool } from './pool.ts'
import type { ContentStore } from './ports.ts'
import { isCanonicalTime } from './run.ts'
import { Parts, WINDOW_TURNS } from './turns.ts'
import type { Turns } from './turns.ts'

// The manifest: the record of each published note, one file per note
// (STORE-03 to STORE-05 of the spec). The Rust twin is `cli/src/manifest.rs`.

/** The folder of the manifest in the content store. */
export const MANIFEST_FOLDER = 'manifest'

/** The folder of the cleaned notes in the content store. */
export const NOTES_FOLDER = 'notes'

/** The most fingerprints that an entry keeps (R108): the last texts that were published for the note. */
export const KEPT_FINGERPRINTS = 10

/**
 * The fingerprints of the last texts that were published for a note
 * (decision R108), with the properties that they leave out.
 */
// A type alias, not an interface: the canonical form takes any object of data.
export type Fingerprints = {
    /** From 1 to 10 fingerprints, each one time, the oldest first: the last one is the published text. */
    readonly hashes: readonly string[]
    /** The properties that the fingerprints leave out, each one time, in the order of the code points. */
    readonly ignoredProperties: readonly string[]
}

// A type alias, not an interface: the canonical form takes any object of data.
export type ManifestEntry = {
    /**
     * The aliases of the note that get a URL, each one time, in the order of
     * the code points. The entry of a canvas has no such key (R129, issue
     * 161); the entry of a note always has it.
     */
    readonly aliases?: readonly string[]
    /** The links of the note that lead to a file that is not a note, with the facts of the file, sorted by their link path. */
    readonly attachments: readonly Attachment[]
    readonly cleanedHash: string
    readonly cleaningVersion: number
    /**
     * The fingerprints of the last texts that were published for the note
     * (R108). An entry from before R108 has no such key until its next
     * publication.
     */
    readonly fingerprints?: Fingerprints
    /** The time of the run of the first publication. */
    readonly firstPublished: string
    /** The paths that the note had before, in the order in which they were added. */
    readonly formerPaths: readonly FormerPath[]
    /** The identity of the note. Nothing writes it into the note. */
    readonly id: string
    /** The time of the run of the last publication. */
    readonly lastPublished: string
    /** The links of the note that lead to a note, sorted by their link path. */
    readonly links: readonly NoteLink[]
    /** The note type of the note, when it has one (decision R61). */
    readonly noteType?: NoteType
    /**
     * The post on the main site that the last publication of the note
     * verified as its original (PUB-100, IDX-12). An entry without a
     * verified post has no such key.
     */
    readonly original?: Original
    /** The vault path of the note. */
    readonly path: string
    readonly sourceHash: string
    /** `unpublished` after a publication removed the note. The entry stays: it keeps the identity of the note. */
    readonly state: 'published' | 'unpublished'
    /**
     * `true` when a move of a rename journal put the note at a path whose
     * note had another source: its update waits until a selection includes
     * it (decision R67). An entry with no held update has no such key.
     */
    readonly updateHeld?: true
}

/** True when the two lists of properties are the same list. */
function sameNames(one: readonly string[], two: readonly string[]): boolean {
    return one.length === two.length && one.every((name, index) => name === two[index])
}

/**
 * The fingerprints of an entry after a publication of a text with this
 * fingerprint, made with these properties left out (decision R108): the
 * fingerprint comes last, once, and the entry keeps the last 10. Kept
 * fingerprints made with another list are cleared: the old texts are not kept
 * to compute them again.
 */
export function fingerprintsAfter(
    before: Fingerprints | undefined,
    fingerprint: string,
    ignoredProperties: readonly string[]
): Fingerprints {
    const kept =
        before !== undefined && sameNames(before.ignoredProperties, ignoredProperties)
            ? before.hashes.filter((hash) => hash !== fingerprint)
            : []
    return {
        hashes: [...kept, fingerprint].slice(-KEPT_FINGERPRINTS),
        ignoredProperties: [...ignoredProperties]
    }
}

/**
 * True when this fingerprint, made with these properties left out, is the
 * last one that the entry keeps (decision R108, issue 230): the note has the
 * published text, but for those properties. Such a note is no change.
 */
export function isPublishedFingerprint(
    entry: { readonly fingerprints?: Fingerprints },
    fingerprint: string,
    ignoredProperties: readonly string[]
): boolean {
    const { fingerprints } = entry
    return (
        fingerprints !== undefined &&
        sameNames(fingerprints.ignoredProperties, ignoredProperties) &&
        fingerprints.hashes.at(-1) === fingerprint
    )
}

/**
 * True when the entry keeps this fingerprint, made with these properties left
 * out, before its last one (decision R108, issue 230): the note has the text
 * of an earlier publication, but for those properties, and another device
 * published a newer text. The published text itself never counts.
 */
export function keepsOlderFingerprint(
    entry: { readonly fingerprints?: Fingerprints },
    fingerprint: string,
    ignoredProperties: readonly string[]
): boolean {
    const { fingerprints } = entry
    return (
        fingerprints !== undefined &&
        sameNames(fingerprints.ignoredProperties, ignoredProperties) &&
        fingerprints.hashes.slice(0, -1).includes(fingerprint)
    )
}

/**
 * The identity of a note that is published for the first time: 16 digits of
 * the hash of its path and of the time of the run. Both are inputs, so both
 * implementations give the same identity.
 */
export function noteId(path: string, firstPublished: string): string {
    return sha256Hex(`${path}\n${firstPublished}`).slice(0, 16)
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTextList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/** True when the value is the list `formerPaths` of an entry: each item is a text, or exactly a text `path` and a canonical `time`. */
function isFormerPathList(value: unknown): value is FormerPath[] {
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                typeof item === 'string' ||
                (isRecord(item) &&
                    Object.keys(item).length === 2 &&
                    typeof item['path'] === 'string' &&
                    typeof item['time'] === 'string' &&
                    isCanonicalTime(item['time']))
        )
    )
}

/** True when the value is the list `aliases` of an entry: texts, each one time, in the order of the code points. */
function isAliasList(value: unknown): value is string[] {
    return (
        isTextList(value) &&
        value.every(
            (alias, index) => index === 0 || compareCodePoints(value[index - 1] ?? '', alias) < 0
        )
    )
}

/** True when the value is the list `links` of an entry: each item has exactly a link path and the vault path of a note. */
function isLinkList(value: unknown): value is NoteLink[] {
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                isRecord(item) &&
                Object.keys(item).length === 2 &&
                typeof item['link'] === 'string' &&
                typeof item['path'] === 'string' &&
                isNotePath(item['path'])
        )
    )
}

/** True when the value is the `original` of an entry: exactly a text `checked` and a text `url`. */
function isOriginal(value: unknown): value is Original {
    return (
        isRecord(value) &&
        Object.keys(value).length === 2 &&
        typeof value['checked'] === 'string' &&
        typeof value['url'] === 'string'
    )
}

/** True when the texts are each one time, in the order of the code points. */
function isSortedOnce(texts: readonly string[]): boolean {
    return texts.every(
        (text, index) => index === 0 || compareCodePoints(texts[index - 1] ?? '', text) < 0
    )
}

/**
 * True when the value is the `fingerprints` of an entry: exactly a list
 * `hashes` of 1 to 10 hashes, each one time, and a list `ignoredProperties`
 * of names that are not empty, each one time, in the order of the code points.
 */
function isFingerprints(value: unknown): value is Fingerprints {
    if (!isRecord(value) || Object.keys(value).length !== 2) {
        return false
    }
    const { hashes, ignoredProperties } = value
    return (
        isTextList(hashes) &&
        hashes.length >= 1 &&
        hashes.length <= KEPT_FINGERPRINTS &&
        hashes.every((hash) => ATTACHMENT_HASH.test(hash)) &&
        new Set(hashes).size === hashes.length &&
        isTextList(ignoredProperties) &&
        ignoredProperties.every((name) => name !== '') &&
        isSortedOnce(ignoredProperties)
    )
}

/** The form of the identity of a note: 16 hexadecimal digits. It names the file of the entry. */
const NOTE_ID = /^[0-9a-f]{16}$/

/** True when the path is the vault path of a note: its name ends in `.md`, in small letters. */
export function isNotePath(path: string): boolean {
    return isVaultPath(path) && path.endsWith('.md')
}

/**
 * True when the path is the vault path of a note or of a canvas (R129, issue
 * 161): the path of a manifest entry.
 */
export function isEntryPath(path: string): boolean {
    return isNotePath(path) || (isVaultPath(path) && isCanvasFile(path))
}

/**
 * Reads one entry from the text of its file. It throws when the text is not an
 * entry. The path and the id are checked, because the tool makes paths of the
 * content store from them.
 */
export function parseManifestEntry(text: string, file: string): ManifestEntry {
    let value: unknown
    try {
        value = parseJson(text)
    } catch {
        value = undefined
    }
    if (!isRecord(value)) {
        throw new Error(`${file} is not a manifest entry`)
    }
    const { aliases, attachments, cleanedHash, cleaningVersion, firstPublished, formerPaths } =
        value
    const { fingerprints } = value
    const { id, lastPublished, links, noteType, original, path, sourceHash, state, updateHeld } =
        value
    // The entry of a canvas has no aliases, no note type and no original
    // (R129, issue 161); the entry of a note always has its aliases.
    const canvas = typeof path === 'string' && isCanvasFile(path)
    if (
        (canvas
            ? aliases !== undefined || noteType !== undefined || original !== undefined
            : !isAliasList(aliases)) ||
        !isAttachmentList(attachments, isVaultPath) ||
        typeof cleanedHash !== 'string' ||
        typeof cleaningVersion !== 'number' ||
        !Number.isSafeInteger(cleaningVersion) ||
        cleaningVersion < 0 ||
        (fingerprints !== undefined && !isFingerprints(fingerprints)) ||
        typeof firstPublished !== 'string' ||
        !isFormerPathList(formerPaths) ||
        typeof id !== 'string' ||
        !NOTE_ID.test(id) ||
        typeof lastPublished !== 'string' ||
        !isLinkList(links) ||
        (noteType !== undefined && !isNoteType(noteType)) ||
        (original !== undefined && !isOriginal(original)) ||
        typeof path !== 'string' ||
        !isEntryPath(path) ||
        typeof sourceHash !== 'string' ||
        (state !== 'published' && state !== 'unpublished') ||
        (updateHeld !== undefined && updateHeld !== true)
    ) {
        throw new Error(`${file} is not a manifest entry`)
    }
    return {
        ...(isAliasList(aliases) ? { aliases } : {}),
        attachments: attachments.map((item) => ({
            hash: item.hash,
            ...(item.height === undefined ? {} : { height: item.height }),
            link: item.link,
            path: item.path,
            size: item.size,
            ...(item.width === undefined ? {} : { width: item.width })
        })),
        cleanedHash,
        cleaningVersion,
        ...(fingerprints === undefined
            ? {}
            : {
                  fingerprints: {
                      hashes: [...fingerprints.hashes],
                      ignoredProperties: [...fingerprints.ignoredProperties]
                  }
              }),
        firstPublished,
        formerPaths: formerPaths.map((item) =>
            typeof item === 'string' ? item : { path: item.path, time: item.time }
        ),
        id,
        lastPublished,
        links: links.map((item) => ({ link: item.link, path: item.path })),
        ...(noteType === undefined
            ? {}
            : {
                  noteType: {
                      displayName: noteType.displayName,
                      name: noteType.name,
                      ...(noteType.prefix === undefined ? {} : { prefix: noteType.prefix }),
                      ...(noteType.suffix === undefined ? {} : { suffix: noteType.suffix })
                  }
              }),
        ...(original === undefined
            ? {}
            : { original: { checked: original.checked, url: original.url } }),
        path,
        sourceHash,
        state,
        ...(updateHeld === true ? { updateHeld } : {})
    }
}

/** The path of the entry of a note in the content store. */
export function manifestFile(id: string): string {
    return `${MANIFEST_FOLDER}/${id}.json`
}

/**
 * Reads every entry of the manifest of a content store, by the vault path of
 * its note. It throws when a file is not an entry, when a file does not have
 * the name of its entry, and when two entries have the same path.
 */
export async function readManifest(store: ContentStore): Promise<Map<string, ManifestEntry>> {
    return (await readManifestWithHash(store)).entries
}

/**
 * `readManifest`, with the hash of the manifest that the record of a plan
 * holds (`state.manifest`): each file with the hash of its text, from the
 * same read (issue 151). The files are read side by side, and taken in the
 * order of the listing.
 */
export async function readManifestWithHash(
    store: ContentStore
): Promise<{ entries: Map<string, ManifestEntry>; hash: string; texts: ManifestTexts }> {
    const taken = new ManifestReading()
    const texts: [string, string | undefined][] = []
    await eachInPool(
        await store.list(MANIFEST_FOLDER),
        async (file) => {
            const text = await store.read(file)
            return {
                file,
                text,
                entry: text === undefined ? undefined : parseManifestEntry(text, file)
            }
        },
        ({ file, text, entry }) => {
            texts.push([file, text])
            taken.take(file, text, entry)
        }
    )
    return { ...taken.result(), texts }
}

/** The files of the manifest as a read gave them, in the order of the listing: a file that went away has no text. */
export type ManifestTexts = readonly (readonly [string, string | undefined])[]

/**
 * The manifest of these texts, as `readManifestWithHash` gives it from the
 * files: the stored manifest of a commit of the copy (issue 151, R121). It
 * gives the window its turn after each part of about 50 ms (R124).
 */
export async function manifestOfTexts(
    texts: ManifestTexts,
    turns: Turns = WINDOW_TURNS
): Promise<{ entries: Map<string, ManifestEntry>; hash: string }> {
    const taken = new ManifestReading()
    const parts = new Parts(turns)
    for (const [file, text] of texts) {
        taken.take(file, text, text === undefined ? undefined : parseManifestEntry(text, file))
        await parts.item()
    }
    return taken.result()
}

/** The entries and the hash of a manifest, from its files in the order of the listing. */
class ManifestReading {
    readonly #entries = new Map<string, ManifestEntry>()
    #lines = ''

    take(file: string, text: string | undefined, entry: ManifestEntry | undefined): void {
        // A file that went away since the listing counts with an empty text.
        this.#lines += `${file}
${contentHash(text ?? '')}
`
        if (entry === undefined) {
            return
        }
        if (file !== manifestFile(entry.id)) {
            throw new Error(`${file} does not have the name of its manifest entry`)
        }
        if (this.#entries.has(entry.path)) {
            throw new Error(`two manifest entries have the path "${entry.path}"`)
        }
        this.#entries.set(entry.path, entry)
    }

    result(): { entries: Map<string, ManifestEntry>; hash: string } {
        return { entries: this.#entries, hash: contentHash(this.#lines) }
    }
}
