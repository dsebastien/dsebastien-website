import { changedLists } from './changed-lists.ts'
import type { ListNote, NoteLinks } from './changed-lists.ts'
import { fingerprintOf, sourceOf } from './clean.ts'
import { configurationText, parseConfiguration } from './configuration.ts'
import type { Configuration } from './configuration.ts'
import { readsPublication } from './frozen.ts'
import { guardOf } from './guards.ts'
import { contentHash } from './hash.ts'
import { keepsOlderFingerprint, readManifest } from './manifest.ts'
import { obsidianTwins } from './names.ts'
import { sortByCodePoint } from './order.ts'
import type { Device, Vault } from './ports.ts'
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
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/**
 * What a scan of the vault found, for the refresh after a run: the rare
 * notes whose list reads a property of the publication. So the refresh
 * reads the texts of the vault no second time.
 */
export class SeenNotes {
    readonly candidates = new Set<string>()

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
}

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
 * property of `PUBLICATION_PROPERTIES`, sorted by path. With `seen`, the
 * texts that the check after the run read; without it, one read of each
 * note outside the folders of the deny list. The notes are always listed
 * again, which reads no file, for the twins. A note with a twin is not
 * asked (R72), also a twin of a file of the deny list or of another file
 * (issue 115), and the serializer face does not ask a path that Obsidian
 * changes (issue 110). Each note is read again just before the call, and its
 * guards are checked on that text. A note that is older than the published
 * version is never asked (R108): the refresh would rewrite its text, and the
 * next plan would take it by default. `check` is the check after the run:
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
}> {
    const vault = device.vault.forRun()
    const configuration = parseConfiguration(await configurationText(device))
    const seen = check?.seen
    const isOlder = await olderTest(device, configuration, check)
    const problems: { path: string; message: string }[] = []
    // The listing reads no file: the twins are computed over every file of
    // now, whatever the check read (R72, issue 115).
    const { notes, others } = await scanVault(vault, configuration)
    let candidates: Iterable<string>
    if (seen === undefined) {
        const found: string[] = []
        for (const path of notes) {
            try {
                const text = await vault.read(path)
                if (text !== undefined && readsPublication(text)) {
                    found.push(path)
                }
            } catch (error) {
                problems.push({
                    path,
                    message: `the note cannot be read, so its lists are not refreshed: ${messageOf(error)}`
                })
            }
        }
        candidates = found
    } else {
        candidates = seen.candidates
    }
    const { files: denied } = await scanDenied(vault, configuration)
    const twins = obsidianTwins([...notes, ...others, ...denied])
    const kept: ListNote[] = []
    for (const path of candidates) {
        if (twins.has(path)) {
            continue
        }
        // The text of now: a guard added since the scan is seen.
        let text: string | undefined
        try {
            text = await vault.read(path)
        } catch (error) {
            problems.push({
                path,
                message: `the note cannot be read, so its lists are not refreshed: ${messageOf(error)}`
            })
            continue
        }
        if (
            text !== undefined &&
            readsPublication(text) &&
            guardOf(path, text, configuration) === undefined
        ) {
            kept.push({ path, text })
        }
    }
    // The rule of the changed lists comes first: a note that it leaves out is
    // not reported as older (R131).
    const selected: ReturnType<typeof changedLists> =
        changes === undefined || changes.owed
            ? { asked: kept.map((one) => one.path), leftOut: [] }
            : changedLists(kept, changes.written, changes.links)
    const { asked, leftOut, linksUnknown } = selected
    const texts = new Map(kept.map((one) => [one.path, one.text]))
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
        ...(changes?.owed === true ? { owed: true as const } : {})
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
    asking: (notes: number) => void = () => {},
    changes?: RunChanges
): Promise<ListsAfterRun> {
    const { lists } = device
    if (lists === undefined) {
        return { listsRefreshed: [], refreshProblems: [] }
    }
    let found: Awaited<ReturnType<typeof notesToRefreshAfter>>
    try {
        found = await notesToRefreshAfter(device, check, changes)
    } catch (error) {
        return {
            listsRefreshed: [],
            refreshProblems: [
                {
                    path: '',
                    message: `the notes with a list to refresh could not be found: ${messageOf(error)}`
                }
            ]
        }
    }
    const { paths, problems } = found
    const counts = {
        asked: paths.length,
        leftOut: found.leftOut.length,
        ...(found.linksUnknown === undefined ? {} : { linksUnknown: found.linksUnknown }),
        ...(found.owed === true ? { owed: true as const } : {})
    }
    if (paths.length === 0) {
        return { listsRefreshed: [], refreshProblems: problems, ...counts, ranToEnd: true }
    }
    asking(paths.length)
    try {
        const result = await lists.refresh(paths, 'after-run')
        // Every asked note answered, whatever the answer (R131).
        const answered = result.answered ?? result.refreshed
        return {
            listsRefreshed: sortByCodePoint([...result.written.keys()]),
            refreshProblems: [...problems, ...result.problems],
            ...counts,
            ...(paths.every((path) => answered.has(path)) ? { ranToEnd: true as const } : {})
        }
    } catch (error) {
        return {
            listsRefreshed: [],
            refreshProblems: [
                ...problems,
                ...paths.map((path) => ({
                    path,
                    message: `the refresh of the Dataview Serializer failed: ${messageOf(error)}`
                }))
            ],
            ...counts
        }
    }
}
