import { constants } from 'node:fs'
import type { Dirent } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eachInPool } from '../../../apps/plugin/src/publishing/pool.ts'

// The stores of a test live in the `.cache` folder of the clone, which git
// ignores: nothing that a test writes can enter a commit, and a tool that
// moves files into a store stays on one file system.
export const CACHE = fileURLToPath(new URL('../../../.cache/test-stores', import.meta.url))

/** A content store and an attachment storage that exist for one test. */
export interface TestStores extends AsyncDisposable {
    /** The folder that was made for the test. The stores are inside it, and a test can add its own folders. */
    readonly root: string
    /**
     * An empty content store: a bare git repository with no commit and the
     * branch `main`. It stands for the remote repository. A test clones it and
     * pushes to it.
     */
    readonly contentStore: string
    /** An empty attachment storage: a folder that stands for the object storage. */
    readonly attachmentStorage: string
    /** Removes the folder of the test, and nothing else. */
    remove(): Promise<void>
}

/**
 * The environment without the variables that point git to another repository.
 * Inside a git hook, those variables name the clone. A test that runs git on
 * a repository of its own passes this environment.
 */
export function gitEnvironment(): Record<string, string> {
    const entries = Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith('GIT_')
    )
    return Object.fromEntries(entries)
}

/** The most files that `copyFolder()` copies at once: far below the limit of open files of a system. */
const COPY_LIMIT = 32

/**
 * Copies a folder with its files and folders, as `cp` with `errorOnExist`
 * does, but with up to `COPY_LIMIT` files copied side by side: many times
 * faster than `cp` on Windows. It refuses a file that exists already, unless
 * `keepExisting`: then it keeps that file as it is and copies the others. It
 * refuses a symbolic link.
 */
export async function copyFolder(
    from: string,
    to: string,
    options: { readonly keepExisting?: boolean } = {}
): Promise<void> {
    // The paths inside the folder, from resolved paths: one separator, and
    // `relative` compares the letter of a drive with no regard to its case.
    const root = resolve(from)
    const entries = await readdir(root, { recursive: true, withFileTypes: true })
    const inside = (entry: Dirent): string => relative(root, resolve(entry.parentPath, entry.name))
    await mkdir(to, { recursive: true })
    // Each folder before the files.
    for (const entry of entries.filter((one) => one.isDirectory())) {
        await mkdir(join(to, inside(entry)), { recursive: true })
    }
    const files = entries.filter((entry) => !entry.isDirectory())
    await eachInPool(
        files,
        async (entry) => {
            const path = inside(entry)
            if (!entry.isFile()) {
                throw new Error(`not a file or a folder, which copyFolder does not copy: ${path}`)
            }
            try {
                await copyFile(join(root, path), join(to, path), constants.COPYFILE_EXCL)
            } catch (error) {
                if (
                    options.keepExisting !== true ||
                    (error as NodeJS.ErrnoException).code !== 'EEXIST'
                ) {
                    throw error
                }
            }
        },
        () => {},
        COPY_LIMIT
    )
}

/** The folder of the templates of the tests of this file, made once. */
let templates: Promise<string> | undefined

/** True when a process with this id runs: one that this user cannot signal runs too. */
function runs(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/**
 * The folder of the templates of the tests of this file (an empty content
 * store, a first commit): each test copies them, which is faster than the
 * git commands that make them again. A test runner gives a test file no end
 * hook of its process, so the folder stays until a later run of the tests
 * removes it: it removes the folders of the processes that ended.
 */
export async function templateFolder(): Promise<string> {
    templates ??= (async () => {
        await mkdir(CACHE, { recursive: true })
        await removeEndedTemplates(CACHE)
        return await mkdtemp(join(CACHE, `template-${String(process.pid)}-`))
    })()
    return await templates
}

/** The file operations of `removeEndedTemplates()`: a test gives its own. */
export interface TemplateFiles {
    readonly rename: (from: string, to: string) => Promise<void>
    readonly remove: (path: string) => Promise<void>
}

const TEMPLATE_FILES: TemplateFiles = {
    rename,
    remove: (path) => rm(path, { recursive: true, force: true })
}

/**
 * Removes the template folders of a folder whose processes ended. The test
 * processes start at the same time and find the same folders: a process
 * first takes a folder by a rename to a name of its own (only one rename of
 * a folder succeeds), then removes it. A folder that another process took or
 * removed first is no error; any other error fails. The new name is a
 * template of this process: when it ends before the removal, a later run
 * removes the folder.
 */
export async function removeEndedTemplates(
    folder: string,
    options: { readonly runs?: (pid: number) => boolean; readonly files?: TemplateFiles } = {}
): Promise<void> {
    const running = options.runs ?? runs
    const files = options.files ?? TEMPLATE_FILES
    for (const name of await readdir(folder)) {
        const pid = /^template-(\d+)-/u.exec(name)?.[1]
        if (pid === undefined || running(Number(pid))) continue
        const taken = join(folder, `template-${String(process.pid)}-removal-${name}`)
        try {
            await files.rename(join(folder, name), taken)
        } catch (error) {
            if (await gone(join(folder, name))) continue
            throw error
        }
        await files.remove(taken)
    }
}

/** True when a path no longer exists. */
async function gone(path: string): Promise<boolean> {
    try {
        await stat(path)
        return false
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
        throw error
    }
}

/** The empty content store that `makeTestStores()` copies, made once by `git init`. */
let emptyStore: Promise<string> | undefined

/** Makes an empty content store (a bare repository of git with the branch `main`): a copy of one made once. */
export async function makeEmptyContentStore(path: string): Promise<void> {
    emptyStore ??= (async () => {
        const store = join(await templateFolder(), 'empty-store.git')
        await initContentStore(store)
        return store
    })()
    try {
        await copyFolder(await emptyStore, path)
    } catch (error) {
        emptyStore = undefined
        throw error
    }
}

async function initContentStore(path: string): Promise<void> {
    // An empty template: the store gets no sample hook of the machine.
    const options = ['--quiet', '--bare', '--initial-branch=main', '--template=']
    const child = Bun.spawn(['git', 'init', ...options, path], {
        env: gitEnvironment(),
        stdout: 'ignore',
        stderr: 'pipe'
    })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git could not make the content store of the test: ${errors.trim()}`)
    }
}

/**
 * Makes an empty content store and an empty attachment storage for one test.
 *
 * Declare the result with `await using`: the folder is removed when the test
 * ends, also when it fails.
 *
 *     await using stores = await makeTestStores()
 */
export async function makeTestStores(): Promise<TestStores> {
    await mkdir(CACHE, { recursive: true })
    const root = await mkdtemp(join(CACHE, 'test-'))
    // Only a folder that this call made is ever removed, and one time only.
    let removed = false
    const remove = async (): Promise<void> => {
        if (!removed) {
            removed = true
            await rm(root, { recursive: true, force: true })
        }
    }

    try {
        const contentStore = join(root, 'content-store.git')
        const attachmentStorage = join(root, 'attachment-storage')
        await makeEmptyContentStore(contentStore)
        await mkdir(attachmentStorage)
        return { root, contentStore, attachmentStorage, remove, [Symbol.asyncDispose]: remove }
    } catch (error) {
        await remove()
        throw error
    }
}

/**
 * Waits for a promise that must fail, and gives the message of its error. It
 * throws when the promise does not fail. A test then checks the message as a
 * normal value, so that the check is really waited for.
 */
export async function rejectionOf(promise: Promise<unknown>): Promise<string> {
    try {
        await promise
    } catch (error) {
        return error instanceof Error ? error.message : String(error)
    }
    throw new Error('the promise did not fail')
}
