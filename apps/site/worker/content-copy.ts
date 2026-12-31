import { mkdir, rm } from 'node:fs/promises'
import { formerPathOf, type FormerPath } from '@dsebastien-website/resolver'
import { gitSealedHistory } from '../../plugin/src/publishing/node/sealed-history.ts'
import {
    checkSeal,
    differenceText,
    SEAL_KEY_VARIABLE,
    sealKeyOf,
    UNSEALED_FILE,
    type StoreDifference
} from '../../plugin/src/publishing/seal.ts'
import { parseWithdrawn, WITHDRAWN_FILE } from '../../plugin/src/publishing/withdrawn.ts'
import { publishedCanvasesOf, publishedNotesOf } from '../src/content-store.ts'
import type { Place } from './shared-lock.ts'

// The copy of the content store on the machine that deploys (issue 32), as
// git sees it. A release is built from a copy that is clean and at the last
// `main` of the content store, so the deployment record names what the
// build read. The history of the copy says whether a release would put older
// content live than the live release, which takedowns and forced removals
// a revert would undo, and which files must leave the object storage at
// once (issue 120).

/**
 * The environment of git: a variable of git of the caller (a hook) must not
 * choose another repository. No optional lock: `git status` then never
 * refreshes the index, which the tool writes during a publication.
 */
function gitEnvironment(): Record<string, string> {
    return {
        ...Object.fromEntries(
            Object.entries(process.env).filter(
                (entry): entry is [string, string] =>
                    entry[1] !== undefined && !entry[0].startsWith('GIT_')
            )
        ),
        GIT_OPTIONAL_LOCKS: '0'
    }
}

/** The output of git in a folder, with its exit code and what it wrote on its error output. */
async function git(
    folder: string,
    ...args: string[]
): Promise<{ code: number; text: string; errors: string }> {
    const child = Bun.spawn(['git', '-C', folder, ...args], {
        env: gitEnvironment(),
        stdio: ['ignore', 'pipe', 'pipe']
    })
    const [text, errors, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited
    ])
    return { code, text: text.trimEnd(), errors: errors.trim() }
}

/** The output of git, or an error with what git said. */
async function gitText(folder: string, ...args: string[]): Promise<string> {
    const result = await git(folder, ...args)
    if (result.code !== 0) {
        throw new Error(
            `git ${args.join(' ')} failed in the copy of the content store ${folder}: ${result.errors}`
        )
    }
    return result.text
}

/**
 * A read of the copy whose failure can name a note, a folder or a file of the
 * manifest. In the cloud the error says `what` only: others can read the log
 * of a build at Cloudflare (issue 290).
 */
export async function withoutNames<T>(
    place: Place,
    what: string,
    read: () => Promise<T>
): Promise<T> {
    try {
        return await read()
    } catch (error) {
        if (place !== 'cloud') {
            throw error
        }
        // No `cause`: it would bring the names back.
        // eslint-disable-next-line preserve-caught-error
        throw new Error(
            `${what} cannot be read, and the cause can name a note: run the deployment on the machine to see it`
        )
    }
}

/**
 * The ref of the copy that the fetch of a deployment writes: the tool
 * fetches and pushes with `refs/remotes/origin/main`, which the deployment
 * never writes.
 */
export const DEPLOY_REF = 'refs/deploy/origin-main'

/**
 * Fetches the content store into the copy (into `DEPLOY_REF`), and gives the commit of the copy
 * when the copy is clean (no change of a tracked file, no new file) and its
 * `HEAD` is the `main` of the content store. Else it throws: the build would
 * read something else than the commit of the record.
 *
 * @param fetch false after the build: the copy must still be what the build
 * read, also when another device pushed since.
 * @param place in the cloud, a refusal has the count of the changes only.
 */
export async function checkContentCopy(
    store: string,
    fetch = true,
    place: Place = 'machine'
): Promise<string> {
    if (fetch) {
        // `--refmap=`: no update of the remote-tracking ref that the
        // configuration of the remote names, only the ref of the refspec.
        await gitText(
            store,
            'fetch',
            '--quiet',
            '--refmap=',
            'origin',
            `+refs/heads/main:${DEPLOY_REF}`
        )
    }
    const changes = await withoutNames(place, 'the state of the copy of the content store', () =>
        gitText(store, 'status', '--porcelain', '--untracked-files=all')
    )
    if (changes !== '' && place === 'cloud') {
        throw new Error(
            `the copy of the content store has ${String(changes.split('\n').length)} change(s), so the build would not be the commit of the record`
        )
    }
    if (changes !== '') {
        throw new Error(
            `the copy of the content store has changes, so the build would not be the commit of the record: ${store}\n${changes}`
        )
    }
    const head = await gitText(store, 'rev-parse', 'HEAD')
    const main = await gitText(store, 'rev-parse', DEPLOY_REF)
    if (head !== main) {
        throw new Error(
            `the copy of the content store is at ${head}, not at origin/main (${main}): pull the copy first (${store})`
        )
    }
    return head
}

/**
 * Fetches the content store into the copy and says what a deployment needs
 * before its first step (review round 3): the commit of the copy, whether it
 * is the `main` of the content store, and, when the copy is not clean or not
 * at `main`, the refusal, which the deployment gives after the withdrawn
 * files left. A fetch that fails throws: nothing is known then.
 */
export async function inspectContentCopy(
    store: string,
    place: Place = 'machine'
): Promise<{ head: string; atMain: boolean; refusal?: string }> {
    await gitText(
        store,
        'fetch',
        '--quiet',
        '--refmap=',
        'origin',
        `+refs/heads/main:${DEPLOY_REF}`
    )
    const head = await gitText(store, 'rev-parse', 'HEAD')
    const atMain = head === (await gitText(store, 'rev-parse', DEPLOY_REF))
    try {
        await checkContentCopy(store, false, place)
        return { head, atMain }
    } catch (error) {
        return { head, atMain, refusal: error instanceof Error ? error.message : String(error) }
    }
}

/**
 * Why the commit of the copy must not be built: its state is not sealed
 * (R104, "The seal of the content store" of `documentation/Canonical
 * Form.md`, rule 10), with the difference that the tool gives, or no key.
 * `undefined` when the state is sealed. It reads the mark of the copy as the
 * tool does, and moves it as the tool does.
 */
export async function sealRefusal(
    store: string,
    environment: Readonly<Record<string, string | undefined>>,
    floor?: string
): Promise<string | undefined> {
    return (await sealOfCopy(store, environment, floor)).refusal
}

/** The difference of a state that is not sealed for the log of a build at Cloudflare: counts and commits, no name. */
function differenceCounts(difference: StoreDifference): string {
    const settings = [
        difference.denyListAdded,
        difference.denyListRemoved,
        difference.namePatternsAdded,
        difference.namePatternsRemoved,
        difference.excludedNoteTypesAdded,
        difference.excludedNoteTypesRemoved,
        difference.noindexAdded,
        difference.noindexRemoved,
        difference.privatePropertiesAdded,
        difference.privatePropertiesRemoved
    ].reduce((count, list) => count + list.length, 0)
    const from =
        difference.base === 'none'
            ? 'it has no sealed state yet'
            : `against ${difference.sealed}, the last commit that it can trust`
    return `the state of the content store at ${difference.head} is not sealed (${from}; manifest entries: ${String(difference.entries.length)}, settings of the guards: ${String(settings)}, other files: ${String(difference.files.length)}). This log gives no name: check the changes on the machine, in the publication center, and confirm the state there or take the commits back`
}

/**
 * The seal of the commit of the copy (R104, rules 10 and 11 of "The seal of
 * the content store"): nothing when it is sealed; else why it must not be
 * built (`refusal`) and, when there is one, the trusted sealed commit that
 * the commit of the copy descends from (`trusted`): a takedown builds it
 * without the notes that it removes, and the withdrawn keys come from it.
 * `floor` is the live content revision of the host: the lower bound of a
 * copy with no mark. In the cloud, the refusal has counts and commits only.
 */
export async function sealOfCopy(
    store: string,
    environment: Readonly<Record<string, string | undefined>>,
    floor?: string,
    place: Place = 'machine'
): Promise<{ readonly refusal?: string; readonly trusted?: string }> {
    const key = sealKeyOf(environment[SEAL_KEY_VARIABLE], undefined)
    if ('problem' in key) {
        return {
            refusal: `the deploy checks the seal of the content store (R104), and ${SEAL_KEY_VARIABLE} of its environment is missing or not 64 hexadecimal digits: the publishing tool gives the key of the vault to the deploy that it starts; for a deploy by hand, set the variable, or put the line ${SEAL_KEY_VARIABLE}=<64 hexadecimal digits> into the file of --env-file. Nothing is built`
        }
    }
    const checked = await checkSeal(
        gitSealedHistory(store, { program: 'git', environment: gitEnvironment() }),
        key.key,
        floor
    )
    if (checked.status !== 'differs') {
        return {}
    }
    const { base, sealed } = checked.difference
    const refusal = `the deploy builds only a state of the content store that the tool sealed, so nothing is built: ${place === 'cloud' ? differenceCounts(checked.difference) : differenceText(checked.difference)}, then deploy again`
    // The base of the difference is trusted when the last commit descends from it.
    const trusted =
        base !== 'none' && (await descendsFrom(store, sealed)) === true ? sealed : undefined
    return trusted === undefined ? { refusal } : { refusal, trusted }
}

/**
 * The checks of a deployment for a run that uploads files with no deployment
 * (issue 290, R196): the copy is clean and at the `main` of the content
 * store, holds the live release (its record, `null` for none) and its state
 * is sealed. It gives the commit of the copy, and throws when it refuses.
 */
export async function checkCopyForUpload(
    store: string,
    environment: Readonly<Record<string, string | undefined>>,
    live: { readonly contentRevision: string | null; readonly builtFrom?: string } | null
): Promise<string> {
    const head = await checkContentCopy(store)
    const revision = live?.contentRevision ?? undefined
    if (revision !== undefined && (await descendsFrom(store, revision)) !== true) {
        throw new Error(
            `the live content revision ${revision} is not in the history of this copy (${head}), so nothing is uploaded: check the copy and the target`
        )
    }
    const { refusal } = await sealOfCopy(store, environment, live?.builtFrom ?? revision)
    if (refusal !== undefined) {
        throw new Error(`nothing is uploaded: ${refusal}`)
    }
    return head
}

/**
 * Writes into `folder` (emptied first) the files of the trusted sealed
 * commit of the copy without the files of `manifest/`, `notes/` and
 * `canvases/` that the last commit lacks (R104, rule 11): the content store
 * of a takedown on a state that is not sealed. A takedown of a canvas removes
 * its cleaned canvas (R129, issue 161). It reads with a temporary index, so the copy
 * stays as it is. It gives the paths that it left out, sorted.
 */
export async function takedownStore(
    store: string,
    trusted: string,
    folder: string
): Promise<{ removed: string[] }> {
    const listed = async (revision: string): Promise<string[]> =>
        (
            await gitText(
                store,
                'ls-tree',
                '-r',
                '-z',
                '--name-only',
                revision,
                '--',
                'manifest',
                'notes',
                'canvases'
            )
        )
            .split('\0')
            .filter((path) => path !== '')
    const head = new Set(await listed('HEAD'))
    const removed = (await listed(trusted)).filter((path) => !head.has(path)).sort()
    await rm(folder, { recursive: true, force: true })
    await mkdir(folder, { recursive: true })
    const index = `${folder}.index`
    const environment = { ...gitEnvironment(), GIT_INDEX_FILE: index }
    // A list of paths goes through the standard input: a command line of
    // Windows holds 32,767 characters at most (review of R104).
    const indexed = async (args: string[], input?: string): Promise<void> => {
        const child = Bun.spawn(['git', '-C', store, '-c', 'core.autocrlf=false', ...args], {
            env: environment,
            stdio: [input === undefined ? 'ignore' : new Blob([input]), 'ignore', 'pipe']
        })
        const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
        if (code !== 0) {
            throw new Error(
                `git ${args.join(' ')} failed in the copy of the content store ${store}: ${errors.trim()}`
            )
        }
    }
    // The seal never covers the redirect list as a regular file (rule 2), so
    // the one of the last commit goes live: a list written after the trusted
    // commit is not lost until the next deploy.
    const [redirects] = (
        await gitText(store, 'ls-tree', '-z', '--full-tree', 'HEAD', '--', UNSEALED_FILE)
    )
        .split('\0')
        .filter((line) => line !== '')
    const redirectList = /^100644 blob ([0-9a-f]+)\t/u.exec(redirects ?? '')?.[1]
    try {
        await indexed(['read-tree', trusted])
        if (removed.length > 0) {
            await indexed(
                ['update-index', '--force-remove', '-z', '--stdin'],
                removed.map((path) => `${path}\0`).join('')
            )
        }
        if (redirectList !== undefined) {
            await indexed([
                'update-index',
                '--add',
                '--cacheinfo',
                `100644,${redirectList},${UNSEALED_FILE}`
            ])
        }
        await indexed(['checkout-index', '--all', `--prefix=${folder}/`])
    } finally {
        await rm(index, { force: true })
    }
    return { removed }
}

/**
 * True when the revision is the commit of the copy (or `commit`) or one of its ancestors,
 * false when it is not, `undefined` when the copy does not know the revision.
 */
export async function descendsFrom(
    store: string,
    revision: string,
    commit = 'HEAD'
): Promise<boolean | undefined> {
    const known = await git(store, 'cat-file', '-e', `${revision}^{commit}`)
    if (known.code !== 0) {
        return undefined
    }
    const result = await git(store, 'merge-base', '--is-ancestor', revision, commit)
    if (result.code === 0 || result.code === 1) {
        return result.code === 0
    }
    throw new Error(`git merge-base failed in the copy of the content store: ${result.errors}`)
}

/** What git says when the content store does not have a commit that a fetch asks for. */
const NOT_IN_CONTENT_STORE = /not our ref/u

/**
 * True when the content store (the remote `origin` of the copy) has the
 * revision, false when it answers that it has not (issue 127). A copy that
 * is only behind does not know a revision that another device pushed and
 * deployed, so a move to another content store needs this answer too. It
 * throws when it cannot say: a shallow copy, or a content store that cannot
 * be reached. The fetch writes no ref and no `FETCH_HEAD`.
 */
export async function contentStoreHas(store: string, revision: string): Promise<boolean> {
    if ((await gitText(store, 'rev-parse', '--is-shallow-repository')) !== 'false') {
        throw new Error(`the copy of the content store is shallow, so it cannot say: ${store}`)
    }
    // Protocol 2: an older server answers "not our ref" also for a commit
    // that it has but that is not the tip of a branch. No automatic
    // maintenance: the tool can use the copy at the same time.
    const result = await git(
        store,
        '-c',
        'protocol.version=2',
        'fetch',
        '--no-auto-maintenance',
        '--quiet',
        '--no-write-fetch-head',
        '--refmap=',
        'origin',
        revision
    )
    if (result.code === 0) {
        return true
    }
    if (NOT_IN_CONTENT_STORE.test(result.errors)) {
        return false
    }
    throw new Error(
        `the content store of the copy cannot say whether it has ${revision}: ${result.errors}`
    )
}

/** The form of the path of a manifest entry in the content store. */
// A name with a control character is no entry of the tool, and a line feed
// would put the reader of `git cat-file` out of step (review round 3).
// eslint-disable-next-line no-control-regex
const MANIFEST_PATH = /^manifest\/[^/\x00-\x1f]+\.json$/u

/** How many objects one request asks `git cat-file` for: the answers are read before the next one. */
const BATCH = 256

/**
 * One `git cat-file --batch` process of the copy for every object that a
 * read needs (review round 2 of issue 120): a deployment reads the whole
 * history, and one process per object is slow.
 */
class Blobs {
    readonly #child: ReturnType<typeof spawnBatch>
    readonly #reader: ReadableStreamDefaultReader<Uint8Array>
    #buffer = new Uint8Array(0)
    #errors: Promise<string>

    constructor(store: string) {
        this.#child = spawnBatch(store)
        this.#reader = this.#child.stdout.getReader()
        this.#errors = new Response(this.#child.stderr).text()
    }

    /** Reads more bytes of the output. False at its end. */
    async #fill(): Promise<boolean> {
        const { value, done } = await this.#reader.read()
        if (done) {
            return false
        }
        const joined = new Uint8Array(this.#buffer.length + value.length)
        joined.set(this.#buffer)
        joined.set(value, this.#buffer.length)
        this.#buffer = joined
        return true
    }

    async #fail(): Promise<never> {
        throw new Error(
            `git cat-file stopped in the copy of the content store: ${(await this.#errors).trim()}`
        )
    }

    /** The next line of the output, without its line feed. */
    async #line(): Promise<string> {
        let end = this.#buffer.indexOf(0x0a)
        while (end < 0) {
            if (!(await this.#fill())) {
                return await this.#fail()
            }
            end = this.#buffer.indexOf(0x0a)
        }
        const line = new TextDecoder().decode(this.#buffer.subarray(0, end))
        this.#buffer = this.#buffer.subarray(end + 1)
        return line
    }

    /** The next bytes of the output, and the line feed after them. */
    async #bytes(size: number): Promise<Uint8Array> {
        while (this.#buffer.length < size + 1) {
            if (!(await this.#fill())) {
                return await this.#fail()
            }
        }
        const bytes = this.#buffer.slice(0, size)
        this.#buffer = this.#buffer.subarray(size + 1)
        return bytes
    }

    /**
     * The texts of these objects (`<revision>:<path>`), in their order:
     * `undefined` for an object that the copy does not have or that is no
     * file, or whose bytes are not UTF-8.
     */
    async read(names: readonly string[]): Promise<(string | undefined)[]> {
        const texts: (string | undefined)[] = []
        const decoder = new TextDecoder('utf-8', { fatal: true })
        for (let start = 0; start < names.length; start += BATCH) {
            const part = names.slice(start, start + BATCH)
            void this.#child.stdin.write(`${part.join('\n')}\n`)
            await this.#child.stdin.flush()
            for (const _name of part) {
                const header = (await this.#line()).split(' ')
                if (header.length !== 3) {
                    texts.push(undefined)
                    continue
                }
                const bytes = await this.#bytes(Number(header[2]))
                let text: string | undefined
                try {
                    text = header[1] === 'blob' ? decoder.decode(bytes) : undefined
                } catch {
                    text = undefined
                }
                texts.push(text)
            }
        }
        return texts
    }

    async close(): Promise<void> {
        void this.#child.stdin.end()
        this.#reader.releaseLock()
        await this.#child.stdout.cancel()
        await this.#child.exited
    }
}

/** The process of `git cat-file --batch` in the copy, with the environment of `git()`. */
function spawnBatch(store: string) {
    return Bun.spawn(['git', '-C', store, 'cat-file', '--batch'], {
        env: gitEnvironment(),
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe'
    })
}

/** Runs the read with one process of `git cat-file`, and ends the process after it. */
async function withBlobs<T>(store: string, read: (blobs: Blobs) => Promise<T>): Promise<T> {
    const blobs = new Blobs(store)
    try {
        return await read(blobs)
    } finally {
        await blobs.close()
    }
}

/**
 * The texts of these objects of the copy (`<revision>:<path>`). A missing
 * object stops it.
 */
async function objectTexts(store: string, names: readonly string[]): Promise<string[]> {
    const texts = await withBlobs(store, (blobs) => blobs.read(names))
    return texts.map((text, index) => {
        if (text === undefined) {
            throw new Error(`the copy of the content store has no file ${names[index] ?? ''}`)
        }
        return text
    })
}

/** The fields of a manifest entry that the history reader needs, of any version of the entry. */
interface OldEntry {
    readonly path: string | undefined
    readonly state: string | undefined
    readonly formerPaths: readonly string[]
    readonly keys: readonly string[]
}

/**
 * Reads a manifest entry of the history, of any version: an entry of the
 * first publications has no `attachments`, so it uses no file. The keys are
 * the hashes of its attachments without `sha256:`. `undefined` for a text
 * that is no entry.
 */
/** True when the item is a former path: a text (written before R82), or a text `path` with a text `time`. */
function isFormerPath(item: unknown): item is FormerPath {
    return (
        typeof item === 'string' ||
        (typeof item === 'object' &&
            item !== null &&
            'path' in item &&
            typeof item.path === 'string' &&
            'time' in item &&
            typeof item.time === 'string')
    )
}

function oldEntryOf(text: string | undefined): OldEntry | undefined {
    if (text === undefined) {
        return undefined
    }
    let entry: unknown
    try {
        entry = JSON.parse(text)
    } catch {
        return undefined
    }
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return undefined
    }
    const fields = entry as Record<string, unknown>
    const textOf = (value: unknown): string | undefined =>
        typeof value === 'string' ? value : undefined
    const former = fields['formerPaths']
    // A former path is a text (written before R82) or has the time of its move.
    const formerPaths = Array.isArray(former)
        ? (former as unknown[]).filter(isFormerPath).map(formerPathOf)
        : []
    const attachments = fields['attachments'] ?? []
    if (!Array.isArray(attachments)) {
        return undefined
    }
    const keys: string[] = []
    for (const attachment of attachments as unknown[]) {
        const hash =
            typeof attachment === 'object' && attachment !== null && 'hash' in attachment
                ? attachment.hash
                : undefined
        if (typeof hash !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(hash)) {
            return undefined
        }
        keys.push(hash.slice('sha256:'.length))
    }
    return { path: textOf(fields['path']), state: textOf(fields['state']), formerPaths, keys }
}

/** A commit of the copy that took notes away. */
interface Removal {
    readonly commit: string
    readonly subject: string
    readonly keys: readonly string[]
}

/**
 * The commits of `git log -z --name-status --format=%x01%H%x09%s`, with
 * their manifest files by status. A file of `manifest/` whose name has a
 * control character is left out with a warning: it is no entry of the tool.
 */
function commitsOf(
    log: string,
    warnings: string[]
): { commit: string; subject: string; files: [string, string][] }[] {
    return log
        .split('\x01')
        .slice(1)
        .map((record) => {
            const end = record.indexOf('\0')
            const header = end < 0 ? record : record.slice(0, end)
            const tab = header.indexOf('\t')
            const commit = tab < 0 ? header : header.slice(0, tab)
            const parts = (end < 0 ? '' : record.slice(end + 1))
                .replace(/^\n/u, '')
                .split('\0')
                .filter((part) => part !== '')
            const files: [string, string][] = []
            for (let index = 0; index + 1 < parts.length; index += 2) {
                const path = parts[index + 1] ?? ''
                if (MANIFEST_PATH.test(path)) {
                    files.push([parts[index] ?? '', path])
                } else if (path.startsWith('manifest/') && parts[index] === 'D') {
                    warnings.push(oddName(commit))
                }
            }
            return { commit, subject: tab < 0 ? '' : header.slice(tab + 1), files }
        })
}

/** The warning of a deleted file of `manifest/` whose name has a control character. */
function oddName(commit: string): string {
    return `the commit ${commit} of the copy of the content store deleted a file of manifest/ whose name has a control character: it is no entry of the tool, so it gives no file to delete`
}

/**
 * The entry of a deleted file of the history (review rounds 2 and 3): its
 * version at `at`, the revision where it was last present, or, when that
 * version is no entry (an edit by hand), the newest older version of that
 * file that is one. When no version can be read, it gives no key and a
 * warning: no edit by hand in the content store stops the deployments.
 */
async function deletedEntry(
    store: string,
    blobs: Blobs,
    at: string,
    path: string,
    text: string | undefined,
    warnings: string[]
): Promise<OldEntry> {
    const entry = oldEntryOf(text)
    if (entry !== undefined) {
        return entry
    }
    const versions = (await gitText(store, 'log', '--full-history', '--format=%H', at, '--', path))
        .split('\n')
        .filter((line) => line !== '')
    for (const [index, text] of (
        await blobs.read(versions.map((version) => `${version}:${path}`))
    ).entries()) {
        const older = oldEntryOf(text)
        if (older !== undefined) {
            warnings.push(
                `${path} at ${at} of the copy of the content store is not a manifest entry: the files of its note are the ones of its version of the commit ${versions[index] ?? ''}`
            )
            return older
        }
    }
    warnings.push(
        `${path} at ${at} of the copy of the content store is not a manifest entry, and no older version of it is one: it gives no file to delete`
    )
    return { path: undefined, state: undefined, formerPaths: [], keys: [] }
}

/**
 * The commits of the copy in this range that took notes away, the newest
 * first (issue 120, review rounds 1 to 3): each commit that deleted a
 * manifest entry, whatever its subject says, with the keys of the
 * attachments of those entries, read at its parent. An unpublished entry is
 * left out when a move of the same commit displaced it (rule 6 of the
 * moves): a published entry of the commit holds its path now, held another
 * path at the parent, and names that path in `formerPaths`. A merge commit
 * deleted every entry that one of its parents has and that it has not, read
 * at that parent, with no move left out: it deletes more, never less. With
 * `merges` `refuse`, a merge in the range throws instead (the revert fails
 * safe). One `git log` and one `git cat-file` read the history, and one
 * `git diff-tree` each parent of a merge.
 */
async function removalsIn(
    store: string,
    range: string,
    merges: 'read' | 'refuse',
    warnings: string[]
): Promise<Removal[]> {
    const merged = (await gitText(store, 'rev-list', '--merges', range))
        .split('\n')
        .filter((line) => line !== '')
    if (merged.length > 0 && merges === 'refuse') {
        throw new Error(
            `the history of the copy of the content store has a merge commit between the two releases, so the command cannot say which notes it took away: ${store}`
        )
    }
    const commits = commitsOf(
        await gitText(
            store,
            'log',
            '-z',
            '--full-history',
            '--no-renames',
            '--diff-filter=D',
            '--name-status',
            '--format=%x01%H%x09%s',
            range,
            '--',
            'manifest'
        ),
        warnings
    ).filter(
        (commit) =>
            !merged.includes(commit.commit) && commit.files.some(([status]) => status === 'D')
    )
    // Each deleted file of a merge, against each parent that has it.
    const fromMerges: { commit: string; subject: string; at: string; path: string }[] = []
    for (const merge of merged) {
        const [, ...parents] = (await gitText(store, 'rev-list', '--parents', '-n', '1', merge))
            .split(' ')
            .filter((part) => part !== '')
        const subject = await gitText(store, 'log', '-n', '1', '--format=%s', merge)
        for (const parent of parents) {
            const parts = (
                await gitText(
                    store,
                    'diff-tree',
                    '-r',
                    '-z',
                    '--no-renames',
                    '--name-status',
                    '--diff-filter=D',
                    parent,
                    merge,
                    '--',
                    'manifest'
                )
            )
                .split('\0')
                .filter((part) => part !== '')
            for (let index = 0; index + 1 < parts.length; index += 2) {
                const path = parts[index + 1] ?? ''
                if (MANIFEST_PATH.test(path)) {
                    fromMerges.push({ commit: merge, subject, at: parent, path })
                } else if (path.startsWith('manifest/')) {
                    warnings.push(oddName(merge))
                }
            }
        }
    }
    if (commits.length === 0 && fromMerges.length === 0) {
        return []
    }
    return await withBlobs(store, async (blobs) => {
        const deleted = [
            ...commits.flatMap(({ commit, files }) =>
                files
                    .filter(([status]) => status === 'D')
                    .map(([, path]) => ({ commit, at: `${commit}^`, path }))
            ),
            ...fromMerges
        ]
        const texts = await blobs.read(deleted.map(({ at, path }) => `${at}:${path}`))
        const entries = new Map<string, OldEntry[]>()
        for (const [index, { commit, at, path }] of deleted.entries()) {
            const entry = await deletedEntry(store, blobs, at, path, texts[index], warnings)
            entries.set(commit, [...(entries.get(commit) ?? []), entry])
        }
        // The moves of the commits that deleted an unpublished entry (no merge).
        const moving = commits
            .map(({ commit }) => commit)
            .filter((commit) =>
                (entries.get(commit) ?? []).some((entry) => entry.state === 'unpublished')
            )
        const taken = await movedPaths(store, blobs, moving, warnings)
        const subjects = new Map([
            ...commits.map(({ commit, subject }): [string, string] => [commit, subject]),
            ...fromMerges.map(({ commit, subject }): [string, string] => [commit, subject])
        ])
        return [...subjects].flatMap(([commit, subject]) => {
            const removed = (entries.get(commit) ?? []).filter(
                (entry) =>
                    entry.state !== 'unpublished' ||
                    entry.path === undefined ||
                    !(taken.get(commit)?.has(entry.path) ?? false)
            )
            return removed.length === 0
                ? []
                : [{ commit, subject, keys: removed.flatMap((entry) => entry.keys) }]
        })
    })
}

/**
 * The paths that a move of each of these commits took (rule 6 of the moves):
 * the path of each published entry that the commit wrote and that held
 * another path at the parent, named in its `formerPaths`. A written entry
 * that cannot be read takes no path, so the entry that it would displace
 * counts as removed.
 */
async function movedPaths(
    store: string,
    blobs: Blobs,
    commits: readonly string[],
    warnings: string[]
): Promise<Map<string, Set<string>>> {
    const taken = new Map<string, Set<string>>()
    if (commits.length === 0) {
        return taken
    }
    const written = commitsOf(
        await gitText(
            store,
            'log',
            '-z',
            '--no-walk=unsorted',
            '--no-renames',
            '--name-status',
            '--format=%x01%H%x09%s',
            ...commits,
            '--',
            'manifest'
        ),
        warnings
    ).flatMap(({ commit, files }) =>
        files.filter(([status]) => status === 'M').map(([, path]) => ({ commit, path }))
    )
    const after = await blobs.read(written.map(({ commit, path }) => `${commit}:${path}`))
    const before = await blobs.read(written.map(({ commit, path }) => `${commit}^:${path}`))
    for (const [index, { commit }] of written.entries()) {
        const now = oldEntryOf(after[index])
        const then = oldEntryOf(before[index])
        if (
            now?.state === 'published' &&
            now.path !== undefined &&
            then?.path !== undefined &&
            then.path !== now.path &&
            now.formerPaths.includes(then.path)
        ) {
            taken.set(commit, (taken.get(commit) ?? new Set()).add(now.path))
        }
    }
    return taken
}

/**
 * The subjects of the commits after `from` up to `to` that deleted a
 * manifest entry (see `removalsIn()`: a takedown, a forced removal, any
 * other commit), read from their content, the newest first. `undefined`
 * when the copy does not know one of the revisions. It throws when a merge
 * commit lies between.
 */
export async function removalsBetween(
    store: string,
    from: string,
    to: string
): Promise<string[] | undefined> {
    for (const revision of [from, to]) {
        if ((await git(store, 'cat-file', '-e', `${revision}^{commit}`)).code !== 0) {
            return undefined
        }
    }
    return (await removalsIn(store, `${from}..${to}`, 'refuse', [])).map(
        (removal) => removal.subject
    )
}

/**
 * The keys of the attachments of the notes that commits of the whole history
 * of the copy up to `HEAD` took away (see `removalsIn()`), each one time,
 * sorted, apart by whether the live release of the content revision `live`
 * holds the removal (review round 2, R3): the keys of a removal after it
 * beat every release, the others follow the kept rule. A copy with no commit
 * gives none. It throws for a shallow copy: its history is not whole, so a
 * file of a takedown could stay public.
 */
export async function removedAttachmentKeys(
    store: string,
    live: string | null
): Promise<{ notLive: string[]; inLive: string[]; warnings: string[] }> {
    if ((await git(store, 'rev-parse', '--verify', '--quiet', 'HEAD')).code !== 0) {
        return { notLive: [], inLive: [], warnings: [] }
    }
    if ((await gitText(store, 'rev-parse', '--is-shallow-repository')) !== 'false') {
        throw new Error(
            `the copy of the content store is shallow, so the deployment cannot know the files of its takedowns and forced removals: fetch its whole history (git fetch --unshallow) in ${store}`
        )
    }
    const warnings: string[] = []
    const removals = await removalsIn(store, 'HEAD', 'read', warnings)
    // The commits that the live release does not hold. A live revision that
    // the copy does not know holds none of them.
    let after: Set<string> | undefined
    if (live !== null && (await git(store, 'cat-file', '-e', `${live}^{commit}`)).code === 0) {
        after = new Set(
            (await gitText(store, 'rev-list', `${live}..HEAD`)).split('\n').filter(Boolean)
        )
    }
    const notLive = new Set(
        removals
            .filter((removal) => after === undefined || after.has(removal.commit))
            .flatMap((removal) => removal.keys)
    )
    const inLive = new Set(
        removals
            .filter((removal) => after !== undefined && !after.has(removal.commit))
            .flatMap((removal) => removal.keys)
            .filter((key) => !notLive.has(key))
    )
    return { notLive: [...notLive].sort(), inLive: [...inLive].sort(), warnings }
}

/**
 * The keys of the attachments that the published notes of a revision of the
 * copy use, each one time, sorted, read with the reader of the build (issue
 * 120): the files of the release before. `undefined` when the copy does not
 * know the revision. It throws when the build would refuse that manifest.
 */
export async function releaseAttachmentKeys(
    store: string,
    revision: string
): Promise<string[] | undefined> {
    if ((await git(store, 'cat-file', '-e', `${revision}^{commit}`)).code !== 0) {
        return undefined
    }
    const paths = (
        await gitText(store, 'ls-tree', '-r', '-z', '--name-only', revision, '--', 'manifest')
    )
        .split('\0')
        .filter((path) => MANIFEST_PATH.test(path))
    const texts = await objectTexts(
        store,
        paths.map((path) => `${revision}:${path}`)
    )
    const files = paths.map((path, index) => ({
        file: path.slice('manifest/'.length),
        text: texts[index] ?? ''
    }))
    // The attachments of the cards of a canvas too (issue 165).
    const notes = [...publishedNotesOf(files), ...publishedCanvasesOf(files)]
    return [...new Set(notes.flatMap((note) => note.attachments.map((item) => item.key)))].sort()
}

/**
 * The keys that the guards withdrew (`withdrawn.json` of the copy at a revision, by default its
 * commit, issue 120), read as the tool reads them: none without the file. It
 * throws for a file that the tool would refuse, so the deployment stops
 * before its first step: it could put a file under a guard back on the host.
 */
export async function withdrawnAttachmentKeys(store: string, revision = 'HEAD'): Promise<string[]> {
    const name = `${revision}:${WITHDRAWN_FILE}`
    if ((await git(store, 'cat-file', '-e', name)).code !== 0) {
        return []
    }
    const [text] = await objectTexts(store, [name])
    return parseWithdrawn(text)
}
