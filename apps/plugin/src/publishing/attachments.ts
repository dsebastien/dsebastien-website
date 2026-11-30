import { bytesHash } from './hash.ts'
import { imageSize } from './images.ts'
import type { NoteLink } from './links.ts'
import { compareCodePoints, sortByCodePoint } from './order.ts'
import type { FileStat, Vault } from './ports.ts'
import { smallLetters } from '@dsebastien-website/resolver'

// The attachments of a note (documentation/Canonical Form.md, sections "The
// attachment storage" and "The attachments of a note"). The Rust twin is
// `cli/src/attachments.rs`. Change both in the same commit.

/** One item of the list `attachments` of a manifest entry. */
// A type alias, not an interface: the canonical form takes any object of data.
export type Attachment = {
    /** `sha256:` and the SHA-256 of the bytes of the file. */
    readonly hash: string
    /** The height of an image, when its bytes say it. */
    readonly height?: number
    /** The link path, as the note writes it. */
    readonly link: string
    /** The vault path of the file. */
    readonly path: string
    /** The number of bytes of the file. */
    readonly size: number
    /** The width of an image, when its bytes say it. */
    readonly width?: number
}

/** What the tool knows of one file of the vault: what an attachment item holds, but its link. */
export type FileFacts = Omit<Attachment, 'link'>

/**
 * The size limit of an attachment, in bytes: 100 MiB (decision of the author
 * of 2026-11-26, issue 72). A note that links a larger file is held, and the
 * tool reads no byte of that file: it only asks its size. The Rust twin is
 * `MAX_ATTACHMENT_SIZE` of `cli/src/attachments.rs`.
 */
export const MAX_ATTACHMENT_SIZE = 100 * 1024 * 1024

/** A file above the size limit that a note links to: the note is held (issue 72). */
// A type alias, not an interface: the canonical form takes any object of data.
export type TooLarge = {
    /** The vault path of the file. */
    readonly file: string
    /** The vault path of the note. */
    readonly path: string
    /** The number of bytes of the file. */
    readonly size: number
}

/** The form of a hash of an attachment: `sha256:` and 64 small hexadecimal digits. */
export const ATTACHMENT_HASH = /^sha256:[0-9a-f]{64}$/

/** The key of a file in the attachment storage: its hash without `sha256:`. */
export function keyOf(hash: string): string {
    return hash.slice('sha256:'.length)
}

/**
 * An attachment that a publication takes off the site (issue 135): its last
 * vault path, and the key of its file in the attachment storage.
 */
// A type alias, not an interface: the canonical form takes any object of data.
export type RemovedAttachment = {
    readonly key: string
    readonly path: string
}

/**
 * The attachments of `before` that leave the site (rule 2 of
 * `attachmentsRemoved` of "The publication plan"): no attachment of `after`
 * has their key, and none has their path. A file whose path stays with new
 * bytes is an update, not a removal. Each pair one time, sorted by path, then
 * by key.
 */
export function removedAttachments(
    before: Iterable<readonly Attachment[]>,
    after: Iterable<readonly Attachment[]>
): RemovedAttachment[] {
    const keys = new Set<string>()
    const paths = new Set<string>()
    for (const attachments of after) {
        for (const attachment of attachments) {
            keys.add(keyOf(attachment.hash))
            paths.add(attachment.path)
        }
    }
    const removed = new Map<string, RemovedAttachment>()
    for (const attachments of before) {
        for (const { hash, path } of attachments) {
            const key = keyOf(hash)
            if (!keys.has(key) && !paths.has(path)) {
                removed.set(
                    `${path}
${key}`,
                    { key, path }
                )
            }
        }
    }
    return [...removed.values()].sort(
        (one, two) => compareCodePoints(one.path, two.path) || compareCodePoints(one.key, two.key)
    )
}

/** The facts of the bytes of a file: its hash, its size and the size of an image. */
export function factsOf(path: string, bytes: Uint8Array): FileFacts {
    const size = imageSize(bytes)
    return {
        hash: bytesHash(bytes),
        ...(size === undefined ? {} : { height: size.height }),
        path,
        size: bytes.length,
        ...(size === undefined ? {} : { width: size.width })
    }
}

/** What a reader of the files of a run needs of the stored state of a check (issue 151, R121). */
export interface FileRecords {
    /** The stored facts of the file when it has this size and this time, and the time is not racy. */
    file(path: string, stat: FileStat): Omit<FileFacts, 'path' | 'size'> | undefined
    /** Records the file for the next check, with the facts of its bytes when the run has them. */
    keepFile(path: string, stat: FileStat, facts?: Omit<FileFacts, 'path' | 'size'>): void
    /** The files that the run read, and the ones that it took from the stored state. */
    readonly counts: { read: number; stored: number }
}

/**
 * The files of the vault that the notes of one run link to. Each file is read
 * one time per run: two notes that link to one image read it one time. Its
 * size is asked first, and a file above the size limit is never read. With
 * the records of a stored state (R121), `facts` reads a file only when its
 * size or its time changed; `fullFacts` always reads its bytes, for the files
 * that a plan publishes.
 */
export class FileReader {
    readonly #vault: Vault
    readonly #records: FileRecords | undefined
    readonly #facts = new Map<string, Promise<FileFacts>>()
    readonly #full = new Map<string, Promise<FileFacts>>()
    readonly #sizes = new Map<string, Promise<{ size: number; stat?: FileStat }>>()

    constructor(vault: Vault, records?: FileRecords) {
        this.#vault = vault
        this.#records = vault.stat === undefined ? undefined : records
    }

    /** The facts of a file. It throws when the file cannot be read, or went away during the run. */
    facts(path: string): Promise<FileFacts> {
        let facts = this.#facts.get(path)
        if (facts === undefined) {
            facts = this.#read(path, this.#records !== undefined)
            this.#facts.set(path, facts)
        }
        return facts
    }

    /** The facts of a file from a read of its bytes in this run, never from the stored state. */
    fullFacts(path: string): Promise<FileFacts> {
        if (this.#records === undefined) {
            return this.facts(path)
        }
        let facts = this.#full.get(path)
        if (facts === undefined) {
            facts = this.#read(path, false)
            this.#full.set(path, facts)
        }
        return facts
    }

    /** The number of bytes of a file, from the file system: no byte is read. It throws as `facts`. */
    async size(path: string): Promise<number> {
        return (await this.#sized(path)).size
    }

    #sized(path: string): Promise<{ size: number; stat?: FileStat }> {
        let size = this.#sizes.get(path)
        if (size === undefined) {
            size = this.#size(path)
            this.#sizes.set(path, size)
        }
        return size
    }

    async #size(path: string): Promise<{ size: number; stat?: FileStat }> {
        const records = this.#records
        let size: number | undefined
        let stat: FileStat | undefined
        try {
            if (records !== undefined && this.#vault.stat !== undefined) {
                stat = await this.#vault.stat(path)
                size = stat?.size
            } else {
                size = await this.#vault.size(path)
            }
        } catch (error) {
            throw new Error(
                `"${path}" cannot be read: it ${error instanceof Error ? error.message : 'failed'}`,
                { cause: error }
            )
        }
        if (size === undefined) {
            throw new Error(`"${path}" cannot be read: it went away during the run`)
        }
        if (stat !== undefined) {
            records?.keepFile(path, stat)
            return { size, stat }
        }
        return { size }
    }

    async #read(path: string, stored: boolean): Promise<FileFacts> {
        const { size, stat } = await this.#sized(path)
        if (size > MAX_ATTACHMENT_SIZE) {
            throw new Error(
                `"${path}" is not read: its ${String(size)} bytes are above the size limit`
            )
        }
        const records = this.#records
        const kept = stored && stat !== undefined ? records?.file(path, stat) : undefined
        if (kept !== undefined && records !== undefined) {
            records.counts.stored += 1
            return { ...kept, path, size }
        }
        let bytes: Uint8Array | undefined
        try {
            bytes = await this.#vault.readBytes(path)
        } catch (error) {
            throw new Error(
                `"${path}" cannot be read: it ${error instanceof Error ? error.message : 'failed'}`,
                { cause: error }
            )
        }
        if (bytes === undefined) {
            throw new Error(`"${path}" cannot be read: it went away during the run`)
        }
        const facts = factsOf(path, bytes)
        // A read of the bytes in this run is a full read: a plan takes it again.
        if (!this.#full.has(path)) {
            this.#full.set(path, Promise.resolve(facts))
        }
        if (records !== undefined && stat !== undefined) {
            records.counts.read += 1
            // The bytes of the run are kept only when the file still has the
            // size of its time: a file that changed between the two is read again
            // by the next check.
            if (bytes.length === stat.size) {
                const { path: _path, size: _size, ...derived } = facts
                records.keepFile(path, stat, derived)
            }
        }
        return facts
    }
}

/**
 * The list `attachments` of a note, from the links that lead to a file that
 * is not a note. The links are sorted by their link paths, so the list is too.
 */
export async function attachmentsOf(
    files: readonly NoteLink[],
    reader: FileReader,
    read: 'stored' | 'full' = 'stored'
): Promise<Attachment[]> {
    const attachments: Attachment[] = []
    for (const file of files) {
        const facts = await (read === 'full'
            ? reader.fullFacts(file.path)
            : reader.facts(file.path))
        attachments.push({ ...facts, link: file.link })
    }
    return attachments
}

/**
 * The files above the size limit that these links of the note at `path` lead
 * to, each one time, sorted by the vault path of the file. Only their sizes
 * are read.
 */
export async function tooLargeOf(
    path: string,
    files: readonly NoteLink[],
    reader: FileReader
): Promise<TooLarge[]> {
    const found = new Map<string, number>()
    for (const file of files) {
        const size = await reader.size(file.path)
        if (size > MAX_ATTACHMENT_SIZE) {
            found.set(file.path, size)
        }
    }
    return sortByCodePoint([...found.keys()]).map((file) => ({
        file,
        path,
        size: found.get(file) ?? 0
    }))
}

/** The items of `tooLarge`, each one time, sorted by path, then by file. */
export function sortTooLarge(items: readonly TooLarge[]): TooLarge[] {
    const seen = new Set<string>()
    return [...items]
        .sort(
            (one, two) =>
                compareCodePoints(one.path, two.path) || compareCodePoints(one.file, two.file)
        )
        .filter((item) => {
            const key = `${item.path}
${item.file}`
            if (seen.has(key)) {
                return false
            }
            seen.add(key)
            return true
        })
}

/** True when two lists of attachments say the same: the same items in the same order. */
export function sameAttachments(one: readonly Attachment[], two: readonly Attachment[]): boolean {
    return (
        one.length === two.length &&
        one.every((item, index) => {
            const other = two[index]
            return (
                other !== undefined &&
                item.hash === other.hash &&
                item.height === other.height &&
                item.link === other.link &&
                item.path === other.path &&
                item.size === other.size &&
                item.width === other.width
            )
        })
    )
}

/** True when the value is the list `attachments` of a manifest entry. */
export function isAttachmentList(
    value: unknown,
    isPath: (path: string) => boolean
): value is Attachment[] {
    return (
        Array.isArray(value) &&
        value.every((item: unknown) => {
            if (typeof item !== 'object' || item === null || Array.isArray(item)) {
                return false
            }
            const record = item as Record<string, unknown>
            const keys = Object.keys(record)
            const { hash, height, link, path, size, width } = record
            const whole = (number: unknown): boolean =>
                typeof number === 'number' && Number.isSafeInteger(number)
            const sized = height !== undefined || width !== undefined
            return (
                keys.every((key) =>
                    ['hash', 'height', 'link', 'path', 'size', 'width'].includes(key)
                ) &&
                typeof hash === 'string' &&
                ATTACHMENT_HASH.test(hash) &&
                typeof link === 'string' &&
                typeof path === 'string' &&
                isPath(path) &&
                !smallLetters(path).endsWith('.md') &&
                whole(size) &&
                (size as number) >= 0 &&
                (!sized ||
                    (whole(width) &&
                        whole(height) &&
                        (width as number) > 0 &&
                        (height as number) > 0))
            )
        })
    )
}
