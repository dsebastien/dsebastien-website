import {
    attachmentsOf,
    FileReader,
    sameAttachments,
    sortTooLarge,
    tooLargeOf
} from './attachments.ts'
import type { TooLarge } from './attachments.ts'
import { bytesHash, contentHash } from './hash.ts'
import {
    CANVAS_CLEANING_VERSION,
    canvasTargets,
    cleanCanvas,
    isCanvasFile,
    readCanvas
} from './canvas.ts'
import type { ReadCanvas } from './canvas.ts'
import { CLEANING_VERSION, sourceOf } from './clean.ts'
import type { Configuration } from './configuration.ts'
import { openProposals } from './edits.ts'
import type { EditEvent, EditsLog } from './edits.ts'
import { guardOfPath } from './guards.ts'
import {
    isCanvasPath,
    LinkIndex,
    linkPathsOf,
    linksOfPaths,
    pinNotReadyLinks,
    sameLinks
} from './links.ts'
import type { Targets } from './links.ts'
import { isPublishedFingerprint, keepsOlderFingerprint } from './manifest.ts'
import type { ManifestEntry } from './manifest.ts'
import {
    firstPart,
    foldedForm,
    isChangedByObsidian,
    isChangedByWindows,
    isRefusedByWindows,
    isReservedRootName,
    obsidianPath,
    obsidianTwins
} from './names.ts'
import { askable, readNoteTypes, sameNoteType } from './note-types.ts'
import type { NoteType } from './note-types.ts'
import { compareCodePoints, sortByCodePoint } from './order.ts'
import { postFrom } from './originals.ts'
import type { PostProperties } from './originals.ts'
import { BYTES_LIMIT, eachInPool, mapInPool, mapWithinWeight } from './pool.ts'
import type { NoteTypes, Vault } from './ports.ts'
import { foldMoves, formerPathsAfter, ignoredPathsAfterMoves } from './renames.ts'
import type { JournalState, RenameWarning } from './renames.ts'
import { noteFactsOf } from './stored-state.ts'
import type { CheckRecords, KnownNoteType, NoteFacts } from './stored-state.ts'
import { Parts, WINDOW_TURNS } from './turns.ts'
import type { Turns } from './turns.ts'
import { guardName } from '@dsebastien-website/resolver'

// The publication queue: what waits for a publication (PUB-18 of the spec).
// The rules are in `documentation/Canonical Form.md`, sections "The notes of
// the vault" and "The publication queue". The Rust twin is `cli/src/queue.rs`.
// Change both in the same commit.

/** The four lists of the queue, as vault paths. Each list is sorted by path. */
// A type alias, not an interface: the canonical form takes any object of data.
/** The publication queue that `status` gives: the four lists, and how far the copy is behind. */
export type PublicationQueue = QueueLists & {
    /**
     * The number of commits of the content store, at the last fetch, that the
     * copy does not have. A copy that is behind reads an older manifest.
     */
    readonly behind: number
}

/** The four lists of the queue. */
export type QueueLists = {
    /** The published notes whose content in the vault is not the published content. */
    readonly changed: readonly string[]
    readonly counts: {
        readonly changed: number
        readonly new: number
        readonly toRemove: number
        readonly unchanged: number
    }
    /**
     * The notes of `toRemove` whose file this device does not have and that no
     * guard excludes: missing from this vault. Never selected by default (PUB-95);
     * a tick in To remove selects it (R169).
     */
    readonly missing: readonly string[]
    /**
     * The notes of `changed` at the new path of a move of `renamed` whose
     * source is not the published source: an edit after the rename, or
     * another note at that path. Their update waits until the selection
     * includes them (decision R67).
     */
    readonly movedEdited: readonly string[]
    /**
     * The notes of `changed` whose fingerprint is one that their entry keeps
     * before the published one: the text of an earlier publication, but for
     * the properties that the fingerprint leaves out (decision R108). Another
     * device published a newer text. Their update waits until the selection
     * includes them. A note with the fingerprint of the published text is no
     * change (issue 230).
     */
    readonly olderThanPublished: readonly string[]
    /** The candidates. */
    readonly new: readonly string[]
    /**
     * The pairings to confirm: a published note that is missing and a
     * candidate with no manifest entry, with the same source (PUB-62).
     */
    readonly pairings: readonly Move[]
    /**
     * The open proposals of the edits of the guards (`edits.json`), in the
     * order of the log (R69). Apart from the four lists: they are not counted.
     */
    readonly proposals: readonly EditEvent[]
    /** The moves of the new lines of the rename journals that the next publication applies. */
    readonly renamed: readonly Move[]
    /** The notes of `changed` that the author did not edit: the cleaning step gives another result. */
    readonly technicalUpdates: readonly string[]
    /**
     * The published notes of `changed` and `unchanged` that link to a file
     * above the size limit of an attachment, each with the file and its size
     * (issue 72): their update waits, and no plan updates them. Sorted by
     * path, then by file.
     */
    readonly tooLarge: readonly TooLarge[]
    /** The published notes that cannot stay published as they are. */
    readonly toRemove: readonly string[]
    readonly unchanged: readonly string[]
    /**
     * The paths of the unpublished entries of the manifest, as the content
     * store has them: the exact paths that a takedown takes (issue 104). Also
     * an entry whose file this device does not have. Apart from the four
     * lists: they are not counted.
     */
    readonly unpublished: readonly string[]
    /**
     * The unpublished notes that a guard excludes: forced removals of the next
     * plan, so that their addresses answer 404 and no more 410 (decision R64).
     * Apart from the four lists: they are not counted.
     */
    readonly unpublishedUnderGuard: readonly string[]
}

/** A move of a manifest entry: from its path to its new path. */
// A type alias, not an interface: the canonical form takes any object of data.
export type Move = { readonly from: string; readonly to: string }

/** What the scan knows of one note. The text itself is not kept. */
export interface ScannedNote {
    /** The hash of the text as the scan read it. A later read with another hash says that the note changed. */
    readonly textHash: string
    readonly sourceHash: string
    /** True when the note has the state property in the exact form that the tool writes. */
    readonly stateIsSet: boolean
    /** True when the note itself names the state property, in any form. */
    readonly namesState: boolean
    /**
     * The fingerprint of the text, with the list of the configuration
     * (R108): only for a note at a path that a published entry can have.
     */
    readonly fingerprint?: string
}

/**
 * A published entry whose `attachments` list a file under a guard: for each
 * hash of such a file, the published entries that list the same hash from a
 * file under no guard. The cleanup keeps that key while one of them stays
 * (issue 108, point 2).
 */
export type GuardedEntry = {
    readonly path: string
    readonly hashes: readonly {
        readonly hash: string
        readonly openlyUsedBy: readonly string[]
    }[]
}

/** The result of one scan of the vault against the manifest. */
export interface Scan {
    readonly queue: QueueLists
    /** Every note of the scan, by its vault path. */
    readonly notes: ReadonlyMap<string, ScannedNote>
    /** The notes of the scan that the ignore property excludes, and the canvases on the ignored paths (R129). */
    readonly ignored: ReadonlySet<string>
    /**
     * The notes of the scan that the list of excluded note types of the
     * configuration excludes (R176): a part of `ignored`. Empty when the list
     * is empty.
     */
    readonly excludedByType: ReadonlySet<string>
    /**
     * The published notes whose type the tool cannot ask for (their path is
     * read as another path by Obsidian, or another file has their Obsidian
     * path) while the list of excluded note types is not empty: a part of
     * `ignored`, because a note with no known type must not pass the guard
     * (R176). Empty when the list is empty.
     */
    readonly typeUnknown: ReadonlySet<string>
    /** The files of the scan and of the folders of the deny list, by their names: what a link is resolved against. */
    readonly index: LinkIndex
    /** The files that a guard excludes: a link to one of them gives no item. */
    readonly guarded: ReadonlySet<string>
    /**
     * The notes that Obsidian has not indexed in time (issue 264, R177): the
     * links to them are the links of the stored entries (`pinNotReadyLinks`).
     */
    readonly notReady: ReadonlySet<string>
    /**
     * The files of the folders of the deny list that Obsidian shows, by their
     * paths. Obsidian can take a note of the scan for one of them when the
     * two have one Obsidian path (R72): a twin is computed over both.
     */
    readonly denied: readonly string[]
    /**
     * The Obsidian twins among every file that Obsidian shows (R72, issue
     * 115): the notes and the other files of the scan, and the files of the
     * folders of the deny list. Each twin with the first other file of its
     * Obsidian path in the order of the code points.
     */
    readonly twins: ReadonlyMap<string, string>
    /** The files that the notes link to, each one read one time per run. */
    readonly files: FileReader
    /**
     * The files above the size limit that the notes at these paths link to
     * (`tooLarge` of a plan): for the candidates of a plan, whose links the
     * scan does not read. Sorted by path, then by file.
     */
    readonly tooLargeOf: (paths: readonly string[]) => Promise<TooLarge[]>
    /**
     * True when the file of an attachment of a manifest entry is under a
     * guard now: its path is in a folder of the deny list, or a file of its
     * name is in such a folder, hidden names included, and the scan has no
     * file at its path with the hash of the entry (the file may have moved
     * there, and another file may have its old path: names only, so it fails
     * closed). A canvas counts as such a file too (issue 160). Such an
     * attachment leaves the attachment storage, whatever the plan holds.
     */
    readonly isGuardedFile: (path: string, hash: string) => Promise<boolean>
    /**
     * The published entries, after the moves, whose `attachments` list a
     * file that is under a guard now (`isGuardedFile`), sorted by path: the
     * plan names the ones that stay published and would lose a file
     * (`guardedAttachments`).
     */
    readonly guardedEntries: readonly GuardedEntry[]
    /** Every entry of the manifest after the moves of the rename journals, by the vault path of its note. */
    readonly manifest: ReadonlyMap<string, ManifestEntry>
    /** The unpublished entries that leave the manifest because another entry moved into their paths (rule 6 of the moves). */
    readonly displaced: readonly ManifestEntry[]
    /** The entries whose held update ended: their notes have their sources again, and the next publication writes them without `updateHeld`. */
    readonly released: readonly ManifestEntry[]
    /** The journals that the scan read: the plan writes their read marker. */
    readonly journals: JournalState
    /** The warnings of the journals and of the moves, for the report. */
    readonly renameWarnings: readonly RenameWarning[]
    readonly configuration: Configuration
    /**
     * The list `ignoredPaths` after the moves of the new lines of the
     * journals (R129): the list of the guards of this scan, which a
     * publication writes when it is not the list of the file.
     */
    readonly ignoredPaths: readonly string[]
    /** The entries of `ignoredPaths` after the moves that name no canvas of the vault (rule 7 of the configuration). */
    readonly unnamedIgnoredPaths: readonly string[]
    /** The log of the edits of the guards that the scan read (R69): a plan shows its new events. */
    readonly edits: EditsLog
    /** The note type of each published note that the scan found and that no guard excludes, when it has one. */
    readonly noteTypes: ReadonlyMap<string, NoteType>
    /**
     * The notes of the scan with a list to refresh whose query names a
     * property of the publication, sorted by path: the refresh after a run
     * asks for them (R84), also when the scan took them from the stored state.
     */
    readonly publicationReaders: readonly string[]
    /** The other files of the vault (not notes), outside the folders of the deny list. */
    readonly others: readonly string[]
}

/**
 * The facts of the note at this path: from the stored state when its size
 * and its time did not change (R121), else from a read. `undefined` when the
 * note went away. It throws when the note cannot be read.
 */
export async function noteFactsAt(
    vault: Vault,
    path: string,
    fingerprintIgnored: readonly string[],
    records: CheckRecords | undefined
): Promise<NoteFacts | undefined> {
    const stat = records === undefined ? undefined : await vault.stat?.(path)
    if (records !== undefined && vault.stat !== undefined && stat === undefined) {
        return undefined
    }
    const kept = stat === undefined ? undefined : records?.note(path, stat)
    if (kept !== undefined && stat !== undefined) {
        records?.keepNote(path, stat, kept, true)
        return kept
    }
    const text = await vault.read(path)
    if (text === undefined) {
        return undefined
    }
    const facts = noteFactsOf(text, fingerprintIgnored)
    if (stat !== undefined) {
        records?.keepNote(path, stat, facts, false)
    }
    return facts
}

/**
 * A step of a check (issue 149), as the publication center shows it while the
 * check runs: the center has the first one, the logic the others. The
 * settings of the view come with the read of the copy (issue 151).
 */
export type CheckStep =
    | 'testing the prerequisites'
    | 'fetching the content store'
    | 'reading the copy'
    | 'listing the vault'
    | 'reading the notes'
    | 'asking the note types'
    | 'comparing with the published notes'
    | 'reading the history of the copy'

/** Where a check is: its step, and for a step that counts, how many of how many are done. */
export interface Progress {
    readonly step: CheckStep
    readonly done?: number
    readonly total?: number
    /**
     * With a stored state (issue 151, R121): of the files done, the ones
     * that the check read, and the ones that it took from the stored state.
     */
    readonly read?: number
    readonly stored?: number
}

/** Takes the progress of a run. It must be cheap: the scan calls it once per note. */
export type ProgressListener = (progress: Progress) => void

/** The start of the message of a Starter Kit that cannot give the note types. */
export const NO_NOTE_TYPES = 'the Obsidian Starter Kit cannot give the note types'

/** The message of a Starter Kit that cannot give the note types. */
function noteTypesError(error: unknown): Error {
    return new Error(
        `${NO_NOTE_TYPES}: ${error instanceof Error ? error.message : 'it failed'}. Nothing can be planned or published without it`,
        { cause: error }
    )
}

/**
 * Tests the Starter Kit before the vault is read (issue 149): it throws with
 * the message of `noteTypesOf` when the port says that it cannot be asked.
 */
export async function noteTypesReady(port: NoteTypes): Promise<void> {
    try {
        await port.ready?.()
    } catch (error) {
        throw noteTypesError(error)
    }
}

/**
 * The note type of each of these notes, from the Starter Kit, in one
 * question (decision R61). A note with no type is not in the result. It
 * throws when the Starter Kit is missing, fails or gives an answer that the
 * tool cannot read: every type would else leave the site.
 */
export async function noteTypesOf(
    port: NoteTypes,
    paths: readonly string[]
): Promise<Map<string, NoteType>> {
    const question = askable(paths).filter((path) => port.notReady?.has(path) !== true)
    let answer: unknown
    try {
        const within = port.retryBudget?.()
        answer = await port.recognize(question, within === undefined ? undefined : { within })
    } catch (error) {
        throw noteTypesError(error)
    }
    return readNoteTypes(question, answer)
}

/**
 * The note type of each of these notes, as `noteTypesOf` gives it, with the
 * stored state of a check (issue 232, item 4b): a note whose text is the
 * text of its stored entry keeps its stored type, while the matching rules of
 * the Starter Kit are the ones that gave it. Only the other notes are asked,
 * and none when there is none. The matching rules are read before the
 * question: a change of them during the question is seen by the next check.
 */
async function noteTypesWithRecords(
    port: NoteTypes,
    paths: readonly string[],
    textHashOf: (path: string) => string | undefined,
    records: CheckRecords | undefined
): Promise<Map<string, NoteType>> {
    let matchingRules: string | undefined
    try {
        matchingRules = records === undefined ? undefined : await port.matchingRules?.()
    } catch {
        matchingRules = undefined
    }
    if (records === undefined || matchingRules === undefined) {
        return await noteTypesOf(port, paths)
    }
    const known = records.knownNoteTypes(matchingRules)
    // A note that Obsidian has not indexed in time is not asked and keeps no record (R177).
    const wanted = askable(paths).filter((path) => port.notReady?.has(path) !== true)
    const question = wanted.filter((path) => {
        const textHash = textHashOf(path)
        return textHash === undefined || known.get(path)?.textHash !== textHash
    })
    const answered =
        question.length === 0 ? new Map<string, NoteType>() : await noteTypesOf(port, question)
    const asked = new Set(question)
    const noteTypes = new Map<string, NoteType>()
    const kept = new Map<string, KnownNoteType>()
    for (const path of wanted) {
        const noteType = asked.has(path) ? answered.get(path) : known.get(path)?.noteType
        if (noteType !== undefined) {
            noteTypes.set(path, noteType)
        }
        const textHash = textHashOf(path)
        if (textHash !== undefined) {
            kept.set(path, { textHash, noteType })
        }
    }
    records.keepNoteTypes(matchingRules, kept)
    return noteTypes
}

/**
 * The port with notes that a publication leaves out because Obsidian has not
 * indexed them in time (issue 264, R177): see `NoteTypes.notReady`.
 */
export function withNotReady(
    port: NoteTypes,
    notReady: ReadonlySet<string>,
    retryBudget?: () => number
): NoteTypes {
    return notReady.size === 0 && retryBudget === undefined
        ? port
        : { ...port, notReady, ...(retryBudget === undefined ? {} : { retryBudget }) }
}

/** The replacement character: it stands for bytes of a name that are not valid Unicode. */
const REPLACEMENT = String.fromCharCode(0xfffd)

/** The files of the scan of the vault: its notes and its other files. */
export interface ScannedFiles {
    /** The vault paths of the notes and of the canvases, in the order of the canonical form. */
    readonly notes: string[]
    /** The vault paths of the other files, which a note can link to. */
    readonly others: string[]
}

/** The vault paths of the files of the vault, outside the folders of the deny list. */
export async function scanVault(vault: Vault, configuration: Configuration): Promise<ScannedFiles> {
    const denied = new Set(configuration.denyList)
    const notes: string[] = []
    const others: string[] = []
    const folders = ['']
    for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
        for (const entry of await vault.list(folder)) {
            if (entry.name.startsWith('.') || entry.name.includes(REPLACEMENT)) {
                continue
            }
            const path = folder === '' ? entry.name : `${folder}/${entry.name}`
            if (entry.kind === 'folder') {
                // A folder of the deny list is not scanned for notes: none of its files is read.
                if (!denied.has(path)) {
                    folders.push(path)
                }
            } else if (path.endsWith('.md') || isCanvasFile(path)) {
                // A canvas is published as a note (R129, issue 161).
                notes.push(path)
            } else {
                others.push(path)
            }
        }
    }
    return { notes: sortByCodePoint(notes), others: sortByCodePoint(others) }
}

/**
 * The vault paths of the files in the folders of the deny list, notes and
 * other files. The tool lists those folders for two reasons: to know that a
 * published note moved into one of them, and to know that a link leads to a
 * file under that guard. It reads none of their files, and it writes none of
 * these paths.
 */
export async function scanDenied(
    vault: Vault,
    configuration: Configuration
): Promise<{ readonly files: string[]; readonly names: Set<string> }> {
    const files: string[] = []
    // Every name, also below a name that starts with a dot or that is not
    // valid Unicode: a file moved there is still under the guard. Obsidian
    // does not show them, so they are no candidates of a link.
    const names = new Set<string>()
    const folders: { folder: string; hidden: boolean }[] = []
    for (const folder of configuration.denyList) {
        // An entry whose folder left the vault lists nothing (issue 266).
        if (await vault.hasFolder(folder)) {
            folders.push({ folder, hidden: false })
        }
    }
    for (let next = folders.pop(); next !== undefined; next = folders.pop()) {
        // The names only: a name that Windows changes is no entry of the
        // vault, but a file moved below it is still under the guard (issue 79).
        for (const entry of await vault.listNames(next.folder)) {
            const hidden =
                next.hidden ||
                entry.name.startsWith('.') ||
                entry.name.includes(REPLACEMENT) ||
                isChangedByWindows(entry.name)
            const path = `${next.folder}/${entry.name}`
            if (entry.kind === 'folder') {
                folders.push({ folder: path, hidden })
            } else {
                names.add(guardName(entry.name))
                if (!hidden) {
                    files.push(path)
                }
            }
        }
    }
    return { files, names }
}

/**
 * True when a published note also exists on the main site, and its entry has
 * no verified post or another one than the post URL of the note now: each
 * publication checks it again, with no edit (decision of the author R90).
 */
function checksPostAgain(
    properties: PostProperties | undefined,
    noteType: NoteType | undefined,
    entry: ManifestEntry
): boolean {
    if (properties === undefined) {
        return false
    }
    const post = postFrom(properties, noteType)
    if (!post.inScope) {
        return false
    }
    // With no post URL there is nothing to check: only an old original to clear.
    if (post.url === undefined) {
        return entry.original !== undefined
    }
    return entry.original === undefined || post.url !== entry.original.url
}

/**
 * Scans the vault and fills the four lists of the queue. The state property
 * of a note is never an input (PUB-12): it is read only to know which notes
 * the correction after a publication must write.
 */
export async function computeQueue(input: {
    vault: Vault
    manifest: ReadonlyMap<string, ManifestEntry>
    journals: JournalState
    configuration: Configuration
    noteTypes: NoteTypes
    /** The log of the edits of the guards (R69). */
    edits: EditsLog
    /** Takes the steps of the scan, for the view of a check (issue 149). */
    progress?: ProgressListener
    /**
     * The file records of the stored state of a check (issue 151, R121): a
     * file whose size and time did not change is not read.
     */
    records?: CheckRecords
}): Promise<Scan> {
    const progress = input.progress ?? ((): void => {})
    // A missing Starter Kit stops the scan before it reads the vault (issue 149).
    await noteTypesReady(input.noteTypes)
    const notes = new Map<string, ScannedNote>()
    const ignored = new Set<string>()
    // The published canvases as the scan read them: their links are computed again at each scan.
    const canvases = new Map<string, ReadCanvas>()
    // The paths that a published entry can have after the moves.
    const folded = foldMoves(
        input.manifest.keys(),
        input.journals.lines,
        new Set(
            [...input.manifest]
                .filter(([, entry]) => entry.state === 'unpublished')
                .map(([path]) => path)
        )
    )
    const publishedPaths = new Set<string>()
    for (const [path, entry] of input.manifest) {
        if (entry.state === 'published') {
            publishedPaths.add(path)
            publishedPaths.add(folded.positions.get(path) ?? path)
        }
    }
    // The link paths of the published notes: their links are computed again at each scan.
    const linkPaths = new Map<string, string[]>()
    // What the post on the main site of each published note reads of its properties (issue 55).
    const posts = new Map<string, PostProperties>()
    progress({ step: 'listing the vault' })
    const scanned = await scanVault(input.vault, input.configuration)
    // A canvas is read apart from the notes, after them: it has no file
    // record and no step of its own (R129, issue 161).
    const notePaths = scanned.notes.filter((path) => !isCanvasFile(path))
    const canvasPaths = scanned.notes.filter(isCanvasFile)
    const total = notePaths.length
    const records = input.vault.stat === undefined ? undefined : input.records
    const counted = (): { read?: number; stored?: number } =>
        records === undefined ? {} : { read: records.counts.read, stored: records.counts.stored }
    let done = 0
    progress({ step: 'reading the notes', done, total, ...counted() })
    const publicationReaders: string[] = []
    // The notes are read side by side (issue 151); each read keeps only the
    // hashes and the facts of its note, and the results are taken in the
    // order of the scan. With a stored state, a note whose size and time
    // did not change is not read: its facts are the stored ones (R121).
    await eachInPool(
        notePaths,
        async (path) => {
            let facts: NoteFacts | undefined
            try {
                facts = await noteFactsAt(
                    input.vault,
                    path,
                    input.configuration.fingerprintIgnoredProperties,
                    records
                )
            } catch (error) {
                // A note that a guard of its path covers needs no read, as a file of a
                // folder of the deny list: it is guarded, whatever its bytes are (R175).
                if (guardOfPath(path, input.configuration) !== undefined) {
                    const unread = contentHash('')
                    return {
                        ignored: true,
                        readsPublication: false,
                        note: {
                            textHash: unread,
                            sourceHash: unread,
                            stateIsSet: false,
                            namesState: false
                        } satisfies ScannedNote
                    }
                }
                // A note that cannot be read is never taken for a note without the ignore property.
                throw new Error(
                    `"${path}" cannot be read: it ${error instanceof Error ? error.message : 'failed'}`,
                    { cause: error }
                )
            }
            if (facts === undefined) {
                // The file went away during the scan.
                return undefined
            }
            const published = publishedPaths.has(path)
            return {
                // The scan left the folders of the deny list out, so only the ignore property is left.
                ignored:
                    guardOfPath(path, input.configuration) !== undefined || facts.ignoreProperty,
                ...(published ? { linkPaths: [...facts.linkPaths], post: facts.post } : {}),
                readsPublication: facts.readsPublication,
                note: {
                    textHash: facts.textHash,
                    sourceHash: facts.sourceHash,
                    stateIsSet: facts.stateIsSet,
                    namesState: facts.namesState,
                    ...(published ? { fingerprint: facts.fingerprint } : {})
                } satisfies ScannedNote
            }
        },
        (read, index) => {
            done += 1
            progress({ step: 'reading the notes', done, total, ...counted() })
            const path = notePaths[index] as string
            if (read === undefined) {
                return
            }
            if (read.ignored) {
                ignored.add(path)
            }
            if (read.linkPaths !== undefined) {
                linkPaths.set(path, read.linkPaths)
            }
            if (read.post !== undefined) {
                posts.set(path, read.post)
            }
            if (read.readsPublication) {
                publicationReaders.push(path)
            }
            notes.set(path, read.note)
        }
    )

    for (const path of canvasPaths) {
        let read: Awaited<ReturnType<typeof canvasScanned>>
        try {
            read = await canvasScanned(input.vault, path, publishedPaths.has(path))
        } catch (error) {
            throw new Error(
                `"${path}" cannot be read: it ${error instanceof Error ? error.message : 'failed'}`,
                { cause: error }
            )
        }
        if (read !== undefined) {
            if (read.canvas !== undefined) {
                canvases.set(path, read.canvas)
            }
            notes.set(path, read.note)
        }
    }

    // A link that Obsidian leads to a file under a guard must not lead to
    // another file of the same name. So the files of the deny list folders
    // are candidates too, by their paths alone, and such a target gives no item.
    const { files: denied, names: deniedFileNames } = await scanDenied(
        input.vault,
        input.configuration
    )
    // The guard of a canvas (R129): the list of ignored paths, after the
    // moves of the journals. An entry names a canvas of the scan or a file
    // of a folder of the deny list, with exactly that name.
    const listed = new Set([...[...notes.keys()].filter(isCanvasFile), ...denied])
    const ignoredPaths = ignoredPathsAfterMoves(
        input.configuration.ignoredPaths,
        input.journals.lines,
        (path) => listed.has(path)
    )
    for (const path of ignoredPaths) {
        if (notes.has(path)) {
            ignored.add(path)
        }
    }
    // A name pattern guards a canvas too (R175): the notes took it above.
    for (const path of canvasPaths) {
        if (guardOfPath(path, input.configuration) !== undefined) {
            ignored.add(path)
        }
    }
    // The twins over every file that Obsidian shows: a twin in a folder of
    // the deny list or among the other files counts too (issue 115).
    const twins = obsidianTwins([...notes.keys(), ...scanned.others, ...denied])
    // The note types that the configuration excludes (R176). The guard is the
    // type of the note now: with a list that is not empty, the type of every
    // note that no other guard excludes is asked in one question, before the
    // moves, and the notes of an excluded type join the ignored notes. Never
    // a note with a twin (R72), and a canvas has no type. With an empty list
    // nothing is asked here.
    const excludedTypes = new Set(input.configuration.excludedNoteTypes)
    const excludedByType = new Set<string>()
    const typeUnknown = new Set<string>()
    let typedNotes: Map<string, NoteType> | undefined
    if (excludedTypes.size > 0) {
        // A published note that cannot be asked about is not a note with no
        // type: it fails closed, so it cannot pass the guard (R176).
        for (const path of notes.keys()) {
            if (
                input.manifest.get(path)?.state === 'published' &&
                !ignored.has(path) &&
                !isCanvasFile(path) &&
                (twins.has(path) || askable([path]).length === 0)
            ) {
                ignored.add(path)
                typeUnknown.add(path)
            }
        }
        progress({ step: 'asking the note types' })
        typedNotes = await noteTypesWithRecords(
            input.noteTypes,
            [...notes.keys()].filter(
                (path) => !ignored.has(path) && !twins.has(path) && !isCanvasFile(path)
            ),
            (path) => notes.get(path)?.textHash,
            records
        )
        for (const [path, noteType] of typedNotes) {
            if (excludedTypes.has(noteType.name)) {
                ignored.add(path)
                excludedByType.add(path)
            }
        }
    }
    const moves = await applyMoves(input.manifest, folded, {
        underGuard: (path) =>
            guardOfPath(path, input.configuration) !== undefined || ignored.has(path),
        inVault: (path) => notes.has(path),
        notReady: (path) => input.noteTypes.notReady?.has(path) === true,
        sourceHashAt: (path) => notes.get(path)?.sourceHash,
        twinOf: (path) => twins.get(path),
        isVaultName: (path) =>
            !path.split('/').some((part) => part.startsWith('.') || part.includes(REPLACEMENT))
    })
    const manifest = moves.manifest
    const notReady = input.noteTypes.notReady ?? new Set<string>()
    // In parts: about 0.5 s in one block in Obsidian on 33,000 files (R124).
    const index = await LinkIndex.inParts([...notes.keys(), ...scanned.others, ...denied])
    // A file that is not a note and that has a twin gives no item either:
    // Obsidian can show the other file (issue 115).
    const guarded = new Set([
        ...ignored,
        ...denied,
        ...scanned.others.filter((path) => twins.has(path))
    ])
    const files = new FileReader(input.vault, records)
    const others = new Set(scanned.others)
    // The type that each published note has now, in one question: never for
    // a note under a guard, and never for a note with a twin, because
    // Obsidian can answer for the twin (R72).
    // With a list of excluded types, the question was asked above, for every note.
    const publishedNotQuestioned = (path: string): boolean =>
        manifest.get(path)?.state === 'published' &&
        !ignored.has(path) &&
        !twins.has(path) &&
        !isCanvasFile(path)
    if (typedNotes === undefined) {
        progress({ step: 'asking the note types' })
    }
    const noteTypes =
        typedNotes === undefined
            ? await noteTypesWithRecords(
                  input.noteTypes,
                  [...notes.keys()].filter(publishedNotQuestioned),
                  (path) => notes.get(path)?.textHash,
                  records
              )
            : new Map([...typedNotes].filter(([path]) => publishedNotQuestioned(path)))
    // A published note that is not ready keeps its stored type for this run: it
    // is no change, and no technical update (issue 264, R177).
    for (const path of input.noteTypes.notReady ?? []) {
        const stored = manifest.get(path)
        if (stored?.state === 'published' && stored.noteType !== undefined) {
            noteTypes.set(path, stored.noteType)
        }
    }
    // A note has the published text when it has its source, or when it
    // differs from it only in the properties that the fingerprint leaves out:
    // a plugin that rewrites a date makes no change (R108, issue 230).
    const hasPublishedText = (note: ScannedNote, entry: ManifestEntry): boolean =>
        note.sourceHash === entry.sourceHash ||
        (note.fingerprint !== undefined &&
            isPublishedFingerprint(
                entry,
                note.fingerprint,
                input.configuration.fingerprintIgnoredProperties
            ))
    const hasPublishedTextAt = (path: string, entry: ManifestEntry): boolean => {
        const note = notes.get(path)
        return note !== undefined && hasPublishedText(note, entry)
    }
    const lists = {
        changed: [] as string[],
        new: [] as string[],
        olderThanPublished: [] as string[],
        technicalUpdates: [] as string[],
        tooLarge: [] as TooLarge[],
        toRemove: [] as string[],
        unchanged: [] as string[]
    }
    const published = [...manifest.values()].filter((entry) => entry.state === 'published').length
    // The links of each published note that the loop below compares, and
    // the sizes, then the hashes, of their files, read side by side (issue
    // 151). The loop reads them from the reader in its own order, so a file
    // that cannot be read stops it with the error of a loop of one read at a
    // time, and a file above the size limit is still never read.
    const targetsOf = new Map<string, Targets>()
    // A card of a canvas is shown for a note or a canvas that is published
    // now, under no guard and in the scan (rule 7 of "The selection and the
    // guards of a canvas").
    const shownNow = new Set<string>()
    for (const [path, entry] of manifest) {
        if (
            entry.state === 'published' &&
            notes.has(path) &&
            !ignored.has(path) &&
            !moves.underGuard.has(path)
        ) {
            shownNow.add(path)
        }
    }
    const canvasContext = {
        files: new Set([...notes.keys(), ...scanned.others]),
        guarded,
        published: shownNow,
        index
    }
    // The hash of the cleaned canvas that a published canvas has now: a card
    // whose state changed makes it a technical update, also where `links`
    // cannot see it (section "Technical updates of a canvas", issue 163).
    const cleanedNow = (path: string): string | undefined => {
        const read = canvases.get(path)
        return read === undefined
            ? undefined
            : contentHash(cleanCanvas(read, path, canvasContext).cleaned)
    }
    const targetsAt = (path: string): Targets => {
        if (isCanvasFile(path)) {
            const read = canvases.get(path)
            if (read === undefined) {
                return { links: [], files: [] }
            }
            const targets = canvasTargets(read, path, canvasContext)
            // A canvas gives no new item and takes none away for a note that is not ready (R177).
            return notReady.size === 0
                ? targets
                : {
                      ...targets,
                      links: pinNotReadyLinks(targets.links, notReady, manifest.get(path)?.links)
                  }
        }
        const targets = linksOfPaths(linkPaths.get(path) ?? [], path, index, guarded)
        return notReady.size === 0
            ? targets
            : {
                  ...targets,
                  links: pinNotReadyLinks(targets.links, notReady, manifest.get(path)?.links)
              }
    }
    for (const path of shownNow) {
        targetsOf.set(path, targetsAt(path))
    }
    // The files of a note that this run reads from its text (a ticked note
    // of a click) come from their bytes, never from a record: the file tree
    // of Obsidian gives no change time and no file number, so it cannot see
    // a file replaced with its size and its time (issue 232, R121).
    for (const [path, targets] of targetsOf) {
        if (records?.readsFromText(path) === true) {
            for (const file of targets.files) {
                records.readFromText(file.path)
            }
        }
    }
    try {
        await mapInPool(
            [
                ...new Set(
                    [...targetsOf.values()].flatMap((targets) =>
                        targets.files.map(({ path }) => path)
                    )
                )
            ],
            (file) => files.size(file)
        )
        const hashed = new Set<string>()
        for (const [path, targets] of targetsOf) {
            const entry = manifest.get(path)
            if (
                entry !== undefined &&
                hasPublishedTextAt(path, entry) &&
                entry.cleaningVersion === cleaningVersionOf(path) &&
                (await tooLargeOf(path, targets.files, files)).length === 0 &&
                sameLinks(targets.links, entry.links) &&
                (!isCanvasFile(path) || cleanedNow(path) === entry.cleanedHash)
            ) {
                for (const file of targets.files) {
                    hashed.add(file.path)
                }
            }
        }
        // One attachment can have 100 MB: the reads hold at most
        // `BYTES_LIMIT` bytes at once, a larger file alone.
        const sizes = new Map(
            await mapInPool([...hashed], async (file) => [file, await files.size(file)] as const)
        )
        await mapWithinWeight(
            [...hashed],
            (file) => sizes.get(file) ?? 0,
            BYTES_LIMIT,
            (file) => files.facts(file)
        )
    } catch {
        // The loop below meets the same error, in its order.
    }
    let compared = 0
    for (const [path, entry] of manifest) {
        if (entry.state !== 'published') {
            continue
        }
        progress({
            step: 'comparing with the published notes',
            done: compared,
            total: published,
            ...counted()
        })
        compared += 1
        const note = notes.get(path)
        if (note === undefined || ignored.has(path) || moves.underGuard.has(path)) {
            // Missing from this vault, in a folder of the deny list, with the
            // ignore property, or moved under a guard by a line of a journal,
            // also when this device still has the file (the guards win).
            lists.toRemove.push(path)
            continue
        }
        const targets = targetsOf.get(path) ?? targetsAt(path)
        // Only the sizes: a file above the limit is never read (issue 72).
        const tooLarge = await tooLargeOf(path, targets.files, files)
        lists.tooLarge.push(...tooLarge)
        if (!hasPublishedText(note, entry)) {
            lists.changed.push(path)
            // The text of an earlier publication, but for the properties
            // that the fingerprint leaves out: another device published a
            // newer text (R108, issue 230).
            if (
                note.fingerprint !== undefined &&
                keepsOlderFingerprint(
                    entry,
                    note.fingerprint,
                    input.configuration.fingerprintIgnoredProperties
                )
            ) {
                lists.olderThanPublished.push(path)
            }
        } else if (
            // The attachments cannot be compared without a read of the file.
            tooLarge.length > 0 ||
            entry.cleaningVersion !== cleaningVersionOf(path) ||
            // A target was made, moved or removed, or a guard now excludes it.
            !sameLinks(targets.links, entry.links) ||
            // A card of a canvas is shown or withheld now and was not (issue 163).
            (isCanvasFile(path) && cleanedNow(path) !== entry.cleanedHash) ||
            // A file was added, changed, moved or removed, or a guard now excludes it.
            !sameAttachments(await attachmentsOf(targets.files, files), entry.attachments) ||
            // The Starter Kit gives the note another type, or the type changed.
            !sameNoteType(noteTypes.get(path), entry.noteType) ||
            // The note also exists on the main site and its post is not
            // verified, or is another one: each publication checks it again
            // (decision of the author R90).
            checksPostAgain(posts.get(path), noteTypes.get(path), entry)
        ) {
            lists.changed.push(path)
            lists.technicalUpdates.push(path)
        } else {
            lists.unchanged.push(path)
        }
    }
    progress({
        step: 'comparing with the published notes',
        done: published,
        total: published,
        ...counted()
    })
    for (const path of notes.keys()) {
        if (manifest.get(path)?.state !== 'published' && !ignored.has(path)) {
            lists.new.push(path)
        }
    }
    // The notes of the folders of the deny list, by their names: a published
    // note that is missing may have moved there.
    const deniedNames = new Set(
        [...deniedFileNames].filter((name) => name.endsWith('.md') || name.endsWith('.canvas'))
    )
    // A published note waits for its removal under a guard when its path is in
    // a folder of the deny list, it has the ignore property, or its file is
    // missing and a note of its name is in a folder of the deny list (it moved
    // there). Every other one is only missing from this vault.
    const movedUnderGuard = (path: string): boolean =>
        deniedNames.has(guardName(path.slice(path.lastIndexOf('/') + 1)))
    const missing = lists.toRemove.filter(
        (path) =>
            guardOfPath(path, input.configuration) === undefined &&
            !ignored.has(path) &&
            !moves.underGuard.has(path) &&
            !movedUnderGuard(path)
    )
    // An unpublished note under a guard, in the same three cases; for the
    // third, the scan did not find its file (decision R64), and no line of a
    // journal moved it elsewhere: the line gives the exact move (issue 105).
    const unpublishedUnderGuard = [...manifest]
        .filter(
            ([path, entry]) =>
                entry.state === 'unpublished' &&
                (guardOfPath(path, input.configuration) !== undefined ||
                    ignored.has(path) ||
                    moves.underGuard.has(path) ||
                    (!notes.has(path) && !moves.movedElsewhere.has(path) && movedUnderGuard(path)))
        )
        .map(([path]) => path)
    const changedPaths = new Set(lists.changed)
    // A moved note whose text is not the published text: the entry gets the
    // mark of a held update, which the publication of the move writes, so
    // the hold lasts until a selection includes the note (R67).
    for (const { to } of moves.moves) {
        const entry = manifest.get(to)
        if (entry !== undefined && changedPaths.has(to) && !hasPublishedTextAt(to, entry)) {
            manifest.set(to, { ...entry, updateHeld: true })
        }
    }
    // A held update whose note has the published text again loses its
    // mark: the next publication writes the entry without it, so a later
    // edit is no held update (decision of the author of 2026-11-26, issue
    // 106). A moved entry is written by its move.
    const movedTo = new Set(moves.moves.map((move) => move.to))
    const released: ManifestEntry[] = []
    for (const [path, entry] of manifest) {
        if (entry.updateHeld === true && hasPublishedTextAt(path, entry)) {
            const { updateHeld: _held, ...kept } = entry
            manifest.set(path, kept)
            if (!movedTo.has(path)) {
                released.push(kept)
            }
        }
    }
    const isGuardedFile = async (path: string, hash: string): Promise<boolean> => {
        // A canvas counts for no note, as a file under a guard: only an entry
        // of an older version lists one (rule 3 of "The attachments of a
        // note", issue 160).
        if (isCanvasPath(path)) {
            return true
        }
        if (input.configuration.denyList.some((folder) => path.startsWith(`${folder}/`))) {
            return true
        }
        if (!deniedFileNames.has(guardName(path.slice(path.lastIndexOf('/') + 1)))) {
            return false
        }
        if (!others.has(path)) {
            return true
        }
        // A file that cannot be read now is taken for a moved one.
        try {
            return (await files.facts(path)).hash !== hash
        } catch {
            return true
        }
    }
    // The published entries whose attachments list a file that is under a
    // guard now: a publication would delete that file (rule 8 of "A
    // publication"), and the note would show it as missing.
    // A hash that a published entry lists from a file under no guard keeps
    // its key in the cleanup while that entry stays (issue 108, point 2).
    const guardedHashes = new Map<string, Set<string>>()
    const openUsers = new Map<string, Set<string>>()
    for (const [path, entry] of manifest) {
        if (entry.state !== 'published') {
            continue
        }
        for (const attachment of entry.attachments) {
            if (await isGuardedFile(attachment.path, attachment.hash)) {
                guardedHashes.set(path, (guardedHashes.get(path) ?? new Set()).add(attachment.hash))
            } else {
                openUsers.set(
                    attachment.hash,
                    (openUsers.get(attachment.hash) ?? new Set()).add(path)
                )
            }
        }
    }
    const guardedEntries: GuardedEntry[] = sortByCodePoint([...guardedHashes.keys()]).map(
        (path) => ({
            path,
            hashes: sortByCodePoint([...(guardedHashes.get(path) ?? [])]).map((hash) => ({
                hash,
                openlyUsedBy: sortByCodePoint([...(openUsers.get(hash) ?? [])])
            }))
        })
    )
    const queue: QueueLists = {
        changed: sortByCodePoint(lists.changed),
        counts: {
            changed: lists.changed.length,
            new: lists.new.length,
            toRemove: lists.toRemove.length,
            unchanged: lists.unchanged.length
        },
        missing: sortByCodePoint(missing),
        movedEdited: sortByCodePoint(
            lists.changed.filter((path) => manifest.get(path)?.updateHeld === true)
        ),
        new: sortByCodePoint(lists.new),
        olderThanPublished: sortByCodePoint(lists.olderThanPublished),
        // A note at the new path of a move waits for the publication of the move.
        pairings: pairingsOf(
            missing.filter((path) => !moves.moves.some((move) => move.to === path)),
            // Never to a path that the plan refuses (rule 4 of "Paths", issue 115).
            lists.new.filter((path) => !isChangedByObsidian(path) && !twins.has(path)),
            manifest,
            notes
        ),
        proposals: openProposals(input.edits),
        renamed: moves.moves,
        technicalUpdates: sortByCodePoint(lists.technicalUpdates),
        tooLarge: sortTooLarge(lists.tooLarge),
        toRemove: sortByCodePoint(lists.toRemove),
        unchanged: sortByCodePoint(lists.unchanged),
        unpublished: sortByCodePoint(
            [...input.manifest]
                .filter(([, entry]) => entry.state === 'unpublished')
                .map(([path]) => path)
        ),
        unpublishedUnderGuard: sortByCodePoint(unpublishedUnderGuard)
    }
    return {
        queue,
        notes,
        ignored,
        excludedByType,
        typeUnknown,
        index,
        guarded,
        notReady,
        denied,
        twins,
        files,
        tooLargeOf: async (paths) => {
            const found: TooLarge[] = []
            for (const path of paths) {
                if (isCanvasFile(path)) {
                    const bytes = await input.vault.readBytes(path)
                    const read = bytes === undefined ? undefined : readCanvas(bytes)
                    if (read !== undefined && !('held' in read)) {
                        // The files of the cards and of the text cards: the
                        // notes of the cards do not count here.
                        const targets = canvasTargets(read, path, {
                            ...canvasContext,
                            published: new Set()
                        })
                        found.push(...(await tooLargeOf(path, targets.files, files)))
                    }
                    continue
                }
                const text = await input.vault.read(path)
                if (text !== undefined) {
                    const source = sourceOf(text)
                    const targets = linksOfPaths(linkPathsOf(source), path, index, guarded)
                    found.push(...(await tooLargeOf(path, targets.files, files)))
                }
            }
            return sortTooLarge(found)
        },
        isGuardedFile,
        guardedEntries,
        manifest,
        displaced: moves.displaced,
        released,
        journals: input.journals,
        renameWarnings: [...input.journals.warnings, ...moves.warnings],
        configuration: input.configuration,
        ignoredPaths,
        unnamedIgnoredPaths: ignoredPaths.filter((path) => !listed.has(path)),
        edits: input.edits,
        noteTypes,
        publicationReaders,
        others: scanned.others
    }
}

/** The version of the cleaning step of a note or of a canvas (R129, issue 161). */
function cleaningVersionOf(path: string): number {
    return isCanvasFile(path) ? CANVAS_CLEANING_VERSION : CLEANING_VERSION
}

/**
 * What the scan reads of a canvas (section "The source of a canvas"): the
 * hash of its bytes, and for a published canvas what its links need. It has
 * no properties, so no guard of a property, no state property and no list to
 * refresh. A plan holds a canvas that is not JSON; the scan never stops on it.
 */
async function canvasScanned(
    vault: Vault,
    path: string,
    published: boolean
): Promise<
    | {
          ignored: false
          readsPublication: false
          canvas: ReadCanvas | undefined
          note: ScannedNote
          linkPaths?: undefined
          post?: undefined
      }
    | undefined
> {
    const bytes = await vault.readBytes(path)
    if (bytes === undefined) {
        return undefined
    }
    const hash = bytesHash(bytes)
    const read = published ? readCanvas(bytes) : undefined
    return {
        ignored: false,
        readsPublication: false,
        canvas: read === undefined || 'held' in read ? undefined : read,
        // Its fingerprint is its source hash: it has no properties (issue 163).
        note: {
            textHash: hash,
            sourceHash: hash,
            stateIsSet: false,
            namesState: false,
            ...(published ? { fingerprint: hash } : {})
        }
    }
}

/**
 * The pairings of the queue (PUB-62): a source hash of exactly one published
 * note of `missing` and of exactly one candidate that has no manifest entry.
 * The notes and the canvases are paired apart, each kind with its own counts
 * (issue 163).
 */
function pairingsOf(
    missing: readonly string[],
    candidates: readonly string[],
    manifest: ReadonlyMap<string, ManifestEntry>,
    notes: ReadonlyMap<string, ScannedNote>
): Move[] {
    const group = (paths: Iterable<[string, string]>): Map<string, string[]> => {
        const groups = new Map<string, string[]>()
        for (const [hash, path] of paths) {
            const key = `${isCanvasFile(path) ? 'canvas' : 'note'} ${hash}`
            groups.set(key, [...(groups.get(key) ?? []), path])
        }
        return groups
    }
    const gone = group(
        missing.flatMap((path): [string, string][] => {
            const hash = manifest.get(path)?.sourceHash
            return hash === undefined ? [] : [[hash, path]]
        })
    )
    const found = group(
        candidates.flatMap((path): [string, string][] => {
            const hash = notes.get(path)?.sourceHash
            return hash === undefined || manifest.has(path) ? [] : [[hash, path]]
        })
    )
    const pairings: Move[] = []
    for (const [hash, [from, ...others]] of gone) {
        const [to, ...more] = found.get(hash) ?? []
        if (from !== undefined && to !== undefined && others.length === 0 && more.length === 0) {
            pairings.push({ from, to })
        }
    }
    return pairings.sort((one, two) => compareCodePoints(one.from, two.from))
}

/**
 * The vault path of a note without `.md`: the text of its URL. The URL of a
 * canvas keeps its ending `.canvas` (D21, issue 161).
 */
function withoutSuffix(path: string): string {
    return isCanvasFile(path) ? path : path.slice(0, -'.md'.length)
}

/**
 * True when the vault of this device shows the move of the entry from `from`
 * to `to` (rule 2 of the moves): `to` is a path of the vault, and the note at
 * `to` has the source of the entry, or the vault has no note at `from` any
 * more, or a note at both paths with neither of them the source of the entry.
 * In the last two cases the note at `to` can have another source: its update
 * waits for a tick (`movedEdited`, decision R67).
 */
function showsMove(
    vault: {
        inVault: (path: string) => boolean
        isVaultName: (path: string) => boolean
        sourceHashAt: (path: string) => string | undefined
    },
    entry: ManifestEntry,
    from: string,
    to: string
): boolean {
    if (!vault.isVaultName(to)) {
        return false
    }
    if (vault.sourceHashAt(to) === entry.sourceHash || !vault.inVault(from)) {
        return true
    }
    // The old file is still there: it is the note when it has its source, or
    // when the vault has no note at the new path yet.
    return vault.sourceHashAt(from) !== entry.sourceHash && vault.inVault(to)
}

/**
 * The moves of the rename journals (`documentation/Canonical Form.md`, "The
 * rename journal"): the entries at their last paths, the moves, the entries
 * that moved under a guard (they stay, and are forced removals), and the
 * warnings of the moves that do not happen. The window gets its turn after
 * each part of the entries (R124).
 */
export async function applyMoves(
    entries: ReadonlyMap<string, ManifestEntry>,
    folded: ReturnType<typeof foldMoves>,
    vault: {
        underGuard: (path: string) => boolean
        inVault: (path: string) => boolean
        /** The source hash of the note of the scan at this path. */
        sourceHashAt: (path: string) => string | undefined
        isVaultName: (path: string) => boolean
        /** The other file with the Obsidian path of this path, when there is one. */
        twinOf: (path: string) => string | undefined
        /**
         * True for a new path that Obsidian has not indexed in time (R177):
         * the move waits, and the old address stays as it is.
         */
        notReady?: (path: string) => boolean
    },
    turns: Turns = WINDOW_TURNS
): Promise<{
    readonly manifest: Map<string, ManifestEntry>
    readonly moves: Move[]
    readonly underGuard: Set<string>
    /** The unpublished entries that stay at their paths, moved away by a line or not. */
    readonly leftBehind: ReadonlySet<string>
    /** The unpublished entries that a line moved to a path with no guard where the vault has a file. */
    readonly movedElsewhere: ReadonlySet<string>
    /** The unpublished entries that leave the manifest: another entry moved into the path that their note left (rule 6 of the moves). */
    readonly displaced: ManifestEntry[]
    readonly warnings: RenameWarning[]
}> {
    const parts = new Parts(turns)
    const warnings: RenameWarning[] = [...folded.warnings]
    const underGuard = new Set<string>()
    const final = new Map<string, string>()
    // The unpublished entries that stay at their paths, moved away by a line
    // or not: they do not count at their paths for the collisions when the
    // published note really moved in (rules 5 and 6).
    const leftBehind = new Set<string>()
    // The unpublished entries that a line moved to a path with no guard where
    // the vault has a file: the exact move, so the name rule of the forced
    // removals does not apply to them (issue 105).
    const movedElsewhere = new Set<string>()
    for (const from of sortByCodePoint([...entries.keys()])) {
        await parts.item()
        const to = folded.positions.get(from) ?? from
        final.set(from, from)
        if (to === from) {
            // An unpublished entry that no line moved gives its path too
            // (decision of the author of 2026-11-26, issue 106).
            if (entries.get(from)?.state === 'unpublished') {
                leftBehind.add(from)
            }
            continue
        }
        if (vault.underGuard(to)) {
            // The exact move under a guard: a forced removal (R40, R66), also
            // when this device still has the file (the guards win). But a line
            // that is older than the first publication of a note that this
            // device still has cannot be about that note: a folder line moves
            // every path below the folder, also of a note published later.
            const time = folded.times.get(from) ?? ''
            const entry = entries.get(from)
            if (
                vault.inVault(from) &&
                entry !== undefined &&
                compareCodePoints(time, entry.firstPublished) < 0
            ) {
                warnings.push({
                    path: from,
                    message: `the rename journal moves the note to "${to}", but its line is older than the first publication of the note, and this device still has the note: it does not move`
                })
                continue
            }
            underGuard.add(from)
            continue
        }
        // An unpublished entry does not move: its old address stays gone
        // (R64), and a path that it had only while it was unpublished never
        // becomes a public former path. The guard rule above still applies.
        // The line counts as the exact move only when the vault has a file at
        // its new path: a stale line proves nothing, so the name rule of the
        // forced removals still applies (fails closed).
        if (entries.get(from)?.state !== 'published') {
            leftBehind.add(from)
            if (vault.inVault(to)) {
                movedElsewhere.add(from)
            }
            continue
        }
        if (vault.notReady?.(to) === true) {
            continue
        }
        const entry = entries.get(from)
        if (entry === undefined || !showsMove(vault, entry, from, to)) {
            warnings.push({
                path: from,
                message: `the rename journal moves the note to "${to}", but the vault of this device does not show that move: it does not move, and it can show as a pairing`
            })
            continue
        }
        const name = withoutSuffix(to.slice(to.lastIndexOf('/') + 1))
        if (isReservedRootName(name) || (to.includes('/') && isReservedRootName(firstPart(to)))) {
            warnings.push({
                path: from,
                message: `the rename journal moves the note to "${to}", whose name is a reserved root name of the site: it does not move`
            })
            continue
        }
        if (isRefusedByWindows(to)) {
            warnings.push({
                path: from,
                message: `the rename journal moves the note to "${to}", a path that Windows cannot hold: it does not move, and it can show as a pairing`
            })
            continue
        }
        if (isChangedByObsidian(to)) {
            warnings.push({
                path: from,
                message: `the rename journal moves the note to "${to}", whose path Obsidian reads as "${obsidianPath(to)}": it does not move`
            })
            continue
        }
        const twin = vault.twinOf(to)
        if (twin !== undefined) {
            warnings.push({
                path: from,
                message: `the rename journal moves the note to "${to}", where the file "${twin}" has the same path in Obsidian: it does not move`
            })
            continue
        }
        final.set(from, to)
    }
    // An unpublished entry that stays at its path gives it to a published
    // note that moved into it, only when the note of the scan at that path
    // has the source of that published entry (rules 5 and 6). The entries
    // that moved, by their new paths, for the `final` of now: one pass over
    // it, not one for each entry left behind (R124).
    const holdersOf = (): Map<string, string[]> => {
        const holders = new Map<string, string[]>()
        for (const [other, to] of final) {
            if (to !== other) {
                const list = holders.get(to)
                if (list === undefined) {
                    holders.set(to, [other])
                } else {
                    list.push(other)
                }
            }
        }
        return holders
    }
    const yieldsWith = (holdersByPath: Map<string, string[]>, from: string): boolean => {
        if (!leftBehind.has(from)) {
            return false
        }
        const holders = holdersByPath.get(from) ?? []
        const [holder] = holders
        const entry = holder === undefined ? undefined : entries.get(holder)
        return (
            holders.length === 1 &&
            entry?.state === 'published' &&
            vault.sourceHashAt(from) === entry.sourceHash
        )
    }
    // Two entries at one path, or two published entries with one folded form:
    // the entries of the group that moved do not move, until no such group is left.
    for (let changed = true; changed;) {
        changed = false
        const groups = new Map<string, string[]>()
        const add = (key: string, from: string): void => {
            const group = groups.get(key)
            if (group === undefined) {
                groups.set(key, [from])
            } else {
                group.push(from)
            }
        }
        const holdersByPath = holdersOf()
        for (const [from, to] of final) {
            await parts.item()
            if (yieldsWith(holdersByPath, from)) {
                continue
            }
            add(`path\n${to}`, from)
            if (entries.get(from)?.state === 'published') {
                add(`folded\n${foldedForm(withoutSuffix(to))}`, from)
            }
        }
        for (const group of groups.values()) {
            if (group.length < 2) {
                continue
            }
            for (const from of group) {
                const to = final.get(from)
                if (to !== undefined && to !== from) {
                    final.set(from, from)
                    changed = true
                    warnings.push({
                        path: from,
                        message: `the rename journal moves the note to "${to}", where another note of the manifest is, or one that the site gives the same URL: it does not move`
                    })
                }
            }
        }
    }
    // An unpublished entry whose path another entry took leaves the manifest
    // (rule 6 of the moves, issue 105): the published note took the path
    // that the unpublished note left.
    const holdersByPath = holdersOf()
    const leaving = new Set([...final.keys()].filter((from) => yieldsWith(holdersByPath, from)))
    const displaced: ManifestEntry[] = []
    const manifest = new Map<string, ManifestEntry>()
    const moves: Move[] = []
    for (const [from, to] of final) {
        await parts.item()
        const entry = entries.get(from)
        if (entry === undefined) {
            continue
        }
        if (leaving.has(from)) {
            displaced.push(entry)
            warnings.push({
                path: from,
                message: `the rename journal moves this unpublished note away, and another note moved into its path: its entry leaves the manifest, so its other old addresses answer 404 instead of 410`
            })
            continue
        }
        if (to === from) {
            manifest.set(from, entry)
        } else {
            // Every entry that moved has the time of its last line.
            manifest.set(to, movedEntry(entry, to, folded.times.get(from) ?? ''))
            moves.push({ from, to })
        }
    }
    return { manifest, moves, underGuard, leftBehind, movedElsewhere, displaced, warnings }
}

/**
 * The entry of a note that moves at `time`: its new path, and its former paths
 * (rule 4 of the moves). The time is the time of the last line of the move, or
 * the time of the run for a pairing (decision R82).
 */
export function movedEntry(entry: ManifestEntry, to: string, time: string): ManifestEntry {
    return {
        ...entry,
        path: to,
        formerPaths: formerPathsAfter(entry.formerPaths, entry.path, to, time)
    }
}

/**
 * The queue of `status` (rule 7 of "The selection and the guards of a
 * canvas"): every list without a canvas, and the counts of what is left. The
 * scan keeps the canvases in its queue: a plan still takes them, and the
 * publication center shows them (issue 164).
 */
export function shownQueue<Queue extends QueueLists>(queue: Queue): Queue {
    const notes = (paths: readonly string[]): string[] =>
        paths.filter((path) => !isCanvasFile(path))
    const moves = (items: readonly Move[]): Move[] =>
        items.filter((move) => !isCanvasFile(move.from) && !isCanvasFile(move.to))
    const changed = notes(queue.changed)
    const fresh = notes(queue.new)
    const toRemove = notes(queue.toRemove)
    const unchanged = notes(queue.unchanged)
    return {
        ...queue,
        changed,
        counts: {
            changed: changed.length,
            new: fresh.length,
            toRemove: toRemove.length,
            unchanged: unchanged.length
        },
        missing: notes(queue.missing),
        movedEdited: notes(queue.movedEdited),
        new: fresh,
        olderThanPublished: notes(queue.olderThanPublished),
        pairings: moves(queue.pairings),
        renamed: moves(queue.renamed),
        technicalUpdates: notes(queue.technicalUpdates),
        tooLarge: queue.tooLarge.filter((item) => !isCanvasFile(item.path)),
        toRemove,
        unchanged,
        unpublished: notes(queue.unpublished),
        unpublishedUnderGuard: notes(queue.unpublishedUnderGuard)
    }
}
