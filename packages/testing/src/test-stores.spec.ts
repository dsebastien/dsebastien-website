import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    CACHE,
    copyFolder,
    gitEnvironment,
    makeTestStores,
    rejectionOf,
    removeEndedTemplates,
    type TemplateFiles
} from './test-stores.ts'

// Acceptance criterion 3 of issue 17: a test helper makes an empty content
// store and an attachment storage for one test and removes them after it.

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))

/**
 * Runs git. The repository is named in the arguments (`--git-dir`, `-C`), never
 * through the current folder: git can refuse a bare repository that it finds
 * by itself (`safe.bareRepository`).
 */
async function git(...args: string[]): Promise<{ exitCode: number; stdout: string }> {
    const child = Bun.spawn(['git', ...args], {
        env: gitEnvironment(),
        stdout: 'pipe',
        stderr: 'ignore'
    })
    const stdout = await new Response(child.stdout).text()
    return { exitCode: await child.exited, stdout: stdout.trim() }
}

async function exists(path: string): Promise<boolean> {
    try {
        await stat(path)
        return true
    } catch {
        return false
    }
}

describe('content store of a test', () => {
    test('is a git repository with no commit', async () => {
        await using stores = await makeTestStores()

        const commits = await git('--git-dir', stores.contentStore, 'rev-list', '--all', '--count')
        expect(commits).toEqual({ exitCode: 0, stdout: '0' })
    })

    test('has the branch main', async () => {
        await using stores = await makeTestStores()

        const head = await git('--git-dir', stores.contentStore, 'symbolic-ref', 'HEAD')
        expect(head).toEqual({ exitCode: 0, stdout: 'refs/heads/main' })
    })

    test('holds no file of the git template of the machine', async () => {
        await using stores = await makeTestStores()

        expect(await exists(join(stores.contentStore, 'hooks'))).toBe(false)
    })

    // The publishing tool works on a copy of the content store and pushes to
    // it, so the store of a test must take a push like the real one.
    test('takes the push of a copy', async () => {
        await using stores = await makeTestStores()
        const copy = join(stores.root, 'copy')

        expect((await git('clone', '--quiet', stores.contentStore, copy)).exitCode).toBe(0)
        await Bun.write(join(copy, 'note.md'), 'An invented note.\n')
        await git('-C', copy, 'add', 'note.md')
        await git(
            '-C',
            copy,
            '-c',
            'user.name=Test',
            '-c',
            'user.email=test@example.invalid',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '--quiet',
            '--message',
            'publish one note'
        )
        expect((await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')).exitCode).toBe(0)

        const pushed = await git('--git-dir', stores.contentStore, 'show', 'main:note.md')
        expect(pushed).toEqual({ exitCode: 0, stdout: 'An invented note.' })
    })
})

describe('attachment storage of a test', () => {
    test('is an empty folder', async () => {
        await using stores = await makeTestStores()

        expect(await readdir(stores.attachmentStorage)).toEqual([])
    })
})

describe('stores of a test', () => {
    test('are removed after the test', async () => {
        let root: string
        {
            await using stores = await makeTestStores()
            root = stores.root
            expect(await exists(root)).toBe(true)
        }

        expect(await exists(root)).toBe(false)
    })

    test('belong to one test: a removal leaves the stores of another test', async () => {
        await using kept = await makeTestStores()
        {
            await using removed = await makeTestStores()
            expect(removed.root).not.toBe(kept.root)
        }

        expect(await readdir(kept.attachmentStorage)).toEqual([])
        expect(
            (await git('--git-dir', kept.contentStore, 'rev-list', '--all', '--count')).stdout
        ).toBe('0')
    })

    // Nothing that a test writes can enter a commit of this repository.
    test('live in a folder that git ignores', async () => {
        await using stores = await makeTestStores()

        const ignored = await git(
            '-C',
            ROOT,
            'check-ignore',
            '--quiet',
            join(stores.root, 'note.md')
        )
        expect(ignored.exitCode).toBe(0)
    })
})

// The template folders of the processes that ended (`templateFolder()`): the
// test processes start at the same time, and two of them found the same
// folder; on Windows the second removal failed (EPERM) and stopped a test.
describe('removal of the templates of ended processes', () => {
    /** The process ids of the invented templates: no process of the test runs with them. */
    const ENDED = 4_000_001
    const RUNNING = 4_000_002
    const runs = (pid: number): boolean => pid === RUNNING

    /** A folder with the template of an ended process, with nested files, and one of a running process. */
    async function templates(): Promise<string> {
        await mkdir(CACHE, { recursive: true })
        const folder = await mkdtemp(join(CACHE, 'templates-spec-'))
        for (let at = 0; at < 20; at += 1) {
            const inside = join(folder, `template-${String(ENDED)}-a`, `part-${String(at)}`)
            await mkdir(inside, { recursive: true })
            for (let file = 0; file < 20; file += 1) {
                await writeFile(join(inside, `file-${String(file)}.txt`), 'x'.repeat(1000))
            }
        }
        await mkdir(join(folder, `template-${String(RUNNING)}-b`))
        return folder
    }

    /** File operations where another process removes the template first, as a removal fails on Windows then. */
    function anotherProcessFirst(error: string): TemplateFiles {
        const gone = async (path: string): Promise<never> => {
            await rm(path, { recursive: true, force: true })
            throw Object.assign(new Error(`${error}: ${path}`), { code: error })
        }
        return { rename: (from) => gone(from), remove: (path) => gone(path) }
    }

    test('a removal that another process did at the same time is no error', async () => {
        const folder = await templates()
        try {
            for (const error of ['EPERM', 'ENOENT']) {
                await mkdir(join(folder, `template-${String(ENDED)}-a`), { recursive: true })
                await removeEndedTemplates(folder, { runs, files: anotherProcessFirst(error) })
                expect(await readdir(folder)).toEqual([`template-${String(RUNNING)}-b`])
            }
        } finally {
            await rm(folder, { recursive: true, force: true })
        }
    })

    test('two removals of the same template at once both end, and leave the running one', async () => {
        const folder = await templates()
        try {
            await Promise.all([
                removeEndedTemplates(folder, { runs }),
                removeEndedTemplates(folder, { runs }),
                removeEndedTemplates(folder, { runs })
            ])
            expect(await readdir(folder)).toEqual([`template-${String(RUNNING)}-b`])
        } finally {
            await rm(folder, { recursive: true, force: true })
        }
    })

    test('any other error of a removal still fails', async () => {
        const folder = await templates()
        const denied = (): Promise<never> =>
            Promise.reject(
                Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
            )
        try {
            expect(
                await rejectionOf(
                    removeEndedTemplates(folder, {
                        runs,
                        files: { rename: denied, remove: denied }
                    })
                )
            ).toContain('EACCES')
        } finally {
            await rm(folder, { recursive: true, force: true })
        }
    })
})

describe('copy of a folder', () => {
    test('copies a nested tree with its hidden files and a .git file, and refuses a file that exists', async () => {
        await using stores = await makeTestStores()
        const from = join(stores.root, 'from')
        const files = {
            'note.md': 'A note.\n',
            '.hidden': 'Hidden.\n',
            '.git': 'gitdir: ../elsewhere\n',
            'a/b/c/deep.md': 'Deep.\n',
            'a/.obsidian/app.json': '{}\n'
        }
        for (const [path, text] of Object.entries(files)) {
            await mkdir(join(from, path, '..'), { recursive: true })
            await writeFile(join(from, path), text)
        }
        await mkdir(join(from, 'empty/folder'), { recursive: true })
        const to = join(stores.root, 'to')

        await copyFolder(from, to)

        for (const [path, text] of Object.entries(files)) {
            expect(await readFile(join(to, path), 'utf8'), path).toBe(text)
        }
        expect(await readdir(join(to, 'empty/folder'))).toEqual([])
        expect(await readdir(to, { recursive: true })).toHaveLength(
            (await readdir(from, { recursive: true })).length
        )

        await writeFile(join(from, 'note.md'), 'Another note.\n')
        expect(await rejectionOf(copyFolder(from, to))).toContain('EEXIST')
        await copyFolder(from, to, { keepExisting: true })
        expect(await readFile(join(to, 'note.md'), 'utf8')).toBe('A note.\n')
    })
})
