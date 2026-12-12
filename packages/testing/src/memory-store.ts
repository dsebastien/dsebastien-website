import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
    nodeDevice,
    pullContentStore,
    waysOut
} from '../../../apps/plugin/src/publishing/node/device.ts'
import { gitSealedHistory } from '../../../apps/plugin/src/publishing/node/sealed-history.ts'
import { compareCodePoints } from '../../../apps/plugin/src/publishing/order.ts'
import {
    ConfirmationNotKnown,
    PushNotKnown,
    StoreMoved
} from '../../../apps/plugin/src/publishing/ports.ts'
import type {
    ContentStore,
    Device,
    Fetch,
    LocalStore,
    Recovery,
    Sealer,
    Verified
} from '../../../apps/plugin/src/publishing/ports.ts'
import { sealedFiles, sealOf, withSeal } from '../../../apps/plugin/src/publishing/seal.ts'
import { racyMarginOf } from '../../../apps/plugin/src/publishing/stored-state.ts'
import type { Commit, SealedHistory, TreeFile } from '../../../apps/plugin/src/publishing/seal.ts'
import { CACHE } from './test-stores.ts'
import type { TestStores } from './test-stores.ts'

// The content store in memory (issue 247): a fake of the git part of the port
// `ContentStore` of the publishing logic, with the same results as git for
// what the logic reads. The remote repository, the commits, the branches and
// the fetches live in memory: no git process runs. The files of the copy (its
// work tree) and the files of the device (`.git/vault-publish`: the lock, the
// plans, the run journal, the mark of the seal) stay real files in the folder
// of the copy, so the tests read them as before.
//
// `memory-store.spec.ts` runs the same scenarios on this fake and on the real
// git device, and they must agree: the fake cannot drift from git.

/** The mode of git of a regular file: the only kind of file of the fake. */
const REGULAR_FILE = '100644'

/** The files that the check of the copy compares with its last commit, but the cleaned files. */
const STATE_FILES = [
    'configuration.json',
    'edits.json',
    'manifest',
    'renames.json',
    'withdrawn.json'
]

/** The cleaned notes and canvases: only the files of the last commit are compared. */
const CLEANED = ['notes', 'canvases']

/** One commit of the fake: the files of its tree are paths with the object ids of their bytes. */
interface StoredCommit {
    readonly id: string
    readonly parents: readonly string[]
    readonly message: string
    readonly tree: ReadonlyMap<string, string>
}

/** What the network does to the pushes and the fetches of a copy, as `setNetwork` of git. */
export interface MemoryNetwork {
    readonly push: 'answers' | 'arrives' | 'drops'
    readonly fetch: 'answers' | 'fails after the push'
}

/** The object id that git gives these bytes as a file. */
export function blobId(bytes: Uint8Array): string {
    return createHash('sha1')
        .update(`blob ${String(bytes.length)}\0`)
        .update(bytes)
        .digest('hex')
}

/**
 * The message as `git commit --message` keeps it (its cleanup `whitespace`):
 * no white space at the end of a line, no empty line at the start or at the
 * end, no two empty lines in a row, and one line end at the end.
 */
export function cleanMessage(message: string): string {
    const lines: string[] = []
    for (const line of message.split('\n').map((one) => one.replace(/\s+$/u, ''))) {
        if (line === '' && (lines.length === 0 || lines.at(-1) === '')) {
            continue
        }
        lines.push(line)
    }
    while (lines.at(-1) === '') {
        lines.pop()
    }
    return `${lines.join('\n')}\n`
}

function codeOf(error: unknown): string {
    return error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'unknown'
}

/** The content store itself, in memory: the remote repository with its branch `main`. */
export class MemoryRemote {
    /** The path that stands for the content store (`TestStores.contentStore`). Nothing is there. */
    readonly path: string
    main: string | undefined = undefined
    /** True when every push is refused, as with the hook of `refusePushes`. */
    refuse = false
    /** Every commit and every file of every repository of this fake, by object id. */
    readonly commits = new Map<string, StoredCommit>()
    readonly blobs = new Map<string, Uint8Array>()
    /** The commits that the content store has. */
    readonly known = new Set<string>()
    readonly copies = new Map<string, MemoryCopy>()
    #made = 0

    constructor(path: string) {
        this.path = path
    }

    /** Makes a commit (never on a branch): the id is unique, as the id of a git commit. */
    commit(parents: readonly string[], message: string, tree: ReadonlyMap<string, string>): string {
        this.#made += 1
        const id = createHash('sha1')
            .update(
                `commit ${String(this.#made)}\n${parents.join(' ')}\n${[...tree].map(([path, blob]) => `${blob} ${path}`).join('\n')}\n${message}`
            )
            .digest('hex')
        this.commits.set(id, { id, parents: [...parents], message, tree: new Map(tree) })
        return id
    }

    stored(id: string): StoredCommit {
        const commit = this.commits.get(id)
        if (commit === undefined) {
            throw new Error(`no commit ${id} in the content store in memory`)
        }
        return commit
    }

    /** The commit and every commit before it. */
    ancestors(id: string | undefined): Set<string> {
        const found = new Set<string>()
        const waiting = id === undefined ? [] : [id]
        for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
            if (!found.has(next)) {
                found.add(next)
                waiting.push(...this.stored(next).parents)
            }
        }
        return found
    }

    /** True when `ancestor` is `commit` or one of its ancestors. */
    descends(commit: string | undefined, ancestor: string): boolean {
        return this.ancestors(commit).has(ancestor)
    }

    /**
     * Takes a push of a commit into the branch `main`: refused by the hook
     * of `refusePushes`, and when it is not a fast-forward.
     */
    receive(commit: string, known: ReadonlySet<string>): boolean {
        if (this.refuse || (this.main !== undefined && !this.descends(commit, this.main))) {
            return false
        }
        for (const id of this.ancestors(commit)) {
            if (known.has(id)) {
                this.known.add(id)
            }
        }
        this.main = commit
        return true
    }
}

/** The content store cannot be reached. */
class Unreachable extends Error {}

/** A copy of the content store in memory, with its work tree in a real folder. */
export class MemoryCopy {
    readonly folder: string
    readonly remote: MemoryRemote
    /** `HEAD`, and `refs/remotes/origin/main` as the last fetch or push left it. */
    head: string | undefined
    tracked: string | undefined
    /** The commits that the copy has. */
    readonly known = new Set<string>()
    /** The paths of `git add` for the next `git commit` of a test. */
    readonly staged = new Set<string>()
    network: MemoryNetwork = { push: 'answers', fetch: 'answers' }
    /** True once a push cut the network of the fetches (`fails after the push`). */
    cut = false
    /**
     * The address of `origin` that a test set with `git remote set-url`, when
     * it is not the content store: then no fetch and no push reaches it.
     */
    url: string | undefined = undefined
    /** The push of another device that the hook `pre-push` makes, while its file is there. */
    beforePush: (() => boolean) | undefined = undefined
    /** Hears the git commands of the fake, by their names (the timing of `nodeDevice`). */
    timing: ((step: string, ms: number) => void) | undefined = undefined

    constructor(folder: string, remote: MemoryRemote) {
        this.folder = folder
        this.remote = remote
        this.head = remote.main
        this.tracked = remote.main
        for (const id of remote.ancestors(remote.main)) {
            this.known.add(id)
        }
    }

    /** The address of the origin: the one of `setNetwork` while the fetches are cut. */
    origin(): string {
        if (this.url !== undefined) {
            return this.url
        }
        return this.cut
            ? `${dirname(this.remote.path).replaceAll('\\', '/')}/unreachable`
            : this.remote.path
    }

    /** Takes the commits of `id` and before it as commits of the copy. */
    learn(id: string | undefined): void {
        for (const one of this.remote.ancestors(id)) {
            this.known.add(one)
        }
    }

    tree(commit: string | undefined): ReadonlyMap<string, string> {
        return commit === undefined ? new Map() : this.remote.stored(commit).tree
    }

    /** The bytes of a file of the work tree, or `undefined`. */
    async bytes(path: string): Promise<Uint8Array | undefined> {
        try {
            const facts = await lstat(join(this.folder, path))
            return facts.isFile() ? await readFile(join(this.folder, path)) : undefined
        } catch (error) {
            if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') {
                return undefined
            }
            throw error
        }
    }

    /** The files of the work tree below these paths (a file or a folder), as paths of the store. */
    async workFiles(paths: readonly string[]): Promise<string[]> {
        const found: string[] = []
        for (const path of paths) {
            let entries
            try {
                entries = await readdir(join(this.folder, path), {
                    recursive: true,
                    withFileTypes: true
                })
            } catch (error) {
                if (codeOf(error) === 'ENOTDIR') {
                    found.push(path)
                }
                continue
            }
            for (const entry of entries) {
                if (entry.isFile()) {
                    const full = join(entry.parentPath, entry.name)
                    found.push(full.slice(this.folder.length + 1).replaceAll('\\', '/'))
                }
            }
        }
        return found.sort(compareCodePoints)
    }

    /** Writes the files of the tree of a commit into the work tree, as git checkout. */
    async putBack(commit: string | undefined, paths: readonly string[]): Promise<void> {
        const tree = this.tree(commit)
        for (const path of paths) {
            const blob = tree.get(path)
            if (blob === undefined) {
                await rm(join(this.folder, path), { force: true })
            } else {
                await mkdir(dirname(join(this.folder, path)), { recursive: true })
                await writeFile(
                    join(this.folder, path),
                    this.remote.blobs.get(blob) ?? new Uint8Array()
                )
            }
        }
    }

    /** Moves the work tree from the files of one commit to the files of another one. */
    async checkout(from: string | undefined, to: string | undefined): Promise<void> {
        const before = this.tree(from)
        const after = this.tree(to)
        const paths = [...new Set([...before.keys(), ...after.keys()])].filter(
            (path) => before.get(path) !== after.get(path)
        )
        await this.putBack(to, paths)
        this.head = to
    }

    /**
     * Fetches the branch `main` of the content store, as `fetchMain` of the
     * git device: the quick question first, and a fetch only when the branch
     * moved. A real fetch writes `.git/FETCH_HEAD`, as git does.
     */
    async fetchMain(): Promise<void> {
        this.timing?.('ls-remote', 0)
        if (this.cut || this.url !== undefined) {
            throw new Unreachable(
                `the content store cannot be reached (git fetch origin failed: fatal: the content store does not answer). A publication fetches it first, so that a copy that is behind is never used: ${this.folder}`
            )
        }
        const main = this.remote.main
        if (main !== undefined && main !== this.tracked) {
            this.timing?.('fetch', 0)
            this.learn(main)
            this.tracked = main
            await writeFile(join(this.folder, '.git', 'FETCH_HEAD'), `${main}\t\tbranch 'main'\n`)
        }
        if (main === undefined && this.tracked !== undefined) {
            throw new Error(
                `the content store has no branch main, but the copy knows one (refs/remotes/origin/main). Nothing can be published until the copy is corrected by hand: ${this.folder}`
            )
        }
    }

    /**
     * The push of a commit to the branch `main`, as `git push` without force.
     * `undefined` when the content store took it, else why git failed.
     */
    push(commit: string): string | undefined {
        this.timing?.('push', 0)
        const refused = 'the push to the content store was refused'
        if (this.network.push !== 'answers') {
            // The content store takes the commit and answers, and git moves
            // the branch of the remote in the copy before the program fails.
            if (this.network.push === 'arrives' && this.remote.receive(commit, this.known)) {
                this.tracked = commit
            }
            if (this.network.fetch === 'fails after the push') {
                this.cut = true
            }
            return refused
        }
        // A push to an address that is not the content store does not reach it.
        if (this.url !== undefined) {
            return refused
        }
        // The hook of another device runs while its file is there, as a hook of git.
        const hook = join(this.folder, '.git', 'hooks', 'pre-push')
        if (this.beforePush !== undefined && existsSync(hook) && !this.beforePush()) {
            return refused
        }
        if (!this.remote.receive(commit, this.known)) {
            return refused
        }
        // Git moves the branch of the remote in the copy after a push that worked.
        this.tracked = commit
        return undefined
    }

    /** The files of the tree of a commit, as `git ls-tree -r` gives them. */
    files(commit: string): TreeFile[] {
        if (!this.known.has(commit)) {
            throw new Error(`git ls-tree failed: fatal: not a tree object: ${commit}`)
        }
        return [...this.tree(commit)]
            .map(([path, object]) => ({ mode: REGULAR_FILE, object, path }))
            .sort((one, two) => compareCodePoints(one.path, two.path))
    }

    /** A commit of the work tree for these paths on top of `HEAD`, with no seal (`git commit`). */
    commitPaths(message: string, tree: Map<string, string>): string {
        this.timing?.('commit', 0)
        const id = this.remote.commit(this.head === undefined ? [] : [this.head], message, tree)
        this.known.add(id)
        this.head = id
        return id
    }

    /** The tree of `HEAD` with the files of these paths as the work tree has them. */
    async treeWith(paths: readonly string[]): Promise<Map<string, string>> {
        const tree = new Map(this.tree(this.head))
        for (const path of paths) {
            const bytes = await this.bytes(path)
            if (bytes === undefined) {
                if (!tree.has(path)) {
                    throw new Error(`fatal: pathspec '${path}' did not match any files`)
                }
                tree.delete(path)
            } else {
                const id = blobId(bytes)
                this.remote.blobs.set(id, bytes)
                tree.set(path, id)
            }
        }
        return tree
    }

    /** The history of the copy as the check of the seal reads it, from `HEAD` or from the last fetch. */
    sealedHistory(reference: 'HEAD' | 'fetched'): SealedHistory {
        return sealedHistoryOf(this, reference)
    }

    /** What a push of the copy would change in the content store, as the git device lists it. */
    pushedChanges(): { code: string; path: string }[] {
        const remote = this.tree(this.tracked)
        const local = this.tree(this.head)
        const files: { code: string; path: string }[] = []
        for (const path of new Set([...remote.keys(), ...local.keys()])) {
            const before = remote.get(path)
            const after = local.get(path)
            if (before !== after) {
                files.push({
                    code: before === undefined ? 'A' : after === undefined ? 'D' : 'M',
                    path
                })
            }
        }
        return files.sort((left, right) => compareCodePoints(left.path, right.path))
    }

    /** The files of the state that differ from the last commit, with the codes of git status. */
    async different(): Promise<{ code: string; path: string }[]> {
        const tree = this.tree(this.head)
        const inState = (path: string): boolean =>
            STATE_FILES.some((one) => path === one || path.startsWith(`${one}/`))
        const cleaned = (path: string): boolean => CLEANED.some((one) => path.startsWith(`${one}/`))
        /** The tracked files of these paths that the work tree lost or changed, sorted by path. */
        const changes = async (
            owned: (path: string) => boolean
        ): Promise<{ code: string; path: string }[]> => {
            const found: { code: string; path: string }[] = []
            for (const [path, blob] of [...tree].sort((one, two) =>
                compareCodePoints(one[0], two[0])
            )) {
                if (owned(path)) {
                    const bytes = await this.bytes(path)
                    if (bytes === undefined) {
                        found.push({ code: ' D', path })
                    } else if (blobId(bytes) !== blob) {
                        found.push({ code: ' M', path })
                    }
                }
            }
            return found
        }
        const state = await changes(inState)
        // In the order of the git device: the edits that the hashes find,
        // git status of the state files (its untracked files last), then
        // git status of the cleaned files.
        return [
            ...state.filter((entry) => entry.code === ' M'),
            ...state,
            ...(await this.workFiles(STATE_FILES))
                .filter((path) => !tree.has(path))
                .map((path) => ({ code: '??', path })),
            ...(await changes(cleaned))
        ]
    }

    /** Every file of the work tree, but the files of git, as paths of the store. */
    async allWorkFiles(): Promise<string[]> {
        const found: string[] = []
        for (const entry of await readdir(this.folder, { recursive: true, withFileTypes: true })) {
            if (entry.isFile()) {
                const full = join(entry.parentPath, entry.name)
                const path = full.slice(this.folder.length + 1).replaceAll('\\', '/')
                if (!path.startsWith('.git/')) {
                    found.push(path)
                }
            }
        }
        return found.sort(compareCodePoints)
    }

    /**
     * The changes of the work tree, as `git status --porcelain` gives them:
     * the tracked files that changed or are gone, then the untracked files,
     * with a folder that holds no tracked file as one line. It knows a copy
     * with nothing staged and paths with no character that git escapes.
     */
    async status(): Promise<string> {
        if (this.staged.size > 0) {
            throw new Error('the content store in memory has no git status with staged files')
        }
        const tree = this.tree(this.head)
        const quoted = (path: string): string => {
            // eslint-disable-next-line no-control-regex
            if (/[\u0000-\u001f\u007f-\uffff]/u.test(path)) {
                throw new Error(`the content store in memory has no git status for ${path}`)
            }
            return /[ "\\]/u.test(path) ? `"${path.replace(/["\\]/gu, '\\$&')}"` : path
        }
        const lines: string[] = []
        for (const [path, blob] of [...tree].sort((one, two) =>
            compareCodePoints(one[0], two[0])
        )) {
            const bytes = await this.bytes(path)
            if (bytes === undefined) {
                lines.push(` D ${quoted(path)}`)
            } else if (blobId(bytes) !== blob) {
                lines.push(` M ${quoted(path)}`)
            }
        }
        const untracked = new Set<string>()
        const tracked = [...tree.keys()]
        for (const path of await this.allWorkFiles()) {
            if (tree.has(path)) {
                continue
            }
            // The highest folder of the path that holds no tracked file stands for it.
            const parts = path.split('/')
            let shown = path
            for (let end = 1; end < parts.length; end += 1) {
                const folder = `${parts.slice(0, end).join('/')}/`
                if (!tracked.some((one) => one.startsWith(folder))) {
                    shown = folder
                    break
                }
            }
            untracked.add(shown)
        }
        for (const path of [...untracked].sort(compareCodePoints)) {
            lines.push(`?? ${quoted(path)}`)
        }
        return lines.map((line) => `${line}\n`).join('')
    }

    /** A pull of the branch `main` of the content store with a fast-forward only, as `git pull --ff-only`. */
    async pullMain(): Promise<void> {
        await this.fetchMain()
        const target = this.tracked
        const head = this.head
        if (target === undefined) {
            throw new Error("git pull failed: fatal: couldn't find remote ref main")
        }
        if (head !== undefined && this.remote.descends(head, target)) {
            return
        }
        if (head !== undefined && !this.remote.descends(target, head)) {
            throw new Error('git pull failed: fatal: Not possible to fast-forward, aborting.')
        }
        await this.checkout(head, target)
    }

    /** The fake of the port: the git part in memory, the files of the copy from the git device. */
    contentStore(files: ContentStore): ContentStore {
        return contentStoreOf(this, files)
    }
}

/** The history of a copy in memory as the check of the seal reads it. */
function sealedHistoryOf(copy: MemoryCopy, reference: 'HEAD' | 'fetched'): SealedHistory {
    const marks = gitSealedHistory(copy.folder, { program: 'git', environment: {} })
    return {
        commits(limit) {
            const commits: Commit[] = []
            let next = reference === 'HEAD' ? copy.head : copy.tracked
            while (next !== undefined && commits.length < limit) {
                const commit = copy.remote.stored(next)
                commits.push({
                    id: commit.id,
                    parents: commit.parents,
                    message: commit.message
                })
                next = commit.parents[0]
            }
            return Promise.resolve(commits)
        },
        files(commit) {
            try {
                return Promise.resolve(copy.files(commit))
            } catch (error) {
                return Promise.reject(error instanceof Error ? error : new Error(String(error)))
            }
        },
        objects(ids) {
            const found = new Map<string, string>()
            for (const id of ids) {
                const bytes = copy.remote.blobs.get(id)
                if (bytes !== undefined) {
                    found.set(id, Buffer.from(bytes).toString('utf8'))
                }
            }
            return Promise.resolve(found)
        },
        mark: () => marks.mark(),
        setMark: (commit) => marks.setMark(commit),
        descends(commit, ancestor) {
            return Promise.resolve(
                copy.known.has(commit) &&
                    copy.known.has(ancestor) &&
                    copy.remote.descends(commit, ancestor)
            )
        }
    }
}

/** The fake of the port: the git part in memory, the files of the copy from the git device. */
function contentStoreOf(copy: MemoryCopy, files: ContentStore): ContentStore {
    const folder = copy.folder
    return {
        async verify(fetch: Fetch): Promise<Verified> {
            if (
                (await lstat(join(folder, '.git')).catch(() => undefined))?.isDirectory() !== true
            ) {
                throw new Error(
                    `the copy of the content store is not the root of a git repository: ${folder}`
                )
            }
            let reached = true
            if (fetch !== 'none') {
                try {
                    await copy.fetchMain()
                } catch (error) {
                    if (fetch === 'must' || !(error instanceof Unreachable)) {
                        throw error
                    }
                    reached = false
                }
            }
            const fetched = copy.remote.ancestors(copy.tracked)
            const own = copy.remote.ancestors(copy.head)
            const behind = [...fetched].filter((id) => !own.has(id)).length
            const ahead = [...own].filter((id) => !fetched.has(id)).length
            if (ahead !== 0) {
                const changed = copy.pushedChanges()
                const safe =
                    changed.length === 0 ||
                    (changed.length === 1 &&
                        changed[0]?.path === 'configuration.json' &&
                        (changed[0].code === 'M' || changed[0].code === 'A'))
                const way = safe
                    ? 'a push changes configuration.json only, and does not remove it: when that is your change of the deny list, push it (git push origin HEAD:main), then confirm the new state (confirm-state)'
                    : `a push would change other files of the store too, or remove the configuration (${changed
                          .slice(0, 5)
                          .map((file) => file.path)
                          .join(
                              ', '
                          )}), so the commits can hold a publication that git could not take back, or take back a publication of another device. Keep a copy of configuration.json when it holds a change of yours, take the commits back: first look at them (git log origin/main..HEAD); when they are commits that the content store had and lost (a forced push), do not reset, and tell the author; else git fetch origin, then git reset --hard origin/main when the copy holds no other work (the seal check of the next run still compares with the mark of the copy), put your configuration.json back, then commit and push it, then confirm the new state (confirm-state)`
                throw new Error(
                    `the copy of the content store has ${String(ahead)} commit(s) that the content store does not have. Nothing can be published until the copy is corrected: ${way}: ${folder}`
                )
            }
            const different = await copy.different()
            if (different.length > 0) {
                throw new Error(
                    `files of the content store in the copy are not the files of its last commit: ${[
                        ...new Set(different.map((entry) => entry.path))
                    ]
                        .slice(0, 5)
                        .join(
                            ', '
                        )}. Nothing can be published until the copy is corrected. ${waysOut(different, folder)}: ${folder}`
                )
            }
            const head = copy.head
            if (head === undefined) {
                return { behind, reached, origin: copy.origin() }
            }
            const manifestBlobs = new Map<string, string>()
            for (const [path, blob] of copy.tree(head)) {
                if (/^manifest\/[^/]+$/u.test(path)) {
                    manifestBlobs.set(path, blob)
                }
            }
            return { behind, reached, origin: copy.origin(), head, manifestBlobs }
        },
        head: () => Promise.resolve(copy.head),
        async recover(head, paths, plan, ownLock): Promise<Recovery> {
            const now = copy.head
            const journal = new Set(paths)
            if (now === head) {
                await ownLock()
                await copy.putBack(head, paths)
                return 'undone'
            }
            const byHand = `a publication stopped halfway, and the history of the copy of the content store cannot be put back by the tool. Correct the copy by hand (git fetch origin, then git reset --hard origin/main when the copy holds no other work), then remove .git/vault-publish/journal.json: ${folder}`
            if (now === undefined || (head !== undefined && !copy.remote.descends(now, head))) {
                throw new Error(byHand)
            }
            // The first commit after head on the line of first parents.
            const line: string[] = []
            for (let next: string | undefined = now; next !== undefined && next !== head;) {
                line.unshift(next)
                next = copy.remote.stored(next).parents[0]
            }
            const first = line[0]
            let ofTheRun = false
            if (first !== undefined) {
                const commit = copy.remote.stored(first)
                const before = copy.tree(commit.parents[0])
                const changed = [...new Set([...before.keys(), ...commit.tree.keys()])].filter(
                    (path) => before.get(path) !== commit.tree.get(path)
                )
                ofTheRun =
                    commit.message.split('\n').includes(`Plan: ${plan}`) &&
                    changed.every((path) => journal.has(path))
            }
            if (!ofTheRun || first === undefined) {
                await ownLock()
                await copy.putBack(now, paths)
                return 'undone'
            }
            await ownLock()
            try {
                await copy.fetchMain()
            } catch (error) {
                throw new PushNotKnown(
                    `a publication stopped halfway after its commit, and the tool must reach the content store to know whether its push arrived: ${error instanceof Error ? error.message : 'git failed'}`,
                    { cause: error }
                )
            }
            if (copy.remote.descends(copy.tracked, first)) {
                return 'pushed'
            }
            if (first !== now) {
                throw new Error(byHand)
            }
            await ownLock()
            copy.head = head
            await copy.putBack(head, paths)
            return 'undone'
        },
        read: (path) => files.read(path),
        list: (below) => files.list(below),
        write: (path, text) => files.write(path, text),
        remove: (path) => files.remove(path),
        sealed: copy.sealedHistory('HEAD'),
        fetchedSealed: copy.sealedHistory('fetched'),
        async commitAndPush(message: string, paths: readonly string[], seal?: Sealer) {
            const before = copy.head
            const failed = (what: string): Error => new Error(what)
            const sealedMessage = (tree: ReadonlyMap<string, string>, sealer: Sealer): string => {
                const sealedTree = [...tree]
                    .map(([path, object]) => ({ mode: REGULAR_FILE, object, path }))
                    .sort((one, two) => compareCodePoints(one.path, two.path))
                return withSeal(
                    message,
                    sealer(before === undefined ? [] : [before], sealedFiles(sealedTree))
                )
            }
            /** After a push that git did not confirm: whether the commit arrived (issue 224). */
            const arrival = async (
                commit: string
            ): Promise<{ arrived: boolean } | { unknown: string }> => {
                try {
                    await copy.fetchMain()
                } catch (error) {
                    return {
                        unknown: error instanceof Error ? error.message.trim() : 'git failed'
                    }
                }
                return { arrived: copy.remote.descends(copy.tracked, commit) }
            }
            if (paths.length === 0) {
                if (seal === undefined || before === undefined) {
                    throw new Error('a commit with no file needs a seal and a commit before it')
                }
                const tree = copy.tree(before)
                const made = copy.commitPaths(sealedMessage(tree, seal), new Map(tree))
                const refused = copy.push(made)
                const known = refused === undefined ? { arrived: true } : await arrival(made)
                if (refused !== undefined && !('arrived' in known && known.arrived)) {
                    copy.head = before
                    if ('unknown' in known) {
                        throw new ConfirmationNotKnown(
                            `the content store did not answer after the confirmation was sent, so it is not known whether the confirmation arrived (${known.unknown}). The copy is as before: confirm the state again. When it arrived, the next run asks for a pull first, and the state is then sealed`
                        )
                    }
                    throw failed(refused)
                }
                await copy
                    .sealedHistory('HEAD')
                    .setMark(made)
                    .catch(() => undefined)
                return
            }
            let tree: Map<string, string>
            try {
                tree = await copy.treeWith(paths)
            } catch (error) {
                throw failed(
                    `the commit into the copy of the content store failed: ${error instanceof Error ? error.message.trim() : 'git failed'}`
                )
            }
            const old = copy.tree(before)
            const changed = [...new Set([...old.keys(), ...tree.keys()])]
                .filter((path) => old.get(path) !== tree.get(path))
                .sort(compareCodePoints)
            if (changed.length === 0) {
                throw failed(
                    'the commit into the copy of the content store failed: no changes added to commit'
                )
            }
            const wanted = [...new Set(paths)].sort(compareCodePoints)
            if (changed.join('\0') !== wanted.join('\0')) {
                throw failed(
                    'the commit of this publication does not hold exactly its files on top of the commit before it: another run changed the copy during the publication. Nothing is pushed'
                )
            }
            const made = copy.commitPaths(
                seal === undefined ? cleanMessage(message) : sealedMessage(tree, seal),
                tree
            )
            const refused = copy.push(made)
            if (refused !== undefined) {
                const known = await arrival(made)
                if ('unknown' in known) {
                    throw new PushNotKnown(
                        `${refused}, and the content store cannot be reached to know whether the commit arrived (${known.unknown}). Whether the push arrived is not known: the commit and the run journal stay, and the next publication, takedown or edit asks the content store again, then finishes the run or takes the commit back`
                    )
                }
                if (!known.arrived) {
                    if (copy.head === made) {
                        copy.head = before
                    }
                    if (copy.tracked !== before) {
                        throw new StoreMoved(
                            `${refused}: another device changed the content store first`
                        )
                    }
                    throw failed(refused)
                }
            }
            if (seal !== undefined) {
                await copy
                    .sealedHistory('HEAD')
                    .setMark(made)
                    .catch(() => undefined)
            }
        }
    }
}

/** The content store and the attachment storage of one test, with the content store in memory. */
export interface MemoryStores extends TestStores {
    readonly remote: MemoryRemote
}

/** The content stores in memory of this process, by the path that stands for each. */
const REMOTES = new Map<string, MemoryRemote>()

/** The copy in memory whose folder this is, or `undefined` for a folder of real git. */
export function memoryCopyAt(folder: string): MemoryCopy | undefined {
    const path = resolve(folder)
    for (const remote of REMOTES.values()) {
        const copy = remote.copies.get(path)
        if (copy !== undefined) {
            return copy
        }
    }
    return undefined
}

/** The content store in memory at this path, or `undefined` for a content store of real git. */
export function memoryRemoteAt(path: string): MemoryRemote | undefined {
    return REMOTES.get(resolve(path))
}

/**
 * Makes an empty content store in memory and an empty attachment storage
 * for one test: the twin of `makeTestStores()` with no git. Every helper of
 * this package that takes the stores or a copy works on both. Declare it
 * with `await using`.
 */
export async function makeMemoryStores(): Promise<MemoryStores> {
    await mkdir(CACHE, { recursive: true })
    const root = await mkdtemp(join(CACHE, 'memory-'))
    const contentStore = resolve(join(root, 'content-store.git'))
    const remote = new MemoryRemote(contentStore)
    REMOTES.set(contentStore, remote)
    let removed = false
    const remove = async (): Promise<void> => {
        if (!removed) {
            removed = true
            REMOTES.delete(contentStore)
            await rm(root, { recursive: true, force: true })
        }
    }
    try {
        const attachmentStorage = join(root, 'attachment-storage')
        await mkdir(attachmentStorage)
        return {
            root,
            contentStore,
            attachmentStorage,
            remote,
            remove,
            [Symbol.asyncDispose]: remove
        }
    } catch (error) {
        await remove()
        throw error
    }
}

/** A clone of the content store in memory into a folder, as `git clone`. */
export async function cloneMemory(remote: MemoryRemote, folder: string): Promise<MemoryCopy> {
    const path = resolve(folder)
    await mkdir(join(path, '.git'), { recursive: true })
    const copy = new MemoryCopy(path, remote)
    remote.copies.set(path, copy)
    await copy.checkout(undefined, remote.main)
    return copy
}

/** Makes the last commit of a copy in memory again with a valid seal, as `sealHead`. */
export function sealMemoryHead(copy: MemoryCopy, key: Uint8Array): void {
    const head = copy.head
    if (head === undefined) {
        throw new Error('git rev-parse HEAD failed: the copy has no commit')
    }
    const commit = copy.remote.stored(head)
    const files = sealedFiles(copy.files(head))
    const sealed = copy.remote.commit(
        commit.parents,
        withSeal(commit.message, sealOf(key, commit.parents, files)),
        commit.tree
    )
    copy.known.add(sealed)
    copy.head = sealed
}

/** A commit of a test into a copy in memory: the staged paths, and with `all` every tracked change. */
async function commitByHand(copy: MemoryCopy, message: string, all: boolean): Promise<void> {
    const paths = new Set(copy.staged)
    if (all) {
        for (const path of copy.tree(copy.head).keys()) {
            paths.add(path)
        }
    }
    copy.staged.clear()
    const tree = await copy.treeWith([...paths])
    const old = copy.tree(copy.head)
    if (tree.size === old.size && [...tree].every(([path, blob]) => old.get(path) === blob)) {
        throw new Error('git commit failed: nothing to commit, working tree clean')
    }
    copy.commitPaths(cleanMessage(message), tree)
}

/**
 * Runs a git command of a test on the fake, when it names a copy or a
 * content store in memory (`-C <copy>`, `--git-dir <store>`, `clone <store>`);
 * `undefined` for a command of real git. The output is the one of git. It
 * knows only the commands that the tests run, and throws on any other.
 */
export async function memoryGit(args: readonly string[]): Promise<string | undefined> {
    const [first, where, ...rest] = args
    if (first === 'clone') {
        const remote = memoryRemoteAt(args.at(-2) ?? '')
        if (remote === undefined) {
            return undefined
        }
        await cloneMemory(remote, args.at(-1) ?? '')
        return ''
    }
    if ((first !== '-C' && first !== '--git-dir') || where === undefined) {
        return undefined
    }
    const copy = memoryCopyAt(where)
    const remote = copy === undefined ? memoryRemoteAt(where) : copy.remote
    if (remote === undefined) {
        return undefined
    }
    // The fake has no conversion of line ends: `core.autocrlf=false` is what it does.
    const [command, ...options] =
        rest[0] === '-c' && rest[1] === 'core.autocrlf=false' ? rest.slice(2) : rest
    const failed = (why: string): Error => new Error(`git ${args.join(' ')} failed: ${why}`)
    /**
     * A revision of the command: `HEAD` of the copy, `main` of the content
     * store, `origin/main` of the copy, a commit id, then parents with `^` or `~<n>`.
     */
    const revision = (name: string): string => {
        const [, base = '', steps = ''] = /^(.*?)((?:\^|~\d*)*)$/su.exec(name) ?? []
        let found =
            base === 'HEAD' && copy !== undefined
                ? copy.head
                : base === 'main' && copy === undefined
                  ? remote.main
                  : (base === 'origin/main' || base === 'refs/remotes/origin/main') &&
                      copy !== undefined
                    ? copy.tracked
                    : remote.commits.has(base)
                      ? base
                      : undefined
        for (const step of steps.match(/\^|~\d*/gu) ?? []) {
            const count = step === '^' || step === '~' ? 1 : Number(step.slice(1))
            for (let left = count; left > 0 && found !== undefined; left -= 1) {
                found = remote.stored(found).parents[0]
            }
        }
        if (found === undefined) {
            throw failed(`fatal: ambiguous argument '${name}'`)
        }
        return found
    }
    /** The paths whose files differ between two commits, by path. */
    const changedPaths = (from: string | undefined, to: string): [string, string][] => {
        const before = from === undefined ? new Map<string, string>() : remote.stored(from).tree
        const after = remote.stored(to).tree
        return [...new Set([...before.keys(), ...after.keys()])]
            .filter((path) => before.get(path) !== after.get(path))
            .sort(compareCodePoints)
            .map((path) => [before.has(path) ? (after.has(path) ? 'M' : 'D') : 'A', path])
    }
    switch (command) {
        case 'config':
            return ''
        case 'checkout':
            // The branch of a new clone: the copy in memory is on `main`.
            if (options.join(' ') === '--quiet -B main') {
                return ''
            }
            // The files of these paths as `HEAD` has them.
            if (copy !== undefined && options[0] === '--') {
                const tracked = [...copy.tree(copy.head).keys()]
                const paths = tracked.filter((one) =>
                    options.slice(1).some((path) => one === path || one.startsWith(`${path}/`))
                )
                await copy.putBack(copy.head, paths)
                return ''
            }
            break
        case 'rev-parse':
            return `${revision(options[0] ?? '')}\n`
        case 'rev-list':
            if (options[0] === '--count' && options.length === 2) {
                const [from, to] = (options[1] ?? '').includes('..')
                    ? (options[1] ?? '').split('..')
                    : [undefined, options[1]]
                const after = remote.ancestors(revision(to ?? ''))
                const before = from === undefined ? new Set() : remote.ancestors(revision(from))
                return `${String([...after].filter((id) => !before.has(id)).length)}\n`
            }
            break
        case 'log':
            if (options.join(' ') === '-1 --format=%B') {
                return `${remote.stored(revision('HEAD')).message}\n`
            }
            // The subject: the first paragraph of the message, on one line.
            if (options.join(' ') === '-1 --format=%s') {
                const message = remote.stored(revision('HEAD')).message
                return `${(message.split('\n\n')[0] ?? '').trim().replaceAll('\n', ' ')}\n`
            }
            break
        case 'status':
            if (copy !== undefined && options.join(' ') === '--porcelain') {
                return await copy.status()
            }
            break
        case 'remote':
            if (copy !== undefined && options.join(' ') === 'get-url origin') {
                return `${copy.origin()}\n`
            }
            if (copy !== undefined && options.slice(0, 2).join(' ') === 'set-url origin') {
                const url = options[2] ?? ''
                copy.url = resolve(url) === remote.path ? undefined : url
                return ''
            }
            break
        case 'pull':
            if (copy !== undefined && options.join(' ') === '--quiet --ff-only origin main') {
                await copy.pullMain()
                return ''
            }
            break
        case 'show': {
            // The paths that the last commit changed.
            if (options.join(' ') === '--name-only --format= HEAD' && copy !== undefined) {
                const head = revision('HEAD')
                const changed = changedPaths(remote.stored(head).parents[0], head)
                // Git names a rename by its new path only: the fake finds no rename.
                const codes = new Set(changed.map(([code]) => code))
                if (codes.has('A') && codes.has('D')) {
                    throw new Error('the content store in memory finds no rename (git show)')
                }
                return changed.map(([, path]) => `${path}\n`).join('')
            }
            // The message of a commit, then the paths that it changed with their codes.
            if (options.slice(0, 3).join(' ') === '--name-status --format=%B --no-renames') {
                const id = revision(options[3] ?? '')
                const commit = remote.stored(id)
                const changes = changedPaths(commit.parents[0], id)
                    .map(([code, path]) => `${code}\t${path}\n`)
                    .join('')
                return `${commit.message}\n\n${changes}`
            }
            const [name, path] = (options[0] ?? '').split(/:(.*)/su)
            const blob = remote.stored(revision(name ?? '')).tree.get(path ?? '')
            if (blob === undefined) {
                throw failed(`fatal: path '${path ?? ''}' does not exist`)
            }
            return Buffer.from(remote.blobs.get(blob) ?? new Uint8Array()).toString('utf8')
        }
        case 'ls-tree':
            if (options.slice(0, 2).join(' ') === '-r --name-only') {
                const ending = options[2] === '-z' ? '\0' : '\n'
                return [...remote.stored(revision(options.at(-1) ?? '')).tree.keys()]
                    .sort(compareCodePoints)
                    .map((path) => `${path}${ending}`)
                    .join('')
            }
            break
        case 'diff':
            if (options.slice(0, 2).join(' ') === '--name-only -z' && options.length === 4) {
                const changed = changedPaths(revision(options[2] ?? ''), revision(options[3] ?? ''))
                // Git names a rename by its new path only: the fake finds no rename.
                const codes = new Set(changed.map(([code]) => code))
                if (codes.has('A') && codes.has('D')) {
                    throw new Error('the content store in memory finds no rename (git diff)')
                }
                return changed.map(([, path]) => `${path}\0`).join('')
            }
            break
        case 'merge-base':
            if (options[0] === '--is-ancestor') {
                if (!remote.descends(revision(options[2] ?? ''), revision(options[1] ?? ''))) {
                    throw failed('not an ancestor')
                }
                return ''
            }
            break
        case 'add':
            if (copy !== undefined) {
                if (options.includes('--all')) {
                    // Every file of the work tree, and every tracked file that is gone.
                    for (const path of [
                        ...(await copy.allWorkFiles()),
                        ...copy.tree(copy.head).keys()
                    ]) {
                        copy.staged.add(path)
                    }
                    return ''
                }
                for (const path of options.filter((one) => one !== '--' && one !== '--force')) {
                    copy.staged.add(path)
                }
                return ''
            }
            break
        case 'rm':
            // The removal of tracked files: from the work tree, for the next commit.
            if (copy !== undefined && options[0] === '--quiet') {
                for (const path of options.slice(1).filter((one) => one !== '--')) {
                    if (!copy.tree(copy.head).has(path)) {
                        throw failed(`fatal: pathspec '${path}' did not match any files`)
                    }
                    await rm(join(copy.folder, path), { force: true })
                    copy.staged.add(path)
                }
                return ''
            }
            break
        case 'commit':
            if (copy !== undefined) {
                const message = options[options.indexOf('--message') + 1] ?? ''
                await commitByHand(copy, message, options.includes('--all'))
                return ''
            }
            break
        case 'push':
            if (copy !== undefined && options.join(' ') === '--quiet origin HEAD:main') {
                const head = copy.head
                if (head === undefined || copy.push(head) !== undefined) {
                    throw failed('error: failed to push some refs')
                }
                return ''
            }
            break
        default:
            break
    }
    throw new Error(`the content store in memory has no git ${rest.join(' ')}`)
}

/**
 * The device of a test, as `nodeDevice` makes it: with the content store in
 * memory when the folder of the copy is a copy in memory, else with git.
 */
export function testDevice(
    options: Parameters<typeof nodeDevice>[0] & {
        /** The margin of a racy time of the device (R121): by default the real one. */
        readonly racyMargin?: number
    }
): Device {
    const { racyMargin, ...given } = options
    const made = nodeDevice(given)
    const device = racyMargin === undefined ? made : withRacyMargin(made, racyMargin)
    const copy = memoryCopyAt(options.contentStore)
    if (copy === undefined) {
        return device
    }
    if (options.timing !== undefined) {
        copy.timing = options.timing
    }
    return { ...device, store: copy.contentStore(device.store) }
}

/**
 * The margin of a racy time of a test device (R121): far below the real one
 * (`RACY_MARGIN`), and above the step of the times of the file systems of the
 * tests (100 ns on NTFS, 1 ns on ext4; the clock that sets them moves by
 * about 16 ms on Windows), so that a test waits less. A file system whose
 * times move by 1 or 2 s (FAT, HFS+) is not supported for the tests.
 */
export const TEST_RACY_MARGIN = 50

/** The key that `racyMarginOf()` of the stored state reads: no port declares it. */
const TEST_RACY_MARGIN_KEY = Symbol.for('vault-publish.test-racy-margin')

function withRacyMargin(device: Device, margin: number): Device {
    // A symbol of no port: the local store keeps its type.
    const local: LocalStore = Object.assign({ ...device.local }, { [TEST_RACY_MARGIN_KEY]: margin })
    return { ...device, local }
}

/** The device with the margin of a racy time of a test (`TEST_RACY_MARGIN`). */
export function withTestRacyMargin(device: Device): Device {
    return withRacyMargin(device, TEST_RACY_MARGIN)
}

/**
 * Waits past `TEST_RACY_MARGIN`, with room for the tick of the clock: on a
 * device of `withTestRacyMargin`, the files changed before the call get file
 * records (R121). It throws when the device has another margin: a wait of
 * the test margin on the real one would test nothing.
 */
export async function pastTestRacyMargin(device: Device): Promise<void> {
    const margin = racyMarginOf(device.local)
    if (margin !== TEST_RACY_MARGIN) {
        throw new Error(
            `the device has a margin of a racy time of ${String(margin)} ms, not the test margin: give it withTestRacyMargin()`
        )
    }
    await Bun.sleep(TEST_RACY_MARGIN + 100)
}

/**
 * Pulls the content store into the copy, as `pullContentStore`: with the
 * content store in memory when the folder of the copy is a copy in memory.
 * The same lock, the same refusals, and a fast-forward only.
 */
export async function testPull(options: {
    contentStore: string
    to?: string
    limit?: number
    git?: string
}): Promise<void> {
    const copy = memoryCopyAt(options.contentStore)
    if (copy === undefined) {
        await pullContentStore(options)
        return
    }
    const local = nodeDevice({
        vault: copy.folder,
        contentStore: copy.folder,
        attachmentStorage: copy.folder
    }).local
    const lock = await local.lock({ command: 'pull' })
    if (!lock.taken) {
        throw new Error(
            `a run of the tool holds the lock of this device: pull when it ends (${options.contentStore})`
        )
    }
    try {
        const journal = await local.loadJournal()
        let step: unknown
        try {
            step =
                journal === undefined ? undefined : (JSON.parse(journal) as { step?: unknown }).step
        } catch {
            step = undefined
        }
        if (journal !== undefined && step !== 'correct') {
            throw new Error(
                `a publication stopped halfway on this device: the next publication puts the copy back first (${options.contentStore})`
            )
        }
        const command =
            options.to === undefined
                ? 'pull --ff-only origin main'
                : `merge --ff-only ${options.to}`
        const failed = (why: string): Error =>
            new Error(`git ${command} failed in ${options.contentStore} (git): ${why}`)
        let target: string | undefined
        if (options.to === undefined) {
            try {
                await copy.fetchMain()
            } catch {
                throw failed("fatal: 'origin' does not appear to be a git repository")
            }
            target = copy.tracked
            if (target === undefined) {
                throw failed("fatal: couldn't find remote ref main")
            }
        } else {
            if (!copy.known.has(options.to)) {
                throw failed(`merge: ${options.to} - not something we can merge`)
            }
            target = options.to
        }
        const head = copy.head
        if (head !== undefined && copy.remote.descends(head, target)) {
            return
        }
        if (head !== undefined && !copy.remote.descends(target, head)) {
            throw failed('fatal: Not possible to fast-forward, aborting.')
        }
        await copy.checkout(head, target)
    } finally {
        await local.release(lock.text)
    }
}
