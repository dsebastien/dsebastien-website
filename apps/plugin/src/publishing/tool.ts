import { attachmentsOf, keyOf, MAX_ATTACHMENT_SIZE, removedAttachments } from './attachments.ts'
import type { Attachment, RemovedAttachment, TooLarge } from './attachments.ts'
import { toCanonicalJson } from './canonical.ts'
import { CLEANING_VERSION, cleanNote, fingerprintOf, sourceOf, STATE_PROPERTY } from './clean.ts'
import {
    CANVAS_CLEANING_VERSION,
    CANVASES_FOLDER,
    cleanCanvas,
    contentFileOf,
    isCanvasFile,
    readCanvas,
    withoutGoneCards
} from './canvas.ts'
import type { CanvasContext } from './canvas.ts'
import { linksOf, linksOfPaths, pinNotReadyLinks } from './links.ts'
import type { CanonicalValue } from './canonical.ts'
import {
    CONFIGURATION_FILE,
    configurationText,
    isNeededProperty,
    isPropertyName,
    isTopicTag,
    isVaultPath,
    neededPropertyText,
    NOTE_TYPE_FORM,
    parseConfiguration,
    PATTERN_FORM,
    PROPERTY_FORM,
    TAG_FORM
} from './configuration.ts'
import type { Configuration } from './configuration.ts'
import {
    actionsText,
    EDIT_ACTIONS,
    EDITS_FILE,
    editsText,
    eventsSince,
    isAlwaysProposed,
    isNoteEdit,
    isPatternEdit,
    isPropertyEdit,
    isReservedEdit,
    isThirdPartyEdit,
    isTopicEdit,
    isTypeEdit,
    makeEvent,
    openProposals,
    configurationChanged,
    logAfterPublication,
    publicationLog,
    parseEdits,
    withConfiguration,
    withEvent
} from './edits.ts'
import type { EditAction, EditEvent, EditsLog } from './edits.ts'
import { isNamePattern } from './glob.ts'
import {
    aliasesOf,
    hasFlowProperties,
    namesInProperties,
    removeProperty,
    setProperty
} from './frontmatter.ts'
import type { Aliases } from './frontmatter.ts'
import { guardOfPath, IGNORE_PROPERTY } from './guards.ts'
import { bytesHash, contentHash, sha256Hex } from './hash.ts'
import { inexactNumberOf, parseJson } from './json.ts'
import type { NoteLink } from './links.ts'
import {
    fingerprintsAfter,
    isPublishedFingerprint,
    MANIFEST_FOLDER,
    manifestFile,
    NOTES_FOLDER,
    noteId,
    manifestOfTexts,
    readManifest,
    readManifestWithHash
} from './manifest.ts'
import type { ManifestEntry } from './manifest.ts'
import { isCanonicalName, isNoteType, sameNoteType } from './note-types.ts'
import type { NoteType } from './note-types.ts'
import { foldedForm, isChangedByObsidian } from './names.ts'
import { compareCodePoints, sortByCodePoint } from './order.ts'
import { checkOriginals } from './originals.ts'
import type { CheckResult, Original } from './originals.ts'
import {
    attachmentsAfterPlan,
    normalSelection,
    planWithSizes,
    refuseAccept,
    withGuardedAfterPlan
} from './plan.ts'
import type { NormalSelection, PublicationPlan, Selection } from './plan.ts'
import { hasListToRefresh, listsNotRefreshed, liveQueries } from './frozen.ts'
import { PushNotKnown, StoreMoved, TicksChanged } from './ports.ts'
import type {
    Device,
    Fetch,
    FileStat,
    LockHolder,
    NoteTypes,
    Recovery,
    RefreshResult,
    Sealer,
    Verified
} from './ports.ts'
import { computeQueue, movedEntry, noteFactsAt, noteTypesOf, shownQueue } from './queue.ts'
import type { GuardedEntry, Move, ProgressListener, PublicationQueue, Scan } from './queue.ts'
import {
    foldMoves,
    ignoredPathsAfterMoves,
    movedFolder,
    movedPath,
    parseMarkers,
    readJournals,
    RENAMES_FILE
} from './renames.ts'
import {
    checkSeal,
    configurationWithHash,
    foldersBetween,
    SealDiffers,
    sealKeyOf,
    sealOf
} from './seal.ts'
import type { ConfigurationFolders, StoreDifference } from './seal.ts'
import { parseWithdrawn, WITHDRAWN_FILE, withdrawnKeys, withdrawnText } from './withdrawn.ts'
import { lastLists, noteFactsOf, statusOfLists, StoredState } from './stored-state.ts'
import type { CheckRecords, NoteFacts } from './stored-state.ts'
import type { JournalLine, JournalState } from './renames.ts'
import { FACES, isCanonicalTime, isOneLine } from './run.ts'
import type { Face } from './run.ts'

// The operations of the publishing tool. Every face calls these: the plugin,
// and the tests in the place of the command line program, whose Rust twin is
// `cli/src/tool.rs`. No rule of the publishing logic lives in a face.

/** The withheld cards of one canvas of a plan (R129, D27). */
// A type alias, not an interface: the canonical form takes any object of data.
export type WithheldCards = {
    /** The vault path of the canvas. */
    readonly path: string
    /** The number of its withheld cards, file cards and link cards. */
    readonly cards: number
    /** The file of each withheld file card, each one time, in the order of the code points. */
    readonly files: readonly string[]
    /**
     * The address of each withheld link card, each one time, in the order of
     * the code points: the reason that the tool shows, never in the store.
     */
    readonly addresses: readonly string[]
}

/** A plan and the id under which it is stored on the device. */
export interface StoredPlan {
    readonly id: string
    readonly plan: PublicationPlan
    /**
     * The attachments that the publication of the plan takes off the site:
     * no published note uses them any more after it (issue 135). Information
     * only: the cleanup stays automatic.
     */
    readonly attachmentsRemoved: readonly RemovedAttachment[]
    /** True when the content store could not be reached and the plan uses the last fetch (PERF-16). */
    readonly offline: boolean
    /** The notes of the plan with a list to refresh that this run did not refresh (PUB-101, R71). */
    readonly listsNotRefreshed: readonly string[]
    /**
     * Why each note of `listsNotRefreshed` was not refreshed, in its order
     * (issue 111): the plan tool gives it outside the record, so an agent
     * can tell it. Outside the parity rule.
     */
    readonly listsNotRefreshedReasons: readonly { readonly path: string; readonly reason: string }[]
    /** The notes of the plan with a live query block, which the page drops (REN-14). */
    readonly liveQueries: readonly string[]
    /** The notes that the plan holds: they link to a file above the size limit (issue 72). */
    readonly tooLarge: readonly TooLarge[]
    /**
     * For each canvas of `publish` and `update` with a withheld card: how many
     * cards are withheld, and their files (R129, D27). In the tool only: the
     * record holds no path of them.
     */
    readonly withheldCards: readonly WithheldCards[]
    /** The canvases that the plan holds: not JSON Canvas, or a note keeps their URL (issue 161). */
    readonly heldCanvases: readonly { readonly path: string; readonly reason: string }[]
    /** True when `configuration.json` is not the file of the last publication (issue 108, GATE-07). */
    readonly configurationChanged: boolean
    /**
     * When `configurationChanged`: the folders that left or joined the deny
     * list and the noindex folders since the last publication (R117). No key
     * when the configuration of the last publication is not in the last
     * commits of the copy, or cannot be read.
     */
    readonly configurationFolders?: ConfigurationFolders
    /** The notes whose text the refresh changed, for the author. Outside the parity rule. */
    readonly listsRefreshed: readonly string[]
    /** Why the refresh did not refresh a note, for the author. Outside the parity rule. */
    readonly refreshProblems: readonly { readonly path: string; readonly message: string }[]
}

export { FACES } from './run.ts'
export type { Face } from './run.ts'

/** What a face gives to a publication. The logic reads no clock and no name of the system. */
export interface Run {
    /** The time of the run, in the canonical form. */
    readonly time: string
    /** The name of the device, for the message of the commit. One line of text. */
    readonly device: string
    /** The face that started the publication. */
    readonly face: Face
}

/** What a publication did. Every list of paths is sorted by path. */
// A type alias, not an interface: the canonical form takes any object of data.
export type PublicationReport = {
    /** The keys of the files that the cleanup deleted from the attachment storage. */
    readonly attachmentsDeleted: readonly string[]
    /**
     * The attachments that the publication took off the site, by the rule of
     * `attachmentsRemoved` of the plan (issue 135): the list of the plan when
     * no note was left out.
     */
    readonly attachmentsRemoved: readonly RemovedAttachment[]
    /** The keys of the files that the publication uploaded to the attachment storage. */
    readonly attachmentsUploaded: readonly string[]
    /** The notes of the plan that were left out, with the reason. */
    readonly failed: readonly { readonly path: string; readonly reason: string }[]
    /** The notes that were removed because a guard excludes them. They left the manifest. */
    readonly forcedRemoved: readonly string[]
    /** The moves of the publication: their old paths are former paths now (R66). */
    readonly moved: readonly Move[]
    /**
     * The published and updated notes that also exist on the main site
     * (IDX-11) whose post is not verified, with the reason: they are `noindex`
     * until a publication verifies it (IDX-13).
     */
    readonly originalsNotVerified: readonly { readonly path: string; readonly reason: string }[]
    /** The notes whose state property was removed. */
    readonly propertyRemoved: readonly string[]
    /** The notes whose state property was set. */
    readonly propertySet: readonly string[]
    /** The notes that were published for the first time, or again after an unpublish. */
    readonly published: readonly string[]
    /** The notes that were unpublished. */
    readonly removed: readonly string[]
    /** The changed notes that the plan did not update. Their live version stays. */
    readonly skipped: readonly string[]
    readonly updated: readonly string[]
    /** What the author must know and what stopped nothing. */
    readonly warnings: readonly { readonly path: string; readonly message: string }[]
}

/** What a takedown did (`documentation/Canonical Form.md`, "A takedown"). Every list of paths is sorted by path. */
// A type alias, not an interface: the canonical form takes any object of data.
export type TakedownReport = {
    /** The keys of the files that the takedown deleted from the attachment storage. */
    readonly attachmentsDeleted: readonly string[]
    /** The notes whose state property was removed. */
    readonly propertyRemoved: readonly string[]
    /**
     * What the attachment storage gave: a file that can still be public. A
     * face ends with an error after the report when this list is not empty.
     */
    readonly storageWarnings: readonly { readonly path: string; readonly message: string }[]
    /** The notes that left the content store with their manifest entries. */
    readonly takenDown: readonly string[]
    /** What the author must know about the state property. */
    readonly warnings: readonly { readonly path: string; readonly message: string }[]
}

/** The form of the id of a plan: 16 hexadecimal digits. An id is never used as a path in another form. */
const PLAN_ID = /^[0-9a-f]{16}$/

/**
 * The vault statistics in the content store (issue 58, R166): a publication
 * of the plugin writes the text that `Device.stats` gives, in its commit.
 * No other run writes it, and the logic never reads it.
 */
export const STORE_STATS_FILE = 'stats.json'

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTextList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : 'it failed'
}

/**
 * Reads the configuration and checks it against the vault. `configuration`
 * is the configuration of the run: its deny list follows the moves of the
 * rename journals (PUB-91, R173), with the new path of a moved folder at its
 * end. `file` is the configuration as the file holds it.
 */
async function readConfiguration(
    device: Device,
    journals: JournalState,
    settings?: (settings: StoreSettings) => void
): Promise<{ configuration: Configuration; file: Configuration; hash: string }> {
    const text = await configurationText(device)
    const configuration = parseConfiguration(text)
    // The settings of the view come before the check of GATE-38, so a deny
    // list that stops every run is shown, and corrected (R114).
    settings?.({
        denyList: configuration.denyList,
        noindexFolders: configuration.noindexFolders,
        ignoredPaths: configuration.ignoredPaths,
        homeTopics: configuration.homeTopics,
        namePatterns: configuration.namePatterns,
        excludedNoteTypes: configuration.excludedNoteTypes,
        thirdPartyNoteTypes: configuration.thirdPartyNoteTypes,
        allRightsReservedNoteTypes: configuration.allRightsReservedNoteTypes,
        privateProperties: configuration.privateProperties
    })
    // A folder of the deny list that the new lines of the journals moved is
    // denied at its new path, at the end of the list, and the next
    // publication writes it (PUB-91, R173). The old entry stays.
    const followed = await followedFolders(device.vault, configuration.denyList, journals.lines)
    const denyList = [...configuration.denyList, ...followed]
    // A near name that a folder of the deny list of the run covers is
    // guarded: a folder renamed in another letter case is followed, not a
    // near name (R173).
    const guarding = await guardingDenyList(device.vault, configuration.denyList, followed)
    const nearOf = async (path: string): Promise<string[]> =>
        (await nearEntries(device.vault, path)).filter((near) => !isCoveredBy(near, guarding))
    // A deny list entry that names no folder would exclude nothing: a renamed
    // folder, or another letter case, would make its notes candidates (GATE-38).
    for (const folder of configuration.denyList) {
        if (await device.vault.hasFolder(folder)) {
            continue
        }
        // The rename journals can say where the folder went (PUB-91). A folder
        // that moved under the deny list is guarded there (issue 266).
        const found = movedFolder(folder, journals.lines)
        const moved =
            found === undefined || isCoveredBy(found, configuration.denyList) ? undefined : found
        let proposal = ''
        if (moved !== undefined && followed.includes(moved)) {
            // The run follows the move. A near name of the old entry still
            // stops it.
            if ((await nearOf(folder)).length === 0) {
                console.warn(
                    `Vault Publish: the deny list names "${folder}", which the rename journal moved to "${moved}": "${moved}" is denied, and the next publication puts it on the deny list`
                )
                continue
            }
        } else if (moved !== undefined && (await nearOf(moved)).length > 0) {
            // The moved folder is gone too, but a near name of it would make
            // its notes candidates (issue 266).
            proposal = `. The rename journal says that it was renamed to "${moved}", and the vault has a near name of that path`
        }
        if (proposal === '' && (await nearOf(folder)).length === 0) {
            // A folder that left the vault, with no move and no near name: the
            // entry excludes nothing now, and it guards the path again when a
            // folder comes back there. A near name that a folder of the deny
            // list covers is guarded by that folder. The run goes on, and the
            // console alone says it (rule 23, issue 266).
            const [covered] = await nearEntries(device.vault, folder)
            console.warn(
                covered === undefined
                    ? `Vault Publish: the deny list names "${folder}", which is not a folder of the vault: it guards nothing until a folder comes back there`
                    : `Vault Publish: the deny list names "${folder}", which is not a folder of the vault: its near name "${covered}" is in a folder of the deny list, which guards it`
            )
            continue
        }
        throw new Error(
            `the deny list names "${folder}", which is not a folder of the vault. No publication is possible until the deny list is corrected${proposal}`
        )
    }
    return {
        configuration: { ...configuration, denyList },
        file: configuration,
        hash: contentHash(text)
    }
}

/** True when the path is an entry of the list, or below one. */
function isCoveredBy(path: string, list: readonly string[]): boolean {
    return list.some((entry) => path === entry || path.startsWith(`${entry}/`))
}

/**
 * The new paths of the folders of a deny list that the new lines of the
 * rename journals moved (PUB-91, R173), whether or not a folder has the old
 * name now: each one time, in the order of the entries, when the vault has a
 * folder there and no entry of the list covers it (the entry, or a folder
 * above it). The lines that a publication read move nothing: an older move
 * never names a folder for a later entry.
 */
async function followedFolders(
    vault: Device['vault'],
    denyList: readonly string[],
    lines: readonly JournalLine[]
): Promise<string[]> {
    const followed: string[] = []
    for (const folder of denyList) {
        const moved = movedFolder(folder, lines)
        if (
            moved !== undefined &&
            !isCoveredBy(moved, denyList) &&
            !followed.includes(moved) &&
            (await vault.hasFolder(moved))
        ) {
            followed.push(moved)
        }
    }
    return followed
}

/**
 * The folders that guard in a run: the entries of the deny list that name a
 * folder of the vault, then the new paths of the folders that the journals
 * moved (R173). An edit of the guards scans with it, so its review sees the
 * guards of a run.
 */
async function guardingDenyList(
    vault: Device['vault'],
    denyList: readonly string[],
    followed: readonly string[]
): Promise<string[]> {
    const present: string[] = []
    for (const folder of denyList) {
        if (await vault.hasFolder(folder)) {
            present.push(folder)
        }
    }
    return [...present, ...followed]
}

/**
 * The near names of a deny list entry that names no folder (GATE-38, issue
 * 266): a file at its path, or a folder or a file at its path in another
 * letter case, another Unicode form, or with spaces or dots at the end of a
 * part, which Windows drops. Such a name would leave its notes open. Each
 * part is compared in its near form with the listings.
 */
async function nearEntries(vault: Device['vault'], path: string): Promise<string[]> {
    const parts = path.split('/')
    let parents = ['']
    for (const [index, part] of parts.entries()) {
        const near = nearForm(part)
        const last = index === parts.length - 1
        const found: string[] = []
        for (const parent of parents) {
            for (const entry of await vault.list(parent)) {
                if ((last || entry.kind === 'folder') && nearForm(entry.name) === near) {
                    found.push(parent === '' ? entry.name : `${parent}/${entry.name}`)
                }
            }
        }
        if (found.length === 0) {
            return []
        }
        parents = found
    }
    return parents
}

/** The near form of a name: its folded form, without the spaces and the dots at its end. */
function nearForm(name: string): string {
    return foldedForm(name.replace(/[. ]+$/u, ''))
}

/**
 * Stops when an entry of the ignored paths, after the moves of the journals,
 * names no canvas of the vault with exactly that name (rule 7 of the
 * configuration, R129): another letter case, another Unicode form or a
 * deleted canvas would leave a guard that guards nothing.
 */
function refuseUnnamedIgnoredPaths(scan: Scan): Scan {
    const [unnamed] = scan.unnamedIgnoredPaths
    if (unnamed !== undefined) {
        throw new Error(
            `the ignored paths name "${unnamed}", which is not a canvas of the vault, with exactly that name (letter case and Unicode form). No publication is possible until the list is corrected: when the canvas was renamed or deleted, put its new path on the list (the edit ignore) and take the old path off (the edit unignore, which the author confirms), or correct configuration.json by hand`
        )
    }
    return scan
}

/** The settings of the content store that the view shows (R114): the deny list, the noindex folders, the ignored paths (issue 164), the home topics (R153), the name patterns (R175) and the excluded note types (R176). */
export interface StoreSettings {
    readonly denyList: readonly string[]
    readonly noindexFolders: readonly string[]
    readonly ignoredPaths: readonly string[]
    readonly homeTopics: readonly string[]
    readonly namePatterns: readonly string[]
    readonly excludedNoteTypes: readonly string[]
    /** The third-party note types (R179): no guard, so no part of the report of the guards. */
    readonly thirdPartyNoteTypes: readonly string[]
    /** The all-rights-reserved note types (R182): no guard either. */
    readonly allRightsReservedNoteTypes: readonly string[]
    /** The private properties (R218): no guard either. */
    readonly privateProperties: readonly string[]
}

/** What a read of the state gives along the way. */
export interface StateOptions {
    /** Takes the steps of the run, for the view of a check (issue 149). */
    readonly progress?: ProgressListener
    /** Takes the settings as soon as the configuration is read, also when a later step stops the run. */
    readonly settings?: (settings: StoreSettings) => void
    /**
     * The stored state of a check on this device (issue 151, R121), or
     * `none`: every file is read. By default, the stored state of the device.
     */
    readonly stored?: StoredState | 'none'
    /**
     * The file records of a click on Publish (issue 232, item 4b), and of the
     * lists after a change of a setting (issue 220): from the index of facts
     * of the plugin, for the content store and the list of the fingerprint
     * that the run reads. `undefined` from it: the records of the stored
     * state. A status with them writes no stored state: it is no check of
     * the disk.
     */
    readonly records?: (
        origin: string,
        fingerprintIgnored: readonly string[]
    ) => Promise<CheckRecords | undefined>
}

/** The state of the device that the queue is computed from. */
interface State {
    readonly scan: Scan
    readonly configurationHash: string
    /** The hash of `renames.json`, or `none`. */
    readonly renamesHash: string
    /** The hash of the manifest that the scan read (`state.manifest` of the record of a plan). */
    readonly manifestHash: string
    /** The number of commits of the content store, at the last fetch, that the copy does not have. */
    readonly behind: number
    /** False when the run tried to fetch and the content store could not be reached. */
    readonly reached: boolean
    /** The commit of the copy that the check of the copy found clean. */
    readonly head: string | undefined
    /** The stored state of the run and its file records for the next check, when the device keeps one (R121). */
    readonly stored?: { readonly state: StoredState; readonly records: CheckRecords }
}

/**
 * The manifest of the copy: from the stored state when the check of the copy
 * found it clean at the commit of the stored manifest (R121), else from its
 * files, which the stored state then keeps.
 */
async function manifestOf(
    device: Device,
    head: string | undefined,
    blobs: ReadonlyMap<string, string> | undefined,
    stored: { readonly state: StoredState; readonly origin: string } | undefined
): Promise<{ entries: Map<string, ManifestEntry>; hash: string }> {
    const texts =
        stored === undefined || head === undefined
            ? undefined
            : await stored.state.manifestOf(stored.origin, head, blobs)
    if (texts !== undefined) {
        return await manifestOfTexts(texts)
    }
    const read = await readManifestWithHash(device.store)
    if (head !== undefined) {
        stored?.state.keepManifest(head, read.texts)
    }
    return read
}

/**
 * Checks the content store, reads the configuration and the manifest, and
 * scans the vault. With a fetch (for `plan` and `publish`), it fetches the
 * content store first and stops when the copy is behind it: a copy that did
 * not pull reads an older manifest, and a note that came under a guard since
 * would stay live (issue 70). A copy that was behind at the last fetch stops
 * a plan also without a network.
 */
async function readState(
    device: Device,
    /** How the copy is checked, or the check of the copy that the run made already (issue 151). */
    fetch: Fetch | Verified,
    options: StateOptions = {}
): Promise<State> {
    const { progress } = options
    // The stored state is read first, before the copy is checked (R121).
    const state =
        options.stored === 'none' ? undefined : (options.stored ?? (await StoredState.open(device)))
    progress?.({ step: 'reading the copy' })
    const { behind, reached, head, origin, manifestBlobs } =
        typeof fetch === 'string' ? await device.store.verify(fetch) : fetch
    if (typeof fetch === 'string' && fetch !== 'none') {
        refuseWhenBehind(behind)
    }
    const renames = await device.store.read(RENAMES_FILE)
    const journals = await readJournals(device.renames, parseMarkers(renames))
    const { configuration, file, hash } = await readConfiguration(
        device,
        journals,
        options.settings
    )
    // A log that is not valid stops every run (R69).
    const edits = parseEdits(await device.store.read(EDITS_FILE))
    // So does a list of withdrawn keys that is not valid (issue 120).
    parseWithdrawn(await device.store.read(WITHDRAWN_FILE))
    // The state of the copy is trusted only when a commit of the tool sealed it (R104).
    await refuseUnsealed(device)
    const fingerprintIgnored = configuration.fingerprintIgnoredProperties
    const given =
        origin === undefined ? undefined : await options.records?.(origin, fingerprintIgnored)
    const stored =
        state === undefined || origin === undefined
            ? undefined
            : { state, records: given ?? state.records(origin, fingerprintIgnored) }
    const { entries: manifest, hash: manifestHash } = await manifestOf(
        device,
        head,
        manifestBlobs,
        stored === undefined
            ? undefined
            : { state: stored.state, origin: stored.records.place.origin }
    )
    const scan = refuseUnnamedIgnoredPaths(
        await computeQueue({
            vault: device.vault,
            manifest,
            journals,
            configuration,
            noteTypes: device.noteTypes,
            edits,
            ...(progress === undefined ? {} : { progress }),
            ...(stored === undefined ? {} : { records: stored.records })
        })
    )
    // The ignored paths after the moves of the rename journals: a canvas that
    // was moved stays excluded, and the menus read its new path (issue 225).
    // The deny list as the file holds it: an edit reads that list.
    options.settings?.({
        denyList: file.denyList,
        noindexFolders: configuration.noindexFolders,
        ignoredPaths: scan.ignoredPaths,
        homeTopics: configuration.homeTopics,
        namePatterns: configuration.namePatterns,
        excludedNoteTypes: configuration.excludedNoteTypes,
        thirdPartyNoteTypes: configuration.thirdPartyNoteTypes,
        allRightsReservedNoteTypes: configuration.allRightsReservedNoteTypes,
        privateProperties: configuration.privateProperties
    })
    return {
        scan,
        configurationHash: hash,
        renamesHash: renames === undefined ? 'none' : contentHash(renames),
        manifestHash,
        behind,
        reached,
        head,
        ...(stored === undefined ? {} : { stored })
    }
}

/** The seal key of the device. It throws, with how to make one, when there is none (R104). */
async function sealKey(device: Device): Promise<Uint8Array> {
    const key = sealKeyOf(device.seal.environment(), await device.seal.envFile())
    if ('problem' in key) {
        throw new Error(key.problem)
    }
    return key.key
}

/**
 * Stops when the state of the last commit of the copy is not the state that a
 * commit of the tool sealed (R104): the error says what differs, and how the
 * author confirms it. A copy with no commit holds nothing to trust.
 */
async function refuseUnsealed(device: Device): Promise<void> {
    const checked = await checkSeal(device.store.sealed, await sealKey(device))
    if (checked.status === 'differs') {
        throw new SealDiffers(checked.difference)
    }
}

/** The sealer of the commit of a run, with the key of the device (R104). */
async function sealerOf(device: Device): Promise<Sealer> {
    const key = await sealKey(device)
    return (parents, files) => sealOf(key, parents, files)
}

/**
 * Stops when the copy is behind the content store: a copy that did not pull
 * reads an older manifest, and its push would be refused. The tool never
 * pulls by itself (R46, R65).
 */
function refuseWhenBehind(behind: number): void {
    if (behind > 0) {
        throw new Error(
            `the copy of the content store is ${String(behind)} commit(s) behind the content store: another device changed the content store since the last pull. Nothing can be planned, published or taken down until the copy is up to date: pull first (git pull --ff-only origin main)`
        )
    }
}

/** The device with the vault of one run: each folder of the vault is listed one time. */
function forRun(device: Device): Device {
    return { ...device, vault: device.vault.forRun() }
}

/**
 * The error of a run that meets the lock of the device, with what the lock
 * holds on one line, and when unlock may come (issue 107). The shared case is
 * `lockError` of `fixtures/canonical/mcp.json`.
 */
export function lockMessage(text: string): string {
    return `a publication runs on this device, or one stopped halfway (the lock holds ${text.replace(/\s+/gu, ' ').trim()}). Remove the lock with the unlock command only when no publication runs: after the author confirms that Obsidian and the command line program restarted after the time of the lock. The next plan, publish or takedown then puts the copy back`
}

/** Stops when the lock of the device is taken: the files of the copy can be half written. */
async function refuseWhenLocked(device: Device): Promise<void> {
    const text = await device.local.readLock()
    if (text !== undefined) {
        throw new Error(lockMessage(text))
    }
}

/** The lock of a run was removed while the run ran, and another run can have taken the copy. */
class LockLost extends Error {}

/**
 * Runs the work with the lock of the device (TOOL-09, PUB-27), and removes the
 * lock at its end when it is still the lock of this run. The work gets a
 * check that throws `LockLost` when the lock is not its own any more: the
 * author ran unlock while it ran.
 */
async function withLock<T>(
    device: Device,
    holder: LockHolder,
    work: (ownLock: () => Promise<void>) => Promise<T>
): Promise<T> {
    const lock = await device.local.lock(holder)
    if (!lock.taken) {
        throw new Error(lockMessage(lock.text))
    }
    const ownLock = async (): Promise<void> => {
        if ((await device.local.readLock()) !== lock.text) {
            throw new LockLost(
                'the lock of this publication was removed while it ran (unlock while a publication runs), and another run can have taken the copy. This run stops here and corrects no property: make a new plan when no other run runs'
            )
        }
    }
    try {
        return await work(ownLock)
    } finally {
        await device.local.release(lock.text)
    }
}

/**
 * Removes the lock of the device that a run left when it stopped halfway. The
 * next plan, publish or takedown puts the copy back. True when a lock was there.
 */
export async function unlock(device: Device): Promise<boolean> {
    return await device.local.unlock()
}

/** The run journal of a publication (`documentation/Canonical Form.md`, "Failure cases"). */
type RunJournal =
    | {
          readonly step: 'write'
          /** True when an earlier publication stopped after its push, and its correction is owed. */
          readonly correctionOwed: boolean
          /** The commit of the copy before the run, or `undefined` when the copy had no commit. */
          readonly head: string | undefined
          /** The paths of the content store that the run can write or remove. */
          readonly paths: readonly string[]
          readonly plan: string
      }
    | { readonly step: 'correct' }

function journalText(journal: RunJournal): string {
    if (journal.step === 'correct') {
        return toCanonicalJson({ step: 'correct' })
    }
    const { head, ...rest } = journal
    return toCanonicalJson(head === undefined ? rest : { ...rest, head })
}

/** True when the path is a path of the content store that a run can write: a note, a manifest entry, or a file of the store. */
function isStorePath(path: string): boolean {
    return (
        isVaultPath(path) &&
        (path === RENAMES_FILE ||
            path === CONFIGURATION_FILE ||
            path === EDITS_FILE ||
            path === WITHDRAWN_FILE ||
            path === STORE_STATS_FILE ||
            path.startsWith(`${NOTES_FOLDER}/`) ||
            path.startsWith(`${CANVASES_FOLDER}/`) ||
            (path.startsWith(`${MANIFEST_FOLDER}/`) && path.split('/').length === 2))
    )
}

/** Reads the run journal of the device. It throws when the journal is not one. */
async function readJournal(device: Device): Promise<RunJournal | undefined> {
    const text = await device.local.loadJournal()
    if (text === undefined) {
        return undefined
    }
    let value: unknown
    try {
        value = parseJson(text)
    } catch {
        value = undefined
    }
    if (isRecord(value)) {
        const { correctionOwed, head, paths, plan, step } = value
        if (step === 'correct' && Object.keys(value).length === 1) {
            return { step }
        }
        if (
            step === 'write' &&
            typeof correctionOwed === 'boolean' &&
            (head === undefined || (typeof head === 'string' && /^[0-9a-f]{40,64}$/u.test(head))) &&
            isTextList(paths) &&
            paths.every(isStorePath) &&
            typeof plan === 'string'
        ) {
            return { step, correctionOwed, head, paths, plan }
        }
    }
    throw new Error(
        'the run journal of this device cannot be read (.git/vault-publish/journal.json of the copy): correct the copy by hand, then remove the journal'
    )
}

/**
 * Puts back what a publication that stopped halfway left (R46). The result is
 * the journal after it: none, or `correct` when the correction of the
 * property is owed.
 */
async function recover(
    device: Device,
    ownLock: () => Promise<void>
): Promise<RunJournal | undefined> {
    return (await recoverRun(device, ownLock)).after
}

/** `recover`, with what the copy did: no result when no run stopped halfway. */
async function recoverRun(
    device: Device,
    ownLock: () => Promise<void>
): Promise<{ after: RunJournal | undefined; result?: Recovery }> {
    const journal = await readJournal(device)
    if (journal?.step !== 'write') {
        return { after: journal }
    }
    const result = await device.store.recover(journal.head, journal.paths, journal.plan, ownLock)
    // The journal is the one of the run only while the lock is its own (issue 75).
    await ownLock()
    if (result === 'pushed' || journal.correctionOwed) {
        const after: RunJournal = { step: 'correct' }
        await device.local.saveJournal(journalText(after))
        return { after, result }
    }
    await device.local.removeJournal()
    return { after: undefined, result }
}

/** What `settle` did (issue 224). */
// A type alias, not an interface: the canonical form takes any object of data.
export type Settled = {
    /** `pushed` when the commit of the run arrived, `undone` when the copy is as before the run. */
    readonly result: Recovery
    /** The notes whose state property was set or removed, as after a push. */
    readonly propertySet: readonly string[]
    readonly propertyRemoved: readonly string[]
    /** The keys of the files that the cleanup deleted from the attachment storage. */
    readonly attachmentsDeleted: readonly string[]
    readonly warnings: readonly { readonly path: string; readonly message: string }[]
}

/**
 * Settles a run of this device that stopped halfway (issue 224): the
 * publication center calls it after a push whose result was not known. When
 * the commit of the run arrived, the run ends as after its push: the state
 * property of the notes says what the content store holds, and the storage
 * is cleaned. When it did not, the copy is as before the run, and the run can
 * go again. `undefined` when no run stopped halfway. It throws
 * `PushNotKnown` while the content store cannot be reached.
 */
export async function settle(given: Device, run: Run): Promise<Settled | undefined> {
    const device = forRun(given)
    checkRun(run)
    const holder: LockHolder = {
        command: 'publish',
        device: run.device,
        face: run.face,
        time: run.time
    }
    return await withLock(device, holder, async (ownLock) => {
        const { after, result } = await recoverRun(device, ownLock)
        if (result === undefined) {
            return undefined
        }
        const none = { propertySet: [], propertyRemoved: [], attachmentsDeleted: [] }
        if (after?.step !== 'correct') {
            return { result, ...none, warnings: [] }
        }
        try {
            const { scan } = await readState(device, 'must')
            const published = new Set(
                [...scan.manifest]
                    .filter(([, entry]) => entry.state === 'published')
                    .map(([path]) => path)
            )
            const correction = await correctState(device, scan, published)
            const cleanup = await cleanStorage(device, scan.manifest, scan.isGuardedFile)
            await ownLock()
            await device.local.removeJournal()
            return {
                result,
                propertySet: correction.propertySet,
                propertyRemoved: correction.propertyRemoved,
                attachmentsDeleted: cleanup.deleted,
                warnings: [...correction.warnings, ...cleanup.warnings].sort(byPath)
            }
        } catch (error) {
            if (error instanceof LockLost) {
                throw error
            }
            // The journal stays `correct`: the next publication corrects.
            return {
                result,
                ...none,
                warnings: [
                    {
                        path: '',
                        message: `the state property of the notes is corrected at the next publication: ${messageOf(error)}`
                    }
                ]
            }
        }
    })
}

/**
 * The publication queue: the four lists of what waits for a publication. It
 * writes nothing into the vault and nothing into the content store.
 */
export async function status(given: Device): Promise<PublicationQueue> {
    // The queue of status lists no canvas (rule 7 of "The selection and the
    // guards of a canvas"): only the publication center shows them (issue 164).
    return shownQueue((await statusWithEdits(given)).queue)
}

/** How the publication center asks for the queue (issue 151). */
export interface StatusOptions extends StateOptions {
    /**
     * `try` fetches the content store first, as the check of the publication
     * center does (PUB-30, PERF-16), in the one check of the copy of the run,
     * and never refuses a copy that is behind: the queue says it. `none` (the
     * default) reads no network, as `status`.
     */
    readonly fetch?: 'none' | 'try'
    /**
     * A full check (R121): the stored state of the device is removed first,
     * with the lock of the check, and every file is read. A check that
     * succeeds writes it again.
     */
    readonly full?: boolean
}

/**
 * The publication queue, and the events of the edits of the guards that the
 * next plan shows (R69), from one read of the copy: the publication center
 * states the plan of the choices with both.
 */
export async function statusWithEdits(given: Device, options: StatusOptions = {}): Promise<Status> {
    const device = forRun(given)
    const { progress, settings, records } = options
    const stopped = async (): Promise<void> => {
        if ((await readJournal(device))?.step === 'write') {
            throw new Error(
                'a publication stopped halfway on this device. status writes nothing, so it does not put the copy back: the next plan, publish, takedown or edit puts it back'
            )
        }
    }
    const queueOf = async (
        verified: Verified | undefined
    ): Promise<{ status: Status; state: State }> => {
        const state = await readState(device, verified ?? 'none', {
            ...(progress === undefined ? {} : { progress }),
            ...(settings === undefined ? {} : { settings }),
            ...(records === undefined ? {} : { records }),
            stored:
                options.stored ?? (await StoredState.open(device, options.full === true)) ?? 'none'
        })
        progress?.({ step: 'reading the history of the copy' })
        return { status: await statusOf(device, state), state }
    }
    if (options.fetch !== 'try') {
        await refuseWhenLocked(device)
        await stopped()
        // A full check here clears nothing: it holds no lock. It reads every
        // file, and its write replaces the file records.
        const { status, state } = await queueOf(undefined)
        // The lists from the records of the index of facts (issue 220) are
        // no check of the disk: the stored state of the last check stays.
        if (records !== undefined) {
            return status
        }
        // The stored state is written with the lock of a check (R121). This
        // check read the copy without it: it writes the file records and the
        // lists only when it takes the lock and the copy is still at the
        // commit that it checked, and never the manifest.
        await saveWithLock(device, state, status)
        return status
    }
    // The one check of the copy of the run (issue 151), with its fetch. The
    // check holds the lock of the device from that check to its last read of
    // the copy: no run changes the copy meanwhile, so the check still holds
    // when the copy is read. A check writes nothing but the stored state of
    // the device (R121), at its end, with the lock. The lock of a run stops
    // the check with its message.
    progress?.({ step: 'fetching the content store' })
    const lock = await device.local.lock({ command: 'check' })
    if (!lock.taken) {
        throw new Error(lockMessage(lock.text))
    }
    try {
        await stopped()
        if (options.full === true) {
            await device.local.clearCheckState?.()
        }
        const { status, state } = await queueOf(await device.store.verify('try'))
        await saveStored(state, status, true)
        return status
    } finally {
        await device.local.release(lock.text)
    }
}

/**
 * Writes the stored state of a check that succeeded (R121): the file
 * records, the lists of the check and, with `manifest`, the manifest that it
 * read. A write that fails leaves the state as it was: the check still
 * succeeded, and the next one reads more.
 */
async function saveStored(state: State, status: Status, manifest: boolean): Promise<void> {
    if (state.stored === undefined) {
        return
    }
    try {
        await state.stored.state.save(
            state.stored.records,
            state.scan.others,
            listsOf(status),
            manifest
        )
    } catch {
        // The next check reads the files again.
    }
}

/** `saveStored` for a check that read the copy without the lock: only with the lock, and the copy at the same commit. */
async function saveWithLock(device: Device, state: State, status: Status): Promise<void> {
    if (state.stored === undefined) {
        return
    }
    let lock: { readonly taken: boolean; readonly text: string }
    try {
        lock = await device.local.lock({ command: 'check' })
    } catch {
        return
    }
    if (!lock.taken) {
        return
    }
    try {
        if (
            (await device.store.head()) === state.head &&
            (await readJournal(device)) === undefined
        ) {
            await saveStored(state, status, false)
        }
    } catch {
        // The next check reads the files again.
    } finally {
        await device.local.release(lock.text)
    }
}

/**
 * The lists of a check as the stored state keeps them, for the view of the
 * next start (PERF-01): the status, with its maps as lists of pairs.
 */
function listsOf(status: Status): unknown {
    return {
        ...status,
        sources: [...status.sources],
        openHashes: [...status.openHashes].map(([path, hashes]) => [path, [...hashes]]),
        twins: [...status.twins]
    }
}

/**
 * The lists of the last check that succeeded on this device (R121, PERF-01),
 * with the time of their write, or `undefined` when there are none or they
 * cannot be read. The view shows them, marked, while a check runs; no
 * publication is ever made from them.
 */
export async function lastKnownStatus(
    device: Device
): Promise<{ readonly status: Status; readonly written: number } | undefined> {
    const last = await lastLists(device)
    if (last === undefined) {
        return undefined
    }
    const status = statusOfLists(last.lists)
    return status === undefined ? undefined : { status, written: last.written }
}

/** What `statusWithEdits` gives. */
// A type alias, as the other results of the tool.
export type Status = {
    readonly queue: PublicationQueue
    /** False when the check fetched and the content store could not be reached: the queue uses the last fetch. */
    readonly reached: boolean
    readonly edits: readonly EditEvent[]
    /** The published entries whose attachments list a file under a guard now (`guardedAttachments` of a plan). */
    readonly guardedEntries: readonly GuardedEntry[]
    /**
     * The source hash of each candidate and of each note of `movedEdited` and
     * of `olderThanPublished`, as the scan read it (issue 111, R108).
     */
    readonly sources: ReadonlyMap<string, string>
    /** True when `configuration.json` is not the file of the last publication (issue 108). */
    readonly configurationChanged: boolean
    /** The folders of that change, as the plan names them (R117). */
    readonly configurationFolders?: ConfigurationFolders
    /**
     * For each candidate and each changed note, the hashes of `guardedEntries`
     * that it lists from a file under no guard: the plan of the choices reads
     * the open users after the plan with them, as the stored plan does (issue
     * 108). Empty when no entry lists a file under a guard.
     */
    readonly openHashes: ReadonlyMap<string, ReadonlySet<string>>
    /** The Obsidian twins of the scan (R72): the plugin never asks Obsidian for one of them (issue 114). */
    readonly twins: ReadonlyMap<string, string>
    /** The notes of the scan whose path Obsidian changes: Obsidian knows them by their Obsidian path (issue 114). */
    readonly changedByObsidian: readonly string[]
    /**
     * The notes with a list to refresh whose query names a property of the
     * publication (R84): the refresh after a run asks for them. Sorted by path.
     */
    readonly publicationReaders: readonly string[]
}

/** What `statusWithEdits` gives, from the state that it read. */
async function statusOf(device: Device, state: State): Promise<Status> {
    return {
        // The publication center shows the canvases too (issue 164): only
        // `status` leaves them out.
        queue: { ...state.scan.queue, behind: state.behind },
        reached: state.reached,
        edits: eventsSince(state.scan.edits),
        guardedEntries: state.scan.guardedEntries,
        sources: new Map(
            [
                ...state.scan.queue.new,
                ...state.scan.queue.movedEdited,
                ...state.scan.queue.olderThanPublished
            ].flatMap((path): [string, string][] => {
                const note = state.scan.notes.get(path)
                return note === undefined ? [] : [[path, note.sourceHash]]
            })
        ),
        configurationChanged: configurationChanged(state.scan.edits, state.configurationHash),
        ...(await foldersSincePublication(device, state.scan.edits, state.configurationHash)),
        openHashes: await openHashesOf(device, state.scan),
        twins: state.scan.twins,
        changedByObsidian: [...state.scan.notes.keys()].filter((path) => isChangedByObsidian(path)),
        publicationReaders: state.scan.publicationReaders
    }
}

/**
 * `configurationFolders` of a plan and of the queue (R117): the folders that
 * left or joined the deny list and the noindex folders since the last
 * publication, from the configuration of the last publication in the history
 * of the copy. Nothing when the configuration did not change, or when that
 * configuration is not in the last commits or cannot be read.
 */
async function foldersSincePublication(
    device: Device,
    log: EditsLog,
    hash: string
): Promise<{ configurationFolders?: ConfigurationFolders }> {
    if (log.configuration === undefined || !configurationChanged(log, hash)) {
        return {}
    }
    const base = await configurationWithHash(device.store.sealed, log.configuration)
    if (base === undefined) {
        return {}
    }
    try {
        return {
            configurationFolders: foldersBetween(
                parseConfiguration(base),
                parseConfiguration(await device.store.read(CONFIGURATION_FILE))
            )
        }
    } catch {
        return {}
    }
}

/** `openHashes` of `statusWithEdits`: read only when an entry lists a file under a guard. */
async function openHashesOf(
    device: Device,
    scan: Scan
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const guarded = new Set(
        scan.guardedEntries.flatMap((entry) => entry.hashes.map(({ hash }) => hash))
    )
    if (guarded.size === 0) {
        return new Map()
    }
    const paths = sortByCodePoint([...scan.queue.new, ...scan.queue.changed]).filter(
        (path) => !isCanvasFile(path)
    )
    const read = await readNotes(device, scan, paths, 'skip')
    return new Map(
        read.map((note) => [note.path, new Set([...note.open].filter((hash) => guarded.has(hash)))])
    )
}

/** The source, the cleaned note, the aliases, the links, the attachments and the note type of one note of a plan. */
interface NoteTexts {
    readonly source: string
    /** The hash of the whole text that the plan read. */
    readonly textHash: string
    readonly aliases: Aliases
    readonly cleaned: string
    readonly links: readonly NoteLink[]
    readonly attachments: readonly Attachment[]
    readonly noteType: NoteType | undefined
    /** The fingerprint of the text (R108), and the properties that it leaves out. A canvas: its source hash (issue 163). */
    readonly fingerprint: string | undefined
    readonly fingerprintIgnored: readonly string[]
}

/** A plan with everything that its publication needs. */
export interface Computed {
    readonly plan: PublicationPlan
    /** The attachments that the publication of the plan takes off the site (issue 135). */
    readonly attachmentsRemoved: readonly RemovedAttachment[]
    /** The selection that gave the plan, as the record holds it. */
    readonly selection: NormalSelection
    /** False when the content store could not be reached and the plan uses the last fetch. */
    readonly reached: boolean
    /** The record of the plan, in the canonical form. */
    readonly record: string
    readonly scan: Scan
    /** The texts of the notes to publish and to update, as the record names them by their hashes. */
    readonly texts: ReadonlyMap<string, NoteTexts>
    /** The notes that the plan holds for the size limit of an attachment (issue 72). */
    readonly tooLarge: readonly TooLarge[]
    /** The withheld cards of each canvas of the plan (R129, D27). */
    readonly withheldCards: readonly WithheldCards[]
    /** The canvases that the plan holds (rule 9 of "The cleaned canvas"). */
    readonly heldCanvases: readonly { readonly path: string; readonly reason: string }[]
    /** The hash of the configuration that the plan read, as the record holds it. */
    readonly configurationHash: string
}

/** A note of the vault as a plan reads it, with the hashes that it lists from a file under no guard. */
interface ReadNote {
    readonly path: string
    readonly text: string
    readonly source: string
    readonly links: readonly NoteLink[]
    readonly attachments: readonly Attachment[]
    readonly open: ReadonlySet<string>
    /** The cleaned canvas and the files of its withheld cards, for a canvas (R129). */
    readonly canvas?: {
        readonly cleaned: string
        readonly withheld: readonly string[]
        readonly withheldAddresses: readonly string[]
    }
}

/**
 * Reads these notes, with the attachments that they list and, for each one,
 * the hashes that it lists from a file under no guard: the open users of
 * `guardedAttachments` after the plan (issue 108).
 */
async function readNotes(
    device: Device,
    scan: Scan,
    paths: readonly string[],
    missing: 'refuse' | 'skip' = 'refuse',
    publishedAfter: ReadonlySet<string> = new Set()
): Promise<ReadNote[]> {
    const read: ReadNote[] = []
    const context = canvasContextOf(scan, publishedAfter)
    for (const path of paths) {
        if (isCanvasFile(path)) {
            const canvas = await readCanvasNote(device, scan, path, context)
            if (canvas === undefined && missing === 'skip') {
                continue
            }
            if (canvas === undefined) {
                throw new Error(`"${path}" does not exist in the vault any more`)
            }
            read.push(canvas)
            continue
        }
        const text = await device.vault.read(path)
        if (text === undefined && missing === 'skip') {
            continue
        }
        if (text === undefined) {
            throw new Error(`"${path}" does not exist in the vault any more`)
        }
        const source = sourceOf(text)
        const targets = linksOf(source, path, scan.index, scan.guarded)
        const { files } = targets
        // A note that is not ready gives no new item and takes none away (issue 264, R177).
        const links = pinNotReadyLinks(targets.links, scan.notReady, scan.manifest.get(path)?.links)
        // The files of a note that a plan reads are read whole, never taken
        // from the stored state of a check (R121).
        const attachments = await attachmentsOf(files, scan.files, 'full')
        const open = new Set<string>()
        for (const attachment of attachments) {
            if (!(await scan.isGuardedFile(attachment.path, attachment.hash))) {
                open.add(attachment.hash)
            }
        }
        read.push({ path, text, source, links, attachments, open })
    }
    return read
}

/** What the cleaning step of a canvas reads of the scan, with the notes and canvases published after the plan. */
function canvasContextOf(scan: Scan, published: ReadonlySet<string>): CanvasContext {
    return {
        files: new Set([...scan.notes.keys(), ...scan.others]),
        guarded: scan.guarded,
        published,
        index: scan.index
    }
}

/**
 * Reads a canvas of a plan (R129, issue 161): its cleaned canvas, with its
 * links, its attachments and its withheld cards. `undefined` when the vault
 * has no such file. The plan held it already when it is not JSON Canvas.
 */
async function readCanvasNote(
    device: Device,
    scan: Scan,
    path: string,
    context: CanvasContext
): Promise<ReadNote | undefined> {
    const bytes = await device.vault.readBytes(path)
    if (bytes === undefined) {
        return undefined
    }
    const read = readCanvas(bytes)
    if ('held' in read) {
        throw new Error(`"${path}" cannot be published: ${read.held}`)
    }
    const cleaned = cleanCanvas(read, path, context)
    const attachments = await attachmentsOf(cleaned.targets.files, scan.files, 'full')
    const open = new Set<string>()
    for (const attachment of attachments) {
        if (!(await scan.isGuardedFile(attachment.path, attachment.hash))) {
            open.add(attachment.hash)
        }
    }
    // A canvas that is not held is JSON, so it is valid UTF-8.
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    return {
        path,
        text,
        source: text,
        links: pinNotReadyLinks(
            cleaned.targets.links,
            scan.notReady,
            scan.manifest.get(path)?.links
        ),
        attachments,
        open,
        canvas: {
            cleaned: cleaned.cleaned,
            withheld: cleaned.withheld,
            withheldAddresses: cleaned.withheldAddresses
        }
    }
}

/**
 * The canvases of a plan that it holds (rule 9 of "The cleaned canvas"): a
 * canvas that is not JSON Canvas, or whose URL a note keeps (rule 6 of "The
 * selection and the guards of a canvas"). Each with its reason, sorted by path.
 */
async function heldCanvasesOf(
    device: Device,
    scan: Scan,
    paths: readonly string[]
): Promise<{ path: string; reason: string }[]> {
    const held: { path: string; reason: string }[] = []
    for (const path of paths.filter(isCanvasFile)) {
        const note = `${path}.md`
        if (scan.notes.has(note) || scan.manifest.get(note)?.state === 'published') {
            held.push({ path, reason: `the note "${note}" has the same address, and keeps it` })
            continue
        }
        const bytes = await device.vault.readBytes(path)
        const read = bytes === undefined ? undefined : readCanvas(bytes)
        if (read !== undefined && 'held' in read) {
            held.push({ path, reason: read.held })
        }
    }
    return held.sort((one, two) => compareCodePoints(one.path, two.path))
}

/**
 * Computes the plan of a selection and its record: the plan, the selection,
 * and the state that the plan was computed from, in the canonical form.
 */
async function recordFor(
    device: Device,
    selectionFor: (scan: Scan) => NormalSelection,
    fetch: Fetch
): Promise<Computed> {
    const state = await readState(device, fetch)
    const records = state.stored?.records
    if (records === undefined) {
        return await recordOf(device, selectionFor, state)
    }
    // Every decision about a note that the run writes comes from the bytes
    // of its full read, never from a file record (R121): a plan that took a
    // fact from the stored state and finds a note or a file of the plan with
    // other bytes than its record, or that stops, is made again with no
    // stored state, as a run on a device with none.
    try {
        const computed = await recordOf(device, selectionFor, state)
        if (records.counts.stored === 0 || !(await recordsDiffer(device, computed))) {
            return computed
        }
    } catch (error) {
        if (records.counts.stored === 0) {
            throw error
        }
    }
    return await recordOf(device, selectionFor, await readState(device, fetch, { stored: 'none' }))
}

/**
 * True when a note or a file that the plan reads whole, or a note that its
 * selection names or that it takes away, has other bytes than the scan took
 * for it: the scan took them from a file record that is not the file of now.
 */
async function recordsDiffer(device: Device, computed: Computed): Promise<boolean> {
    const { scan, selection, plan } = computed
    // The notes that the selection names and the notes that the plan takes
    // away: their decisions come from their bytes too.
    const named = new Set([
        ...selection.include,
        ...selection.hold,
        ...selection.remove,
        ...selection.pair.flatMap((pairing) => [pairing.from, pairing.to]),
        ...plan.remove,
        ...plan.forcedRemove
    ])
    for (const path of named) {
        const scanned = scan.notes.get(path)
        if (scanned === undefined || computed.texts.has(path)) {
            continue
        }
        const text = await device.vault.read(path).catch(() => undefined)
        if (text === undefined || contentHash(text) !== scanned.textHash) {
            return true
        }
    }
    for (const [path, texts] of computed.texts) {
        if (scan.notes.get(path)?.textHash !== texts.textHash) {
            return true
        }
        for (const attachment of texts.attachments) {
            const facts = await scan.files.facts(attachment.path).catch(() => undefined)
            if (facts?.hash !== attachment.hash) {
                return true
            }
        }
    }
    return false
}

/** The plan of a selection and its record, from the state that the run read. */
async function recordOf(
    device: Device,
    selectionFor: (scan: Scan) => NormalSelection,
    state: State
): Promise<Computed> {
    const { scan, configurationHash, renamesHash, manifestHash, reached } = state
    // An unpublish holds every changed note that it does not name: its
    // selection comes from the queue of the same scan.
    const selection = selectionFor(scan)
    const sized = await planWithSizes(scan, selection)
    const tooLarge = sized.tooLarge
    // A canvas that is not JSON Canvas, or whose URL a note keeps, is held
    // as a note above the size limit is (rule 9 of "The cleaned canvas").
    const heldCanvases = await heldCanvasesOf(device, scan, [
        ...sized.plan.publish,
        ...sized.plan.update
    ])
    const heldPaths = new Set(heldCanvases.map((canvas) => canvas.path))
    const unheld = {
        ...sized.plan,
        publish: sized.plan.publish.filter((path) => !heldPaths.has(path)),
        update: sized.plan.update.filter((path) => !heldPaths.has(path))
    }
    // The notes and the canvases that are published after the plan: a card
    // of a canvas shows only them (rule 5 of "The cleaned canvas").
    const leaving = new Set([...unheld.remove, ...unheld.forcedRemove])
    const publishedAfter = new Set([
        ...[...scan.manifest]
            .filter(([path, entry]) => entry.state === 'published' && !leaving.has(path))
            .map(([path]) => path),
        ...unheld.publish
    ])
    // The sources and the attachments of the notes to publish and to update
    // come first: guardedAttachments reads the entries after the plan.
    // The two lists have no path in common, and each one is sorted.
    const read = await readNotes(
        device,
        scan,
        [...unheld.publish, ...unheld.update],
        'refuse',
        publishedAfter
    )
    const open = new Map(read.map((note) => [note.path, note.open]))
    const plan = withGuardedAfterPlan(unheld, selection, scan.guardedEntries, open)
    refuseAccept(plan, selection)
    // The published notes got their type in the scan. The new ones of the plan
    // get theirs in one more question. A canvas has no type.
    // The candidates of the pairings get theirs in the same question (R66).
    const newTypes = await noteTypesOf(
        device.noteTypes,
        sortByCodePoint(
            [...plan.publish, ...selection.pair.map((pairing) => pairing.to)].filter(
                (path) => !isCanvasFile(path)
            )
        )
    )
    const withheldCards: WithheldCards[] = []
    const texts = new Map<string, NoteTexts>()
    const notes: {
        aliases?: readonly string[]
        attachments: readonly Attachment[]
        cleanedHash: string
        links: readonly NoteLink[]
        noteType?: NoteType
        path: string
        sourceHash: string
    }[] = []
    for (const { path, text, source, links, attachments, canvas } of read) {
        if (canvas !== undefined) {
            // A canvas: no aliases and no type. Its fingerprint is its
            // source hash, with the list of the configuration (issue 163).
            texts.set(path, {
                source,
                textHash: contentHash(text),
                aliases: { aliases: [], reserved: [] },
                cleaned: canvas.cleaned,
                links,
                attachments,
                noteType: undefined,
                fingerprint: contentHash(source),
                fingerprintIgnored: scan.configuration.fingerprintIgnoredProperties
            })
            notes.push({
                attachments,
                cleanedHash: contentHash(canvas.cleaned),
                links,
                path,
                sourceHash: contentHash(source)
            })
            if (canvas.withheld.length + canvas.withheldAddresses.length > 0) {
                withheldCards.push({
                    addresses: sortByCodePoint([...new Set(canvas.withheldAddresses)]),
                    path,
                    cards: canvas.withheld.length + canvas.withheldAddresses.length,
                    files: sortByCodePoint([...new Set(canvas.withheld)])
                })
            }
            continue
        }
        const cleaned = cleanNote(source)
        const aliases = aliasesOf(source)
        const noteType = newTypes.get(path) ?? scan.noteTypes.get(path)
        const fingerprintIgnored = scan.configuration.fingerprintIgnoredProperties
        texts.set(path, {
            source,
            textHash: contentHash(text),
            aliases,
            cleaned,
            links,
            attachments,
            noteType,
            // The fingerprint of the text, with the list of the configuration (R108).
            fingerprint: fingerprintOf(text, fingerprintIgnored),
            fingerprintIgnored
        })
        notes.push({
            aliases: aliases.aliases,
            attachments,
            cleanedHash: contentHash(cleaned),
            links,
            ...(noteType === undefined ? {} : { noteType }),
            path,
            sourceHash: contentHash(source)
        })
    }
    // In the order of the canonical form: never the default order of texts.
    notes.sort((one, two) => compareCodePoints(one.path, two.path))
    const record = toCanonicalJson({
        plan,
        selection,
        state: {
            configuration: configurationHash,
            journals: scan.journals.hash,
            manifest: manifestHash,
            notes,
            renames: renamesHash
        }
    })
    const attachmentsRemoved = removedAttachments(
        publishedAttachments(scan.manifest),
        attachmentsAfterPlan(
            scan.manifest,
            plan,
            new Map([...texts].map(([path, noteTexts]) => [path, noteTexts.attachments]))
        )
    )
    withheldCards.sort((one, two) => compareCodePoints(one.path, two.path))
    return {
        plan,
        attachmentsRemoved,
        reached,
        record,
        scan,
        selection,
        texts,
        tooLarge,
        withheldCards,
        heldCanvases,
        configurationHash
    }
}

/** The attachments of the published entries of a manifest, one list per entry. */
function publishedAttachments(
    manifest: ReadonlyMap<string, ManifestEntry>
): (readonly Attachment[])[] {
    return [...manifest.values()]
        .filter((entry) => entry.state === 'published')
        .map((entry) => entry.attachments)
}

/**
 * Computes a publication plan and stores it on the device. It writes nothing
 * into the content of the store, and nothing into the vault but the frozen
 * lists that the refresh of the device updates first (PUB-35, R71).
 *
 * @param run the run of the face, which the lock of a recovery names: every
 * face gives it; a test or a script can leave it out
 */
export async function plan(given: Device, selection: Selection, run?: Run): Promise<StoredPlan> {
    const device = forRun(given)
    if (run !== undefined) {
        checkRun(run)
    }
    await recoverBeforePlan(device, run)
    const normal = normalSelection(selection)
    // The copy was just fetched: the second scan reads it as it is.
    return (
        await refreshedPlan(device, (again) =>
            recordFor(device, () => normal, again ? 'none' : 'try')
        )
    ).stored
}

/**
 * Puts back a publication that stopped halfway, before a plan: its files
 * are put back with the lock, so that no publication starts in the middle.
 * The lock names the run, as the lock of a publication does, so the author
 * can tell whether a restart came after it (issue 107).
 */
async function recoverBeforePlan(device: Device, run: Run | undefined): Promise<void> {
    await refuseWhenLocked(device)
    if ((await readJournal(device))?.step === 'write') {
        const holder: LockHolder =
            run === undefined
                ? { command: 'plan' }
                : { command: 'plan', device: run.device, face: run.face, time: run.time }
        await withLock(device, holder, (ownLock) => recover(device, ownLock))
    }
}

/**
 * The plan of a selection, stored on the device, after the refresh of the
 * lists of its notes (PUB-35, R71): when the refresh wrote a note, the plan
 * is computed again (`again`), so the record holds the refreshed text
 * (PUB-92). Only the notes with a list to refresh (rule 4) are asked: a
 * first publication of every note asks far fewer. A note with a twin is not
 * asked: Obsidian can refresh the twin (R72), also a file of the deny list,
 * which the scan does not read, or another file (issue 115).
 */
async function refreshedPlan(
    device: Device,
    compute: (again: boolean) => Promise<Computed>
): Promise<{ stored: StoredPlan; computed: Computed }> {
    let computed = await compute(false)
    const { reached } = computed
    const twins = computed.scan.twins
    const paths = sortByCodePoint(
        [...computed.plan.publish, ...computed.plan.update].filter((path) => {
            const source = computed.texts.get(path)?.source
            return (
                source !== undefined &&
                !isCanvasFile(path) &&
                hasListToRefresh(source) &&
                !twins.has(path)
            )
        })
    )
    let refresh: RefreshResult = {
        refreshed: new Set(),
        written: new Map(),
        wrote: false,
        problems: []
    }
    if (device.lists !== undefined && paths.length > 0) {
        refresh = await device.lists.refresh(paths)
        if (refresh.wrote) {
            computed = await compute(true)
        }
    }
    const lists = listsOfPlan(computed, refresh.refreshed)
    const problems = new Map(refresh.problems.map((one) => [one.path, one.message]))
    const stored: StoredPlan = {
        id: await store(device, computed),
        plan: computed.plan,
        attachmentsRemoved: computed.attachmentsRemoved,
        offline: !reached,
        ...lists,
        listsNotRefreshedReasons: lists.listsNotRefreshed.map((path) => ({
            path,
            reason:
                problems.get(path) ??
                (device.lists === undefined
                    ? 'this face refreshes no list'
                    : twins.has(path)
                      ? 'another file has the same path in Obsidian (an Obsidian twin), so the Dataview Serializer is not asked: its lists are published as saved'
                      : 'the Dataview Serializer did not refresh it')
        })),
        tooLarge: computed.tooLarge,
        withheldCards: computed.withheldCards,
        heldCanvases: computed.heldCanvases,
        configurationChanged: configurationChanged(computed.scan.edits, computed.configurationHash),
        ...(await foldersSincePublication(device, computed.scan.edits, computed.configurationHash)),
        listsRefreshed: sortByCodePoint([...refresh.written.keys()]),
        refreshProblems: refresh.problems
    }
    return { stored, computed }
}

/** A publication of a click on Publish, prepared (issue 232, item 4b): its plan, stored on the device, and what its write needs. */
export interface Prepared {
    readonly stored: StoredPlan
    /** The commit of the copy that the preparation read: the write stops when the copy moved since. */
    readonly head: string | undefined
    readonly computed: Computed
}

/** The options of a click on Publish (issue 232, item 4b). */
export interface ClickOptions {
    /**
     * The file records of the notes that the click does not read: from the
     * index of facts of the plugin. The notes and the files of `fresh` are
     * read: their records were found wrong.
     */
    readonly records?: (
        origin: string,
        fingerprintIgnored: readonly string[],
        fresh: ReadonlySet<string>
    ) => Promise<CheckRecords | undefined>
}

/** The most preparations of a click that read again the notes whose records were wrong, before it reads every note. */
const CLICK_ROUNDS = 2

/**
 * The notes and the files of a plan of a click whose bytes are not the ones
 * that the scan took from their records (R121): a note that the plan writes
 * or takes away, a note that the selection names but a hold (the click
 * writes nothing of it), and a file of a planned note.
 */
async function staleRecords(device: Device, computed: Computed): Promise<Set<string>> {
    const { scan, selection, plan } = computed
    const stale = new Set<string>()
    const named = new Set([
        ...selection.include,
        ...selection.remove,
        ...selection.pair.flatMap((pairing) => [pairing.from, pairing.to]),
        ...plan.remove,
        ...plan.forcedRemove
    ])
    for (const path of named) {
        const scanned = scan.notes.get(path)
        if (scanned === undefined || computed.texts.has(path)) {
            continue
        }
        const text = await device.vault.read(path).catch(() => undefined)
        if (text === undefined || contentHash(text) !== scanned.textHash) {
            stale.add(path)
        }
    }
    for (const [path, texts] of computed.texts) {
        if (scan.notes.get(path)?.textHash !== texts.textHash) {
            stale.add(path)
        }
        for (const attachment of texts.attachments) {
            const facts = await scan.files.facts(attachment.path).catch(() => undefined)
            if (facts?.hash !== attachment.hash) {
                stale.add(attachment.path)
            }
        }
    }
    return stale
}

/**
 * After a push that the content store refused because it moved (issue 232,
 * item 4b): fetches the content store and makes sure that the state that
 * another device pushed is sealed (R104, rule 21), before the click moves the
 * copy there. It gives the commit that it checked: the copy moves to exactly
 * that one, with no second fetch, so a state that arrives after the check is
 * never taken unchecked. It throws `SealDiffers` when it is not sealed: the
 * copy stays where it was, and the author decides. It gives nothing when the
 * store has no fetched history to check.
 */
export async function checkFetchedState(given: Device): Promise<string | undefined> {
    const device = forRun(given)
    await device.store.verify('must')
    const fetched = device.store.fetchedSealed
    if (fetched === undefined) {
        return undefined
    }
    const checked = await checkSeal(fetched, await sealKey(device))
    if (checked.status === 'differs') {
        throw new SealDiffers(checked.difference)
    }
    return checked.status === 'sealed' ? checked.head : undefined
}

/**
 * Under the lock, just before the write of a click (issue 232, rule 4): each
 * ticked note that the plan writes is read again, a read that the vault of a
 * click gives from its cache while the stat of the disk is the same. The text
 * of the click goes (R140), but a note whose text of now has the ignore
 * property, for example one that got it while the Starter Kit answered, or
 * that is no longer at its path (deleted, or moved, maybe into a folder of
 * the deny list), throws `TicksChanged`: nothing is written, and the click
 * prepares again, so the guard wins.
 */
async function refuseChangedTicks(device: Device, computed: Computed): Promise<void> {
    const changed: string[] = []
    for (const path of computed.selection.include) {
        const texts = computed.texts.get(path)
        // A canvas has no property: no guard of its own text.
        if (texts === undefined || isCanvasFile(path)) {
            continue
        }
        const text = await device.vault.read(path).catch(() => undefined)
        // A note that is gone (deleted, or moved, maybe under a guard) or
        // that has the ignore property now: the click prepares again.
        if (
            text === undefined ||
            (contentHash(text) !== texts.textHash && namesInProperties(text, IGNORE_PROPERTY))
        ) {
            changed.push(path)
        }
    }
    if (changed.length > 0) {
        throw new TicksChanged(
            `the ticked notes ${changed.map((path) => `"${path}"`).join(', ')} got the ignore property or left their path since the publication was prepared`
        )
    }
}

/**
 * Prepares the publication of a click on Publish (issue 232, item 4b): the
 * run journal first (a publication that stopped halfway is put back), then
 * the plan of the selection from the copy as it is, with no fetch, and from
 * the file records of `options` for the notes that it does not read. A note
 * that the plan writes or takes away is decided from its bytes (R121): when
 * one of them differs from its record, the plan is made again from a read of
 * every note. The push of `publishPrepared` is the conditional write: the
 * content store refuses it when it moved.
 */
export async function prepare(
    given: Device,
    selection: Selection,
    run: Run,
    options: ClickOptions = {}
): Promise<Prepared> {
    const device = forRun(given)
    checkRun(run)
    await recoverBeforePlan(device, run)
    const normal = normalSelection(selection)
    let head: string | undefined
    // The notes and the files whose record the click found wrong: read again.
    const stale = new Set<string>()
    const { records } = options
    const compute = async (again: boolean): Promise<Computed> => {
        // After a refresh that wrote a note, the vault of a new run reads it again.
        const runDevice = again ? forRun(given) : device
        for (let round = 0; ; round += 1) {
            const state = await readState(
                runDevice,
                'none',
                records === undefined
                    ? {}
                    : { records: (origin, ignored) => records(origin, ignored, stale) }
            )
            const computed = await recordOf(runDevice, () => normal, state)
            head = state.head
            const wrong =
                records === undefined
                    ? []
                    : [...(await staleRecords(runDevice, computed))].filter(
                          (path) => !stale.has(path)
                      )
            if (wrong.length === 0) {
                return computed
            }
            // A note or a file that changed again after its read: every note is read.
            if (round === CLICK_ROUNDS) {
                const full = await readState(runDevice, 'none', { stored: 'none' })
                head = full.head
                return await recordOf(runDevice, () => normal, full)
            }
            for (const path of wrong) {
                stale.add(path)
            }
        }
    }
    const { stored, computed } = await refreshedPlan(device, compute)
    return { stored, head, computed }
}

/**
 * Writes a publication that `prepare` made (issue 232, item 4b), with the
 * lock of the device: no scan again. A run that stopped halfway since is put
 * back first; when the copy is no longer at the commit that the preparation
 * read, nothing is written (`StoreMoved`). Then the journal, the files, the
 * sealed commit and its push, as `publish` writes a plan.
 */
export async function publishPrepared(
    given: Device,
    prepared: Prepared,
    run: Run
): Promise<PublicationReport> {
    const device = forRun(given)
    checkRun(run)
    const holder: LockHolder = {
        command: 'publish',
        device: run.device,
        face: run.face,
        time: run.time
    }
    return await withLock(device, holder, async (ownLock) => {
        const owed = (await recover(device, ownLock))?.step === 'correct'
        if ((await device.store.head()) !== prepared.head) {
            throw new StoreMoved(
                'the copy of the content store moved since the publication was prepared'
            )
        }
        // Only the author lets an agent take an entry away (rule 10).
        refuseUnaccepted(prepared.computed.plan, prepared.computed.selection, run.face)
        await refuseChangedTicks(device, prepared.computed)
        return await applyCurrent(
            device,
            prepared.stored.id,
            run,
            ownLock,
            owed,
            prepared.computed,
            true
        )
    })
}

/** The two lists of the frozen lists of a plan (rules 5 and 6 of "The frozen lists of a note"). */
function listsOfPlan(
    computed: Computed,
    refreshed: ReadonlySet<string>
): Pick<StoredPlan, 'listsNotRefreshed' | 'liveQueries'> {
    // The rules of the frozen lists never read a canvas (R129, issue 161).
    const paths = [...computed.plan.publish, ...computed.plan.update].filter(
        (path) => !isCanvasFile(path)
    )
    const sources = new Map([...computed.texts].map(([path, texts]) => [path, texts.source]))
    return {
        listsNotRefreshed: listsNotRefreshed(paths, sources, refreshed),
        liveQueries: liveQueries(paths, sources)
    }
}

/** Stores the record of a plan on the device. The result is its id, which names the record (outside the parity rule, TOOL-30). */
async function store(device: Device, computed: Computed): Promise<string> {
    const id = sha256Hex(computed.record).slice(0, 16)
    await device.local.save(id, computed.record)
    return id
}

/** Reads the selection of a stored record. It throws when the record is not one. */
function selectionOf(record: string, id: string): NormalSelection {
    let value: unknown
    try {
        value = parseJson(record)
    } catch {
        value = undefined
    }
    const selection = isRecord(value) ? value['selection'] : undefined
    if (isRecord(selection)) {
        const { accept, hold, include, pair, remove } = selection
        if (
            isTextList(accept) &&
            isTextList(hold) &&
            isTextList(include) &&
            isTextList(remove) &&
            Array.isArray(pair) &&
            pair.every(
                (item) =>
                    isRecord(item) &&
                    Object.keys(item).length === 2 &&
                    typeof item['from'] === 'string' &&
                    typeof item['to'] === 'string'
            )
        ) {
            const pairs = (pair as Record<string, string>[]).map((item) => ({
                from: item['from'] ?? '',
                to: item['to'] ?? ''
            }))
            return normalSelection({ accept, hold, include, pair: pairs, remove })
        }
    }
    throw new Error(`the stored plan ${id} cannot be read`)
}

/**
 * The selection of a stored plan of this device, and the paths that it
 * updates (issue 264): an agent whose publication leaves out the notes that
 * Obsidian has not indexed in time makes a plan of the same selection without
 * them. It throws when the device has no such plan.
 */
export async function storedPlanOf(
    device: Device,
    id: string
): Promise<{ selection: NormalSelection; update: readonly string[] }> {
    const record = await device.local.load(id)
    if (record === undefined) {
        throw new Error(`there is no plan with the id ${id} on this device`)
    }
    const value: unknown = parseJson(record)
    const plan = isRecord(value) ? value['plan'] : undefined
    const update = isRecord(plan) ? plan['update'] : undefined
    return { selection: selectionOf(record, id), update: isTextList(update) ? update : [] }
}

/** One file of the content store to write, or to remove when it has no text. */
interface StoreFile {
    readonly path: string
    readonly text: string | undefined
}

/**
 * The files of the copy as they were before a publication touched them. A
 * failure puts them back from here, not from a commit of the copy: a copy can
 * have no commit, and a file of it can be in no commit.
 */
/** The mark of a file whose text could not be read before its removal. */
const UNKNOWN = Symbol('unknown')

/**
 * Puts back the files of the copy after a run that failed before its push
 * arrived, and then settles the journal of the run, but only when every file
 * is back and git took the commit back: else the journal stays, so the next
 * run puts the copy back. The result is the end of the message of the
 * failure. A run that lost the lock never calls it: it would put its files
 * back over the work of the other run.
 */
async function putCopyBack(
    device: Device,
    backup: Backup,
    head: string | undefined,
    settle: () => Promise<void>,
    nextRuns = 'plan, publish or takedown'
): Promise<string> {
    const stayed = await backup.putAllBack()
    if (stayed.length === 0 && (await device.store.head()) === head) {
        await settle()
    }
    return stayed.length === 0
        ? 'and the files of the copy are as they were before'
        : `and these files of the copy could not be put back: ${stayed.join(', ')}. The next ${nextRuns} puts them back`
}

class Backup {
    readonly #store: Device['store']
    /** The text of each file before the run, `undefined` for no file, `UNKNOWN` for a file that cannot be read as text. */
    readonly #before = new Map<string, string | undefined | typeof UNKNOWN>()

    constructor(store: Device['store']) {
        this.#store = store
    }

    /** Writes a file, or removes it when there is no text. True when the file changed. */
    async apply(file: StoreFile): Promise<boolean> {
        if (!this.#before.has(file.path)) {
            let before: string | undefined | typeof UNKNOWN
            try {
                before = await this.#store.read(file.path)
            } catch (error) {
                // A removal needs no text: a cleaned note under a guard that
                // is not valid UTF-8, or a link, must still leave the store.
                // An undo leaves such a file to the run journal, and the next
                // run puts it back from git.
                if (file.text !== undefined) {
                    throw error
                }
                before = UNKNOWN
            }
            this.#before.set(file.path, before)
        }
        if (file.text === undefined) {
            return await this.#store.remove(file.path)
        }
        // A file that already has the text is no change: the commit must hold
        // exactly the paths that changed. A copy that converts line ends
        // writes the files of its commit with Windows line ends.
        const before = this.#before.get(file.path)
        if (typeof before === 'string' && before.replaceAll('\r\n', '\n') === file.text) {
            return false
        }
        await this.#store.write(file.path, file.text)
        return true
    }

    /**
     * Puts these files back as they were. Every file is tried, also when one
     * fails. The result is the paths that could not be put back.
     */
    async putBack(paths: Iterable<string>): Promise<string[]> {
        const failed: string[] = []
        for (const path of paths) {
            if (!this.#before.has(path)) {
                continue
            }
            const text = this.#before.get(path)
            if (text === UNKNOWN) {
                failed.push(path)
                continue
            }
            try {
                if (text === undefined) {
                    await this.#store.remove(path)
                } else {
                    await this.#store.write(path, text)
                }
                this.#before.delete(path)
            } catch {
                failed.push(path)
            }
        }
        return failed
    }

    /** Puts every file back that the publication touched. */
    async putAllBack(): Promise<string[]> {
        return await this.putBack([...this.#before.keys()])
    }
}

/** A failure that stops the whole publication. */
class Stop extends Error {}

/**
 * Writes the files of one note. They are one unit: when a write fails, the
 * files are put back as they were, and the error goes to the caller. When they
 * cannot be put back, the whole publication stops: a file that stayed would
 * be read as published at the next run.
 *
 * @returns the paths that changed
 */
async function applyUnit(journal: Backup, files: readonly StoreFile[]): Promise<string[]> {
    const changed: string[] = []
    try {
        for (const file of files) {
            if (await journal.apply(file)) {
                changed.push(file.path)
            }
        }
    } catch (error) {
        const stayed = await journal.putBack(files.map((file) => file.path))
        if (stayed.length > 0) {
            throw new Stop(
                `the files of a note could not be written, and ${stayed.join(', ')} could not be put back: ${messageOf(error)}`,
                { cause: error }
            )
        }
        throw error
    }
    return changed
}

/** The manifest entry of a note after its publication or its update. */
function entryOf(
    path: string,
    texts: NoteTexts,
    before: ManifestEntry | undefined,
    time: string,
    original: Original | undefined
): ManifestEntry {
    // The entry of a canvas has no aliases, no type and no original (R129,
    // issue 161); its fingerprints are those of its source (issue 163).
    const canvas = isCanvasFile(path)
    const hashes = {
        ...(canvas ? {} : { aliases: texts.aliases.aliases }),
        attachments: texts.attachments,
        cleanedHash: contentHash(texts.cleaned),
        cleaningVersion: canvas ? CANVAS_CLEANING_VERSION : CLEANING_VERSION,
        // The fingerprint of the published text comes last (R108).
        ...(texts.fingerprint === undefined
            ? {}
            : {
                  fingerprints: fingerprintsAfter(
                      before?.fingerprints,
                      texts.fingerprint,
                      texts.fingerprintIgnored
                  )
              }),
        links: texts.links,
        ...(texts.noteType === undefined ? {} : { noteType: texts.noteType }),
        ...(original === undefined || canvas ? {} : { original }),
        sourceHash: contentHash(texts.source)
    }
    if (before === undefined) {
        return {
            ...hashes,
            firstPublished: time,
            formerPaths: [],
            id: noteId(path, time),
            lastPublished: time,
            path,
            state: 'published'
        }
    }
    // The identity and the first date stay. A technical update does not move
    // the last date, nor a publication again of a text that did not change:
    // the author did not edit the note (PUB-24, PUB-71). A text that differs
    // from the published text only in the properties that the fingerprint
    // leaves out is no edit either (issue 230).
    const edited =
        before.sourceHash !== hashes.sourceHash &&
        (texts.fingerprint === undefined ||
            !isPublishedFingerprint(before, texts.fingerprint, texts.fingerprintIgnored))
    // A note that has no type now loses the type of its entry, an update
    // ends a held update (R67), and only the check of this run gives an
    // original (PUB-100).
    const { noteType: _before, original: _checked, updateHeld: _held, ...kept } = before
    return {
        ...kept,
        ...hashes,
        lastPublished: edited ? time : before.lastPublished,
        state: 'published'
    }
}

/**
 * A warning for each reserved alias of each note that the publication
 * published or updated: the alias gets no URL, because the file of the site
 * wins (decision R47).
 */
function reservedAliasWarnings(
    texts: ReadonlyMap<string, NoteTexts>,
    paths: readonly string[]
): { path: string; message: string }[] {
    return paths.flatMap((path) =>
        (texts.get(path)?.aliases.reserved ?? []).map((alias) => ({
            path,
            message: `the alias "${alias}" is a reserved root name of the site: it gets no URL`
        }))
    )
}

/** One warning for each published or updated note with a live query (rule 8 of "The frozen lists of a note"). */
function liveQueryWarnings(
    texts: ReadonlyMap<string, NoteTexts>,
    paths: readonly string[]
): { path: string; message: string }[] {
    return liveQueries(
        paths.filter((path) => !isCanvasFile(path)),
        new Map([...texts].map(([path, note]) => [path, note.source]))
    ).map((path) => ({
        path,
        message:
            'the note has a live Dataview or Bases block with no frozen form: the page does not show it (REN-14)'
    }))
}

/** The warning of a note that changed between the read of the tool and its write. */
const CHANGED_DURING_RUN = `the note changed during the publication: its ${STATE_PROPERTY} property is corrected at the next publication`

/**
 * Corrects the state property of the notes of the scan, after a push that
 * succeeded (PUB-13): a published note has it with the value true, and every
 * other note of the scan does not have it. A note is written only when its
 * text changes, and never when it changed since the scan.
 */
async function correctState(
    device: Device,
    scan: Scan,
    published: ReadonlySet<string>
): Promise<Pick<PublicationReport, 'propertyRemoved' | 'propertySet' | 'warnings'>> {
    const propertyRemoved: string[] = []
    const propertySet: string[] = []
    const warnings: { path: string; message: string }[] = []
    for (const [path, note] of scan.notes) {
        const isPublished = published.has(path)
        // A canvas has no state property: the tool never writes into one (R129).
        if (isCanvasFile(path) || (isPublished ? note.stateIsSet : !note.namesState)) {
            continue
        }
        try {
            const text = await device.vault.read(path)
            if (text === undefined || contentHash(text) !== note.textHash) {
                warnings.push({ path, message: CHANGED_DURING_RUN })
                continue
            }
            const write = await writeState(device, path, text, isPublished)
            if (write.outcome === 'written') {
                ;(isPublished ? propertySet : propertyRemoved).push(path)
            } else if (write.outcome === 'left') {
                warnings.push({ path, message: write.warning })
            }
        } catch (error) {
            warnings.push({
                path,
                message: `the ${STATE_PROPERTY} property could not be corrected: ${messageOf(error)}`
            })
        }
    }
    return { propertyRemoved, propertySet, warnings }
}

/**
 * What `writeState` did with a note: written, unchanged (its text is already
 * the wanted text, so it is not written), or left with the warning that says why.
 */
type StateWrite =
    | { readonly outcome: 'written' }
    | { readonly outcome: 'unchanged' }
    | { readonly outcome: 'left'; readonly warning: string }

/** Sets the state property of a note to true, or removes it. It throws when the write fails. */
async function writeState(
    device: Device,
    path: string,
    text: string,
    isPublished: boolean
): Promise<StateWrite> {
    // A new line below a line in the flow form of YAML (`{ }`, `[ ]`) is not
    // valid YAML. The note stays as the author wrote it.
    if (hasFlowProperties(text)) {
        return {
            outcome: 'left',
            warning: `the properties of the note are in the flow form of YAML ({ } or [ ]), and the tool does not write into that form: correct the ${STATE_PROPERTY} property by hand`
        }
    }
    const wanted = isPublished
        ? setProperty(text, STATE_PROPERTY, 'true')
        : removeProperty(text, STATE_PROPERTY)
    // A note whose text would not change is not written (issue 239): a write
    // of the same text is still a change for Obsidian and for its plugins.
    if (wanted === text) {
        return { outcome: 'unchanged' }
    }
    // The write must not change what the guard reads. In an odd form of the
    // properties, a line of the ignore property can belong to the state
    // property, or the new lines can close properties that were open. Such a
    // note is never written.
    if (namesInProperties(wanted, IGNORE_PROPERTY) !== namesInProperties(text, IGNORE_PROPERTY)) {
        return {
            outcome: 'left',
            warning: `the ${STATE_PROPERTY} property cannot be corrected with no change to what the ignore property says: correct it by hand`
        }
    }
    if (!(await device.vault.write(path, wanted, text))) {
        return { outcome: 'left', warning: CHANGED_DURING_RUN }
    }
    return { outcome: 'written' }
}

/**
 * The keys of the files of the attachment storage that the published notes of
 * a manifest use. An attachment whose file is under a guard now is used by no
 * note, also when an entry that the plan held still lists it.
 */
async function usedKeys(
    manifest: ReadonlyMap<string, ManifestEntry>,
    isGuarded: Scan['isGuardedFile'],
    keepsGuarded: KeepsGuarded = NEVER_KEEPS
): Promise<Set<string>> {
    const keys = new Set<string>()
    for (const [path, entry] of manifest) {
        if (entry.state === 'published') {
            for (const attachment of entry.attachments) {
                if (keepsGuarded(path) || !(await isGuarded(attachment.path, attachment.hash))) {
                    keys.add(keyOf(attachment.hash))
                }
            }
        }
    }
    return keys
}

/**
 * The two files of a note in the content store: its cleaned note and its
 * manifest entry. A forced removal and a takedown remove both (PUB-84).
 */
function filesOfNote(path: string, id: string): readonly [string, string] {
    return [contentFileOf(path), manifestFile(id)]
}

/**
 * The id of the gone entry of a takedown (issue 224): from the path, the
 * time of the takedown and a word that no id of a publication holds, so it
 * is never the id of the entry before, also when the takedown runs at the
 * time of the first publication. The deploy then sees that entry leave and
 * deletes its files at once.
 */
function goneId(path: string, time: string): string {
    return sha256Hex(`${path}\n${time}\ntakedown`).slice(0, 16)
}

/**
 * The entry that a removal leaves for a note (issue 224, R65): its paths
 * only, so that its addresses answer the gone page, with no alias, no link,
 * no attachment, no note type, no original and no fingerprint.
 */
function goneEntry(entry: ManifestEntry, id: string): ManifestEntry {
    return {
        ...(entry.aliases === undefined ? {} : { aliases: [] }),
        attachments: [],
        cleanedHash: entry.cleanedHash,
        cleaningVersion: entry.cleaningVersion,
        firstPublished: entry.firstPublished,
        formerPaths: entry.formerPaths,
        id,
        lastPublished: entry.lastPublished,
        links: [],
        path: entry.path,
        sourceHash: entry.sourceHash,
        state: 'unpublished'
    }
}

/**
 * The keys of the attachments of the published entries of a manifest, with
 * no guard check: a takedown reads no file of the vault.
 */
function publishedKeys(manifest: ReadonlyMap<string, ManifestEntry>): Set<string> {
    const keys = new Set<string>()
    for (const entry of manifest.values()) {
        if (entry.state === 'published') {
            for (const attachment of entry.attachments) {
                keys.add(keyOf(attachment.hash))
            }
        }
    }
    return keys
}

/** The form of the name of a file of the attachment storage: a key, or a key that is being written. */
const STORAGE_NAME = /^(?:[0-9a-f]{64}|\.[0-9a-f]{64}\.part)$/

/**
 * The files that macOS and Windows put into a folder by themselves: a cleanup
 * leaves them with no warning (decision of the author R82). Only these exact
 * names: any other name that is not a key still gives a warning.
 */
const SYSTEM_FILES: ReadonlySet<string> = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])

/** The uploads of one publication to the attachment storage (PUB-39). */
class Uploads {
    readonly #device: Device
    #present: Set<string> | undefined
    /** The keys that this run uploaded, in the order of the uploads. */
    readonly uploaded: string[] = []

    constructor(device: Device) {
        this.#device = device
    }

    /**
     * Uploads each attachment whose key the storage does not have yet. The
     * bytes are read from the vault again, and must have the hash of the
     * record: a file that changed since the plan is not uploaded.
     */
    async upload(attachments: readonly Attachment[]): Promise<void> {
        for (const attachment of attachments) {
            const key = keyOf(attachment.hash)
            // The storage is listed one time, before the first upload: a
            // publication with no upload, a takedown for example, never
            // needs the storage.
            this.#present ??= new Set(await this.#device.attachments.list())
            const present = this.#present
            if (present.has(key)) {
                continue
            }
            // A file of another size, or above the size limit, is not read (issue 72).
            const sized =
                attachment.size <= MAX_ATTACHMENT_SIZE &&
                (await this.#device.vault.size(attachment.path)) === attachment.size
            const bytes = sized ? await this.#device.vault.readBytes(attachment.path) : undefined
            if (bytes === undefined || bytesHash(bytes) !== attachment.hash) {
                throw new Error(
                    `the file "${attachment.path}" changed since the plan, and it is not uploaded`
                )
            }
            await this.#device.attachments.put(key, bytes)
            present.add(key)
            this.uploaded.push(key)
        }
    }

    /**
     * Deletes the uploads of this run that no published entry of the manifest
     * lists (PUB-93). Every upload is tried. The result is the keys that
     * could not be deleted.
     */
    async takeBack(
        manifest: ReadonlyMap<string, ManifestEntry>,
        isGuarded: Scan['isGuardedFile']
    ): Promise<string[]> {
        const used = await usedKeys(manifest, isGuarded)
        const stayed: string[] = []
        for (const key of this.uploaded) {
            if (used.has(key)) {
                continue
            }
            try {
                await this.#device.attachments.remove(key)
            } catch {
                stayed.push(key)
            }
        }
        return stayed
    }
}

/**
 * True when a cleanup counts as used the files under a guard that the
 * published entry at this path lists (rule 10 of "The edits of the
 * guards"): a run of an agent face never deletes such a file unless its
 * `accept` names the entry.
 */
type KeepsGuarded = (path: string) => boolean

/** The cleanup of a run of the face plugin: a file under a guard counts for no note. */
const NEVER_KEEPS: KeepsGuarded = () => false

/**
 * The text of `withdrawn.json` after a publication whose manifest is
 * `after`, or `undefined` for no file (issue 120, rule 8 of a publication):
 * the earlier withdrawn keys and the keys that the guards withdraw from the
 * manifest before and after the run, less the keys that a published entry
 * after the run lists from a file under no guard. The guard alone decides
 * (decision of the author of 2026-11-26): a run of an agent face keeps such
 * a file in the folder of its device (rule 10), but its key is withdrawn
 * all the same, so it leaves the object storage of the host.
 */
async function withdrawnAfter(
    device: Device,
    scan: Scan,
    after: ReadonlyMap<string, ManifestEntry>
): Promise<string | undefined> {
    const guarded = async (manifest: ReadonlyMap<string, ManifestEntry>): Promise<string[]> => {
        const used = await usedKeys(manifest, scan.isGuardedFile)
        return [...publishedKeys(manifest)].filter((key) => !used.has(key))
    }
    return withdrawnText(
        withdrawnKeys({
            earlier: parseWithdrawn(await device.store.read(WITHDRAWN_FILE)),
            guardedBefore: await guarded(scan.manifest),
            guardedAfter: await guarded(after),
            usedAfter: await usedKeys(after, scan.isGuardedFile)
        })
    )
}

/** What the cleanups of a run keep (rule 10): for an agent face, the guarded files of every entry that `accept` does not name. */
function keepsGuardedFor(face: Face, selection: NormalSelection): KeepsGuarded {
    if (face === 'plugin') {
        return NEVER_KEEPS
    }
    const accepted = new Set(selection.accept)
    return (path) => !accepted.has(path)
}

/**
 * Cleans the attachment storage: every file whose name is not the key of an
 * attachment of a published entry goes (PUB-82, PUB-84, PUB-93). It reads no
 * file of the storage. A name that is not in the form of a key is not a file
 * of the storage: it stays, with a warning, so a folder given by mistake
 * loses no file. A deletion that fails gives a warning, and the next
 * publication tries again.
 */
async function cleanStorage(
    device: Device,
    manifest: ReadonlyMap<string, ManifestEntry>,
    isGuarded: Scan['isGuardedFile'],
    keepsGuarded: KeepsGuarded = NEVER_KEEPS
): Promise<{
    readonly deleted: string[]
    readonly uploaded: string[]
    readonly warnings: { path: string; message: string }[]
}> {
    const unused = await deleteUnused(device, await usedKeys(manifest, isGuarded, keepsGuarded))
    if (unused.names === undefined) {
        return { deleted: unused.deleted, uploaded: [], warnings: unused.warnings }
    }
    const repaired = await repairStorage(device, manifest, isGuarded, new Set(unused.names))
    return {
        deleted: unused.deleted,
        uploaded: repaired.uploaded,
        warnings: [...unused.warnings, ...repaired.warnings]
    }
}

/**
 * Deletes every file of the attachment storage whose name is a key, or a key
 * that is being written, and is not one of the used keys. A name that is not
 * in the form of a key stays, with a warning. The result has the names of the
 * storage, or `undefined` when it could not be listed.
 */
async function deleteUnused(
    device: Device,
    used: ReadonlySet<string>
): Promise<{
    readonly deleted: string[]
    readonly names: readonly string[] | undefined
    readonly warnings: { path: string; message: string }[]
}> {
    const deleted: string[] = []
    const warnings: { path: string; message: string }[] = []
    let names: string[]
    try {
        names = await device.attachments.list()
    } catch (error) {
        warnings.push({
            path: '',
            message: `the attachment storage could not be listed, and it is cleaned at the next publication: ${messageOf(error)}`
        })
        return { deleted, names: undefined, warnings }
    }
    for (const name of sortByCodePoint(names)) {
        if (used.has(name) || SYSTEM_FILES.has(name)) {
            continue
        }
        if (!STORAGE_NAME.test(name)) {
            warnings.push({
                path: name,
                message:
                    'the attachment storage holds a file whose name is not a key, and the tool leaves it: is the folder of the storage the right one?'
            })
            continue
        }
        try {
            if (await device.attachments.remove(name)) {
                deleted.push(name)
            }
        } catch (error) {
            warnings.push({
                path: name,
                message: `the file could not be deleted from the attachment storage, and the next publication tries again: ${messageOf(error)}`
            })
        }
    }
    return { deleted, names, warnings }
}

/**
 * Uploads again every file that a published entry uses and that the storage
 * does not have (R46): the cleanup of another device can delete an upload
 * that this device made before its push. The bytes come from the vault path
 * of an attachment with that key, and must have its hash. The attachments are
 * tried in the order of the paths of the notes, then in the order of each
 * list. A file under a guard now is never uploaded again.
 */
async function repairStorage(
    device: Device,
    manifest: ReadonlyMap<string, ManifestEntry>,
    isGuarded: Scan['isGuardedFile'],
    present: ReadonlySet<string>
): Promise<{
    readonly uploaded: string[]
    readonly warnings: { path: string; message: string }[]
}> {
    const wanted = new Map<string, Attachment[]>()
    const entries = [...manifest].sort(([one], [two]) => compareCodePoints(one, two))
    for (const [, entry] of entries) {
        if (entry.state !== 'published') {
            continue
        }
        for (const attachment of entry.attachments) {
            const key = keyOf(attachment.hash)
            if (present.has(key) || (await isGuarded(attachment.path, attachment.hash))) {
                continue
            }
            wanted.set(key, [...(wanted.get(key) ?? []), attachment])
        }
    }
    const uploaded: string[] = []
    const warnings: { path: string; message: string }[] = []
    for (const key of sortByCodePoint([...wanted.keys()])) {
        const attachments = wanted.get(key) ?? []
        let found: { path: string; bytes: Uint8Array } | undefined
        for (const attachment of attachments) {
            let bytes: Uint8Array | undefined
            try {
                // A file of another size, or above the size limit, is not read (issue 72).
                if (
                    attachment.size <= MAX_ATTACHMENT_SIZE &&
                    (await device.vault.size(attachment.path)) === attachment.size
                ) {
                    bytes = await device.vault.readBytes(attachment.path)
                }
            } catch {
                bytes = undefined
            }
            if (bytes !== undefined && bytesHash(bytes) === attachment.hash) {
                found = { path: attachment.path, bytes }
                break
            }
        }
        if (found === undefined) {
            warnings.push({
                path: attachments[0]?.path ?? '',
                message:
                    'the file is missing from the attachment storage, and the vault does not have its bytes any more: its note shows it as missing until its next update'
            })
            continue
        }
        try {
            await device.attachments.put(key, found.bytes)
            uploaded.push(key)
            warnings.push({
                path: found.path,
                message:
                    'the file was missing from the attachment storage (the cleanup of another device can delete it), and it is uploaded again'
            })
        } catch (error) {
            warnings.push({
                path: found.path,
                message: `the file is missing from the attachment storage, and it could not be uploaded again: ${messageOf(error)}`
            })
        }
    }
    return { uploaded, warnings }
}

/** A stored cleaned canvas that a run rewrites, with its entry (section "The stored canvases after a removal"). */
interface CanvasRewrite {
    readonly path: string
    readonly entry: ManifestEntry
    readonly cleaned: string
}

/**
 * The stored cleaned canvases that a run rewrites: each published canvas of
 * the manifest that the run does not write or remove, whose stored text has a
 * file card that is gone. It reads the store alone, never the vault. Each
 * withheld file leaves the `links` and the `attachments` of the entry.
 */
async function canvasRewrites(
    device: Device,
    manifest: ReadonlyMap<string, ManifestEntry>,
    skip: ReadonlySet<string>,
    storedAt: (path: string) => string,
    gone: (file: string, entry: ManifestEntry) => Promise<boolean>
): Promise<CanvasRewrite[]> {
    const rewrites: CanvasRewrite[] = []
    for (const path of sortByCodePoint([...manifest.keys()])) {
        const entry = manifest.get(path)
        if (entry?.state !== 'published' || !isCanvasFile(path) || skip.has(path)) {
            continue
        }
        const stored = await device.store.read(storedAt(path))
        if (stored === undefined) {
            continue
        }
        const goneFiles = new Set<string>()
        for (const file of storedFiles(stored)) {
            if (await gone(file, entry)) {
                goneFiles.add(file)
            }
        }
        const rewrite = withoutGoneCards(stored, (file) => goneFiles.has(file))
        if (rewrite === undefined) {
            continue
        }
        const left = new Set(rewrite.files)
        rewrites.push({
            path,
            cleaned: rewrite.cleaned,
            entry: {
                ...entry,
                attachments: entry.attachments.filter((item) => !left.has(item.link)),
                cleanedHash: contentHash(rewrite.cleaned),
                links: entry.links.filter((item) => !left.has(item.link))
            }
        })
    }
    return rewrites
}

/** The `file` of each file card of a stored cleaned canvas. */
function storedFiles(stored: string): string[] {
    const files = new Set<string>()
    withoutGoneCards(stored, (file) => {
        files.add(file)
        return false
    })
    return [...files]
}

/**
 * The rewrites of the stored canvases of a publication: a card is gone when
 * its note or canvas is not published after the plan, or when the entry lists
 * its file as an attachment that is under a guard now.
 */
async function publicationRewrites(device: Device, computed: Computed): Promise<CanvasRewrite[]> {
    const { scan, plan: lists } = computed
    const leaving = new Set([...lists.remove, ...lists.forcedRemove])
    const publishedAfter = new Set([
        ...[...scan.manifest]
            .filter(([path, entry]) => entry.state === 'published' && !leaving.has(path))
            .map(([path]) => path),
        ...lists.publish
    ])
    // A canvas that a move of a journal took is still at its old path in the copy.
    const movedFrom = new Map(lists.move.map((move) => [move.to, move.from]))
    return await canvasRewrites(
        device,
        scan.manifest,
        new Set([...lists.publish, ...lists.update, ...leaving]),
        (path) => contentFileOf(movedFrom.get(path) ?? path),
        goneCard(scan, publishedAfter)
    )
}

/**
 * The rule of a gone card in a publication (rule 2 of "The stored canvases
 * after a removal"): a note or a canvas that is not published, or a file that
 * the entry lists as an attachment that is under a guard now.
 */
function goneCard(
    scan: Scan,
    published: ReadonlySet<string>
): (file: string, entry: ManifestEntry) => Promise<boolean> {
    return async (file, entry) => {
        if (file.endsWith('.md') || isCanvasFile(file)) {
            return !published.has(file)
        }
        for (const item of entry.attachments) {
            if (item.link === file && (await scan.isGuardedFile(item.path, item.hash))) {
                return true
            }
        }
        return false
    }
}

/**
 * Every path of the content store that the publication of a plan can write or
 * remove: the cleaned note and the manifest entry of each of its notes.
 */
function storePathsOf(
    plan: PublicationPlan,
    scan: Scan,
    time: string,
    configurationHash: string,
    moved: MovedConfiguration | undefined
): string[] {
    const paths = new Set<string>()
    // The rename journals moved an entry of the ignored paths (R129), or a
    // folder of the deny list (R173).
    if (moved !== undefined) {
        paths.add(CONFIGURATION_FILE)
    }
    // The entry of a move of a journal is at its new path in the scan, and
    // the entry of a pairing is still at its old path.
    const ids = new Map([...scan.manifest].map(([path, entry]) => [path, entry.id]))
    const journalMoves = new Set(scan.queue.renamed.map((move) => `${move.from}\n${move.to}`))
    for (const { from, to } of plan.move) {
        const id = journalMoves.has(`${from}\n${to}`) ? ids.get(to) : ids.get(from)
        if (id !== undefined) {
            ids.set(to, id)
            for (const file of [...filesOfNote(from, id), contentFileOf(to)]) {
                paths.add(file)
            }
        }
    }
    for (const path of [...plan.forcedRemove, ...plan.publish, ...plan.update, ...plan.remove]) {
        for (const file of filesOfNote(path, ids.get(path) ?? noteId(path, time))) {
            paths.add(file)
        }
    }
    for (const entry of [...scan.displaced, ...scan.released]) {
        paths.add(manifestFile(entry.id))
    }
    if (scan.journals.read) {
        paths.add(RENAMES_FILE)
    }
    // The publication marks the events of the plan as shown (R69), keeps
    // the hash of the configuration (issue 108), and logs the folders that
    // the journals added to the deny list (R173).
    if (
        (moved?.denied.length ?? 0) > 0 ||
        logAfterPublication(scan.edits, plan.edits.length, configurationHash, paths.size > 0) !==
            undefined
    ) {
        paths.add(EDITS_FILE)
    }
    return sortByCodePoint([...paths])
}

/** The configuration that a publication writes after the moves of the rename journals. */
interface MovedConfiguration {
    /** The text of `configuration.json`. */
    readonly text: string
    /** The folders that the moves added at the end of the deny list, each with an applied `deny` (R173). */
    readonly denied: readonly string[]
}

/**
 * The configuration that a publication writes when the new lines of the
 * rename journals moved an entry of the ignored paths (section "The ignored
 * paths and the rename journal", R129), or when the journals moved a folder
 * of the deny list (PUB-91, R173): the lists after the moves, every other
 * key kept. `undefined` when no list moved.
 */
async function movedConfiguration(
    device: Device,
    scan: Scan
): Promise<MovedConfiguration | undefined> {
    const before = scan.configuration.ignoredPaths
    const after = scan.ignoredPaths
    const ignoredMoved =
        after.length !== before.length || after.some((path, index) => path !== before[index])
    const file = await configurationText(device)
    // The deny list of the run is the list of the file with the new paths at its end.
    const listed = new Set(parseConfiguration(file).denyList)
    const denied = scan.configuration.denyList.filter((folder) => !listed.has(folder))
    if (!ignoredMoved && denied.length === 0) {
        return undefined
    }
    const ignored = ignoredMoved ? configurationWith(file, 'ignoredPaths', after) : file
    return {
        text:
            denied.length > 0
                ? configurationWith(ignored, 'denyList', scan.configuration.denyList)
                : ignored,
        denied
    }
}

/** What the writes of a plan did. */
interface Written {
    readonly report: Omit<
        PublicationReport,
        | 'attachmentsDeleted'
        | 'attachmentsRemoved'
        | 'attachmentsUploaded'
        | 'propertyRemoved'
        | 'propertySet'
        | 'warnings'
    >
    /** The paths of the content store that changed. */
    readonly written: readonly string[]
    /** The manifest after the writes, by the vault path of each note. */
    readonly manifest: ReadonlyMap<string, ManifestEntry>
}

/** The files of one note to write or to remove, and its entry after the write. */
interface Unit {
    readonly files: readonly StoreFile[]
    readonly entry: ManifestEntry
    /** The attachments to upload before the files are written. */
    readonly attachments: readonly Attachment[]
}

/**
 * Writes the files of a plan into the copy, and commits and pushes them. The
 * moves and the forced removals come first: when one fails, the whole publication stops. A
 * note whose uploads or files fail is left out and reported (PUB-26).
 */
async function writeAll(
    device: Device,
    journal: Backup,
    uploads: Uploads,
    computed: Computed,
    run: Run & {
        /** The id of the plan, for the message of the commit. */
        readonly plan: string
        /** Throws when the lock of the run is not its own any more. */
        readonly ownLock: () => Promise<void>
        /** The checks of the originals of the notes of the plan (PUB-100). */
        readonly originals: ReadonlyMap<string, CheckResult>
        /** The stored canvases that the run rewrites. */
        readonly rewrites: readonly CanvasRewrite[]
        /** The configuration with the lists after the moves, when they moved (R129, R173). */
        readonly configuration: MovedConfiguration | undefined
        /** The text of the vault statistics to seal, or `undefined` (issue 58). */
        readonly stats: string | undefined
    }
): Promise<Written> {
    const { scan, texts } = computed
    const lists = computed.plan
    const written: string[] = []
    const manifest = new Map(scan.manifest)
    // The moves come first (R66): the published version moves as it is, and a
    // move that fails stops the whole publication, as a forced removal does.
    // A forced removal can take the new path of a move.
    // The entry of a move of a journal is at its new path in the scan, and
    // the entry of a pairing is still at its old path.
    const journalMoves = new Set(scan.queue.renamed.map((move) => `${move.from}\n${move.to}`))
    const removing = new Set([...lists.remove, ...lists.forcedRemove])
    const targets = new Set<string>()
    // In three phases, so that a move into a path that another move leaves,
    // and a swap, lose no text: every old text is read first, then the old
    // files that no move writes again are removed, then the new files are
    // written.
    const steps: { move: Move; entry: ManifestEntry; text: string | undefined }[] = []
    const fail = (move: Move, error: unknown): Stop =>
        new Stop(
            `the note "${move.from}" could not be moved to "${move.to}" in the content store: ${messageOf(error)}`,
            { cause: error }
        )
    for (const move of lists.move) {
        try {
            let entry: ManifestEntry | undefined
            if (journalMoves.has(`${move.from}\n${move.to}`)) {
                entry = manifest.get(move.to)
            } else {
                const before = manifest.get(move.from)
                entry = before === undefined ? undefined : movedEntry(before, move.to, run.time)
                manifest.delete(move.from)
            }
            if (entry === undefined) {
                throw new Error('the note has no manifest entry')
            }
            manifest.set(move.to, entry)
            targets.add(move.to)
            let text: string | undefined
            if (entry.state === 'published') {
                const from = contentFileOf(move.from)
                text = await device.store.read(from)
                if (text === undefined) {
                    throw new Error(`the copy has no ${from}`)
                }
            }
            steps.push({ move, entry, text })
        } catch (error) {
            throw fail(move, error)
        }
    }
    const rewritten = new Set(
        steps
            .filter((step) => step.text !== undefined && !removing.has(step.move.to))
            .map((step) => step.move.to)
    )
    for (const { move, text } of steps) {
        try {
            if (text !== undefined && !rewritten.has(move.from)) {
                const from = contentFileOf(move.from)
                if (await journal.apply({ path: from, text: undefined })) {
                    written.push(from)
                }
            }
        } catch (error) {
            throw fail(move, error)
        }
    }
    for (const { move, entry, text } of steps) {
        try {
            const files: StoreFile[] = [
                { path: manifestFile(entry.id), text: toCanonicalJson(entry) }
            ]
            if (text !== undefined && !removing.has(move.to)) {
                files.push({ path: contentFileOf(move.to), text })
            }
            for (const file of files) {
                if (await journal.apply(file)) {
                    written.push(file.path)
                }
            }
        } catch (error) {
            throw fail(move, error)
        }
    }
    // An unpublished entry whose path a move took leaves the manifest with the
    // move (rule 6 of the moves): its note has no cleaned note in the store.
    for (const entry of scan.displaced) {
        try {
            if (await journal.apply({ path: manifestFile(entry.id), text: undefined })) {
                written.push(manifestFile(entry.id))
            }
        } catch (error) {
            throw new Stop(
                `the entry of the unpublished note "${entry.path}" could not leave the manifest: ${messageOf(error)}`,
                { cause: error }
            )
        }
    }
    // An entry whose held update ended is written without its mark (issue 106).
    for (const entry of scan.released) {
        try {
            const file = { path: manifestFile(entry.id), text: toCanonicalJson(entry) }
            if (await journal.apply(file)) {
                written.push(file.path)
            }
        } catch (error) {
            throw new Stop(
                `the entry of the note "${entry.path}" could not be written without its held update: ${messageOf(error)}`,
                { cause: error }
            )
        }
    }
    // Then the forced removals, which follow the takedown rule: the
    // note leaves the manifest (PUB-21, PUB-84). When one fails, the whole
    // publication stops: no note is published while a note under a guard
    // stays live.
    for (const path of lists.forcedRemove) {
        try {
            const entry = manifest.get(path)
            if (entry === undefined) {
                throw new Error('the note has no manifest entry')
            }
            for (const file of filesOfNote(path, entry.id)) {
                if (await journal.apply({ path: file, text: undefined })) {
                    written.push(file)
                }
            }
            manifest.delete(path)
        } catch (error) {
            throw new Stop(
                `a guard excludes "${path}", and it could not be removed from the content store: ${messageOf(error)}`,
                { cause: error }
            )
        }
    }
    // The stored canvases that showed a note or a file that the run takes
    // away: they fail as a forced removal does (business rule 4).
    const rewriteCanvases = async (rewrites: readonly CanvasRewrite[]): Promise<void> => {
        for (const rewrite of rewrites) {
            try {
                for (const file of [
                    { path: contentFileOf(rewrite.path), text: rewrite.cleaned },
                    { path: manifestFile(rewrite.entry.id), text: toCanonicalJson(rewrite.entry) }
                ]) {
                    if (await journal.apply(file)) {
                        written.push(file.path)
                    }
                }
                manifest.set(rewrite.path, rewrite.entry)
            } catch (error) {
                throw new Stop(
                    `the canvas "${rewrite.path}" could not withhold a card of a note that leaves: ${messageOf(error)}`,
                    { cause: error }
                )
            }
        }
    }
    await rewriteCanvases(run.rewrites)
    const failed: { path: string; reason: string }[] = []
    const done = { published: [] as string[], updated: [] as string[], removed: [] as string[] }
    const apply = async (path: string, list: string[], unit: () => Unit): Promise<void> => {
        try {
            const { files, entry, attachments } = unit()
            // The uploads come first: a note whose file is not in the storage is never published.
            await uploads.upload(attachments)
            written.push(...(await applyUnit(journal, files)))
            manifest.set(path, entry)
            list.push(path)
        } catch (error) {
            if (error instanceof Stop) {
                throw error
            }
            // The move of the note already changed its files (rule 4 of a publication).
            if (targets.has(path)) {
                throw new Stop(
                    `the note "${path}" moved, and its update failed: ${messageOf(error)}`,
                    { cause: error }
                )
            }
            // A failure of one note leaves that note out (PUB-26).
            failed.push({ path, reason: messageOf(error) })
        }
    }
    const noteUnit = (path: string): Unit => {
        const noteTexts = texts.get(path)
        if (noteTexts === undefined) {
            throw new Error('the plan has no text for the note')
        }
        const checked = run.originals.get(path)
        const original =
            checked !== undefined && 'original' in checked ? checked.original : undefined
        const entry = entryOf(path, noteTexts, manifest.get(path), run.time, original)
        return {
            files: [
                { path: contentFileOf(path), text: noteTexts.cleaned },
                { path: manifestFile(entry.id), text: toCanonicalJson(entry) }
            ],
            entry,
            attachments: noteTexts.attachments
        }
    }
    for (const path of lists.publish) {
        await apply(path, done.published, () => noteUnit(path))
    }
    for (const path of lists.update) {
        await apply(path, done.updated, () => noteUnit(path))
    }
    for (const path of lists.remove) {
        await apply(path, done.removed, () => {
            const entry = manifest.get(path)
            if (entry === undefined) {
                throw new Error('the note has no manifest entry')
            }
            // An unpublished entry keeps the paths of the note only, with its
            // id and a held update (issue 224): no alias, link, attachment,
            // note type, original or fingerprint.
            const unpublished: ManifestEntry = {
                ...goneEntry(entry, entry.id),
                ...(entry.updateHeld === true ? { updateHeld: true } : {})
            }
            return {
                files: [
                    { path: contentFileOf(path), text: undefined },
                    { path: manifestFile(entry.id), text: toCanonicalJson(unpublished) }
                ],
                entry: unpublished,
                attachments: []
            }
        })
    }

    // A note or a canvas that the run left out is not published after it:
    // every stored canvas is read again, also one that the run wrote (rule 5
    // of "The stored canvases after a removal", issue 163).
    if (failed.length > 0) {
        const publishedNow = new Set(
            [...manifest].filter(([, entry]) => entry.state === 'published').map(([path]) => path)
        )
        await rewriteCanvases(
            await canvasRewrites(
                device,
                manifest,
                new Set(),
                contentFileOf,
                goneCard(scan, publishedNow)
            )
        )
    }

    // The read marker of the journals goes with the same commit (R66).
    if (scan.journals.read) {
        if (
            await journal.apply({
                path: RENAMES_FILE,
                text: toCanonicalJson(scan.journals.markers)
            })
        ) {
            written.push(RENAMES_FILE)
        }
    }
    // The ignored paths and the folders of the deny list that the journals
    // moved, in the same commit (R129, R173): a rename never takes a canvas
    // or a folder out of its guard.
    if (
        run.configuration !== undefined &&
        (await journal.apply({ path: CONFIGURATION_FILE, text: run.configuration.text }))
    ) {
        written.push(CONFIGURATION_FILE)
    }
    // The events that the plan showed are marked as shown, in the same
    // commit, so the next plan shows only the newer ones (R69), and the hash
    // of the configuration is kept, so the next plan shows a change by hand
    // (issue 108).
    const log = publicationLog(
        scan.edits,
        lists.edits.length,
        run.configuration === undefined
            ? computed.configurationHash
            : contentHash(run.configuration.text),
        written.length > 0,
        (run.configuration?.denied ?? []).map((path) =>
            makeEvent({
                action: 'deny',
                device: run.device,
                face: run.face,
                path,
                state: 'applied',
                time: run.time
            })
        )
    )
    if (log !== undefined) {
        if (await journal.apply({ path: EDITS_FILE, text: editsText(log) })) {
            written.push(EDITS_FILE)
        }
    }
    // The keys that the guards withdrew, in the same commit (issue 120): every
    // deployment deletes them from the object storage of the host.
    const withdrawn = await withdrawnAfter(device, scan, manifest)
    if (await journal.apply({ path: WITHDRAWN_FILE, text: withdrawn })) {
        written.push(WITHDRAWN_FILE)
    }
    // The vault statistics, in the same sealed commit (issue 58, R166), only
    // with another change: the same text is no change.
    if (
        run.stats !== undefined &&
        written.length > 0 &&
        (await journal.apply({ path: STORE_STATS_FILE, text: run.stats }))
    ) {
        written.push(STORE_STATS_FILE)
    }
    const planned = new Set([...lists.update, ...lists.remove])
    const skipped = scan.queue.changed.filter((path) => !planned.has(path))
    // The notes of this run whose original is not verified (IDX-13).
    const originalsNotVerified: { path: string; reason: string }[] = []
    for (const path of sortByCodePoint([...done.published, ...done.updated])) {
        const checked = run.originals.get(path)
        if (checked !== undefined && 'reason' in checked) {
            originalsNotVerified.push({ path, reason: checked.reason })
        }
    }
    const report = {
        failed: failed.sort((one, two) => compareCodePoints(one.path, two.path)),
        forcedRemoved: lists.forcedRemove,
        moved: lists.move,
        originalsNotVerified,
        ...done,
        skipped
    }
    const outcome: Written = { report, written: [...new Set(written)], manifest }
    if (written.length > 0) {
        await run.ownLock()
        try {
            await device.store.commitAndPush(
                [
                    `Publish: ${String(done.published.length)} new, ${String(done.updated.length)} updated, ${String(done.removed.length)} removed, ${String(lists.forcedRemove.length)} forced, ${String(skipped.length)} skipped, ${String(lists.move.length)} moved`,
                    '',
                    `Device: ${run.device}`,
                    `Face: ${run.face}`,
                    // The recovery of a run that stopped halfway finds its commit by this line.
                    `Plan: ${run.plan}`
                ].join('\n'),
                outcome.written,
                await sealerOf(device)
            )
        } catch (error) {
            // What the commit holds goes with the error (issue 224): when
            // the push arrived, it is the report of the publication.
            throw error instanceof PushNotKnown ? new WrittenNotKnown(error, outcome) : error
        }
    }
    return outcome
}

/** A push with no known result, with what the commit of the publication holds (issue 224). */
class WrittenNotKnown extends PushNotKnown {
    constructor(
        cause: PushNotKnown,
        readonly outcome: Written
    ) {
        super(cause.message, { cause })
    }
}

/**
 * A publication whose push has no known result (issue 224). `report` is the
 * report of the commit that the run made, before the correction of the
 * property and the cleanup of the storage: when `settle` finds that the
 * commit arrived, they come from its result.
 */
export class PublicationNotKnown extends PushNotKnown {
    constructor(
        message: string,
        readonly report: PublicationReport,
        options: ErrorOptions
    ) {
        super(message, options)
    }
}

/**
 * Applies exactly one plan, by its id.
 *
 * It computes the record of the plan again: when the new record is not the
 * stored one, the plan is stale and nothing is published. The forced
 * removals come first: when one fails, nothing is published. Then the
 * attachments go to the attachment storage, and the cleaned notes and the
 * manifest entries go to the content store in one commit, which is pushed. A
 * note whose uploads or files fail is left out and reported. Only after the
 * push, the state property is corrected in the vault. Then every file of the
 * attachment storage that no published note uses is deleted.
 */
export async function publish(given: Device, id: string, run: Run): Promise<PublicationReport> {
    const device = forRun(given)
    checkRun(run)
    if (!PLAN_ID.test(id)) {
        throw new Error(`"${id}" is not the id of a plan: an id is 16 hexadecimal digits`)
    }
    const holder: LockHolder = {
        command: 'publish',
        device: run.device,
        face: run.face,
        time: run.time
    }
    return await withLock(device, holder, (ownLock) => apply(device, id, run, ownLock))
}

/** Checks what a face gives to a run: the time, the name of the device and the face. */
function checkRun(run: Run): void {
    if (!isCanonicalTime(run.time)) {
        throw new Error(
            `the time of the run must be a real date and time in UTC, to the second: "${run.time}" is not`
        )
    }
    if (!isOneLine(run.device)) {
        throw new Error('the name of the device must be one line of text')
    }
    if (!FACES.includes(run.face)) {
        throw new Error(`"${run.face}" is not a face of the tool`)
    }
}

/**
 * Unpublishes the named published notes in one step (PUB-80, R65): the plan
 * of the selection that removes them and holds every other changed note is
 * stored, then applied as `publish` applies a plan, with one lock of the
 * device for both. Only the named notes leave, with the forced removals that
 * every plan holds.
 */
export async function unpublish(
    given: Device,
    paths: readonly string[],
    run: Run,
    /** The forced removals and the notes of `guardedAttachments` that the author named (rule 10). */
    accept: readonly string[] = []
): Promise<PublicationReport> {
    const device = forRun(given)
    checkRun(run)
    if (paths.length === 0) {
        throw new Error('an unpublish names at least one note')
    }
    const remove = new Set(paths)
    const holder: LockHolder = {
        command: 'publish',
        device: run.device,
        face: run.face,
        time: run.time
    }
    return await withLock(device, holder, async (ownLock) => {
        // A publication that stopped halfway is put back first. When it
        // stopped after its push, the correction of the property is owed.
        const owed = (await recover(device, ownLock))?.step === 'correct'
        // One fetch and one scan: the plan is applied as it was computed, so
        // it cannot be stale.
        const computed = await recordFor(
            device,
            (scan) =>
                normalSelection({
                    accept,
                    include: [],
                    hold: scan.queue.changed.filter((path) => !remove.has(path)),
                    remove: [...remove]
                }),
            'must'
        )
        // Only the author lets an agent take an entry away (rule 10).
        refuseUnaccepted(computed.plan, computed.selection, run.face)
        const id = await store(device, computed)
        // An unpublish is no publication of the stats (issue 58).
        return await applyCurrent(device, id, run, ownLock, owed, computed, false)
    })
}

/**
 * Takes the named notes down at once (`documentation/Canonical Form.md`, "A
 * takedown"; PUB-81 to PUB-84, PUB-99, business rule 16): each note leaves
 * the content store with its manifest entry, in one commit that is pushed,
 * with no plan. Then the files of the attachment storage that no published
 * note uses go, and the state property leaves the notes. It reads no plan,
 * scans no vault and asks no Starter Kit, so nothing but the copy can stop it.
 */
export async function takedown(
    given: Device,
    paths: readonly string[],
    run: Run
): Promise<TakedownReport> {
    const device = forRun(given)
    checkRun(run)
    if (paths.length === 0) {
        throw new Error('a takedown names at least one note')
    }
    for (const path of paths) {
        if (!isVaultPath(path)) {
            throw new Error(`"${path}" is not a vault path`)
        }
    }
    const named = sortByCodePoint([...new Set(paths)])
    const holder: LockHolder = {
        command: 'takedown',
        device: run.device,
        face: run.face,
        time: run.time
    }
    return await withLock(device, holder, (ownLock) => takeDownLocked(device, named, run, ownLock))
}

/** The takedown of the named notes, with the lock of the device. */
/** The sealer of a takedown: only with a key and a state that is sealed, or a copy with no commit. */
async function takedownSealer(device: Device): Promise<Sealer | undefined> {
    const key = sealKeyOf(device.seal.environment(), await device.seal.envFile())
    if ('problem' in key || (await checkSeal(device.store.sealed, key.key)).status === 'differs') {
        return undefined
    }
    return (parents, files) => sealOf(key.key, parents, files)
}

async function takeDownLocked(
    device: Device,
    named: readonly string[],
    run: Run,
    ownLock: () => Promise<void>
): Promise<TakedownReport> {
    // A publication that stopped halfway is put back first. When it stopped
    // after its push, the correction of the property is owed: the next
    // publication makes it.
    const owed = (await recover(device, ownLock))?.step === 'correct'
    // The copy must follow the content store: an older manifest would miss a
    // note, and the push would be refused.
    refuseWhenBehind((await device.store.verify('must')).behind)
    // A takedown never waits for a confirmation of the state (R104), and seals
    // its commit only when the state before it was sealed.
    const sealer = await takedownSealer(device)
    const { entries: manifest, hash: manifestHash } = await readManifestWithHash(device.store)
    // First the files of the storage that no published note uses: a takedown
    // that stopped after its push left the files of its notes there, and its
    // notes have no entry any more, so this run stops below when it names
    // them again. No other run could clean the storage when no publication
    // can run (PUB-99).
    await ownLock()
    const early = await deleteUnused(device, publishedKeys(manifest))
    const unknown = named.find((path) => !manifest.has(path))
    if (unknown !== undefined) {
        throw new Error(
            `"${unknown}" is the path of no manifest entry, and a takedown needs the exact path that the manifest names. Nothing is taken down${nearPaths(unknown, manifest)}${await movesTo(device, unknown, manifest)}${cleanupLines(early)}`
        )
    }
    const entries = named.flatMap((path) => manifest.get(path) ?? [])
    // The id names the takedown in the journal and in the message of its
    // commit, so a recovery finds the commit. It is outside the parity rule.
    const id = sha256Hex(toCanonicalJson({ manifest: manifestHash, takedown: named })).slice(0, 16)
    // The stored canvases that show a note that is taken down withhold its
    // card in the same commit (section "The stored canvases after a removal").
    const takenDown = new Set(named)
    const rewrites = await canvasRewrites(device, manifest, takenDown, contentFileOf, (file) =>
        Promise.resolve(takenDown.has(file))
    )
    // Each note leaves a gone entry (issue 224, R65): its addresses answer
    // the gone page, and nothing else of it stays.
    const gone = entries.map((entry) => goneEntry(entry, goneId(entry.path, run.time)))
    const paths = sortByCodePoint([
        ...new Set([
            ...entries.flatMap((entry) => filesOfNote(entry.path, entry.id)),
            ...gone.map((entry) => manifestFile(entry.id)),
            ...rewrites.flatMap((rewrite) => [
                contentFileOf(rewrite.path),
                manifestFile(rewrite.entry.id)
            ])
        ])
    ])
    const head = await device.store.head()
    await ownLock()
    await device.local.saveJournal(
        journalText({ step: 'write', correctionOwed: owed, head, paths, plan: id })
    )
    const journal = new Backup(device.store)
    try {
        const written: string[] = []
        const rewritten = new Map<string, string>()
        for (const entry of gone) {
            rewritten.set(manifestFile(entry.id), toCanonicalJson(entry))
        }
        for (const rewrite of rewrites) {
            rewritten.set(contentFileOf(rewrite.path), rewrite.cleaned)
            rewritten.set(manifestFile(rewrite.entry.id), toCanonicalJson(rewrite.entry))
        }
        for (const path of paths) {
            if (await journal.apply({ path, text: rewritten.get(path) })) {
                written.push(path)
            }
        }
        await ownLock()
        const count = named.length === 1 ? '1 note' : `${String(named.length)} notes`
        await device.store.commitAndPush(
            [
                `Takedown: ${count}`,
                '',
                `Device: ${run.device}`,
                `Face: ${run.face}`,
                // The recovery of a run that stopped halfway finds its commit by this line.
                `Plan: ${id}`
            ].join('\n'),
            written,
            sealer
        )
    } catch (error) {
        // Another run took the copy: this run touches nothing of it any more.
        // A push whose result is not known keeps its commit and its journal:
        // the next run settles it (issue 224).
        if (error instanceof LockLost || error instanceof PushNotKnown) {
            throw error
        }
        const files = await putCopyBack(device, journal, head, async () => {
            if (owed) {
                await device.local.saveJournal(journalText({ step: 'correct' }))
            } else {
                await device.local.removeJournal()
            }
        })
        throw new Error(`${messageOf(error)}. Nothing is taken down, ${files}`, { cause: error })
    }
    // The push arrived. When another run took the copy, this run changes
    // nothing more: the other run owns the journal.
    await ownLock()
    await device.local.saveJournal(journalText({ step: 'correct' }))
    const after = new Map(manifest)
    for (const path of named) {
        after.delete(path)
    }
    // The files go first: they are public. No file of the vault is read, so a
    // file under a guard that a published entry lists waits for the cleanup of
    // the next publication.
    const storage = await deleteUnused(device, publishedKeys(after))
    // The two cleanups give the same warning for a name that is not a key:
    // it is written one time.
    const storageWarnings = mergeWarnings(early, storage)
    const property = await removeState(device, named)
    if (!owed) {
        await device.local.removeJournal()
    }
    return {
        attachmentsDeleted: sortByCodePoint([...early.deleted, ...storage.deleted]),
        propertyRemoved: property.propertyRemoved,
        storageWarnings: storageWarnings.sort(byPath),
        takenDown: named,
        warnings: property.warnings.sort(byPath)
    }
}

/** The order of warnings: by their paths, in the order of the code points. */
function byPath(one: { readonly path: string }, two: { readonly path: string }): number {
    return compareCodePoints(one.path, two.path)
}

/**
 * The warnings of the two cleanups of a takedown, each one time. A warning of
 * the first cleanup about a file that the second one deleted is left out.
 */
function mergeWarnings(
    early: { readonly warnings: readonly { path: string; message: string }[] },
    late: {
        readonly deleted: readonly string[]
        readonly warnings: readonly { path: string; message: string }[]
    }
): { path: string; message: string }[] {
    const deleted = new Set(late.deleted)
    const seen = new Set<string>()
    const merged: { path: string; message: string }[] = []
    for (const warning of [...early.warnings, ...late.warnings]) {
        // A name of the storage can hold a line break: a key of joined texts
        // could be the key of another warning.
        const key = JSON.stringify([warning.path, warning.message])
        if (!seen.has(key) && !deleted.has(warning.path)) {
            seen.add(key)
            merged.push(warning)
        }
    }
    return merged
}

/**
 * The characters that the refusal of a takedown removes at the two ends of a
 * named path before it looks for the paths near it: the code points of the
 * Unicode property White_Space, and U+FEFF. `trim()` is not used: it removes
 * U+FEFF and not U+0085, and `trim` of Rust does the opposite.
 */
const SPACES = new Set([
    0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004,
    0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff
])

/** The text without the characters of `SPACES` at its two ends. */
function withoutSpacesAtTheEnds(text: string): string {
    let start = 0
    let end = text.length
    // Each code point of the set is one unit of UTF-16.
    while (start < end && SPACES.has(text.charCodeAt(start))) start += 1
    while (end > start && SPACES.has(text.charCodeAt(end - 1))) end -= 1
    return text.slice(start, end)
}

/** The folded forms that a named path gives, also with the end `.md` added. */
function nearForms(path: string): Set<string> {
    const typed = withoutSpacesAtTheEnds(path)
    return new Set([foldedForm(typed), foldedForm(`${typed}.md`)])
}

/**
 * The paths of the manifest that a path names in another letter case or
 * Unicode form, or without its end `.md`, as the end of the message of a
 * refusal. The site resolves such an address to the note, so the refusal
 * must never read as "already gone". A folded form names one published note
 * at most (URL contract, rule 9), but unpublished entries can share it.
 */
function nearPaths(path: string, manifest: ReadonlyMap<string, ManifestEntry>): string {
    const forms = nearForms(path)
    const near = sortByCodePoint([...manifest.keys()].filter((key) => forms.has(foldedForm(key))))
    return near.length === 0
        ? ''
        : `. The manifest names: ${near.map((key) => `"${key}"`).join(', ')}`
}

/**
 * The moves of the new lines of the rename journals whose new path a path
 * names, also in another letter case or Unicode form or without its end
 * `.md`, as the end of the message of a refusal (issue 105): until a
 * publication applies the move, the manifest has the note at its old path.
 * A journal or a marker that cannot be read gives nothing: the refusal
 * stays a refusal.
 */
async function movesTo(
    device: Device,
    path: string,
    manifest: ReadonlyMap<string, ManifestEntry>
): Promise<string> {
    let positions: ReadonlyMap<string, string>
    try {
        const journals = await readJournals(
            device.renames,
            parseMarkers(await device.store.read(RENAMES_FILE))
        )
        positions = foldMoves(manifest.keys(), journals.lines).positions
    } catch {
        return ''
    }
    const forms = nearForms(path)
    const moves = sortByCodePoint([...positions.keys()])
        .map((from) => ({ from, to: positions.get(from) ?? from }))
        .filter(({ from, to }) => from !== to && forms.has(foldedForm(to)))
    return moves
        .map(
            ({ from, to }) =>
                `. A rename journal moves "${from}" to "${to}", and the next publication applies the move: until then, a takedown names "${from}"`
        )
        .join('')
}

/** The most lines of a list in the message of a refusal. */
const MOST_LINES = 20

/** What the first cleanup of a takedown did, as the end of the message of a refusal. */
function cleanupLines(early: {
    readonly deleted: readonly string[]
    readonly warnings: readonly { path: string; message: string }[]
}): string {
    const more = (count: number): string =>
        count > MOST_LINES ? `, and ${String(count - MOST_LINES)} more` : ''
    const deleted =
        early.deleted.length === 0
            ? ''
            : `\nThe takedown deleted ${String(early.deleted.length)} file(s) of the attachment storage that no published note uses: ${early.deleted.slice(0, MOST_LINES).join(', ')}${more(early.deleted.length)}`
    const warnings = warningLines(early.warnings.slice(0, MOST_LINES))
    const hidden =
        early.warnings.length > MOST_LINES
            ? `\n- and ${String(early.warnings.length - MOST_LINES)} more warnings`
            : ''
    return `${deleted}${warnings}${hidden}`
}

/**
 * Removes the state property of the notes that were taken down, when the
 * vault has them at exactly their paths. A note in a folder of the deny list
 * is never read or written. Without a configuration that can be read, no note
 * is written.
 */
async function removeState(
    device: Device,
    paths: readonly string[]
): Promise<{
    readonly propertyRemoved: string[]
    readonly warnings: { path: string; message: string }[]
}> {
    const propertyRemoved: string[] = []
    const warnings: { path: string; message: string }[] = []
    let configuration: Configuration
    try {
        configuration = parseConfiguration(await configurationText(device))
    } catch (error) {
        warnings.push({
            path: '',
            message: `the configuration of the content store cannot be read, so the ${STATE_PROPERTY} property of the notes that were taken down is not removed: remove it by hand (${messageOf(error)})`
        })
        return { propertyRemoved, warnings }
    }
    for (const path of paths) {
        // A canvas has no state property: the tool never writes into one (R129).
        // The tool never writes a file of the deny list; a name pattern (R175) guards like the ignore property.
        if (guardOfPath(path, configuration) === 'deny-list' || isCanvasFile(path)) {
            continue
        }
        try {
            const text = await device.vault.read(path)
            if (text === undefined || removeProperty(text, STATE_PROPERTY) === text) {
                continue
            }
            const write = await writeState(device, path, text, false)
            if (write.outcome === 'written') {
                propertyRemoved.push(path)
            } else if (write.outcome === 'left') {
                warnings.push({ path, message: write.warning })
            }
        } catch (error) {
            warnings.push({
                path,
                message: `the ${STATE_PROPERTY} property could not be removed: ${messageOf(error)}`
            })
        }
    }
    return { propertyRemoved, warnings }
}

/**
 * The warnings of a cleanup of the attachment storage, as the end of the
 * message of a refusal: nothing when there is none (issue 77).
 */
function warningLines(warnings: readonly { path: string; message: string }[]): string {
    if (warnings.length === 0) return ''
    // A line break of a name of the storage is written as \\n: one warning, one line.
    const lines = warnings.map(({ path, message }) =>
        path === '' ? `- ${message}` : `- ${path.replaceAll('\n', '\\n')}: ${message}`
    )
    return `\nThe cleanup of the attachment storage gave these warnings:\n${lines.join('\n')}`
}

/** The type of a note as a line of a refusal: its name, or `no type`. */
function typeText(noteType: NoteType | undefined): string {
    return noteType === undefined ? 'no type' : `"${noteType.name}"`
}

/** The note types of the notes of a record, by their paths. */
function recordTypes(record: string): Map<string, NoteType | undefined> {
    let parsed: unknown
    try {
        parsed = parseJson(record)
    } catch {
        parsed = undefined
    }
    const state = isRecord(parsed) ? parsed['state'] : undefined
    const notes = isRecord(state) && Array.isArray(state['notes']) ? state['notes'] : []
    const types = new Map<string, NoteType | undefined>()
    for (const note of notes) {
        if (isRecord(note) && typeof note['path'] === 'string') {
            const noteType = note['noteType']
            types.set(note['path'], isNoteType(noteType) ? noteType : undefined)
        }
    }
    return types
}

/**
 * The notes of both records whose note type is another one in the new record
 * (issue 96, R83): one line each, `- <path>: <type in the plan> in the plan,
 * <type now> now`, in the order of the records. A line break of a path is
 * written `\n`.
 */
function noteTypeChanges(stored: string, current: string): string[] {
    const before = recordTypes(stored)
    const lines: string[] = []
    for (const [path, now] of recordTypes(current)) {
        if (!before.has(path)) continue
        const was = before.get(path)
        if (sameNoteType(was, now)) continue
        const other =
            was !== undefined && now !== undefined && was.name === now.name
                ? ', with another display name, prefix or suffix'
                : ''
        lines.push(
            `- ${path.replaceAll('\n', '\\n')}: ${typeText(was)} in the plan, ${typeText(now)} now${other}`
        )
    }
    return lines
}

/**
 * The text of the vault statistics of the device (issue 58), or `undefined`:
 * a failure of the stats never stops a publication.
 */
async function statsOf(device: Device): Promise<string | undefined> {
    try {
        return await device.stats?.()
    } catch {
        return undefined
    }
}

/** The publication of a plan, with the lock of the device. */
async function apply(
    device: Device,
    id: string,
    run: Run,
    ownLock: () => Promise<void>
): Promise<PublicationReport> {
    // A publication that stopped halfway is put back first. When it stopped
    // after its push, the correction of the property is owed.
    const owed = (await recover(device, ownLock))?.step === 'correct'
    const record = await device.local.load(id)
    if (record === undefined) {
        throw new Error(`there is no plan with the id ${id} on this device`)
    }
    const selection = selectionOf(record, id)
    const current = await recordFor(device, () => selection, 'must')
    if (current.record !== record) {
        const { scan } = current
        // The run fetched and the copy follows the content store: the
        // storage can be cleaned, so a file that came under a guard leaves it
        // also when the plan is stale.
        // A run of an agent face keeps the guarded files of the entries
        // that its accept does not name (rule 10).
        const cleanup = await cleanStorage(
            device,
            scan.manifest,
            scan.isGuardedFile,
            keepsGuardedFor(run.face, selection)
        )
        const types = noteTypeChanges(record, current.record)
        throw new Error(
            types.length > 0
                ? `the plan ${id} is stale: the note type of a note of the plan changed since the plan was made. Make a new plan\n${types.join('\n')}\nOther changes can also make the plan stale.${warningLines(cleanup.warnings)}`
                : `the plan ${id} is stale: a note of the plan, the publication queue, a rename journal, the configuration or the content store changed. Make a new plan${warningLines(cleanup.warnings)}`
        )
    }
    // Only the author lets an agent take an entry away (rule 10).
    refuseUnaccepted(current.plan, selection, run.face)
    return await applyCurrent(device, id, run, ownLock, owed, current, true)
}

/**
 * The writes of a plan whose record was just computed, with the lock of the
 * device: the journal, the files, the commit and the push, the correction of
 * the property and the cleanup of the storage. `owed` is true when an earlier
 * publication still owes its correction. `withStats` is true for a
 * publication, which seals the vault statistics of the device (issue 58).
 */
async function applyCurrent(
    device: Device,
    id: string,
    run: Run,
    ownLock: () => Promise<void>,
    owed: boolean,
    current: Computed,
    withStats: boolean
): Promise<PublicationReport> {
    const { scan } = current
    // The journal comes before the first write into the copy: a run that
    // stops halfway is put back by the next one. A plan with no note still
    // writes the withdrawn keys when they change (issue 120).
    // The stored canvases that show a note or a file that the run takes away
    // (section "The stored canvases after a removal").
    const rewrites = await publicationRewrites(device, current)
    // Before the first write: a number of rule 8 stops it (R129).
    const configuration = await movedConfiguration(device, scan)
    const planned = sortByCodePoint([
        ...storePathsOf(
            current.plan,
            scan,
            run.time,
            configuration === undefined
                ? current.configurationHash
                : contentHash(configuration.text),
            configuration
        ),
        ...rewrites.flatMap((rewrite) => [
            contentFileOf(rewrite.path),
            manifestFile(rewrite.entry.id)
        ])
    ])
    const writes =
        planned.length > 0 ||
        (await withdrawnAfter(device, scan, scan.manifest)) !==
            (await device.store.read(WITHDRAWN_FILE))
            ? sortByCodePoint([...planned, WITHDRAWN_FILE])
            : planned
    // The vault statistics go with a commit that the run makes anyway, never
    // alone (issue 58, R166): read once, before the journal names the file.
    const stats = withStats && writes.length > 0 ? await statsOf(device) : undefined
    const paths = stats === undefined ? writes : sortByCodePoint([...writes, STORE_STATS_FILE])
    // The posts on the main site of the notes to publish and to update are
    // checked before the first write (PUB-100). A check never stops the
    // publication: a note without a verified post is noindex (IDX-13).
    const originals = await checkOriginals(
        device.mainSite,
        // A canvas has no original on the main site (R129).
        [...current.plan.publish, ...current.plan.update]
            .filter((path) => !isCanvasFile(path))
            .map((path) => {
                const noteTexts = current.texts.get(path)
                return {
                    path,
                    noteType: noteTexts?.noteType,
                    source: noteTexts?.source ?? ''
                }
            }),
        run.time
    )
    const head = await device.store.head()
    await ownLock()
    if (paths.length > 0) {
        await device.local.saveJournal(
            journalText({ step: 'write', correctionOwed: owed, head, paths, plan: id })
        )
    }
    /** The journal after the run: `correct` while a correction is owed, else none. */
    const settle = async (correct: boolean): Promise<void> => {
        if (correct) {
            await device.local.saveJournal(journalText({ step: 'correct' }))
        } else if (paths.length > 0) {
            await device.local.removeJournal()
        }
    }
    const journal = new Backup(device.store)
    const uploads = new Uploads(device)
    let outcome: Written
    try {
        outcome = await writeAll(device, journal, uploads, current, {
            ...run,
            plan: id,
            ownLock,
            originals,
            rewrites,
            configuration,
            stats
        })
    } catch (error) {
        // Another run took the copy: this run touches nothing of it any more,
        // or it would put its files back over the work of the other run. A
        // push whose result is not known keeps its commit, its uploads and
        // its journal: the next run settles it (issue 224).
        if (error instanceof WrittenNotKnown) {
            const { report, manifest } = error.outcome
            throw new PublicationNotKnown(
                error.message,
                {
                    ...report,
                    attachmentsDeleted: [],
                    attachmentsRemoved: removedAttachments(
                        publishedAttachments(scan.manifest),
                        publishedAttachments(manifest)
                    ),
                    attachmentsUploaded: sortByCodePoint(uploads.uploaded),
                    propertyRemoved: [],
                    propertySet: [],
                    warnings: [
                        ...scan.renameWarnings,
                        ...reservedAliasWarnings(current.texts, [
                            ...report.published,
                            ...report.updated
                        ]),
                        ...liveQueryWarnings(current.texts, [
                            ...report.published,
                            ...report.updated
                        ])
                    ].sort((one, two) => compareCodePoints(one.path, two.path))
                },
                { cause: error }
            )
        }
        if (error instanceof LockLost || error instanceof PushNotKnown) {
            throw error
        }
        // An upload that stays would be public with no entry.
        const kept = await uploads.takeBack(scan.manifest, scan.isGuardedFile)
        const files = await putCopyBack(device, journal, head, async () => {
            await settle(owed)
        })
        const storage =
            kept.length === 0
                ? ''
                : `. These uploads could not be deleted from the attachment storage, and the next publication deletes them: ${kept.join(', ')}`
        throw new Error(`${messageOf(error)}. Nothing is published, ${files}${storage}`, {
            cause: error
        })
    }
    const { report, written, manifest } = outcome
    // The push arrived, but when another run took the copy, this run changes
    // nothing more: the other run owns the journal.
    await ownLock()
    // With nothing to commit there is no push, and without a push no property
    // is corrected, unless an earlier run pushed and stopped before its
    // correction.
    const correct = written.length > 0 || owed
    await settle(correct)
    let correction: Pick<PublicationReport, 'propertyRemoved' | 'propertySet' | 'warnings'> = {
        propertyRemoved: [],
        propertySet: [],
        warnings: []
    }
    if (correct) {
        // The push succeeded: the manifest of the copy is the manifest of the
        // content store. The vault now says the same.
        const published = new Set(
            [...manifest].filter(([, entry]) => entry.state === 'published').map(([path]) => path)
        )
        correction = await correctState(device, scan, published)
    }
    // The copy follows the content store: the run fetched it and was not
    // behind, and a push, when there was one, succeeded.
    // A run of an agent face keeps the guarded files of the entries that
    // its accept does not name (rule 10), also with nothing to commit.
    const cleanup = await cleanStorage(
        device,
        manifest,
        scan.isGuardedFile,
        keepsGuardedFor(run.face, current.selection)
    )
    if (correct) {
        await device.local.removeJournal()
    }
    return {
        ...report,
        attachmentsDeleted: cleanup.deleted,
        // The same rule as the plan, on the manifest as the run left it (issue 135).
        attachmentsRemoved: removedAttachments(
            publishedAttachments(scan.manifest),
            publishedAttachments(manifest)
        ),
        attachmentsUploaded: sortByCodePoint([...uploads.uploaded, ...cleanup.uploaded]),
        ...correction,
        warnings: [
            ...scan.renameWarnings,
            ...reservedAliasWarnings(current.texts, [...report.published, ...report.updated]),
            ...liveQueryWarnings(current.texts, [...report.published, ...report.updated]),
            ...correction.warnings,
            ...cleanup.warnings
        ].sort((one, two) => compareCodePoints(one.path, two.path))
    }
}

/** What the `guards` command gives (`documentation/Canonical Form.md`, "The edits of the guards"). */
// A type alias, not an interface: the canonical form takes any object of data.
export type GuardsReport = {
    /** The deny list of the configuration, in its order. */
    readonly denyList: readonly string[]
    /**
     * The new paths of the folders of the deny list that the new lines of the
     * rename journals moved: every run denies them, and the next publication
     * puts them on the deny list (R173). No key when there is none.
     */
    readonly deniedAfterMoves?: readonly string[]
    /** The events since the last publication, as the plan shows them. */
    readonly edits: readonly EditEvent[]
    /** The note types that are never published, in their order (R176). */
    readonly excludedNoteTypes: readonly string[]
    /** The home topics of the configuration, in their order (R153). */
    readonly homeTopics: readonly string[]
    /** The name patterns of the configuration, in their order (R175). */
    readonly namePatterns: readonly string[]
    /** The ignored paths of the configuration, in their order, as the file has them (R129). */
    readonly ignoredPaths: readonly string[]
    /** The noindex folders of the configuration, in their order (R103, R114). */
    readonly noindexFolders: readonly string[]
    /** The open proposals, as the queue shows them. */
    readonly proposals: readonly EditEvent[]
}

/**
 * The guards (R69): the deny list, the events of the edits of the guards
 * since the last publication, and the open proposals. It reads no network,
 * takes no lock and writes nothing. It reads the configuration without the
 * check of GATE-38, so an agent can read a deny list that stops every
 * publication, and correct it with an edit (PUB-91).
 */
export async function guards(given: Device): Promise<GuardsReport> {
    const device = forRun(given)
    // The files of the copy can be half written while a run holds the lock.
    await refuseWhenLocked(device)
    await device.store.verify('none')
    const configuration = parseConfiguration(await configurationText(device))
    const log = parseEdits(await device.store.read(EDITS_FILE))
    const journals = await readJournals(
        device.renames,
        parseMarkers(await device.store.read(RENAMES_FILE))
    )
    const followed = await followedFolders(device.vault, configuration.denyList, journals.lines)
    return {
        denyList: configuration.denyList,
        ...(followed.length === 0 ? {} : { deniedAfterMoves: followed }),
        edits: eventsSince(log),
        excludedNoteTypes: configuration.excludedNoteTypes,
        homeTopics: configuration.homeTopics,
        ignoredPaths: configuration.ignoredPaths,
        namePatterns: configuration.namePatterns,
        noindexFolders: configuration.noindexFolders,
        proposals: openProposals(log)
    }
}

/**
 * Why an agent and the command line program cannot change the third-party
 * note types (R179): an `unthirdparty` would turn pages to `ai-train=yes`
 * with no word of the author, so only the card of the publication center
 * writes the two edits (`changeStoreSetting`, face `plugin`).
 */
export const THIRD_PARTY_BY_THE_AUTHOR =
    'the third-party note types are set by the author in the publication center of Obsidian, never by an agent or the command line program'

/**
 * Why an agent and the command line program cannot change the
 * all-rights-reserved note types (R182): an `unreserved` would put the notes
 * of the author under his license with no word of the author, so only the
 * card of the publication center writes the two edits, as for R179.
 */
export const RESERVED_BY_THE_AUTHOR =
    'the all-rights-reserved note types are set by the author in the publication center of Obsidian, never by an agent or the command line program'

/**
 * Why an agent and the command line program cannot change the private
 * properties (R218): a `show` puts the values of a property on every page
 * that has it, so only the card of the publication center writes the two
 * edits, as for R179.
 */
export const PROPERTIES_BY_THE_AUTHOR =
    'the hidden properties are set by the author in the publication center of Obsidian, never by an agent or the command line program'

/** An edit of the guards: its action and its path (a folder, or the vault path of a note). */
export interface EditRequest {
    readonly action: EditAction
    readonly path: string
}

/**
 * What the author confirms: the id of the proposal, the entries that would
 * leave the content store, and the published notes that would lose an
 * attachment, as the dialog showed them.
 */
export interface Confirmation {
    readonly proposal: string
    readonly removes: readonly string[]
    readonly affects: readonly string[]
    /** For an `allow`: the published notes that would link to a file of the folder, as the dialog showed them (rule 11). */
    readonly opens: readonly string[]
}

/**
 * A Starter Kit that gives no note a type: the entries that an edit takes
 * away do not depend on the note types, so an edit never asks the Starter
 * Kit, and a missing one does not stop it.
 */
const NO_NOTE_TYPES: NoteTypes = {
    recognize: (paths) =>
        Promise.resolve({ noteTypes: [], notes: paths.map((path) => ({ path, noteType: null })) })
}

/** What an edit reads of the copy, with the lock. */
interface EditContext {
    readonly configurationText: string
    readonly configuration: Configuration
    readonly log: EditsLog
    /** The scans of the edit (issue 207): the origin of the copy, for the file records of the stored state, and the listener of their progress. */
    readonly scans?: EditScans
    /**
     * The ignored paths after the moves of the rename journals, set by the
     * check of an `unignore` of a canvas (issue 225): a canvas that was moved
     * after its exclusion is on the list at its new path before a publication
     * writes the list.
     */
    ignoredNow?: readonly string[]
}

/**
 * What a caller of an edit can give its scans: the listener of their progress
 * (issue 207), and the file records of the index of facts of the plugin
 * (issue 220).
 */
export interface EditOptions {
    readonly progress?: ProgressListener
    /**
     * The file records of the index of facts of the plugin (issue 220): for
     * the content store and the list of the fingerprint that the edit reads,
     * as for a click on Publish (`records` of `StateOptions`). `undefined`
     * from it: the records of the stored state.
     */
    readonly records?: NonNullable<StateOptions['records']>
}

function scansOf(verified: Verified, options: EditOptions): EditScans {
    return {
        verified,
        ...(options.progress === undefined ? {} : { progress: options.progress }),
        ...(options.records === undefined ? {} : { records: options.records })
    }
}

/**
 * What the scans of an edit take (issue 207): the file records of the stored
 * state of the last check of this copy (R121), read only, so a note whose size
 * and times did not change is not read again, and the listener of their
 * progress, which the publication center shows.
 */
export interface EditScans {
    /** The check of the copy that the edit made: its origin, its commit and the object ids of its manifest. */
    readonly verified?: Verified
    readonly progress?: ProgressListener
    /** The file records of the index of facts (issue 220), before the ones of the stored state. */
    readonly records?: NonNullable<StateOptions['records']>
}

/** What the check of an edit found. */
interface CheckedEdit {
    /** The vault paths of the manifest entries that the edit takes away, sorted. */
    readonly removes: readonly string[]
    /** The vault paths of the published entries, not in `removes`, that use an attachment that a `deny` puts under the guard, sorted. */
    readonly affects: readonly string[]
    /** For an edit of a note: its text as the check read it, and its text after the write. */
    readonly note?: { readonly before: string; readonly after: string }
}

/** The replacement character: it stands for bytes of a name that are not valid Unicode. */
const NOT_UNICODE = String.fromCharCode(0xfffd)

/** True when a part of the path is a name that is not part of the vault: hidden, or not valid Unicode. */
function isOutsideVault(path: string): boolean {
    return path.split('/').some((part) => part.startsWith('.') || part.includes(NOT_UNICODE))
}

function checkAction(action: string): void {
    if (!(EDIT_ACTIONS as readonly string[]).includes(action)) {
        throw new Error(
            `"${action}" is not an edit of the guards: the edits are ${actionsText('and')}`
        )
    }
}

/** The lock of an edit. */
function editHolder(run: Run): LockHolder {
    return { command: 'edit', device: run.device, face: run.face, time: run.time }
}

/**
 * The start of an edit, with the lock: a run that stopped halfway is put
 * back, and the copy must follow the content store, as for a publication.
 * The result is true when a correction of the property is owed.
 */
async function prepareEdit(
    device: Device,
    ownLock: () => Promise<void>
): Promise<{ readonly owed: boolean; readonly verified: Verified }> {
    const owed = (await recover(device, ownLock))?.step === 'correct'
    const verified = await device.store.verify('must')
    refuseWhenBehind(verified.behind)
    return { owed, verified }
}

async function editContext(device: Device, scans?: EditScans): Promise<EditContext> {
    const text = await configurationText(device)
    const context: EditContext = {
        configurationText: text,
        // No check of GATE-38: an edit is how an agent corrects a deny list
        // entry that names no folder (PUB-91).
        configuration: parseConfiguration(text),
        log: parseEdits(await device.store.read(EDITS_FILE)),
        ...(scans === undefined ? {} : { scans })
    }
    // The log and the deny list are trusted only when they are sealed (R104).
    await refuseUnsealed(device)
    return context
}

/**
 * The vault of one read: each note, each file and each listing is read one
 * time, so the scans of an edit with the two sets of guards see one state of
 * the vault (rule 2). A write during the edit cannot make them differ.
 */
function oneRead(vault: Device['vault']): Device['vault'] {
    const texts = new Map<string, Promise<string | undefined>>()
    const bytes = new Map<string, Promise<Uint8Array | undefined>>()
    const listings = new Map<string, Promise<Awaited<ReturnType<Device['vault']['list']>>>>()
    const folders = new Map<string, Promise<boolean>>()
    const stats = new Map<string, Promise<FileStat | undefined>>()
    const stat =
        vault.stat === undefined
            ? undefined
            : (path: string): Promise<FileStat | undefined> =>
                  vault.stat?.(path) ?? Promise.resolve(undefined)
    const once = <T>(cache: Map<string, Promise<T>>, path: string, read: () => Promise<T>) => {
        const kept = cache.get(path)
        if (kept !== undefined) {
            return kept
        }
        const reading = read()
        cache.set(path, reading)
        return reading
    }
    const read: Device['vault'] = {
        ...vault,
        list: (folder) => once(listings, folder, () => vault.list(folder)),
        read: (path) => once(texts, path, () => vault.read(path)),
        readBytes: (path) => once(bytes, path, () => vault.readBytes(path)),
        hasFolder: (path) => once(folders, path, () => vault.hasFolder(path)),
        // The stat of a file is read one time too: the scans take the same
        // file records, or read the same text (issue 207).
        ...(stat === undefined
            ? {}
            : { stat: (path: string) => once(stats, path, () => stat(path)) }),
        forRun: () => read
    }
    return read
}

/** The forced removals of the plan of a scan (rule 3 of the plan): published and unpublished entries. */
function forcedRemovals(scan: Scan): Set<string> {
    const missing = new Set(scan.queue.missing)
    return new Set([
        ...scan.queue.toRemove.filter((path) => !missing.has(path)),
        ...scan.queue.unpublishedUnderGuard
    ])
}

/** A note read in another form for a scan: the note with or without the ignore property. */
type NoteForm = { readonly path: string; readonly text: string }

/**
 * The scans of one read (rule 2): the vault, the journals and the manifest
 * are read one time, and each call gives the queue of that read with a set
 * of guards (a deny list, and a note read in another form). A deny list
 * entry that names no folder lists no file, so it does not stop a scan.
 */
/**
 * The lists of the guards that a scan of an edit reads in place of the lists
 * of the configuration, each one optional: a note read in another form, the
 * ignored paths (R129), the name patterns (R175) and the excluded note types
 * (R176).
 */
interface GuardLists {
    readonly note?: NoteForm
    readonly ignoredPaths?: readonly string[]
    readonly namePatterns?: readonly string[]
    readonly excludedNoteTypes?: readonly string[]
}

async function scansOfOneRead(
    device: Device,
    log: EditsLog,
    configuration: Configuration,
    scans: EditScans = {},
    /** The folder of a deny: the notes of the manifest that it covers are read from their text. */
    covered?: string
): Promise<{
    readonly vault: Device['vault']
    readonly scan: (denyList: readonly string[], lists?: GuardLists) => Promise<Scan>
    /** The facts of a note of the vault: from the file records, else from a read (issue 220). */
    readonly facts: (path: string) => Promise<NoteFacts | undefined>
    /**
     * The deny list that guards in a run with this list of the file: its
     * folders of the vault and the new paths of the folders that the new
     * lines of the journals moved (R173).
     */
    readonly guarding: (denyList: readonly string[]) => Promise<string[]>
}> {
    const vault = oneRead(device.vault)
    // The file records of the last check of this copy, read only (R121, issue
    // 207): a scan takes the facts of a file whose size and times did not
    // change from them, as a check does, so it finds the same queue. The
    // records of the index of facts of the plugin come first (issue 220):
    // the facts of a note that the events of Obsidian keep, with no stat.
    const { verified, progress } = scans
    const origin = verified?.origin
    const state = origin === undefined ? undefined : await StoredState.open(device)
    const fingerprintIgnored = configuration.fingerprintIgnoredProperties
    const journals = await readJournals(
        device.renames,
        parseMarkers(await device.store.read(RENAMES_FILE))
    )
    // The stored manifest of the last check when the copy is still at its
    // commit, each file with its object id (R121), else the files of the copy.
    const { entries: manifest } = await manifestOf(
        device,
        verified?.head,
        verified?.manifestBlobs,
        state === undefined || origin === undefined ? undefined : { state, origin }
    )
    // The entries that the folder of a deny covers, at their paths after the
    // moves of the journals: their notes are read from their text, never
    // taken from a record, so the entries that the deny takes away are the
    // ones of the vault of now, also after an event that Obsidian dropped
    // (issue 220, rule 4).
    const coveredNotes: string[] = []
    if (covered !== undefined) {
        const unpublished = new Set(
            [...manifest].filter(([, entry]) => entry.state === 'unpublished').map(([path]) => path)
        )
        for (const position of foldMoves(
            manifest.keys(),
            journals.lines,
            unpublished
        ).positions.values()) {
            if (position.startsWith(`${covered}/`)) {
                coveredNotes.push(position)
            }
        }
    }
    const recordsOf = async (): Promise<CheckRecords | undefined> => {
        if (origin === undefined) {
            return undefined
        }
        const records =
            (await scans.records?.(origin, fingerprintIgnored)) ??
            state?.records(origin, fingerprintIgnored)
        for (const path of coveredNotes) {
            records?.readFromText(path)
        }
        return records
    }
    const scan = async (
        denyList: readonly string[],
        {
            note,
            ignoredPaths = configuration.ignoredPaths,
            namePatterns = configuration.namePatterns,
            // Only an edit of the note types asks the Starter Kit (R176):
            // with no list, the scan guards no type and asks nothing.
            excludedNoteTypes
        }: GuardLists = {}
    ): Promise<Scan> => {
        const present: string[] = []
        for (const folder of denyList) {
            if (await vault.hasFolder(folder)) {
                present.push(folder)
            }
        }
        // The note read in another form never takes its stored facts: they
        // are the facts of the file (issue 207).
        const stored = await recordsOf()
        const records =
            stored === undefined || note === undefined ? stored : stored.readFromText(note.path)
        return await computeQueue({
            vault:
                note === undefined
                    ? vault
                    : {
                          ...vault,
                          read: async (path) =>
                              path === note.path ? note.text : await vault.read(path)
                      },
            manifest,
            journals,
            // The queue never reads the noindex folders (R103).
            configuration: {
                denyList: present,
                noindexFolders: [],
                // Nor the home topics (R153).
                homeTopics: [],
                // Nor the third-party note types (R179).
                thirdPartyNoteTypes: [],
                // Nor the all-rights-reserved note types (R182).
                allRightsReservedNoteTypes: [],
                // Nor the private properties (R218).
                privateProperties: [],
                // The guard of the names (R175): an edit of the patterns changes it.
                namePatterns,
                // The guard of the types (R176): only for an edit of the types.
                excludedNoteTypes: excludedNoteTypes ?? [],
                // The list of the configuration: the queue reads it (R108).
                fingerprintIgnoredProperties: configuration.fingerprintIgnoredProperties,
                // The guard of a canvas (R129). An entry that names no canvas
                // does not stop an edit: an edit is how the agent corrects it.
                ignoredPaths
            },
            noteTypes: excludedNoteTypes === undefined ? NO_NOTE_TYPES : device.noteTypes,
            edits: log,
            ...(progress === undefined ? {} : { progress }),
            ...(records === undefined ? {} : { records })
        })
    }
    // One set of records for every note that `facts` takes: a set copies the
    // records of the whole vault, so a set for each note grew with the square
    // of the notes (issue 250). A set that failed is made again at the next call.
    let factRecords: Promise<CheckRecords | undefined> | undefined
    const factRecordsOf = (): Promise<CheckRecords | undefined> => {
        factRecords ??= recordsOf().catch((error: unknown) => {
            factRecords = undefined
            throw error
        })
        return factRecords
    }
    const facts = async (path: string): Promise<NoteFacts | undefined> => {
        if (!isCanvasFile(path)) {
            return await noteFactsAt(vault, path, fingerprintIgnored, await factRecordsOf())
        }
        // A canvas has no file record: its text comes from its bytes, which
        // the vault of a change gives from the index of facts (issue 220).
        const bytes = await vault.readBytes(path)
        if (bytes === undefined) {
            return undefined
        }
        let text: string
        try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        } catch (error) {
            throw new Error(`"${path}" is not valid UTF-8`, { cause: error })
        }
        return noteFactsOf(text, fingerprintIgnored)
    }
    const guarding = async (denyList: readonly string[]): Promise<string[]> =>
        await guardingDenyList(
            vault,
            denyList,
            await followedFolders(vault, denyList, journals.lines)
        )
    return { vault, scan, facts, guarding }
}

/**
 * What a set of guards takes away against another one (rule 2): `removes`
 * is the forced removals of `after` that are not forced removals of
 * `before`. With `files` (a deny), `affects` is the published entries that
 * are a forced removal in neither scan and that use an attachment under a
 * guard in `after` and not in `before` (rule 8 of "A publication").
 */
async function takenAway(
    before: Scan,
    after: Scan,
    files: boolean
): Promise<{ removes: string[]; affects: string[] }> {
    const forcedBefore = forcedRemovals(before)
    const forcedAfter = forcedRemovals(after)
    const removes = sortByCodePoint([...forcedAfter].filter((path) => !forcedBefore.has(path)))
    const affects: string[] = []
    if (files) {
        for (const [path, entry] of after.manifest) {
            if (entry.state !== 'published' || forcedAfter.has(path) || forcedBefore.has(path)) {
                continue
            }
            for (const attachment of entry.attachments) {
                if (
                    (await after.isGuardedFile(attachment.path, attachment.hash)) &&
                    !(await before.isGuardedFile(attachment.path, attachment.hash))
                ) {
                    affects.push(path)
                    break
                }
            }
        }
    }
    return { removes, affects: sortByCodePoint(affects) }
}

/**
 * What an edit takes away (rule 2): one read of the vault, of the journals
 * and of the manifest, and the queue of that read with the guards as they
 * are and with the edit applied (the new deny list, or the note read with
 * the ignore property). An ignore guards a note, not a file: it has no
 * `affects`.
 */
async function editLists(
    device: Device,
    context: EditContext,
    {
        deny: covered,
        ...applied
    }: GuardLists & {
        /** The folder of a `deny`. */
        readonly deny?: string
    }
): Promise<{ removes: string[]; affects: string[] }> {
    // The notes of the entries that a new folder of the deny list covers are read (issue 220).
    const { scan, guarding } = await scansOfOneRead(
        device,
        context.log,
        context.configuration,
        context.scans,
        covered
    )
    // The guards of a run, with the folders that the journals moved (R173).
    const denyList = await guarding(context.configuration.denyList)
    // A `type` asks the Starter Kit in both scans, with the list as it is and with the type.
    const before = await scan(
        denyList,
        applied.excludedNoteTypes === undefined
            ? {}
            : { excludedNoteTypes: context.configuration.excludedNoteTypes }
    )
    const after = await scan(
        covered === undefined || denyList.includes(covered) ? denyList : [...denyList, covered],
        applied
    )
    // An ignore, a pattern and a type guard a note or a canvas, not a file.
    return await takenAway(
        before,
        after,
        applied.note === undefined &&
            applied.ignoredPaths === undefined &&
            applied.namePatterns === undefined &&
            applied.excludedNoteTypes === undefined
    )
}

/**
 * What a confirmed `allow` opens (rule 11): the published notes that would
 * link to a file of the folder, whose next update would upload it, and the
 * count of the notes of the folder that become candidates.
 */
async function allowOpens(
    device: Device,
    context: EditContext,
    folder: string
): Promise<{
    opens: string[]
    candidates: number
    inside: string[]
    linkingCandidates: string[]
}> {
    const { scan, facts, guarding } = await scansOfOneRead(
        device,
        context.log,
        context.configuration,
        context.scans
    )
    // The guards of a run before and after the allow: the folder that the
    // journals moved from the entry is no longer denied after it (R173), so
    // its notes count as notes that the allow opens.
    const guardsBefore = await guarding(context.configuration.denyList)
    const guardsAfter = await guarding(
        context.configuration.denyList.filter((one) => one !== folder)
    )
    // The folders that the allow opens: the folder, and the new paths that
    // the runs deny for it.
    const opened = [folder, ...guardsBefore.filter((one) => !guardsAfter.includes(one))]
    const before = await scan(guardsBefore)
    const after = await scan(guardsAfter)
    const forced = forcedRemovals(after)
    const candidates = new Set(before.queue.new)
    /**
     * True when the note links to a file of the folder after the allow: from
     * the link paths of its facts, which the file records give with no read
     * of an unchanged note (issue 220).
     */
    const linksIntoFolder = async (path: string): Promise<boolean> => {
        const found = await facts(path)
        if (found === undefined) {
            return false
        }
        const { files } = linksOfPaths(found.linkPaths, path, after.index, after.guarded)
        return files.some((file) => isCoveredBy(file.path, opened))
    }
    const opens: string[] = []
    for (const [path, entry] of after.manifest) {
        if (entry.state !== 'published' || forced.has(path) || !after.notes.has(path)) {
            continue
        }
        if (await linksIntoFolder(path)) {
            opens.push(path)
        }
    }
    // The candidates outside the folder that link to a file of it: an
    // include of one, which the author names, also uploads that file
    // (issue 108, point 4).
    const linkingCandidates: string[] = []
    for (const path of after.queue.new) {
        if (candidates.has(path) && (await linksIntoFolder(path))) {
            linkingCandidates.push(path)
        }
    }
    // The published entries inside the folder (a deny that the author
    // confirmed and that no publication applied yet): they stay published.
    const inside = [...before.manifest]
        .filter(([path, entry]) => entry.state === 'published' && isCoveredBy(path, opened))
        .map(([path]) => path)
    return {
        opens: sortByCodePoint(opens),
        inside: sortByCodePoint(inside),
        linkingCandidates: sortByCodePoint(linkingCandidates),
        candidates: after.queue.new.filter(
            (path) => isCoveredBy(path, opened) && !candidates.has(path)
        ).length
    }
}

/**
 * Rule 10 of "The edits of the guards": a publication of an agent face stops
 * when its plan takes an entry away (`forcedRemove`) or makes a published
 * note lose a file (`guardedAttachments`) that `accept` of its selection
 * does not name: whatever made the guard, only the author lets a note leave.
 * The face `plugin` never stops here: the author sees the plan in the view.
 */
function refuseUnaccepted(plan: PublicationPlan, selection: NormalSelection, face: Face): void {
    if (face === 'plugin') {
        return
    }
    const accepted = new Set(selection.accept)
    const forced = plan.forcedRemove.filter((path) => !accepted.has(path))
    const guarded = plan.guardedAttachments.filter((path) => !accepted.has(path))
    if (forced.length === 0 && guarded.length === 0) {
        return
    }
    const parts = [
        ...(forced.length === 0 ? [] : [`it takes away ${listText(forced)}`]),
        ...(guarded.length === 0 ? [] : [`${listText(guarded)} would lose a file under a guard`])
    ]
    throw new Error(
        `the plan names paths that accept does not name: ${parts.join(', and ')}. Nothing is published from the face ${face}: name these paths in accept only when the author named them in the request, or let the author publish the plan in the publication center of Obsidian`
    )
}

/** The text of a confirmation of the lists: the paths, or `none`. */
function listText(paths: readonly string[]): string {
    return paths.length === 0 ? 'none' : paths.map((path) => `"${path}"`).join(', ')
}

/**
 * True when the two lists hold the same paths, each list taken one time per
 * path: `now` is sorted by code point, with each path one time.
 */
export function sameList(seen: readonly string[], now: readonly string[]): boolean {
    const sorted = sortByCodePoint([...new Set(seen)])
    return sorted.length === now.length && sorted.every((path, index) => path === now[index])
}

/** Stops a `deny` when the configuration holds a number that the two implementations write in other forms (rule 8). */
function refuseInexactNumbers(text: string): void {
    const number = inexactNumberOf(text)
    if (number !== undefined) {
        throw new Error(
            `${CONFIGURATION_FILE} has the number ${number}, which is not a whole number that both implementations write again with the same bytes (a fraction, an exponent, a negative zero, or a number outside ±9,007,199,254,740,991), so nothing is applied. Write it as a whole number with no exponent, commit ${CONFIGURATION_FILE} and push it`
        )
    }
}

/**
 * Checks an edit by rule 3 of "The edits of the guards", and computes the
 * entries that it takes away. With `open`, an open proposal with the same
 * action and the same path stops it too. It throws with the reason.
 */
async function checkEdit(
    device: Device,
    context: EditContext,
    action: EditAction,
    path: string,
    open: boolean
): Promise<CheckedEdit> {
    if (isTopicEdit(action)) {
        checkTopicEdit(context, action, path)
        refuseOpenProposal(context, action, path, open)
        return { removes: [], affects: [] }
    }
    if (isThirdPartyEdit(action)) {
        // No guard: it changes the class of the pages of the next deploy and takes nothing away (R179).
        checkThirdPartyEdit(context, action, path)
        refuseOpenProposal(context, action, path, open)
        return { removes: [], affects: [] }
    }
    if (isReservedEdit(action)) {
        // No guard either: it changes the class of the pages of the next deploy (R182).
        checkReservedEdit(context, action, path)
        refuseOpenProposal(context, action, path, open)
        return { removes: [], affects: [] }
    }
    if (isPropertyEdit(action)) {
        // No guard either: it changes what the pages of the next deploy show (R218).
        checkPropertyEdit(context, action, path)
        refuseOpenProposal(context, action, path, open)
        return { removes: [], affects: [] }
    }
    if (isPatternEdit(action)) {
        checkPatternEdit(context, action, path)
        refuseOpenProposal(context, action, path, open)
        // A pattern takes the notes whose name it matches away; its removal only opens (R175).
        return action === 'pattern'
            ? await editLists(device, context, {
                  namePatterns: [...context.configuration.namePatterns, path]
              })
            : { removes: [], affects: [] }
    }
    if (isTypeEdit(action)) {
        checkTypeEdit(context, action, path)
        refuseOpenProposal(context, action, path, open)
        // A type takes the published notes of that type away, as the Starter Kit
        // gives it now; its removal only opens (R176).
        return action === 'type'
            ? await editLists(device, context, {
                  excludedNoteTypes: [...context.configuration.excludedNoteTypes, path]
              })
            : { removes: [], affects: [] }
    }
    if (!isVaultPath(path)) {
        throw new Error(
            `"${path}" is not a vault path: write it as "Folder/Sub folder" or "Folder/Note.md", relative to the root of the vault`
        )
    }
    const { denyList } = context.configuration
    let checked: CheckedEdit = { removes: [], affects: [] }
    if (action === 'deny') {
        if (denyList.includes(path)) {
            throw new Error(`"${path}" is already in the deny list`)
        }
        if (isOutsideVault(path) || !(await device.vault.hasFolder(path))) {
            throw new Error(
                `"${path}" is not a folder of the vault, with exactly that name (letter case and Unicode form)`
            )
        }
        // Before the open proposals: the configuration must be written again
        // with the same bytes in both implementations (rule 8).
        refuseInexactNumbers(context.configurationText)
    } else if (action === 'allow') {
        if (!denyList.includes(path)) {
            throw new Error(`"${path}" is not an entry of the deny list`)
        }
    } else if (action === 'noindex') {
        // The rules of a deny, on the list of the noindex folders (R114).
        if (context.configuration.noindexFolders.includes(path)) {
            throw new Error(`"${path}" is already in the noindex folders`)
        }
        if (isOutsideVault(path) || !(await device.vault.hasFolder(path))) {
            throw new Error(
                `"${path}" is not a folder of the vault, with exactly that name (letter case and Unicode form)`
            )
        }
        refuseInexactNumbers(context.configurationText)
    } else if (action === 'index') {
        if (!context.configuration.noindexFolders.includes(path)) {
            throw new Error(`"${path}" is not an entry of the noindex folders`)
        }
    } else if (isCanvasFile(path)) {
        await checkCanvasEdit(device, context, action, path)
    } else {
        checked = {
            removes: [],
            affects: [],
            note: await checkNoteEdit(device, context.configuration, action, path)
        }
    }
    refuseOpenProposal(context, action, path, open)
    if (action === 'deny') {
        return await editLists(device, context, { deny: path })
    }
    if (action === 'ignore' && isCanvasFile(path)) {
        return await editLists(device, context, {
            ignoredPaths: [...context.configuration.ignoredPaths, path]
        })
    }
    if (action === 'ignore' && checked.note !== undefined) {
        const { removes } = await editLists(device, context, {
            note: { path, text: checked.note.after }
        })
        return { ...checked, removes }
    }
    return checked
}

/**
 * Checks an edit of the list of ignored paths for a canvas (rule 3, R129).
 * An `ignore` needs a canvas of the scan at exactly that path, outside the
 * folders of the deny list and not on the list after the moves of the
 * journals; an `unignore` needs an entry of the list of the file.
 */
async function checkCanvasEdit(
    device: Device,
    context: EditContext,
    action: 'ignore' | 'unignore',
    path: string
): Promise<void> {
    if (action === 'unignore') {
        // The entry as the rename journals moved it (issue 225).
        const now = await ignoredAfterMoves(device, context)
        if (!now.includes(path)) {
            throw new Error(`"${path}" is not an entry of the ignored paths`)
        }
        context.ignoredNow = now
        return
    }
    const guard = guardOfPath(path, context.configuration)
    if (guard !== undefined) {
        throw new Error(
            guard === 'name-pattern'
                ? `"${path}" has a name that a name pattern matches, which guards it already`
                : `"${path}" is in a folder of the deny list, which guards it already`
        )
    }
    const { scan, guarding } = await scansOfOneRead(
        device,
        context.log,
        context.configuration,
        context.scans
    )
    const now = await scan(await guarding(context.configuration.denyList))
    if (!now.notes.has(path)) {
        throw new Error(
            `there is no canvas at "${path}" in the vault, with exactly that path (letter case and Unicode form)`
        )
    }
    if (now.ignoredPaths.includes(path)) {
        throw new Error(`"${path}" is already on the ignored paths`)
    }
    // Before the open proposals: the configuration must be written again
    // with the same bytes in both implementations (rule 8).
    refuseInexactNumbers(context.configurationText)
}

/** The ignored paths after the moves of the rename journals (issue 225). */
async function ignoredAfterMoves(device: Device, context: EditContext): Promise<readonly string[]> {
    const { scan, guarding } = await scansOfOneRead(
        device,
        context.log,
        context.configuration,
        context.scans
    )
    return (await scan(await guarding(context.configuration.denyList))).ignoredPaths
}

/** Checks an edit of the ignore property of a note. The result is the text of the note and its text after the write. */
async function checkNoteEdit(
    device: Device,
    configuration: Configuration,
    action: 'ignore' | 'unignore',
    path: string
): Promise<{ before: string; after: string }> {
    if (!path.endsWith('.md')) {
        throw new Error(
            `"${path}" is not a note or a canvas: its name does not end in .md or in .canvas`
        )
    }
    const guard = guardOfPath(path, configuration)
    if (guard !== undefined) {
        throw new Error(
            guard === 'name-pattern'
                ? `"${path}" has a name that a name pattern matches, which guards it already: it needs no property`
                : `"${path}" is in a folder of the deny list: the tool never reads or writes a file there`
        )
    }
    const text = isOutsideVault(path) ? undefined : await device.vault.read(path)
    if (text === undefined) {
        throw new Error(`there is no note at "${path}" in the vault, with exactly that path`)
    }
    const excluded = namesInProperties(text, IGNORE_PROPERTY)
    if (action === 'ignore') {
        if (excluded) {
            throw new Error(`the ${IGNORE_PROPERTY} property already excludes "${path}"`)
        }
        if (hasFlowProperties(text)) {
            throw new Error(
                `the properties of "${path}" are in the flow form of YAML ({ } or [ ]), and the tool does not write into that form: the author sets the ${IGNORE_PROPERTY} property by hand`
            )
        }
        const after = setProperty(text, IGNORE_PROPERTY, 'true')
        // A write never leaves a guard in a state that the edit did not state.
        if (!namesInProperties(after, IGNORE_PROPERTY)) {
            throw new Error(
                `the ${IGNORE_PROPERTY} property cannot be written so that it excludes "${path}": the author sets it by hand`
            )
        }
        return { before: text, after }
    }
    if (!excluded) {
        throw new Error(`the ${IGNORE_PROPERTY} property does not exclude "${path}"`)
    }
    const after = removeProperty(text, IGNORE_PROPERTY)
    if (namesInProperties(after, IGNORE_PROPERTY)) {
        throw new Error(
            `"${path}" would still be excluded after the removal of the ${IGNORE_PROPERTY} property: the key is in the value of another property, in the flow form, or in a form that the removal does not touch. The author edits the note by hand`
        )
    }
    return { before: text, after }
}

/** With `open`, stops an edit when an open proposal has the same action and the same path (rule 3). */
function refuseOpenProposal(
    context: EditContext,
    action: EditAction,
    path: string,
    open: boolean
): void {
    if (
        open &&
        openProposals(context.log).some(
            (proposal) => proposal.action === action && proposal.path === path
        )
    ) {
        throw new Error(
            `there is already an open proposal to ${action} "${path}": the author confirms or rejects it in the publication center of Obsidian`
        )
    }
}

/**
 * Checks an edit of the home topics (R153): the path is a tag; a `topic` names
 * a tag that the list does not hold, in any letter case and Unicode form; an
 * `untopic` and a `raise` name an entry of the list, as it is written, and a
 * `raise` not the first. The configuration must be written again with the
 * same bytes in both implementations (rule 8).
 */
function checkTopicEdit(context: EditContext, action: EditAction, tag: string): void {
    const { homeTopics } = context.configuration
    if (!isTopicTag(tag)) {
        throw new Error(`"${tag}" is not a tag. ${TAG_FORM}`)
    }
    if (action === 'topic') {
        if (homeTopics.some((one) => foldedForm(one) === foldedForm(tag))) {
            throw new Error(`"${tag}" is already in the home topics`)
        }
    } else if (!homeTopics.includes(tag)) {
        throw new Error(`"${tag}" is not an entry of the home topics`)
    } else if (action === 'raise' && homeTopics[0] === tag) {
        throw new Error(`"${tag}" is already the first of the home topics`)
    }
    refuseInexactNumbers(context.configurationText)
}

/**
 * Checks an edit of the excluded note types (R176): the path is a canonical
 * name of a note type; a `type` names a type that the list does not hold; an
 * `untype` names an entry of the list. A type that the Starter Kit does not
 * know is no refusal: it guards nothing, and stays on the list until it is
 * removed. The configuration must be written again with the same bytes in
 * both implementations (rule 8).
 */
function checkTypeEdit(context: EditContext, action: EditAction, name: string): void {
    const { excludedNoteTypes } = context.configuration
    if (!isCanonicalName(name)) {
        throw new Error(`"${name}" is not a note type name. ${NOTE_TYPE_FORM}`)
    }
    if (action === 'type') {
        if (excludedNoteTypes.includes(name)) {
            throw new Error(`"${name}" is already in the excluded note types`)
        }
    } else if (!excludedNoteTypes.includes(name)) {
        throw new Error(`"${name}" is not an entry of the excluded note types`)
    }
    refuseInexactNumbers(context.configurationText)
}

/**
 * Checks an edit of the third-party note types (R179): the path is a canonical
 * name of a note type; a `thirdparty` names a type that the list does not
 * hold; an `unthirdparty` names an entry of the list. Any name is allowed,
 * also one that the Starter Kit does not know: the list is no guard, and an
 * entry that matches no note does nothing. The configuration must be written
 * again with the same bytes in both implementations (rule 8).
 */
function checkThirdPartyEdit(context: EditContext, action: EditAction, name: string): void {
    const { thirdPartyNoteTypes } = context.configuration
    if (!isCanonicalName(name)) {
        throw new Error(`"${name}" is not a note type name. ${NOTE_TYPE_FORM}`)
    }
    if (action === 'thirdparty') {
        if (thirdPartyNoteTypes.includes(name)) {
            throw new Error(`"${name}" is already in the third-party note types`)
        }
    } else if (!thirdPartyNoteTypes.includes(name)) {
        throw new Error(`"${name}" is not an entry of the third-party note types`)
    }
    refuseInexactNumbers(context.configurationText)
}

/**
 * Checks an edit of the all-rights-reserved note types (R182), by the rules of
 * the third-party note types: the path is a canonical name of a note type; a
 * `reserved` names a type that the list does not hold; an `unreserved` names
 * an entry of the list. A type that the third-party list also names is no
 * error: the build gives it the third-party class, and the card says why.
 */
function checkReservedEdit(context: EditContext, action: EditAction, name: string): void {
    const { allRightsReservedNoteTypes } = context.configuration
    if (!isCanonicalName(name)) {
        throw new Error(`"${name}" is not a note type name. ${NOTE_TYPE_FORM}`)
    }
    if (action === 'reserved') {
        if (allRightsReservedNoteTypes.includes(name)) {
            throw new Error(`"${name}" is already in the all-rights-reserved note types`)
        }
    } else if (!allRightsReservedNoteTypes.includes(name)) {
        throw new Error(`"${name}" is not an entry of the all-rights-reserved note types`)
    }
    refuseInexactNumbers(context.configurationText)
}

/**
 * Checks an edit of the private properties (R218): the path is the name of a
 * property; a `hide` names no property that a page needs, and none that the
 * list holds in any letter case and Unicode form; a `show` names an entry of
 * the list, as it is written. A name that no note has is no error: the entry
 * does nothing. The configuration must be written again with the same bytes in
 * both implementations (rule 8).
 */
function checkPropertyEdit(context: EditContext, action: EditAction, name: string): void {
    const { privateProperties } = context.configuration
    if (!isPropertyName(name)) {
        throw new Error(`"${name}" is not the name of a property. ${PROPERTY_FORM}`)
    }
    if (action === 'show') {
        if (!privateProperties.includes(name)) {
            throw new Error(`"${name}" is not an entry of the private properties`)
        }
    } else if (isNeededProperty(name)) {
        throw new Error(neededPropertyText(name))
    } else if (privateProperties.map(foldedForm).includes(foldedForm(name))) {
        throw new Error(`"${name}" is already in the private properties`)
    }
    refuseInexactNumbers(context.configurationText)
}

/**
 * Checks an edit of the name patterns (R175): a `pattern` names a text that is
 * not empty and has no `/`, and that the list does not hold (in the composed
 * Unicode form); an `unpattern` names an entry of the list, as it is written.
 * The configuration must be written again with the same bytes in both
 * implementations (rule 8).
 */
function checkPatternEdit(context: EditContext, action: EditAction, pattern: string): void {
    const { namePatterns } = context.configuration
    if (!isNamePattern(pattern)) {
        throw new Error(
            `"${pattern}" is not a name pattern: a pattern is not empty and has no "/", because it reads the name of a note or of a canvas alone, with no folder. ${PATTERN_FORM}`
        )
    }
    if (action === 'pattern') {
        const composed = pattern.normalize('NFC')
        if (namePatterns.some((one) => one.normalize('NFC') === composed)) {
            throw new Error(`"${pattern}" is already in the name patterns`)
        }
    } else if (!namePatterns.includes(pattern)) {
        throw new Error(`"${pattern}" is not an entry of the name patterns`)
    }
    refuseInexactNumbers(context.configurationText)
}

/** The configuration with another list of folders, in the canonical form, with every other key of the file kept. */
function configurationWith(
    text: string,
    key:
        | 'denyList'
        | 'noindexFolders'
        | 'ignoredPaths'
        | 'homeTopics'
        | 'namePatterns'
        | 'excludedNoteTypes'
        | 'thirdPartyNoteTypes'
        | 'allRightsReservedNoteTypes'
        | 'privateProperties',
    folders: readonly string[]
): string {
    // Also for an allow: TypeScript cannot tell 1.0 from 1 (rule 8).
    refuseInexactNumbers(text)
    const value = parseJson(text)
    if (!isRecord(value)) {
        throw new Error(`${CONFIGURATION_FILE} is not an object`)
    }
    try {
        return toCanonicalJson({ ...(value as Record<string, CanonicalValue>), [key]: folders })
    } catch (error) {
        throw new Error(
            `${CONFIGURATION_FILE} cannot be written in the canonical form: ${messageOf(error)}`,
            { cause: error }
        )
    }
}

/**
 * Writes the ignore property of a note as the check computed it. The note
 * is read again first, and it is not written when its text is not the text
 * that the check read (rule 9).
 */
async function writeIgnore(
    device: Device,
    path: string,
    note: { readonly before: string; readonly after: string }
): Promise<void> {
    if (
        (await device.vault.read(path)) !== note.before ||
        !(await device.vault.write(path, note.after, note.before))
    ) {
        throw new Error(`"${path}" changed since the check of the edit, and it is not written`)
    }
}

/** The journal after an edit: `correct` while a correction of the property is owed, else none. */
async function settleEdit(device: Device, owed: boolean): Promise<void> {
    if (owed) {
        await device.local.saveJournal(journalText({ step: 'correct' }))
    } else {
        await device.local.removeJournal()
    }
}

/**
 * Writes the event into the log, and the configuration when it changes, in
 * one commit that is checked and pushed, with the run journal (rule 5), and
 * the entry that a confirmed `unignore` of a canvas holds (rule 12). When
 * the commit or the push fails, the files are put back. `failed` is the end
 * of the message after a failure: what is applied, or not.
 */
async function commitEvent(
    device: Device,
    context: EditContext,
    given: EditEvent | readonly EditEvent[],
    configuration: string | undefined,
    run: Run,
    owed: boolean,
    ownLock: () => Promise<void>,
    failed: string,
    held: readonly ManifestEntry[] = []
): Promise<void> {
    // A batch (issue 225) writes all its events in one commit.
    const events = Array.isArray(given) ? (given as readonly EditEvent[]) : [given as EditEvent]
    const event = events.at(-1)
    if (event === undefined) {
        throw new Error('there is no event to write')
    }
    const head = await device.store.head()
    await ownLock()
    const heldFiles = held.map((entry) => manifestFile(entry.id))
    await device.local.saveJournal(
        journalText({
            step: 'write',
            correctionOwed: owed,
            head,
            paths: [CONFIGURATION_FILE, EDITS_FILE, ...heldFiles],
            plan: event.id
        })
    )
    const backup = new Backup(device.store)
    try {
        const written: string[] = []
        if (
            configuration !== undefined &&
            (await backup.apply({ path: CONFIGURATION_FILE, text: configuration }))
        ) {
            written.push(CONFIGURATION_FILE)
        }
        for (const entry of held) {
            const heldFile = manifestFile(entry.id)
            if (
                await backup.apply({
                    path: heldFile,
                    text: toCanonicalJson({ ...entry, updateHeld: true })
                })
            ) {
                written.push(heldFile)
            }
        }
        // A change of the tool moves the hash of the last publication with
        // it, unless the file had changed by hand before (issue 108).
        const log =
            configuration === undefined
                ? context.log
                : withConfiguration(
                      context.log,
                      contentHash(context.configurationText),
                      contentHash(configuration)
                  )
        const logged = events.reduce((now, one) => withEvent(now, one), log)
        if (await backup.apply({ path: EDITS_FILE, text: editsText(logged) })) {
            written.push(EDITS_FILE)
        }
        await ownLock()
        await device.store.commitAndPush(
            [
                `Edit: ${event.action} (${event.state})`,
                '',
                `Device: ${run.device}`,
                `Face: ${run.face}`,
                // The recovery of a run that stopped halfway finds its commit by this line.
                `Plan: ${event.id}`
            ].join('\n'),
            written,
            await sealerOf(device)
        )
    } catch (error) {
        // Another run took the copy: this run touches nothing of it any more.
        // A push whose result is not known keeps its commit and its journal:
        // the next run settles it (issue 224).
        if (error instanceof LockLost || error instanceof PushNotKnown) {
            throw error
        }
        const files = await putCopyBack(
            device,
            backup,
            head,
            async () => {
                await settleEdit(device, owed)
            },
            'plan, publish, takedown or edit'
        )
        throw new Error(`${messageOf(error)}. ${failed}, ${files}`, { cause: error })
    }
    await ownLock()
    await settleEdit(device, owed)
}

/**
 * The home topics after an edit of them (rule 8): a `topic` goes at the end,
 * an `untopic` takes the entry away, and a `raise` swaps the entry with the
 * one before it. Every other action is refused, as in `topics_after` of the
 * Rust face.
 */
export function topicsAfter(topics: readonly string[], event: EditEvent): string[] {
    switch (event.action) {
        case 'topic':
            return [...topics, event.path]
        case 'untopic':
            return topics.filter((one) => one !== event.path)
        case 'raise': {
            const at = topics.indexOf(event.path)
            const before = topics[at - 1]
            return at < 1 || before === undefined
                ? [...topics]
                : [...topics.slice(0, at - 1), event.path, before, ...topics.slice(at + 1)]
        }
        default:
            throw new Error(`"${event.action}" is not an edit of the home topics`)
    }
}

/**
 * The configuration after an edit of a list of folders that applies, or
 * `undefined` for an edit of a note. A folder goes at the end of its list
 * (rule 8).
 */
function configurationAfter(context: EditContext, event: EditEvent): string | undefined {
    const { denyList, noindexFolders } = context.configuration
    const without = (folders: readonly string[]) => folders.filter((one) => one !== event.path)
    switch (event.action) {
        case 'deny':
            return configurationWith(context.configurationText, 'denyList', [
                ...denyList,
                event.path
            ])
        case 'allow':
            return configurationWith(context.configurationText, 'denyList', without(denyList))
        case 'noindex':
            return configurationWith(context.configurationText, 'noindexFolders', [
                ...noindexFolders,
                event.path
            ])
        case 'index':
            return configurationWith(
                context.configurationText,
                'noindexFolders',
                without(noindexFolders)
            )
        case 'pattern':
            return configurationWith(context.configurationText, 'namePatterns', [
                ...context.configuration.namePatterns,
                event.path
            ])
        case 'unpattern':
            return configurationWith(
                context.configurationText,
                'namePatterns',
                without(context.configuration.namePatterns)
            )
        case 'topic':
        case 'untopic':
        case 'raise':
            return configurationWith(
                context.configurationText,
                'homeTopics',
                topicsAfter(context.configuration.homeTopics, event)
            )
        case 'type':
            return configurationWith(context.configurationText, 'excludedNoteTypes', [
                ...context.configuration.excludedNoteTypes,
                event.path
            ])
        case 'untype':
            return configurationWith(
                context.configurationText,
                'excludedNoteTypes',
                context.configuration.excludedNoteTypes.filter((one) => one !== event.path)
            )
        case 'thirdparty':
            return configurationWith(context.configurationText, 'thirdPartyNoteTypes', [
                ...context.configuration.thirdPartyNoteTypes,
                event.path
            ])
        case 'unthirdparty':
            return configurationWith(
                context.configurationText,
                'thirdPartyNoteTypes',
                context.configuration.thirdPartyNoteTypes.filter((one) => one !== event.path)
            )
        case 'reserved':
            return configurationWith(context.configurationText, 'allRightsReservedNoteTypes', [
                ...context.configuration.allRightsReservedNoteTypes,
                event.path
            ])
        case 'unreserved':
            return configurationWith(
                context.configurationText,
                'allRightsReservedNoteTypes',
                context.configuration.allRightsReservedNoteTypes.filter((one) => one !== event.path)
            )
        // A file with no list has the list of the start (R218): the first edit writes it too.
        case 'hide':
            return configurationWith(context.configurationText, 'privateProperties', [
                ...context.configuration.privateProperties,
                event.path
            ])
        case 'show':
            return configurationWith(
                context.configurationText,
                'privateProperties',
                context.configuration.privateProperties.filter((one) => one !== event.path)
            )
        case 'ignore':
        case 'unignore':
            // The guard of a canvas is the list of ignored paths (R129).
            if (!isCanvasFile(event.path)) {
                return undefined
            }
            return configurationWith(
                context.configurationText,
                'ignoredPaths',
                event.action === 'ignore'
                    ? [...context.configuration.ignoredPaths, event.path]
                    : (context.ignoredNow ?? context.configuration.ignoredPaths).filter(
                          (one) => one !== event.path
                      )
            )
    }
}

/**
 * Applies an event: the property of a note first for an `ignore` (a
 * stricter guard is safe, rule 6), then the commit of the event with the
 * configuration for a `deny` or an `allow`, then the removal of the
 * property for a confirmed `unignore` (rule 7).
 */
async function applyEvent(
    device: Device,
    context: EditContext,
    event: EditEvent,
    checked: CheckedEdit,
    run: Run,
    owed: boolean,
    ownLock: () => Promise<void>
): Promise<void> {
    const applies = event.state === 'applied' || event.state === 'confirmed'
    const configuration = applies ? configurationAfter(context, event) : undefined
    const note = checked.note
    const propertyFirst = applies && event.action === 'ignore' && note !== undefined
    const held = await heldByUnignore(device, context, event)
    if (propertyFirst) {
        // The note is written only while the lock is the lock of this run.
        await ownLock()
        await writeIgnore(device, event.path, note)
    }
    await commitEvent(
        device,
        context,
        event,
        configuration,
        run,
        owed,
        ownLock,
        propertyFirst
            ? `The ${IGNORE_PROPERTY} property stays in the note "${event.path}" (a stricter guard is safe), but the log of the edits has no event for it`
            : 'Nothing is applied',
        held === undefined ? [] : [held]
    )
    if (applies && event.action === 'unignore' && note !== undefined) {
        try {
            await ownLock()
            await writeIgnore(device, event.path, note)
        } catch (error) {
            throw new Error(
                `the confirmation is in the log of the edits, but the ${IGNORE_PROPERTY} property could not be removed from "${event.path}", so the guard stays closed: remove the property by hand (${messageOf(error)})`,
                { cause: error }
            )
        }
    }
}

/**
 * The stored entry that a confirmed `unignore` of a canvas holds (rule 12 of
 * "The edits of the guards", issue 164): the published entry at the path of
 * the canvas, when the scan with the list without the canvas finds the
 * canvas at that path with another source than the entry (an edit, not a
 * technical update). The commit of the event writes it with `updateHeld`, so
 * its update waits for `include` (`movedEdited`) in every window and face,
 * until an update of the canvas or its source again (R81) ends the mark.
 * `undefined` for every other event.
 */
async function heldByUnignore(
    device: Device,
    context: EditContext,
    event: EditEvent
): Promise<ManifestEntry | undefined> {
    if (event.state !== 'confirmed' || event.action !== 'unignore' || !isCanvasFile(event.path)) {
        return undefined
    }
    const { path } = event
    const entry = (await readManifest(device.store)).get(path)
    if (entry?.state !== 'published') {
        return undefined
    }
    const { scan, guarding } = await scansOfOneRead(
        device,
        context.log,
        context.configuration,
        context.scans
    )
    const after = await scan(await guarding(context.configuration.denyList), {
        ignoredPaths: (context.ignoredNow ?? context.configuration.ignoredPaths).filter(
            (one) => one !== path
        )
    })
    const edited =
        after.manifest.get(path)?.id === entry.id &&
        after.queue.changed.includes(path) &&
        !after.queue.technicalUpdates.includes(path)
    return edited ? entry : undefined
}

/**
 * An edit of the guards by an agent or the author (R69): `deny` and `ignore`
 * apply at once when they take no manifest entry away, and else they are a
 * proposal with the list `removes`; `allow` and `unignore` are always a
 * proposal. It takes the lock of the device, puts back a run that stopped
 * halfway, fetches the content store and stops when the copy is behind. The
 * event goes into `edits.json` in one commit that is pushed. The result is
 * the event.
 */
export async function edit(
    given: Device,
    request: EditRequest,
    run: Run,
    options: EditOptions = {}
): Promise<EditEvent> {
    const device = forRun(given)
    checkRun(run)
    checkAction(request.action)
    if (isThirdPartyEdit(request.action)) {
        throw new Error(THIRD_PARTY_BY_THE_AUTHOR)
    }
    if (isReservedEdit(request.action)) {
        throw new Error(RESERVED_BY_THE_AUTHOR)
    }
    if (isPropertyEdit(request.action)) {
        throw new Error(PROPERTIES_BY_THE_AUTHOR)
    }
    return await withLock(device, editHolder(run), async (ownLock) => {
        const { owed, verified } = await prepareEdit(device, ownLock)
        const context = await editContext(device, scansOf(verified, options))
        const checked = await checkEdit(device, context, request.action, request.path, true)
        // A deny that takes an attachment away from a published note needs
        // the author too (R69, review round 2).
        const proposed =
            isAlwaysProposed(request.action, run.face) ||
            checked.removes.length > 0 ||
            checked.affects.length > 0
        const event = makeEvent({
            action: request.action,
            affects: proposed ? checked.affects : [],
            device: run.device,
            face: run.face,
            path: request.path,
            removes: proposed ? checked.removes : [],
            state: proposed ? 'proposed' : 'applied',
            time: run.time
        })
        await applyEvent(device, context, event, checked, run, owed, ownLock)
        return event
    })
}

/** Only the author decides a proposal, in the view (rule 7). */
function checkAuthor(run: Run): void {
    if (run.face !== 'plugin') {
        throw new Error(
            'only the author confirms or rejects a proposal, in the publication center of Obsidian: the command line program and the MCP server cannot'
        )
    }
}

/** The open proposal with this id. It throws when there is none. */
function openProposalOf(context: EditContext, id: string): EditEvent {
    const found = openProposals(context.log).find((event) => event.id === id)
    if (found === undefined) {
        throw new Error(
            `"${id}" is not an open proposal: the author or another device decided it already, or the log of the edits has no such proposal. Check again`
        )
    }
    return found
}

/** What a proposal takes away now: the proposal, and its list `removes` computed again. */
export interface ProposalReview {
    readonly proposal: EditEvent
    /** The entries that would leave the content store, sorted. */
    readonly removes: readonly string[]
    /** The published notes that would lose an attachment, sorted. */
    readonly affects: readonly string[]
    /** For an `allow`: the published notes that link to a file of the folder, whose next update would upload it, sorted (rule 11). */
    readonly opens: readonly string[]
    /** For an `allow`: how many notes of the folder become candidates (rule 11). */
    readonly candidates: number
    /**
     * For an `allow`: the published entries inside the folder (a deny that
     * no publication applied yet), sorted: they stay published, and their
     * changes publish as for every published note.
     */
    readonly inside: readonly string[]
    /**
     * For an `allow`: the candidate notes outside the folder that link to a
     * file of the folder, sorted: an include of one also uploads that file
     * (issue 108, point 4). Not part of the confirmation.
     */
    readonly linkingCandidates: readonly string[]
}

/**
 * The proposal with its list `removes` as a confirmation now would compute
 * it, for the dialog of the view (rule 7). It checks the edit again by rule
 * 3, without the open proposal. It reads no network, takes no lock and
 * writes nothing; it stops while the lock of the device is taken or a run
 * stopped halfway, as `status` does.
 */
export async function reviewProposal(
    given: Device,
    id: string,
    options: EditOptions = {}
): Promise<ProposalReview> {
    const device = forRun(given)
    await refuseWhenLocked(device)
    if ((await readJournal(device))?.step === 'write') {
        throw new Error(
            'a run stopped halfway on this device. The review of a proposal writes nothing, so it does not put the copy back: the next plan, publish, takedown or edit puts it back'
        )
    }
    const verified = await device.store.verify('none')
    const context = await editContext(device, scansOf(verified, options))
    const proposal = openProposalOf(context, id)
    const checked = await checkEdit(device, context, proposal.action, proposal.path, false)
    const opened =
        proposal.action === 'allow'
            ? await allowOpens(device, context, proposal.path)
            : { opens: [], candidates: 0, inside: [], linkingCandidates: [] }
    return { proposal, removes: checked.removes, affects: checked.affects, ...opened }
}

/**
 * The author confirms a proposal, in the view (rule 7). The edit is checked
 * again, and its list `removes` is computed again: when it is not the list
 * that the view showed, nothing is applied, as for a stale plan. The result
 * is the event of the confirmation.
 */
export async function confirmProposal(
    given: Device,
    confirmation: Confirmation,
    run: Run,
    options: EditOptions = {}
): Promise<EditEvent> {
    const device = forRun(given)
    checkRun(run)
    checkAuthor(run)
    return await withLock(device, editHolder(run), async (ownLock) => {
        const { owed, verified } = await prepareEdit(device, ownLock)
        const context = await editContext(device, scansOf(verified, options))
        const proposal = openProposalOf(context, confirmation.proposal)
        const checked = await checkEdit(device, context, proposal.action, proposal.path, false)
        const { opens } =
            proposal.action === 'allow'
                ? await allowOpens(device, context, proposal.path)
                : { opens: [] }
        if (!sameList(confirmation.opens, opens)) {
            throw new Error(
                `the published notes that would link to a file of the folder changed since the dialog showed them (now: ${listText(opens)}), so nothing is applied: open the dialog of the proposal again`
            )
        }
        if (
            !sameList(confirmation.removes, checked.removes) ||
            !sameList(confirmation.affects, checked.affects)
        ) {
            throw new Error(
                `the entries that the proposal takes away from the content store, or the published notes that would lose an attachment, changed since the dialog showed them (now: ${listText(checked.removes)} leave; ${listText(checked.affects)} lose an attachment), so nothing is applied: open the dialog of the proposal again`
            )
        }
        const event = makeEvent({
            action: proposal.action,
            device: run.device,
            face: run.face,
            path: proposal.path,
            proposal: proposal.id,
            removes: checked.removes,
            affects: checked.affects,
            state: 'confirmed',
            time: run.time
        })
        await applyEvent(device, context, event, checked, run, owed, ownLock)
        return event
    })
}

/** The author rejects a proposal, in the view (rule 7): only its event is written. The result is the event. */
export async function rejectProposal(
    given: Device,
    id: string,
    run: Run,
    options: EditOptions = {}
): Promise<EditEvent> {
    const device = forRun(given)
    checkRun(run)
    checkAuthor(run)
    return await withLock(device, editHolder(run), async (ownLock) => {
        const { owed, verified } = await prepareEdit(device, ownLock)
        const context = await editContext(device, scansOf(verified, options))
        const proposal = openProposalOf(context, id)
        const event = makeEvent({
            action: proposal.action,
            device: run.device,
            face: run.face,
            path: proposal.path,
            proposal: proposal.id,
            state: 'rejected',
            time: run.time
        })
        await applyEvent(device, context, event, { removes: [], affects: [] }, run, owed, ownLock)
        return event
    })
}

/**
 * The edits of the settings of the content store that the publication center
 * makes (R114): the two lists of folders, the ignored paths of the
 * canvases (issue 164), and the home topics (R153).
 */
export const STORE_SETTING_ACTIONS = [
    'deny',
    'allow',
    'noindex',
    'index',
    'ignore',
    'unignore',
    'topic',
    'untopic',
    'raise',
    'pattern',
    'unpattern',
    'type',
    'untype',
    'thirdparty',
    'unthirdparty',
    'reserved',
    'unreserved',
    'hide',
    'show'
] as const
export type StoreSettingAction = (typeof STORE_SETTING_ACTIONS)[number]

/**
 * A change of a setting of the content store, as its dialog shows it (R114):
 * the edit, and the lists of a review of a proposal (rules 7 and 11). A
 * change of the noindex folders has empty lists: it publishes nothing and
 * takes nothing away.
 */
export type StoreSettingReview = Omit<ProposalReview, 'proposal'> & {
    readonly action: StoreSettingAction
    readonly path: string
}

function checkStoreSetting(request: EditRequest): asserts request is EditRequest & {
    readonly action: StoreSettingAction
} {
    if (!(STORE_SETTING_ACTIONS as readonly string[]).includes(request.action)) {
        throw new Error(
            `"${request.action}" is not a setting of the content store: the settings are the deny list (deny, allow), the noindex folders (noindex, index), the ignored paths of the canvases (ignore, unignore), the home topics (topic, untopic, raise), the name patterns (pattern, unpattern), the excluded note types (type, untype), the third-party note types (thirdparty, unthirdparty), the all-rights-reserved note types (reserved, unreserved) and the private properties (hide, show)`
        )
    }
    // The ignore property of a note is an edit of the note, not a setting.
    if (isNoteEdit(request.action) && !isCanvasFile(request.path)) {
        throw new Error(
            `"${request.path}" is not a canvas, so its ${request.action} is not a setting of the content store: the ignored paths hold canvases only, and a note is guarded by its property publish_ignore`
        )
    }
}

/**
 * What an `unignore` of a canvas opens (rule 12 of "The edits of the guards",
 * issue 164): 1 candidate when the canvas becomes a new canvas, and the
 * canvas in `inside` when it still has a published entry (an `ignore` that no
 * publication applied yet). From one read, with the list without the canvas.
 */
async function unignoreOpens(
    device: Device,
    context: EditContext,
    path: string
): Promise<{ candidates: number; inside: string[] }> {
    const { scan, guarding } = await scansOfOneRead(
        device,
        context.log,
        context.configuration,
        context.scans
    )
    const after = await scan(await guarding(context.configuration.denyList), {
        ignoredPaths: (context.ignoredNow ?? context.configuration.ignoredPaths).filter(
            (one) => one !== path
        )
    })
    const published = after.manifest.get(path)?.state === 'published'
    return {
        candidates: after.queue.new.includes(path) ? 1 : 0,
        inside: published ? [path] : []
    }
}

/** What a change of a setting opens: rule 11 for an `allow`, rule 12 for an `unignore` of a canvas. */
async function settingOpens(
    device: Device,
    context: EditContext,
    request: EditRequest
): Promise<Pick<ProposalReview, 'opens' | 'candidates' | 'inside' | 'linkingCandidates'>> {
    if (request.action === 'allow') {
        return await allowOpens(device, context, request.path)
    }
    if (request.action === 'unignore') {
        return {
            opens: [],
            linkingCandidates: [],
            ...(await unignoreOpens(device, context, request.path))
        }
    }
    return { opens: [], candidates: 0, inside: [], linkingCandidates: [] }
}

/**
 * What a change of a setting of the content store would do now, for the
 * dialog of the publication center (R114): the checks of rule 3 of "The edits
 * of the guards" (an open proposal with the same action and path stops it
 * too), and the lists `removes` and `affects` of a `deny`, and what an
 * `allow` opens (rule 11). It reads no network, takes no lock and writes
 * nothing; it stops while the lock of the device is taken or a run stopped
 * halfway, as `status` does.
 */
export async function reviewStoreSetting(
    given: Device,
    request: EditRequest,
    options: EditOptions = {}
): Promise<StoreSettingReview> {
    checkStoreSetting(request)
    const device = forRun(given)
    await refuseWhenLocked(device)
    if ((await readJournal(device))?.step === 'write') {
        throw new Error(
            'a run stopped halfway on this device. The review of a change writes nothing, so it does not put the copy back: the next plan, publish, takedown or edit puts it back'
        )
    }
    const verified = await device.store.verify('none')
    const context = await editContext(device, scansOf(verified, options))
    const checked = await checkEdit(device, context, request.action, request.path, true)
    const opened = await settingOpens(device, context, request)
    return {
        action: request.action,
        path: request.path,
        removes: checked.removes,
        affects: checked.affects,
        ...opened
    }
}

/**
 * The author changes a setting of the content store in the publication
 * center (R114). It is an edit of the guards from the face `plugin`, with the
 * lock, the fetch, the refusal of a copy that is behind, and the check of the
 * seal (rule 21). An edit that would apply alone (a `deny` that takes nothing
 * away, a `noindex`, an `index`) applies. Else (an `allow`, a `deny` that
 * takes entries or attachments away) the author confirms it in the dialog:
 * the proposal and its confirmation go into one commit, as `confirmProposal`
 * writes them, and the lists must be the ones that the dialog showed, else
 * nothing is applied. The forced removals of a `deny` follow the rules of a
 * publication: the next publication takes them (rule 4). The result is the
 * events, in the order of the log.
 */
export async function changeStoreSetting(
    given: Device,
    review: StoreSettingReview,
    run: Run,
    options: EditOptions = {}
): Promise<readonly EditEvent[]> {
    const request = { action: review.action, path: review.path }
    checkStoreSetting(request)
    const device = forRun(given)
    checkRun(run)
    checkAuthor(run)
    return await withLock(device, editHolder(run), async (ownLock) => {
        const { owed, verified } = await prepareEdit(device, ownLock)
        const context = await editContext(device, scansOf(verified, options))
        const checked = await checkEdit(device, context, request.action, request.path, true)
        const { opens, candidates, inside } = await settingOpens(device, context, request)
        // An unignore of a canvas compares what it opens too (issue 164).
        const unignore = request.action === 'unignore'
        if (
            !sameList(review.opens, opens) ||
            !sameList(review.removes, checked.removes) ||
            !sameList(review.affects, checked.affects) ||
            (unignore && (review.candidates !== candidates || !sameList(review.inside, inside)))
        ) {
            throw new Error(
                `what the change does changed since the dialog showed it (now: ${listText(checked.removes)} leave; ${listText(checked.affects)} lose an attachment; ${listText(opens)} would link to a file of the folder${unignore ? `; ${listText(inside)} still published` : ''}), so nothing is applied: open the dialog again`
            )
        }
        const fields = {
            action: request.action,
            device: run.device,
            face: run.face,
            path: request.path,
            time: run.time
        }
        const alone =
            !isAlwaysProposed(request.action, run.face) &&
            checked.removes.length === 0 &&
            checked.affects.length === 0
        if (alone) {
            const event = makeEvent({ ...fields, state: 'applied' })
            await applyEvent(device, context, event, checked, run, owed, ownLock)
            return [event]
        }
        const lists = { removes: checked.removes, affects: checked.affects }
        const proposal = makeEvent({ ...fields, ...lists, state: 'proposed' })
        const confirmed = makeEvent({
            ...fields,
            ...lists,
            proposal: proposal.id,
            state: 'confirmed'
        })
        // One commit holds both events: the log has the proposal before its confirmation.
        const withProposal = { ...context, log: withEvent(context.log, proposal) }
        await applyEvent(device, withProposal, confirmed, checked, run, owed, ownLock)
        return [proposal, confirmed]
    })
}

/**
 * The exclusion of one note or canvas by the author (issue 225): `ignore`
 * writes the property `publish_ignore` of a note, or puts a canvas on the
 * ignored paths; `unignore` takes the property away, or the canvas off the
 * list.
 */
export type ExclusionAction = 'ignore' | 'unignore'

function checkExclusion(request: EditRequest): asserts request is EditRequest & {
    readonly action: ExclusionAction
} {
    if (request.action !== 'ignore' && request.action !== 'unignore') {
        throw new Error(
            `"${request.action}" is not an exclusion: the actions are ignore and unignore`
        )
    }
}

/**
 * What the manifest says of the notes and canvases that the author excludes
 * from the menus of the publication center, or lets be published again
 * (issue 270, R174).
 */
// A type alias, not an interface: the canonical form takes any object of data.
export type ExclusionFacts = {
    /** The paths with a published entry, sorted: they leave the site at the next publication (rule 4). */
    readonly published: readonly string[]
    /**
     * The attachments that only these published entries use, sorted: they
     * leave the site with them at the next publication (R88).
     */
    readonly attachments: readonly string[]
    /** The published ones whose file has the published text now (R108), sorted. */
    readonly publishedText: readonly string[]
}

/**
 * The manifest of the copy, as a scan reads it: from the stored state when
 * the check of the copy found it clean at the commit of the stored manifest
 * (R121), else from its files.
 */
async function manifestOfCopy(
    device: Device,
    verified: Verified
): Promise<Map<string, ManifestEntry>> {
    const { origin } = verified
    const state = origin === undefined ? undefined : await StoredState.open(device)
    const { entries } = await manifestOf(
        device,
        verified.head,
        verified.manifestBlobs,
        state === undefined || origin === undefined ? undefined : { state, origin }
    )
    return entries
}

/** True when the note or the canvas at this path has the text of its published entry (R108). */
async function hasPublishedText(
    device: Device,
    path: string,
    entry: ManifestEntry,
    fingerprintIgnored: readonly string[]
): Promise<boolean> {
    if (isCanvasFile(path)) {
        const bytes = await device.vault.readBytes(path)
        if (bytes === undefined) {
            return false
        }
        // The fingerprint of a canvas is its source hash: it has no properties (issue 163).
        const hash = bytesHash(bytes)
        return hash === entry.sourceHash || isPublishedFingerprint(entry, hash, fingerprintIgnored)
    }
    const text = await device.vault.read(path)
    if (text === undefined) {
        return false
    }
    const facts = noteFactsOf(text, fingerprintIgnored)
    return (
        facts.sourceHash === entry.sourceHash ||
        isPublishedFingerprint(entry, facts.fingerprint, fingerprintIgnored)
    )
}

/**
 * What the exclusion of these notes and canvases takes from the site, for
 * the confirmation of the publication center (issue 270, R174): the ones
 * with a published entry, and the attachments that no other published entry
 * uses. With `texts`, also the published ones whose file has the published
 * text now, for the lists after "Publish again". It reads the manifest and
 * each of these files once: no scan of the vault, no lock, no write.
 */
export async function exclusionFacts(
    given: Device,
    paths: readonly string[],
    texts = false
): Promise<ExclusionFacts> {
    const device = forRun(given)
    const verified = await device.store.verify('none')
    const manifest = await manifestOfCopy(device, verified)
    const asked = new Set(paths)
    const published = sortByCodePoint(
        [...asked].filter((path) => manifest.get(path)?.state === 'published')
    )
    // The files that a published entry outside the batch uses stay on the site.
    const kept = new Set<string>()
    for (const [path, entry] of manifest) {
        if (entry.state === 'published' && !asked.has(path)) {
            for (const attachment of entry.attachments) {
                kept.add(attachment.hash)
            }
        }
    }
    const attachments = new Set<string>()
    const publishedText: string[] = []
    const fingerprintIgnored = texts
        ? parseConfiguration(await configurationText(device)).fingerprintIgnoredProperties
        : []
    for (const path of published) {
        const entry = manifest.get(path)
        if (entry === undefined) {
            continue
        }
        for (const attachment of entry.attachments) {
            if (!kept.has(attachment.hash)) {
                attachments.add(attachment.path)
            }
        }
        if (texts && (await hasPublishedText(device, path, entry, fingerprintIgnored))) {
            publishedText.push(path)
        }
    }
    return {
        published,
        attachments: sortByCodePoint([...attachments]),
        publishedText: sortByCodePoint(publishedText)
    }
}

/**
 * The author excludes one note from the menus of the publication center, or
 * lets it be published again (issue 270, R174): the property
 * `publish_ignore` is written into the note, or taken out of it, through the
 * vault (in the plugin, through Obsidian), with the checks of the edit of a
 * note (rule 3), and nothing else: no lock, no event in the log of the
 * edits, no commit. The guard reads the property at each run (rule 4). An
 * agent and the command line keep the logged edit (`edit`).
 */
export async function writeExclusionProperty(
    given: Device,
    action: ExclusionAction,
    path: string
): Promise<void> {
    checkExclusion({ action, path })
    if (!isVaultPath(path)) {
        throw new Error(
            `"${path}" is not a vault path: write it as "Folder/Note.md", relative to the root of the vault`
        )
    }
    const device = forRun(given)
    const configuration = parseConfiguration(await configurationText(device))
    const note = await checkNoteEdit(device, configuration, action, path)
    await writeIgnore(device, path, note)
}

/**
 * The author excludes canvases from the menus of the publication center, or
 * lets them be published again (issue 270, R174): the ignored paths of the
 * configuration, in one sealed commit and one push with their events, as
 * R129 wants, but with no scan of the vault. The list is read after the
 * moves of the journals, from the files at the paths that they name; the
 * removal of a canvas comes from its manifest entry; a canvas whose text is
 * not its published text keeps its update held (rule 12). A push never
 * publishes or deploys (rules 4 and 19). The result is the events, in the
 * order of the log.
 */
export async function changeCanvasExclusions(
    given: Device,
    requests: readonly { readonly action: ExclusionAction; readonly path: string }[],
    run: Run
): Promise<readonly EditEvent[]> {
    const device = forRun(given)
    checkRun(run)
    checkAuthor(run)
    return await withLock(device, editHolder(run), async (ownLock) => {
        const { owed, verified } = await prepareEdit(device, ownLock)
        const context = await editContext(device)
        const { configuration } = context
        const journals = await readJournals(
            device.renames,
            parseMarkers(await device.store.read(RENAMES_FILE))
        )
        // The files at the paths that the list names, before and after the moves.
        const named = new Set(
            configuration.ignoredPaths.flatMap((path) => [path, movedPath(path, journals.lines)])
        )
        const present = new Set<string>()
        for (const path of named) {
            if (!isOutsideVault(path) && (await device.vault.size(path)) !== undefined) {
                present.add(path)
            }
        }
        let ignored = ignoredPathsAfterMoves(configuration.ignoredPaths, journals.lines, (path) =>
            present.has(path)
        )
        const manifest = await manifestOfCopy(device, verified)
        const events: EditEvent[] = []
        const held: ManifestEntry[] = []
        for (const { action, path } of requests) {
            checkExclusion({ action, path })
            if (!isCanvasFile(path) || !isVaultPath(path)) {
                throw new Error(`"${path}" is not a canvas: its name does not end in .canvas`)
            }
            if (action === 'ignore') {
                const guard = guardOfPath(path, configuration)
                if (guard !== undefined) {
                    throw new Error(
                        guard === 'name-pattern'
                            ? `"${path}" has a name that a name pattern matches, which guards it already`
                            : `"${path}" is in a folder of the deny list, which guards it already`
                    )
                }
                if (isOutsideVault(path) || (await device.vault.size(path)) === undefined) {
                    throw new Error(
                        `there is no canvas at "${path}" in the vault, with exactly that path (letter case and Unicode form)`
                    )
                }
                if (ignored.includes(path)) {
                    throw new Error(`"${path}" is already on the ignored paths`)
                }
                refuseInexactNumbers(context.configurationText)
            } else if (!ignored.includes(path)) {
                throw new Error(`"${path}" is not an entry of the ignored paths`)
            }
            refuseOpenProposal(context, action, path, true)
            const entry = manifest.get(path)
            // A canvas under a guard leaves the content store with its entry (rule 4, R64).
            const removes = action === 'ignore' && entry !== undefined ? [path] : []
            const fields = { action, device: run.device, face: run.face, path, time: run.time }
            if (!isAlwaysProposed(action, run.face) && removes.length === 0) {
                events.push(makeEvent({ ...fields, state: 'applied' }))
            } else {
                const lists = { removes, affects: [] }
                const proposal = makeEvent({ ...fields, ...lists, state: 'proposed' })
                events.push(
                    proposal,
                    makeEvent({ ...fields, ...lists, proposal: proposal.id, state: 'confirmed' })
                )
            }
            ignored =
                action === 'ignore' ? [...ignored, path] : ignored.filter((one) => one !== path)
            if (
                action === 'unignore' &&
                entry?.state === 'published' &&
                !(await hasPublishedText(
                    device,
                    path,
                    entry,
                    configuration.fingerprintIgnoredProperties
                ))
            ) {
                held.push(entry)
            }
        }
        await commitEvent(
            device,
            context,
            events,
            configurationWith(context.configurationText, 'ignoredPaths', ignored),
            run,
            owed,
            ownLock,
            'Nothing is applied',
            held
        )
        return events
    })
}

/** What a confirmation of the state of the content store did (R104). */
// A type alias, not an interface: the canonical form takes any object of data.
export type StateConfirmation = {
    /** False when the state was sealed already: nothing was written. */
    readonly confirmed: boolean
    /** The difference that the confirmation sealed. */
    readonly difference?: StoreDifference
}

/** The form of the id of a commit: SHA-1 or SHA-256. */
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u

/**
 * The author confirms the state of the content store after a difference
 * (R104, "The seal of the content store", rule 8): one commit with no change
 * of a file, sealed, on top of the last commit, which must be the one that
 * the author read the difference of.
 */
export async function confirmState(
    given: Device,
    head: string,
    run: Run
): Promise<StateConfirmation> {
    const device = forRun(given)
    checkRun(run)
    // The author reads the difference: an agent never confirms it (R117).
    if (run.face === 'mcp-server') {
        throw new Error(
            'only the author confirms a state of the content store that differs, never an agent (decision R117): the author reads the difference and confirms it in the publication center of Obsidian or with the command confirm-state of the command line program'
        )
    }
    if (!COMMIT_ID.test(head)) {
        throw new Error(
            'the commit to confirm must be the 40 or 64 small hexadecimal digits of a commit'
        )
    }
    return await withLock(device, editHolder(run), async (ownLock) => {
        await recover(device, ownLock)
        refuseWhenBehind((await device.store.verify('must')).behind)
        const key = await sealKey(device)
        const checked = await checkSeal(device.store.sealed, key)
        if (checked.status === 'empty') {
            throw new Error('the content store has no commit: there is no state to confirm')
        }
        if (checked.status === 'sealed') {
            return { confirmed: false }
        }
        const { difference } = checked
        if (difference.head !== head) {
            throw new Error(
                `the content store changed since the difference that you read: its last commit is now ${difference.head}, not ${head}. Read the difference again (status or plan), then confirm that commit`
            )
        }
        await ownLock()
        await device.store.commitAndPush(
            [
                'Confirm the state of the content store',
                '',
                `Confirmed: ${head}`,
                `Device: ${run.device}`,
                `Face: ${run.face}`
            ].join('\n'),
            [],
            (parents, files) => sealOf(key, parents, files)
        )
        return { confirmed: true, difference }
    })
}
