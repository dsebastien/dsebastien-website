// What the publishing logic needs from the place where it runs. The plugin
// gives the vault of Obsidian. The tests and the parity harness give folders.
// The logic itself never touches a file system, git or Obsidian.

import type { SealedHistory, TreeFile } from './seal.ts'

/** One name of a folder of the vault. */
export interface VaultEntry {
    readonly name: string
    readonly kind: 'file' | 'folder'
}

/**
 * What the file system says of a file without a read of its bytes (issue
 * 151, R121): its size, the time of its last change of content and of its
 * last change of any kind (in milliseconds since 1970), and the identity of
 * the file on its file system (device and file number, `''` when the system
 * gives none). A write, a `utimes`, a swap and a copy that keeps the time all
 * change one of them.
 */
export interface FileStat {
    readonly size: number
    readonly mtime: number
    readonly ctime: number
    readonly file: string
}

/** The vault: the only source of content. */
export interface Vault {
    /**
     * The files and the folders of one folder of the vault, by their names, in
     * any order. The root is the empty path. A symbolic link is not a file and
     * not a folder of the vault, so it is not in the result.
     */
    list(folder: string): Promise<VaultEntry[]>
    /**
     * The names of one folder, as `list`, but also the names that Windows
     * changes (a dot or a space at the end, the name of a device), each
     * listed by its exact name (issue 79). Only the scan of the folders of the
     * deny list calls it, and only to collect names: no file is read through
     * it. The folder can be such a name too. It is never kept for the run.
     */
    listNames(folder: string): Promise<VaultEntry[]>
    /**
     * The text of the file with exactly this vault path. `undefined` when the
     * vault has no such file: each part of the path must be a name of the
     * folder listing, with the same letter case, and a symbolic link is not a
     * file of the vault. It throws when the file is not valid UTF-8.
     */
    read(path: string): Promise<string | undefined>
    /**
     * The bytes of the file with exactly this vault path, as they are: the
     * same rules as `read`, for a file that is not a note. `undefined` when
     * the vault has no such file. It throws when the file cannot be read.
     */
    readBytes(path: string): Promise<Uint8Array | undefined>
    /**
     * The number of bytes of the file with exactly this vault path, from the
     * file system, without a read of its bytes: the same rules as `read`.
     * `undefined` when the vault has no such file. It throws when the size
     * cannot be read.
     */
    size(path: string): Promise<number | undefined>
    /**
     * The size and the time of the last change of the file with exactly this
     * vault path, from the file system, without a read of its bytes: the same
     * rules as `read`. `undefined` when the vault has no such file. It throws
     * when they cannot be read. A vault without it has no stored state of a
     * check (issue 151, R121): every check reads every file.
     */
    stat?(path: string): Promise<FileStat | undefined>
    /** True when the vault has a folder with exactly this vault path, which is not a symbolic link. */
    hasFolder(path: string): Promise<boolean>
    /**
     * Writes the text of a note, only while the note still holds `before`,
     * the text that the tool read. False when it holds another text now (it
     * changed during the run): nothing is written. In a folder, a stop of the
     * process during the write never leaves the note empty or half written:
     * the text goes into a hidden file of the same folder first, which is
     * then renamed. In Obsidian, the plugin writes through the vault of
     * Obsidian, as an edit in its editor, so a write never races with a save
     * of the editor.
     */
    write(path: string, text: string, before: string): Promise<boolean>
    /**
     * The vault for one run of the tool (`status`, `plan`, `publish`). It lists
     * each folder one time per run and keeps the listing until the end of the
     * run, so a scan does not list the folder of each note again (issue 69).
     * The tool asks for it at the start of each run, and never keeps it for a
     * later run: a folder renamed between two runs must be seen.
     */
    forRun(): Vault
}

/**
 * How a check of the copy reaches the content store: `none` reads no network
 * (`status`), `try` fetches and uses the last fetch when the content store
 * cannot be reached (`plan`), `must` fetches and throws when it cannot
 * (`publish`).
 */
export type Fetch = 'none' | 'try' | 'must'

/** What a check of the copy found. */
export interface Verified {
    /** The number of commits of the branch `main` of the content store, at the last fetch, that the copy does not have. */
    readonly behind: number
    /** False when the check tried to fetch and the content store could not be reached. */
    readonly reached: boolean
    /**
     * The last commit of the copy, whose files of the state the check found
     * clean, or `undefined` when the copy has no commit: the stored manifest
     * of that commit can be used (issue 151, R121).
     */
    readonly head?: string
    /** The address of the origin of the copy: a stored state of another content store is dropped. */
    readonly origin?: string
    /**
     * The git object id of each file of `manifest/` (one level) of the
     * commit `head`, from the listing that the check of the copy reads: a
     * stored manifest is used only when each of its texts has the id of the
     * file of the commit (R121).
     */
    readonly manifestBlobs?: ReadonlyMap<string, string>
}

/** What the copy did with the files of a publication that stopped halfway. */
export type Recovery = 'pushed' | 'undone'

/**
 * A push whose result is not known (issue 224): git did not confirm it, and
 * the content store cannot be reached to know whether the commit arrived.
 * The commit of the run and its run journal stay, so the recovery of the next
 * run settles it: it finishes the run when the commit arrived, else it takes
 * the commit back. The run never puts its files back.
 */
export class PushNotKnown extends Error {}

/**
 * The content store moved under a publication (issue 232, item 4b): another
 * device pushed first, so git refused the push, or the copy is no longer at
 * the commit that the preparation read. Nothing of the run stays: the click
 * prepares the same publication again on top of the other one.
 */
export class StoreMoved extends Error {}

/**
 * A ticked note that got the ignore property, or left its path, between the
 * preparation of a click and its write (issue 232, rule 4): nothing is
 * written, and the click prepares again from the vault of now, with its guards.
 */
export class TicksChanged extends Error {}

/**
 * A confirmation of the state whose push has no known result (issue 224). It
 * has no run journal, so its commit was taken back: the author confirms
 * again, and when it arrived, the next run asks for a pull first.
 */
export class ConfirmationNotKnown extends Error {}

/** The copy of the content store on this device. */
export interface ContentStore {
    /**
     * Throws when the folder is not the root of its own git repository, or
     * when the copy has commits that the content store does not have: a
     * publication that git could not take back would else be pushed later.
     * It fetches the content store first unless `fetch` is `none`.
     */
    verify(fetch: Fetch): Promise<Verified>
    /** The commit of the copy, or `undefined` when the copy has no commit. */
    head(): Promise<string | undefined>
    /**
     * Puts back what a publication that stopped halfway left, by the rules of
     * the run journal (`documentation/Canonical Form.md`, "Failure cases"):
     * `head` is the commit before the run, `paths` are the files that the run
     * could write, and `plan` is the id of its plan, which the message of its
     * commit names. `pushed` when the commit of the run arrived in the content
     * store: nothing is put back. `undone` when each path is as the last
     * commit has it, and a commit of the run that did not arrive is taken
     * back. Throws when the copy is not the root of its own git repository,
     * when its history cannot be put back by the rules, or (`PushNotKnown`)
     * when the tool must know whether the push arrived and the content store
     * cannot be reached.
     * It calls `ownLock` before each step that writes into the copy, and stops
     * with its error when the lock of the run is not its own any more.
     */
    recover(
        head: string | undefined,
        paths: readonly string[],
        plan: string,
        ownLock: () => Promise<void>
    ): Promise<Recovery>
    /**
     * The text of a file, by its path in the content store. `undefined` only
     * when there is no such file. It throws when the file cannot be read or is
     * not valid UTF-8: a file that cannot be read is never taken for a
     * missing one. It throws when a part of the path is a symbolic link.
     */
    read(path: string): Promise<string | undefined>
    /**
     * The files of a folder, one level, as paths in the content store, in the
     * order of the code points. A folder below it and a symbolic link are not
     * in the result. It throws when a part of the path of the folder is a
     * symbolic link.
     */
    list(folder: string): Promise<string[]>
    write(path: string, text: string): Promise<void>
    /** Removes a file. True when the file existed. */
    remove(path: string): Promise<boolean>
    /**
     * Puts exactly these files in one commit and pushes it, without force. A
     * file that was removed is removed by the commit. When git does not
     * confirm the push, it fetches the content store and asks whether the
     * commit arrived (issue 224): when it did, the push counts as done. When
     * the commit fails or the push did not arrive, it takes the commit back
     * and unstages these paths, and throws. When the content store cannot be
     * reached to know it, it throws `PushNotKnown` and keeps the commit (a
     * commit with no file, which has no run journal, is taken back). It
     * leaves the files of the copy as they are: the tool puts them back, but
     * never after `PushNotKnown`. Other staged work of the copy stays staged.
     */
    commitAndPush(message: string, paths: readonly string[], seal?: Sealer): Promise<void>
    /** The history of the copy as the check of the seal reads it, with the mark of the copy (R104). */
    readonly sealed: SealedHistory
    /**
     * The history of the content store as the last fetch brought it, with
     * the mark of the copy: a click checks its seal before it moves the copy
     * there (issue 232, R104). Without it, the pull moves the copy, and the
     * next run checks the seal.
     */
    readonly fetchedSealed?: SealedHistory
}

/**
 * The seal of a commit (R104): from the parents of the commit (none for a
 * first commit) and its sealed files (every file but the redirect list).
 * With a sealer, `commitAndPush` makes the commit again with the seal as the
 * last line of its message, pushes that one, and moves the mark of the copy
 * to it. With no path, it makes a commit with no change of a file.
 */
export type Sealer = (parents: readonly string[], files: readonly TreeFile[]) => string

/**
 * Where the seal key comes from (R104): the variable of the environment and
 * the `.env` file at the root of the vault. The logic decides which one counts.
 */
export interface SealSource {
    /** The value of `VAULT_PUBLISH_SEAL_KEY` in the environment, read at each call. */
    environment(): string | undefined
    /** The text of the `.env` file at the root of the vault, or `undefined` when there is none. */
    envFile(): Promise<string | undefined>
}

/**
 * The attachment storage: an object storage on the host, a folder on a device
 * and in the tests. Its files are named by their keys: the 64 hexadecimal
 * digits of the SHA-256 of their bytes.
 */
export interface AttachmentStorage {
    /** The names of the files of the storage, in any order. A folder and a symbolic link are not files of it. */
    list(): Promise<string[]>
    /** Stores the bytes under the key. The file is complete or does not exist: never a part of it. */
    put(key: string, bytes: Uint8Array): Promise<void>
    /** Removes the file of this name. True when the file existed. */
    remove(name: string): Promise<boolean>
    /**
     * Tests that the storage can be reached, with no change: a check calls it
     * before it reads the vault (issue 149). It throws with a message that
     * names the setting. A storage without it is tested at its first use.
     */
    ready?(): Promise<void>
}

/**
 * The files of the stored state of a check (issue 151, R121): the records of
 * the files of the vault, the manifest of a commit of the copy, and the
 * lists of the last check that succeeded. `index` is the index of facts of
 * the plugin (issue 232): the facts of the check, kept up to date by the
 * events of Obsidian.
 */
export type CheckStateFile = 'state' | 'files' | 'manifest' | 'lists' | 'index'

/**
 * Who holds the lock of the device: a publication, a takedown or an edit of
 * the guards, with its device, its face and its time, a plan while it puts the copy back, or the plugin while it
 * fetches for a check or pulls the copy.
 */
export type LockHolder =
    | {
          /** `edit` for an edit of the guards (R69), which takes the lock in the same way. */
          readonly command: 'publish' | 'takedown' | 'edit'
          readonly device: string
          readonly face: string
          readonly time: string
      }
    /**
     * A plan that puts back a publication that stopped halfway, with the
     * run of the face that gives one (issue 107).
     */
    | {
          readonly command: 'plan'
          readonly device?: string
          readonly face?: string
          readonly time?: string
      }
    /** A face that fetches for a check, or pulls the copy (issue 39). */
    | { readonly command: 'check' | 'pull' }

/**
 * The files of this device: the plans, the lock and the run journal. They are
 * stored outside the vault and outside the content of the store.
 */
export interface LocalStore {
    save(id: string, record: string): Promise<void>
    load(id: string): Promise<string | undefined>
    /**
     * Takes the lock of the device for a run, in one create: the file is made
     * only when no lock exists, with the holder and the id of the process.
     * `taken` with the text that it wrote, or not `taken` with the text of the
     * lock that is there. It throws when the folder is not a copy: it makes
     * no `.git` folder.
     */
    lock(holder: LockHolder): Promise<{ readonly taken: boolean; readonly text: string }>
    /** Removes the lock only when it still holds this text: a run never removes the lock of another run. */
    release(text: string): Promise<void>
    /** The text of the lock, or `undefined` when no lock exists. */
    readLock(): Promise<string | undefined>
    /** Removes the lock. True when a lock existed. */
    unlock(): Promise<boolean>
    /**
     * The text of a file of the stored state of a check (issue 151, R121),
     * or `undefined` when there is none or it cannot be read. A local store
     * without it keeps no stored state.
     */
    loadCheckState?(name: CheckStateFile): Promise<string | undefined>
    /** Writes a file of the stored state of a check whole: a temporary file, then a rename. */
    saveCheckState?(name: CheckStateFile, text: string): Promise<void>
    /** Removes the files of the stored state of a check (a full check). */
    clearCheckState?(): Promise<void>
    /**
     * The time of now on the clock of the file system of the stored state, in
     * milliseconds (the time of a file that it makes and removes): the start
     * of a check, which the times of the files are compared with (R121).
     */
    fileClock?(): Promise<number>
    saveJournal(text: string): Promise<void>
    /** The text of the run journal, or `undefined` when there is none. */
    loadJournal(): Promise<string | undefined>
    removeJournal(): Promise<void>
}

/**
 * The Obsidian Starter Kit of the vault, which knows the note type of each
 * note (decision R61): its API in Obsidian, a file of answers in the tests.
 */
export interface NoteTypes {
    /**
     * The answer of the Starter Kit for these vault paths, as data: the
     * document of `recognizeNoteTypes` (`documentation/Canonical Form.md`,
     * "The note type of a note"). The logic reads it strictly. It throws when
     * the Starter Kit is missing or fails.
     */
    recognize(paths: readonly string[], options?: { readonly within?: number }): Promise<unknown>
    /**
     * Tests that the Starter Kit can be asked, without a question: a scan
     * calls it before it reads the vault, so a missing Starter Kit stops the
     * run at once (issue 149). It throws as `recognize` would. A port without
     * it is tested by its first question.
     */
    ready?(): Promise<void>
    /**
     * A copy of the matching rules of the Starter Kit, as a text: what decides
     * the type of a note beside its path and its text (its note types, their
     * mappings and their order, and the version of the plugin). The stored
     * state of a check keeps the note types with it (issue 232, item 4b): a
     * check asks again only the notes whose text changed, or every note when
     * the matching rules changed. `undefined` when the Starter Kit cannot
     * give it: every note is asked. A port without it keeps no note type.
     */
    matchingRules?(): Promise<string | undefined>
    /**
     * The notes that a publication leaves out because Obsidian has not
     * indexed them in time (issue 264, R177): no question names them, no
     * stored state keeps a type for them, and a rename journal does not move
     * them in this run. The note keeps what it is: it is no guarded note and
     * it is never published in this run. A port without it leaves out none.
     */
    readonly notReady?: ReadonlySet<string>
    /**
     * The milliseconds that a question may still spend on asking again after a
     * busy answer, now (issue 264, R177): a publication gives what is left of
     * its minute, so that its wait for the note types has an end. 0 asks once.
     * A port without it asks again for the time of the Starter Kit.
     */
    readonly retryBudget?: () => number
    /**
     * The paths among these that Obsidian has not indexed (no metadata yet),
     * from its own index and with no question (issue 264, R177): after the
     * minute a publication leaves them all out at once, so its wait does not
     * grow with their number. A port without it names none: the busy answers
     * name them one at a time.
     */
    unindexed?(paths: readonly string[]): string[]
}

/**
 * The rename journals of the vault (decision R66): the files of the folder of
 * the journals in the plugin folder. The plugin appends to the journal of its
 * device. The logic only reads them.
 */
export interface RenameJournals {
    /** The names of the files of the folder, in any order. A folder that does not exist has none. */
    list(): Promise<string[]>
    /** The bytes of a file of the folder, as they are. `undefined` when it does not exist. */
    read(name: string): Promise<Uint8Array | undefined>
}

/**
 * The refresh of the frozen lists of notes before a plan (PUB-35, decision
 * R71): the Dataview Serializer, in Obsidian only. The Rust program has none
 * (PUB-101).
 */
export interface ListRefresh {
    /**
     * Refreshes the lists of the notes at these vault paths, sorted by path.
     * It writes only the output of the serializer. It never throws: a note
     * that it cannot refresh is in `problems`. `moment` says when: before a
     * plan (the default), or after a run (R84), for the wording of the
     * problems.
     */
    refresh(
        paths: readonly string[],
        moment?: RefreshMoment,
        options?: RefreshOptions
    ): Promise<RefreshResult>
}

/** What the serializer tells after each note of a refresh (issue 231). */
export interface RefreshProgress {
    /** The notes done in this pass. */
    readonly done: number
    /** The notes of this pass: it drops in a later pass. */
    readonly total: number
    /** The pass, from 1: a later pass checks the notes again. */
    readonly pass: number
    /** The notes found for the call: it never changes, so `done` of pass 1 against it only goes up. */
    readonly notes: number
}

/** The options of a refresh: its progress, and the signal that stops it (issue 231). */
export interface RefreshOptions {
    readonly onProgress?: (progress: RefreshProgress) => void
    /** Aborted: no new note starts. The notes not refreshed are not in `answered`. */
    readonly signal?: AbortSignal
}

/** When the frozen lists are refreshed: before a plan (R71), or after a publication, an unpublish or a takedown (R84). */
export type RefreshMoment = 'before-plan' | 'after-run'

/** What a refresh of the frozen lists did (rule 7 of "The frozen lists of a note"). */
export interface RefreshResult {
    /** The paths whose lists are refreshed: updated or already up to date, with no error and no skipped query. */
    readonly refreshed: ReadonlySet<string>
    /**
     * The notes that the refresh wrote, each with the number of its writes:
     * the serializer can write one note in more than one pass.
     */
    readonly written: ReadonlyMap<string, number>
    /**
     * True when the refresh wrote a note, or may have written one (an error,
     * a note that changed during the refresh, an answer that cannot be read):
     * the plan is computed again.
     */
    readonly wrote: boolean
    /** Why the other notes are not refreshed, for the author. Outside the parity rule. */
    readonly problems: readonly { readonly path: string; readonly message: string }[]
    /**
     * The paths for which the refresh ran to its end, whatever its answer (a
     * failed or skipped query, an ignored note), and the paths that it never
     * asks (issue 110): asking them again changes nothing (R131). A path that
     * the refresh did not reach (no serializer, a busy index, a call that
     * failed or did not answer in time) is not in it. Without it, only the
     * paths of `refreshed` count.
     */
    readonly answered?: ReadonlySet<string>
}

/** The answer of the main site to one request, after its redirects. */
// A type alias, not an interface: the shared cases are data.
export type PageAnswer = {
    /** The status of the last answer. */
    readonly status: number
    /** The URL of the last answer: the post URL, or where its redirects led. */
    readonly url: string
    /** The first bytes of the page, as UTF-8 text. */
    readonly body: string
}

/**
 * The main site, for the check of the original of a note (PUB-100): a
 * request of a page over the network in the faces, a file of answers in the
 * tests. No test reaches the real main site.
 */
export interface MainSite {
    /**
     * Asks for the page at the URL, with `GET`: it follows redirects within
     * `https` only, has a time limit and reads at most a limit of bytes. It
     * throws when there is no answer to judge (no network, the time limit, a
     * redirect out of `https`, too many redirects, a page above the limit).
     */
    page(url: string): Promise<PageAnswer>
}

/** Everything that a publication needs on one device. */
export interface Device {
    readonly vault: Vault
    readonly renames: RenameJournals
    readonly store: ContentStore
    readonly attachments: AttachmentStorage
    readonly local: LocalStore
    readonly noteTypes: NoteTypes
    /** The source of the seal key of the content store (R104). */
    readonly seal: SealSource
    /**
     * The absolute path of the folder of the vault on this device: a stored
     * state of a check made for another vault is dropped (R121). Without it,
     * no stored state is used.
     */
    readonly vaultLocation?: string
    /** The refresh of the frozen lists, in Obsidian only. Without it, every list is published as saved. */
    readonly lists?: ListRefresh
    /**
     * The main site, for the check of the original of a note (PUB-100).
     * Without it, no post is checked: the notes of a type with an original
     * get no verified URL, so they are `noindex` (IDX-13).
     */
    readonly mainSite?: MainSite
    /**
     * The text of the vault statistics that a publication seals into its
     * commit (`stats.json` at the root of the content store, issue 58, R166),
     * already checked against their schema, or `undefined` when there are
     * none to seal: the store keeps the stats that it has. It never throws.
     * Only the plugin gives it: the command line program never writes the
     * file, and an unpublish, a takedown and an edit of the guards never ask.
     */
    readonly stats?: () => Promise<string | undefined>
}
