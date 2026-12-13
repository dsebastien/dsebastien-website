import { existsSync } from 'node:fs'
import { chmod, mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import {
    parseTreeListing,
    sealedFiles,
    sealOf,
    withSeal
} from '../../../apps/plugin/src/publishing/seal.ts'
import { FIXTURE_CONFIGURATION, FIXTURE_VAULT } from './fixture-vault.ts'
import {
    cloneMemory,
    memoryCopyAt,
    memoryGit,
    memoryRemoteAt,
    sealMemoryHead
} from './memory-store.ts'
import {
    copyFolder,
    gitEnvironment,
    makeEmptyContentStore,
    templateFolder,
    type TestStores
} from './test-stores.ts'

// What a test of a publication needs next to the stores: a vault that it can
// change, and the copy of the content store on which the tool works. Each
// helper works on a content store of git and on a content store in memory
// (`makeMemoryStores()`, issue 247).

async function git(cwd: string, ...args: string[]): Promise<void> {
    if ((await memoryGit(['-C', cwd, ...args])) !== undefined) {
        return
    }
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'ignore',
        stderr: 'pipe'
    })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
}

/** Runs git and gives its output. The input goes to its standard input. */
async function gitOutput(cwd: string, args: readonly string[], input = ''): Promise<string> {
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdin: new TextEncoder().encode(input),
        stdout: 'pipe',
        stderr: 'pipe'
    })
    const [output, errors] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ])
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
    return output
}

/**
 * The seal key of the tests (R104): 32 bytes of 0x5e, built at run time. The
 * preload of the tests gives it to every device in the environment, and the
 * Rust tests use the same one, so that the parity runs agree.
 */
export function testSealKey(): string {
    return '5e'.repeat(32)
}

/** The parents of a commit of a repository, in the order of git: none for a first commit. */
async function parentsOf(repository: string, commit: string): Promise<string[]> {
    return (await gitOutput(repository, ['rev-list', '--parents', '--max-count=1', commit]))
        .trim()
        .split(' ')
        .slice(1)
}

/**
 * The valid seal of a commit of a repository (a copy, or the content store
 * itself) with the key of the tests (R104): a test compares it with the
 * last line of the message of the commit.
 */
export async function sealOfCommit(
    repository: string,
    commit = 'HEAD',
    key = testSealKey()
): Promise<string> {
    const memory = memoryCopyAt(repository)
    if (memory !== undefined) {
        const id = commit === 'HEAD' ? memory.head : commit
        if (id === undefined) {
            throw new Error('git rev-parse HEAD failed: the copy has no commit')
        }
        const stored = memory.remote.stored(id)
        return sealOf(
            Uint8Array.from(Buffer.from(key, 'hex')),
            stored.parents,
            sealedFiles(memory.files(id))
        )
    }
    const files = sealedFiles(
        parseTreeListing(
            await gitOutput(repository, ['ls-tree', '-r', '-z', '--full-tree', commit])
        )
    )
    return sealOf(
        Uint8Array.from(Buffer.from(key, 'hex')),
        await parentsOf(repository, commit),
        files
    )
}

/**
 * Makes the last commit of the copy again with a valid seal, as a commit of
 * the tool has (R104): for a commit that a test makes by hand in the place
 * of the tool of another device. The commit must not be pushed yet.
 */
export async function sealHead(copy: string, key = testSealKey()): Promise<void> {
    const memory = memoryCopyAt(copy)
    if (memory !== undefined) {
        sealMemoryHead(memory, Uint8Array.from(Buffer.from(key, 'hex')))
        return
    }
    const head = (await gitOutput(copy, ['rev-parse', 'HEAD'])).trim()
    const parents = await parentsOf(copy, 'HEAD')
    const message = await gitOutput(copy, ['log', '-1', '--format=%B', 'HEAD'])
    const seal = await sealOfCommit(copy, 'HEAD', key)
    const tree = (await gitOutput(copy, ['rev-parse', 'HEAD^{tree}'])).trim()
    const sealed = (
        await gitOutput(
            copy,
            ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-F', '-'],
            withSeal(message, seal)
        )
    ).trim()
    await gitOutput(copy, ['update-ref', 'HEAD', sealed, head])
}

/**
 * Commits the index of the copy as a sealed commit (R104), as `git commit`
 * and then `sealHead()` do, with fewer git processes: the tree of the index,
 * its seal and the commit at once, for a test that makes many commits by
 * hand. Like `git commit`, it fails when the index holds no change. The copy
 * must have a commit; the commit must not be pushed yet.
 */
export async function commitSealed(
    copy: string,
    message: string,
    key = testSealKey()
): Promise<void> {
    if (memoryCopyAt(copy) !== undefined) {
        await git(copy, 'commit', '--quiet', '--message', message)
        await sealHead(copy, key)
        return
    }
    const tree = (await gitOutput(copy, ['write-tree'])).trim()
    const [head = '', headTree] = (await gitOutput(copy, ['rev-parse', 'HEAD', 'HEAD^{tree}']))
        .trim()
        .split('\n')
    if (tree === headTree) {
        throw new Error(`git commit failed: nothing to commit in ${copy}`)
    }
    const files = sealedFiles(
        parseTreeListing(await gitOutput(copy, ['ls-tree', '-r', '-z', '--full-tree', tree]))
    )
    const seal = sealOf(Uint8Array.from(Buffer.from(key, 'hex')), [head], files)
    const sealed = (
        await gitOutput(copy, ['commit-tree', tree, '-p', head, '-F', '-'], withSeal(message, seal))
    ).trim()
    await gitOutput(copy, ['update-ref', 'HEAD', sealed, head])
}

/**
 * Copies the fixture vault into the folder of the test and returns the path
 * of the copy. A test never writes into the fixture vault itself.
 */
export async function copyFixtureVault(
    stores: Pick<TestStores, 'root'>,
    name = 'vault'
): Promise<string> {
    const vault = join(stores.root, name)
    await copyFolder(FIXTURE_VAULT, vault)
    return vault
}

/**
 * Makes the copy of the content store on which the publishing tool works: a
 * clone of the content store of the test, with an invented author. Its first
 * commit holds the configuration of the fixture vault and is pushed, because
 * the configuration of the tool lives in the content store (GATE-04). It is
 * sealed with the key of the tests (R104).
 */
export async function makeContentStoreCopy(
    stores: Pick<TestStores, 'root' | 'contentStore'>,
    name = 'copy'
): Promise<string> {
    const copy = join(stores.root, name)
    await makeFromTemplate(stores, copy, 'first-commit', makeFirstCommit)
    return copy
}

/** The places of a test that a device works on: the shape that `testDevice()` takes. */
export interface TestPlaces {
    readonly vault: string
    readonly contentStore: string
    readonly attachmentStorage: string
}

/**
 * Makes the vault (`copyFixtureVault()`) and the copy of the content store
 * (`makeContentStoreCopy()`) of a test from a template in the state that
 * `change` gives them, for example after a publication. On git, `change`
 * runs one time per test file and name, on the places of the template
 * (`makeFromTemplate()`), and each test copies the vault, the copy, the
 * content store and the attachment storage: far fewer git processes than a
 * plan and a publication per test.
 */
export async function placesFromTemplate(
    stores: TestStores,
    name: string,
    change: (places: TestPlaces) => Promise<void>
): Promise<TestPlaces> {
    const copy = join(stores.root, 'copy')
    const storage = relative(stores.root, stores.attachmentStorage)
    await makeFromTemplate(
        stores,
        copy,
        name,
        async (template, templateCopy) => {
            const vault = await copyFixtureVault(template)
            await makeContentStoreCopy(template)
            const attachmentStorage = join(template.root, storage)
            await mkdir(attachmentStorage, { recursive: true })
            await change({ vault, contentStore: templateCopy, attachmentStorage })
        },
        ['vault', storage]
    )
    return {
        vault: join(stores.root, 'vault'),
        contentStore: copy,
        attachmentStorage: stores.attachmentStorage
    }
}

/** True when the content store of git has no branch yet: as `makeTestStores()` makes it. */
async function hasNoCommit(contentStore: string): Promise<boolean> {
    const branches = await readdir(join(contentStore, 'refs', 'heads')).catch(() => undefined)
    return branches?.length === 0 && !existsSync(join(contentStore, 'packed-refs'))
}

/** Waits until no file of git under the folder is a lock (`*.lock`, `gc.pid`): 10 s at most. */
async function withoutGitLocks(folder: string): Promise<void> {
    const end = Date.now() + 10_000
    for (;;) {
        const locks = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(
            (entry) => entry.isFile() && (entry.name.endsWith('.lock') || entry.name === 'gc.pid')
        )
        if (locks.length === 0) {
            return
        }
        if (Date.now() > end) {
            throw new Error(
                `git still holds a lock in the template: ${locks.map((entry) => join(entry.parentPath, entry.name)).join(', ')}`
            )
        }
        await Bun.sleep(20)
    }
}

/** The templates of `makeFromTemplate()` of this test file, by name. */
const templates = new Map<
    string,
    Promise<{ readonly root: string; readonly contentStore: string; readonly copy: string }>
>()

/**
 * Gives the content store of the test and the copy the state that `make`
 * gives them. On an empty content store of git, `make` runs one time per test
 * file on a store of its own (the template), and each test copies the result,
 * which is faster than the git commands of `make`: the objects and the
 * branches of the template are added to the store, whose files stay as they
 * are (nothing is removed), and the copy gets its own origin. The `folders`
 * that `make` writes next to the copy (names under the root, as the vault)
 * are copied too. Else (a store in memory, or one with a commit) `make` runs
 * on the stores of the test.
 */
export async function makeFromTemplate(
    stores: Pick<TestStores, 'root' | 'contentStore'>,
    copy: string,
    name: string,
    make: (stores: Pick<TestStores, 'root' | 'contentStore'>, copy: string) => Promise<void>,
    folders: readonly string[] = []
): Promise<void> {
    if (
        memoryRemoteAt(stores.contentStore) !== undefined ||
        !(await hasNoCommit(stores.contentStore))
    ) {
        await make(stores, copy)
        return
    }
    let template = templates.get(name)
    if (template === undefined) {
        template = (async () => {
            const root = join(await templateFolder(), name)
            const contentStore = join(root, 'content-store.git')
            await mkdir(root)
            await makeEmptyContentStore(contentStore)
            const templateCopy = join(root, 'copy')
            await make({ root, contentStore }, templateCopy)
            // Git can run its upkeep in the background after a commit or a
            // push (`git maintenance run --auto`): copy no folder while it holds a lock.
            await withoutGitLocks(root)
            return { root, contentStore, copy: templateCopy }
        })()
        templates.set(name, template)
    }
    let ready: { readonly root: string; readonly contentStore: string; readonly copy: string }
    try {
        ready = await template
    } catch (error) {
        templates.delete(name)
        throw error
    }
    await copyFolder(ready.contentStore, stores.contentStore, { keepExisting: true })
    await copyFolder(ready.copy, copy)
    for (const folder of folders) {
        await copyFolder(join(ready.root, folder), join(stores.root, folder))
    }
    await git(copy, 'remote', 'set-url', 'origin', stores.contentStore)
}

/** Clones the content store into the copy, and pushes the sealed configuration of the fixture vault. */
async function makeFirstCommit(
    stores: Pick<TestStores, 'root' | 'contentStore'>,
    copy: string
): Promise<void> {
    const remote = memoryRemoteAt(stores.contentStore)
    if (remote === undefined) {
        await git(stores.root, 'clone', '--quiet', stores.contentStore, copy)
    } else {
        await cloneMemory(remote, copy)
    }
    await git(copy, 'config', 'user.name', 'Test')
    await git(copy, 'config', 'user.email', 'test@example.invalid')
    await git(copy, 'config', 'commit.gpgsign', 'false')
    await git(copy, 'checkout', '--quiet', '-B', 'main')
    await Bun.write(join(copy, 'configuration.json'), Bun.file(FIXTURE_CONFIGURATION))
    await git(copy, 'add', 'configuration.json')
    await git(copy, 'commit', '--quiet', '--message', 'Add the configuration of the fixture vault')
    // Sealed, as after the first confirmation of the author (R104).
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

/**
 * Makes the content store refuse every push, as when another device pushes
 * between the fetch of a publication and its push. A test of a refused push
 * cannot let another device push first: the fetch of the publication would
 * see it, and stop the run before the push.
 */
export async function refusePushes(contentStore: string): Promise<void> {
    const remote = memoryRemoteAt(contentStore)
    if (remote !== undefined) {
        remote.refuse = true
        return
    }
    const hook = join(contentStore, 'hooks', 'pre-receive')
    await mkdir(dirname(hook), { recursive: true })
    await writeFile(hook, '#!/bin/sh\necho "another device pushed first" >&2\nexit 1\n')
    await chmod(hook, 0o755)
}

/**
 * What the network does to the git commands of a copy (issue 224). `push`:
 * `answers` (a normal push), `arrives` (the content store gets the commit,
 * but the answer is lost, so git fails), `drops` (the connection drops
 * before the content store gets it, so git fails). `fetch`: `answers`, or
 * `fails after the push` (from the end of a push that fails, the content
 * store cannot be reached any more).
 */
export interface Network {
    readonly push: 'answers' | 'arrives' | 'drops'
    readonly fetch: 'answers' | 'fails after the push'
}

/**
 * The remote program of a push that fails: it runs the receive of git, or
 * not, then cuts the fetches of the copy when it is named, then fails.
 */
const LOST_PUSH = `const [mode, store, copy, unreachable] = process.argv.slice(2)
const io = { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' } as const
if (mode === 'arrives' && store !== undefined) {
    await Bun.spawn(['git', 'receive-pack', store], io).exited
}
if (copy !== undefined && copy !== '-' && unreachable !== undefined) {
    const cut = ['git', '-C', copy, 'remote', 'set-url', 'origin', unreachable]
    await Bun.spawn(cut, { stdout: 'ignore', stderr: 'ignore' }).exited
}
process.exit(1)
`

/**
 * Sets what the network does to the pushes and the fetches of the copy, with
 * real git: a push that fails goes through a remote program of git (`ext::`)
 * that loses the answer, and a fetch that fails reads a content store that
 * does not exist.
 */
export async function setNetwork(
    stores: TestStores,
    copy: string,
    network: Network
): Promise<void> {
    const memory = memoryCopyAt(copy)
    if (memory !== undefined) {
        memory.network = network
        memory.cut = false
        memory.url = undefined
        return
    }
    const slash = (path: string) => path.replaceAll('\\', '/')
    await git(copy, 'config', 'protocol.ext.allow', 'always')
    await git(copy, 'remote', 'set-url', 'origin', stores.contentStore)
    if (network.push === 'answers') {
        await git(copy, 'config', 'remote.origin.pushurl', stores.contentStore)
        return
    }
    const program = join(stores.root, 'lost-push.ts')
    await writeFile(program, LOST_PUSH)
    const cut =
        network.fetch === 'answers'
            ? '-'
            : `${slash(copy)} ${slash(join(stores.root, 'unreachable'))}`
    await git(
        copy,
        'config',
        'remote.origin.pushurl',
        `ext::bun ${slash(program)} ${network.push} ${slash(stores.contentStore)} ${cut}`
    )
}

/**
 * Sets the time of every file of the vault one day back: files that the
 * author edited a while ago, which get file records (R121) once the margin
 * of a racy time passed after the call.
 */
export async function ageVault(vault: string): Promise<void> {
    const day = (Date.now() - 24 * 60 * 60 * 1000) / 1000
    for (const entry of await readdir(vault, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) {
            await utimes(join(entry.parentPath, entry.name), day, day)
        }
    }
}

/**
 * Another device publishes while the copy is about to push (issue 36, issue
 * 232): a clone of the content store with one more commit, which a hook of
 * the copy pushes before each push of the copy. Its commit is sealed as the
 * tool of another device seals it (R104), unless `sealed` is false. The
 * result is the commit of the other device.
 */
export async function anotherDevicePushesFirst(
    stores: TestStores,
    copy: string,
    sealed = true
): Promise<string> {
    const other = join(stores.root, 'other-device')
    const remote = memoryRemoteAt(stores.contentStore)
    if (remote === undefined) {
        await git(stores.root, 'clone', '--quiet', stores.contentStore, other)
    } else {
        await cloneMemory(remote, other)
    }
    await git(other, 'config', 'user.name', 'Test')
    await git(other, 'config', 'user.email', 'test@example.invalid')
    await git(other, 'config', 'commit.gpgsign', 'false')
    await mkdir(join(other, 'notes'), { recursive: true })
    await writeFile(join(other, 'notes', 'Elsewhere.md'), 'A note of another device\n')
    await git(other, 'add', '--', 'notes/Elsewhere.md')
    await git(other, 'commit', '--quiet', '--message', 'A publication of another device')
    if (sealed) {
        await sealHead(other)
    }
    const hook = join(copy, '.git', 'hooks', 'pre-push')
    await mkdir(join(copy, '.git', 'hooks'), { recursive: true })
    await writeFile(
        hook,
        `#!/bin/sh\nenv -i PATH="$PATH" HOME="$HOME" git -C "${other}" push --quiet origin HEAD:main\n`
    )
    await chmod(hook, 0o755)
    const memory = memoryCopyAt(copy)
    const theirs = memoryCopyAt(other)
    if (memory !== undefined && theirs?.head !== undefined) {
        const commit = theirs.head
        // The hook pushes the commit of the other device: nothing to do when
        // the content store has it, refused when it is no fast-forward.
        memory.beforePush = () =>
            memory.remote.main === commit || memory.remote.receive(commit, theirs.known)
        return commit
    }
    return (await gitOutput(other, ['rev-parse', 'HEAD'])).trim()
}
