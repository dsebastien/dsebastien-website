import { isCanvasFile } from './canvas.ts'
import { changedLists } from './changed-lists.ts'
import type { ListNote, ListShapes, NoteLinks } from './changed-lists.ts'
import { fingerprintOf, sourceOf } from './clean.ts'
import { configurationText, parseConfiguration } from './configuration.ts'
import type { Configuration } from './configuration.ts'
import { readsPublication } from './frozen.ts'
import { guardOf } from './guards.ts'
import { contentHash } from './hash.ts'
import { keepsOlderFingerprint, readManifest } from './manifest.ts'
import { obsidianTwins } from './names.ts'
import { sortByCodePoint } from './order.ts'
import type { Device, RefreshOptions, Vault } from './ports.ts'
import { scanDenied, scanVault } from './queue.ts'

// The refresh of the frozen lists after a publication, an unpublish and a
// takedown (decision R84, issue 134), in Obsidian only: the Rust program has
// no refresh (PUB-101). The run is done when it starts: what it reports
// fails no run.

export { PUBLICATION_PROPERTIES } from './frozen.ts'

/** What the refresh after a run did, for the author. Outside the parity rule. */
export interface ListsAfterRun {
    /** The notes that the refresh wrote, sorted by path. */
    readonly listsRefreshed: readonly string[]
    /** Why a note was not refreshed, in the form of the refresh before a plan. */
    readonly refreshProblems: readonly { readonly path: string; readonly message: string }[]
    /** The count of the notes that the refresh asked the serializer about, once it found them (R131). */
    readonly asked?: number
    /** The count of the notes that the rule of the changed lists left out (R131). */
    readonly leftOut?: number
    /** A note that the run wrote and whose links Obsidian does not know for sure: every note was asked (R131). */
    readonly linksUnknown?: string
    /** True when an earlier refresh after a run did not run to its end: every note was asked (R131). */
    readonly owed?: true
    /** The count of the notes asked only because an earlier refresh left them to do (issue 231). */
    readonly continued?: number
    /**
     * The notes that the refresh asked and did not refresh to their end:
     * stopped, not settled, timed out or never reached. The mark of an owed
     * refresh keeps them (issue 231). Absent when there are none.
     */
    readonly remaining?: readonly string[]
    /**
     * True when the refresh ran to its end: the serializer answered for every
     * asked note, whatever its answer (R131). Absent when it did not.
     */
    readonly ranToEnd?: true
}

/**
 * What the run changed, for the rule of the changed lists (R131): the notes
 * whose state property it set or removed, and the links of Obsidian.
 */
export interface RunChanges {
    readonly written: readonly string[]
    readonly links: NoteLinks
    /**
     * The mark of an owed refresh as it was before this run set it: an
     * earlier refresh did not run to its end, so every note is asked (R131).
     */
    readonly owed: boolean
    /**
     * The notes that an earlier refresh left to do (issue 231): asked with the
     * notes of the rule. Not read when `owed` is true: every note is asked.
     */
    readonly owedPaths?: readonly string[]
    /**
     * What the index of facts of the plugin knows of a note (issue 232 S1),
     * or `undefined` for a note that it does not know. With it, the refresh
     * takes the notes with a list and the shapes of their lists from the
     * index, and reads only the notes that it asks (issue 186).
     */
    readonly known?: (path: string) => KnownLists | undefined
}

/** What the index of facts keeps of the lists of a note (issue 186). */
export interface KnownLists {
    /** The note has a list to refresh whose query names a property of the publication (R84). */
    readonly readsPublication: boolean
    /** The shapes of its lists (rule 11 of "The frozen lists of a note"). */
    readonly lists: ListShapes
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/** The technical detail goes to the console only (rule 23). */
function detail(what: string, error: unknown): void {
    console.warn(`Vault Publish: ${what}: ${messageOf(error)}`)
}

/**
 * What a scan of the vault found, for the refresh after a run: the rare
 * notes whose list reads a property of the publication. So the refresh
 * reads the texts of the vault no second time.
 */
export class SeenNotes {
    readonly candidates = new Set<string>()
    /**
     * With the facts of the index of facts of the plugin (issue 232, S4): the
     * notes whose facts it knows. The refresh reads every other note of the
     * vault. `undefined`: the scan of a check saw every note.
     */
    known: Set<string> | undefined

    note(path: string, text: string): void {
        if (readsPublication(text)) {
            this.candidates.add(path)
        }
    }

    /**
     * A note whose list reads a property of the publication, as the check
     * found it, also from the stored state, where no text is read (R121).
     */
    reader(path: string): void {
        this.candidates.add(path)
    }

    /** A note whose facts the index of facts holds, and whether its list reads a property of the publication. */
    indexed(path: string, reads: boolean): void {
        ;(this.known ??= new Set()).add(path)
        if (reads) {
            this.candidates.add(path)
        }
    }
}

/** The reason of every note when the serializer fails with an error (the detail is in the console). */
const FAILED = 'the update of the lists stopped on an error: they stay as they are'

/** The reason of a note whose text cannot be read, for the author (the detail is in the console). */
const NOT_READ = 'the note cannot be read, so its lists are not updated'

/** The line of a refresh that the author stopped before it asked the serializer (issue 231). */
export const REFRESH_STOPPED =
    'the update of the lists was stopped: it goes on at the next publication'

/** The reason of a note that the refresh leaves out because it is older than the published version (R108). */
export const OLDER_NOT_REFRESHED = 'older than the published version, not refreshed'

/**
 * The test of a note that is older than the published version, for the
 * refresh (R108): it is in the list of the check after the run, or a
 * published entry with another source keeps the fingerprint of the text read
 * just before the call as an older fingerprint than the published one, at
 * any path. A text with the fingerprint of the published text is no older
 * text (issue 230). A check can be older than that text: the refresh waits
 * for the index, and a sync can bring the older text meanwhile.
 */
async function olderTest(
    device: Device,
    configuration: Configuration,
    check: CheckAfterRun | undefined
): Promise<(path: string, text: string) => boolean> {
    const older = new Set(check?.older ?? [])
    const ignored = configuration.fingerprintIgnoredProperties
    const published = [...(await readManifest(device.store)).values()].filter(
        (entry) => entry.state === 'published'
    )
    return (path, text) => {
        if (older.has(path)) {
            return true
        }
        const fingerprint = fingerprintOf(text, ignored)
        const source = contentHash(sourceOf(text))
        return published.some(
            (entry) =>
                entry.sourceHash !== source && keepsOlderFingerprint(entry, fingerprint, ignored)
        )
    }
}

/**
 * The check after a run, for its refresh: the notes that it read, and the
 * notes of its queue that are older than the published version (R108).
 */
export interface CheckAfterRun {
    readonly seen: SeenNotes
    readonly older: readonly string[]
}

/** A vault that gives each note that it reads to `seen`. */
export function seeingVault(vault: Vault, seen: SeenNotes): Vault {
    return {
        list: (folder) => vault.list(folder),
        listNames: (folder) => vault.listNames(folder),
        read: async (path) => {
            const text = await vault.read(path)
            if (text !== undefined && path.endsWith('.md')) {
                seen.note(path, text)
            }
            return text
        },
        readBytes: (path) => vault.readBytes(path),
        size: (path) => vault.size(path),
        ...(vault.stat === undefined
            ? {}
            : { stat: (path: string) => vault.stat?.(path) ?? Promise.resolve(undefined) }),
        hasFolder: (path) => vault.hasFolder(path),
        write: (path, text, before) => vault.write(path, text, before),
        forRun: () => seeingVault(vault.forRun(), seen)
    }
}

/**
 * The notes to refresh after a run: the notes outside the guards with a list
 * to refresh (rule 4 of "The frozen lists of a note") whose query names a
 * property of `PUBLICATION_PROPERTIES`, sorted by path. With `known` of
 * `changes`, the facts of the index of facts, with no read (issue 186). For
 * a note that it does not know: with `seen`, the notes that it found (the
 * texts of a check, or the index of issue 232 S4); else, and for a note that
 * `seen` did not see, one read of each note outside the folders of the deny
 * list. The notes are always listed again, which reads no file, for the
 * twins. A note with a twin is not asked (R72), also a twin of a file of the
 * deny list or of another file (issue 115), and the serializer face does not
 * ask a path that Obsidian changes (issue 110). Each note to ask is read
 * again just before the call, and its guards are checked on that text; a
 * note of the index that the rule leaves out is not read. A note that is
 * older than the published version is never asked (R108): the refresh would
 * rewrite its text, and the next plan would take it by default. `check` is the check after the run:
 * the notes that it read and its list `olderThanPublished`. Without it, a
 * note is older when a published entry with another source keeps its
 * fingerprint as an older fingerprint than the published one, at any path (a
 * move of a journal is not applied): it fails closed. With `changes`, a note
 * whose list cannot change is left out (R131, rule 11 of "The frozen lists of
 * a note"), before the test of an older note; without it, none is.
 */
export async function notesToRefreshAfter(
    device: Device,
    check?: CheckAfterRun,
    changes?: RunChanges
): Promise<{
    readonly paths: string[]
    readonly problems: { readonly path: string; readonly message: string }[]
    /** The notes that the rule of the changed lists left out, sorted by path. */
    readonly leftOut: string[]
    /** A written note whose links Obsidian does not know for sure: every note is asked. */
    readonly linksUnknown?: string
    /** True when every note is asked because a refresh is owed (R131). */
    readonly owed?: true
    /** The count of the notes asked only because an earlier refresh left them to do (issue 231). */
    readonly continued?: number
    /** The notes that could not be read, sorted by path: they stay owed (review of issue 231). */
    readonly unread?: string[]
}> {
    const vault = device.vault.forRun()
    const configuration = parseConfiguration(await configurationText(device))
    const seen = check?.seen
    const isOlder = await olderTest(device, configuration, check)
    const problems: { path: string; message: string }[] = []
    // A read error can pass: such a note stays owed (review of issue 231).
    const unread: string[] = []
    /** The text of now of a note, or `undefined` when it cannot be read (it is reported). */
    const readNow = async (path: string): Promise<{ text: string | undefined } | undefined> => {
        try {
            return { text: await vault.read(path) }
        } catch (error) {
            detail(`the note "${path}" cannot be read`, error)
            problems.push({ path, message: NOT_READ })
            unread.push(path)
            return undefined
        }
    }
    // The listing reads no file: the twins are computed over every file of
    // now, whatever the check read (R72, issue 115).
    const { notes, others } = await scanVault(vault, configuration)
    // The notes that the index of facts knows: their lists come from it,
    // and only the notes that the refresh asks are read (issue 186).
    const known = changes?.known
    const fromIndex = new Map<string, ListShapes>()
    // A check that saw every note (no `known` of `seen`) found them all.
    const sawAll = seen !== undefined && seen.known === undefined
    const candidates: string[] = known === undefined && sawAll ? [...seen.candidates] : []
    for (const path of known === undefined && sawAll ? [] : notes) {
        // A canvas has no list to refresh (section "The source of a canvas").
        if (isCanvasFile(path)) {
            continue
        }
        const facts = known?.(path)
        if (facts !== undefined) {
            if (facts.readsPublication) {
                fromIndex.set(path, facts.lists)
            }
        } else if (seen?.candidates.has(path) === true) {
            // Read just before the call, as every note found.
            candidates.push(path)
        } else if (!sawAll && seen?.known?.has(path) !== true) {
            // The notes that no check and no index saw are read (issue 232, S4).
            const read = await readNow(path)
            if (read?.text !== undefined && readsPublication(read.text)) {
                candidates.push(path)
            }
        }
    }
    const { files: denied } = await scanDenied(vault, configuration)
    const twins = obsidianTwins([...notes, ...others, ...denied])
    /** The text of now of a note whose list reads the property, outside the guards, or `undefined`. */
    const listText = async (path: string): Promise<string | undefined> => {
        // The text of now: a guard added since the scan is seen.
        const text = (await readNow(path))?.text
        return text !== undefined &&
            readsPublication(text) &&
            guardOf(path, text, configuration) === undefined
            ? text
            : undefined
    }
    const kept: ListNote[] = []
    const texts = new Map<string, string>()
    for (const path of candidates) {
        if (twins.has(path)) {
            continue
        }
        const text = await listText(path)
        if (text !== undefined) {
            kept.push({ path, text })
            texts.set(path, text)
        }
    }
    for (const [path, lists] of fromIndex) {
        if (!twins.has(path)) {
            kept.push({ path, lists })
        }
    }
    // The rule of the changed lists comes first: a note that it leaves out is
    // not reported as older (R131).
    const selected: ReturnType<typeof changedLists> =
        changes === undefined || changes.owed
            ? { asked: kept.map((one) => one.path), leftOut: [] }
            : changedLists(kept, changes.written, changes.links)
    const { linksUnknown } = selected
    // The notes that an earlier refresh left to do are asked too (issue 231). A
    // path that is no note with a list to refresh any more leaves the mark.
    const leftToDo = new Set(changes?.owed === true ? [] : (changes?.owedPaths ?? []))
    const resumed = selected.leftOut.filter((path) => leftToDo.has(path))
    const leftOut = selected.leftOut.filter((path) => !leftToDo.has(path))
    // A note of the index is read only now, when it is asked: its guards are
    // checked on its text of now, and a note with no list any more is not
    // asked (issue 186).
    const asked: string[] = []
    for (const path of [...selected.asked, ...resumed]) {
        if (!fromIndex.has(path) || texts.has(path)) {
            asked.push(path)
            continue
        }
        const text = await listText(path)
        if (text !== undefined) {
            asked.push(path)
            texts.set(path, text)
        }
    }
    const paths: string[] = []
    for (const path of asked) {
        if (isOlder(path, texts.get(path) ?? '')) {
            // Named in the report, with its reason (rule 10 of the frozen lists).
            problems.push({ path, message: OLDER_NOT_REFRESHED })
        } else {
            paths.push(path)
        }
    }
    return {
        paths: sortByCodePoint(paths),
        problems,
        leftOut: sortByCodePoint(leftOut),
        ...(linksUnknown === undefined ? {} : { linksUnknown }),
        ...(changes?.owed === true ? { owed: true as const } : {}),
        ...(resumed.length > 0 ? { continued: resumed.length } : {}),
        ...(unread.length > 0 ? { unread: sortByCodePoint(unread) } : {})
    }
}

/**
 * Asks the serializer of the device to refresh the notes of
 * `notesToRefreshAfter`, after the correction of the state property. It
 * never throws. Without a serializer, it asks nothing and reports nothing:
 * a refresh after a run is not owed. A note that the refresh writes and that
 * is published is a changed note for the next plan. `asking` gets the
 * count of the notes that it asks the serializer to refresh, just before the
 * call (issue 154): the view shows it while the serializer works. With
 * `changes`, it asks only the notes whose list can change (R131), and the
 * result gives the count of the notes asked and left out.
 */
export async function refreshAfterRun(
    device: Device,
    check?: CheckAfterRun,
    asking: (notes: number, paths: readonly string[]) => void = () => {},
    changes?: RunChanges,
    options?: RefreshOptions
): Promise<ListsAfterRun> {
    const { lists } = device
    if (lists === undefined) {
        return { listsRefreshed: [], refreshProblems: [] }
    }
    let found: Awaited<ReturnType<typeof notesToRefreshAfter>> | 'stopped'
    try {
        // The Stop of the author ends the search too (review of issue 231):
        // the search goes on unseen, and its result is dropped.
        found = await untilStopped(notesToRefreshAfter(device, check, changes), options?.signal)
    } catch (error) {
        detail('the notes with a list to refresh could not be found', error)
        return {
            listsRefreshed: [],
            refreshProblems: [
                {
                    path: '',
                    message:
                        'the notes with a list to update could not be found: the lists stay as they are'
                }
            ]
        }
    }
    if (found === 'stopped') {
        // The mark stays as it is: the next run goes on from there.
        return { listsRefreshed: [], refreshProblems: [{ path: '', message: REFRESH_STOPPED }] }
    }
    const { paths, problems } = found
    // A note that could not be read stays owed, with the notes not reached.
    const unread = found.unread ?? []
    const owedToo = (left: readonly string[]): Partial<ListsAfterRun> => {
        const all = [...new Set([...left, ...unread])]
        return all.length === 0 ? { ranToEnd: true as const } : { remaining: sortByCodePoint(all) }
    }
    const counts = {
        asked: paths.length,
        leftOut: found.leftOut.length,
        ...(found.linksUnknown === undefined ? {} : { linksUnknown: found.linksUnknown }),
        ...(found.owed === true ? { owed: true as const } : {}),
        ...(found.continued === undefined ? {} : { continued: found.continued })
    }
    if (paths.length === 0) {
        return { listsRefreshed: [], refreshProblems: problems, ...counts, ...owedToo([]) }
    }
    asking(paths.length, paths)
    try {
        const result = await lists.refresh(paths, 'after-run', options)
        // Every asked note answered, whatever the answer (R131). The notes that
        // it did not reach stay owed (issue 231).
        const answered = result.answered ?? result.refreshed
        const remaining = paths.filter((path) => !answered.has(path))
        return {
            listsRefreshed: sortByCodePoint([...result.written.keys()]),
            refreshProblems: [...problems, ...result.problems],
            ...counts,
            ...owedToo(remaining)
        }
    } catch (error) {
        detail('the refresh of the Dataview Serializer failed', error)
        return {
            listsRefreshed: [],
            refreshProblems: [...problems, ...paths.map((path) => ({ path, message: FAILED }))],
            ...counts,
            ...owedToo(paths)
        }
    }
}

/** The value of `work`, or `stopped` as soon as `signal` aborts (issue 231). */
export async function untilStopped<T>(
    work: Promise<T>,
    signal: AbortSignal | undefined
): Promise<T | 'stopped'> {
    if (signal === undefined) {
        return await work
    }
    if (signal.aborted) {
        // The work runs on; a failure of it is not seen.
        work.catch(() => undefined)
        return 'stopped'
    }
    let onAbort = (): void => undefined
    const stopped = new Promise<'stopped'>((resolve) => {
        onAbort = () => {
            resolve('stopped')
        }
        signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
        return await Promise.race([work, stopped])
    } finally {
        signal.removeEventListener('abort', onAbort)
        work.catch(() => undefined)
    }
}
