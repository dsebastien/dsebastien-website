import { describe, expect, test } from 'bun:test'
import { chmod, mkdir, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import {
    copyFixtureVault,
    makeTestStores,
    refusePushes,
    rejectionOf,
    sealHead,
    testDevice
} from '@dsebastien-website/testing'
import { plan, publish, status } from './tool.ts'
import {
    git,
    writeFiles,
    commitAll,
    pushToStore,
    NOTE,
    SECOND,
    LATER,
    RUN,
    NOTE_ID,
    EDIT,
    setUp,
    publishNotes,
    append,
    picture,
    makeContentStoreCopyOf,
    runScenario,
    scenarios,
    stopsHalfway
} from './queue-test-setup.ts'

// The publication queue (issue 33), the cases of git itself, on real git
// (`makeTestStores()`, issue 247): the scenarios of a run that stops halfway
// and its recovery, symbolic links, line ends, the index and the filters of
// git, the git commands of a commit, a commit that fails, a refused push, and a
// copy that is behind the content store. The other cases are in
// `queue.spec.ts`, on the content store in memory; the set-up is in
// `queue-test-setup.ts`.

describe.each(
    scenarios
        .filter((scenario) => stopsHalfway(scenario))
        .map((scenario) => [scenario.name, scenario] as const)
)('scenario of the publication queue: %s', (_name, scenario) => {
    test('every step gives what the shared file states', async () => {
        await using stores = await makeTestStores()
        await runScenario(stores, scenario)
    }, 120_000)
})

describe('manifest in a form that only one reader of JSON would take', () => {
    test.skipIf(process.platform === 'win32')(
        'a symbolic link in the manifest stops the status',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            await mkdir(join(setup.copy, 'manifest'))
            await symlink(join(setup.vault, 'Welcome.md'), join(setup.copy, 'manifest/link.json'))
            await commitAll(setup.copy)

            expect(await rejectionOf(status(setup.device))).toContain('symbolic link')
        }
    )

    // A link in the last commit stops the check of the copy (issue 79).
    test.skipIf(process.platform === 'win32')(
        'a symbolic link to a folder in the manifest stops the status',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            const elsewhere = join(stores.root, 'elsewhere')
            await mkdir(elsewhere)
            await writeFile(join(elsewhere, 'x.json'), '{}\n')
            await mkdir(join(setup.copy, 'manifest'))
            await symlink(elsewhere, join(setup.copy, 'manifest/sub'))
            await commitAll(setup.copy)

            expect(await rejectionOf(status(setup.device))).toContain('symbolic link')
        }
    )

    // A configuration that is a link could lead to nothing, and be read as no
    // configuration: the deny list would be empty.
    test.skipIf(process.platform === 'win32')(
        'a configuration that is a symbolic link stops the status, also when it leads nowhere',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            const file = join(setup.copy, 'configuration.json')
            const elsewhere = join(stores.root, 'configuration.json')
            await writeFile(elsewhere, await Bun.file(file).text())
            await rm(file)
            await symlink(elsewhere, file)
            await commitAll(setup.copy)

            expect(await rejectionOf(status(setup.device))).toContain('symbolic link')

            await rm(elsewhere)

            expect(await rejectionOf(status(setup.device))).toContain('symbolic link')
        }
    )

    // A manifest that is missing from the copy would let a published note
    // under a guard stay live: also a file that git skips, which git status
    // does not show, and a configuration that is missing.
    test('a file of the manifest or the configuration that is missing from the copy stops the status', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE] })
        await git(setup.copy, 'update-index', '--skip-worktree', `manifest/${NOTE_ID}.json`)
        await rm(join(setup.copy, 'manifest'), { recursive: true })
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')

        expect(await rejectionOf(status(setup.device))).toContain('last commit')

        await git(setup.copy, 'update-index', '--no-skip-worktree', `manifest/${NOTE_ID}.json`)
        await git(setup.copy, 'checkout', '--', 'manifest')
        await rm(join(setup.copy, 'configuration.json'))

        expect(await rejectionOf(status(setup.device))).toContain('last commit')
    })

    /** A valid entry of a note that is not published: only a check of the files of the copy refuses it. */
    const UNPUBLISHED_ENTRY = (id: string): string =>
        `{"aliases":[],"attachments":[],"cleanedHash":"sha256:00","cleaningVersion":2,"firstPublished":"2031-04-01T08:00:00Z","formerPaths":[],"id":"${id}","lastPublished":"2031-04-01T08:00:00Z","links":[],"path":"Welcome.md","sourceHash":"sha256:00","state":"unpublished"}`

    // Git for Windows converts line ends by default (`core.autocrlf`). A file
    // that differs from the commit only in its line ends is the same file.
    test('a copy that converts line ends is the copy of its last commit', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE] })
        await git(setup.copy, 'config', 'core.autocrlf', 'true')
        await rm(join(setup.copy, 'manifest'), { recursive: true })
        await rm(join(setup.copy, 'configuration.json'))
        await git(setup.copy, 'checkout', '--', 'configuration.json', 'manifest')
        expect(await Bun.file(join(setup.copy, 'configuration.json')).text()).toContain('\r\n')
        const later = new Date(Date.now() + 5000)
        for (const file of ['configuration.json', `manifest/${NOTE_ID}.json`]) {
            await utimes(join(setup.copy, file), later, later)
        }

        expect((await status(setup.device)).unchanged).toEqual([NOTE])
    })

    // The tool reads the state from the files of the copy. Every way that
    // they can differ from the last commit could hide a published note under
    // a guard or empty the deny list, so each one stops the run.
    test.each([
        [
            'an entry removed with git',
            (copy: string) => git(copy, 'rm', '--quiet', `manifest/${NOTE_ID}.json`)
        ],
        [
            'an entry whose text says another state',
            async (copy: string) => {
                const file = join(copy, 'manifest', `${NOTE_ID}.json`)
                await writeFile(
                    file,
                    (await Bun.file(file).text()).replace('"published"', '"unpublished"')
                )
            }
        ],
        [
            'a folder in the place of an entry',
            async (copy: string) => {
                await rm(join(copy, 'manifest', `${NOTE_ID}.json`))
                await mkdir(join(copy, 'manifest', `${NOTE_ID}.json`))
            }
        ],
        [
            'no index, and an entry removed',
            async (copy: string) => {
                await rm(join(copy, '.git', 'index'))
                await rm(join(copy, 'manifest', `${NOTE_ID}.json`))
            }
        ],
        [
            'an entry that git assumes unchanged, and that is removed',
            async (copy: string) => {
                await git(copy, 'update-index', '--assume-unchanged', `manifest/${NOTE_ID}.json`)
                await rm(join(copy, 'manifest', `${NOTE_ID}.json`))
            }
        ],
        [
            'an entry that is not in the last commit',
            (copy: string) =>
                writeFile(
                    join(copy, 'manifest', '00000000000000aa.json'),
                    `${UNPUBLISHED_ENTRY('00000000000000aa')}\n`
                )
        ],
        [
            'an entry that git ignores',
            async (copy: string) => {
                await writeFile(
                    join(copy, '.git', 'info', 'exclude'),
                    'manifest/00000000000000ab.json\n'
                )
                await writeFile(
                    join(copy, 'manifest', '00000000000000ab.json'),
                    `${UNPUBLISHED_ENTRY('00000000000000ab')}\n`
                )
            }
        ],
        [
            'the configuration removed with git',
            (copy: string) => git(copy, 'rm', '--quiet', 'configuration.json')
        ],
        [
            'a deny list entry removed with the same size and the same time, in a copy with weak stat settings',
            async (copy: string) => {
                await git(copy, 'config', 'core.checkStat', 'minimal')
                await git(copy, 'config', 'core.trustctime', 'false')
                // An old time, and an index written after it: git then trusts
                // the stat data, and does not compare the text again.
                const file = join(copy, 'configuration.json')
                const old = new Date('2020-01-01T00:00:00Z')
                await utimes(file, old, old)
                await git(copy, 'update-index', '--refresh')
                const text = await Bun.file(file).text()
                const entry = ', "90 Locked Shed"'
                expect(text).toContain(entry)
                await writeFile(file, text.replace(entry, ' '.repeat(entry.length)))
                await utimes(file, old, old)
            }
        ],
        [
            'a branch that leads to no commit',
            (copy: string) =>
                writeFile(join(copy, '.git', 'refs', 'heads', 'main'), `${'1'.repeat(40)}\n`)
        ],
        [
            'a new branch with no commit and no files',
            async (copy: string) => {
                await git(copy, 'checkout', '--quiet', '--orphan', 'fresh')
                await git(copy, 'rm', '-r', '--quiet', '--cached', '.')
                for (const path of ['manifest', 'notes', 'configuration.json']) {
                    await rm(join(copy, path), { recursive: true })
                }
            }
        ]
    ] as const)(
        'a copy that differs from its last commit stops the status: %s',
        async (_name, change) => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            await publishNotes(setup, { include: [NOTE] })
            await writeFile(
                join(setup.vault, NOTE),
                '---\npublish_ignore: true\n---\nA text that must never go out\n'
            )

            await change(setup.copy)

            expect(await rejectionOf(status(setup.device))).not.toBe('')
        }
    )

    // A push of commits of the copy is safe only for a change of the
    // configuration alone. A commit of a publication that git could not take
    // back would publish an older state.
    test('the message proposes a push only for commits of the configuration alone', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await writeFile(
            join(setup.copy, 'configuration.json'),
            '{"denyList":["80 Templates","90 Locked Shed","10 Garden"]}\n'
        )
        await git(setup.copy, 'commit', '--quiet', '--all', '--message', 'A stricter deny list')
        await sealHead(setup.copy)

        expect(await rejectionOf(status(setup.device))).toContain('git push origin HEAD:main')

        await mkdir(join(setup.copy, 'notes'), { recursive: true })
        await writeFile(join(setup.copy, 'notes', 'Stuck.md'), 'A publication that stayed\n')
        await git(setup.copy, 'add', 'notes')
        await git(setup.copy, 'commit', '--quiet', '--message', 'A publication that stayed')
        await sealHead(setup.copy)
        const message = await rejectionOf(status(setup.device))

        expect(message).not.toContain('push it (git push')
        expect(message).toContain('git reset --hard origin/main')
        expect(message).toContain('notes/Stuck.md')
    })

    // A merge commit names no file in `git log`. A merge that keeps the files
    // of the copy takes back what another device published, for example the
    // forced removal of a note under a guard.
    test('the message never proposes to push a merge that takes back a change of another device', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const other = join(stores.root, 'other')
        await git(stores.root, 'clone', '--quiet', stores.contentStore, other)
        await git(other, 'config', 'user.name', 'Test')
        await git(other, 'config', 'user.email', 'test@example.invalid')
        await git(other, 'config', 'commit.gpgsign', 'false')
        await pushToStore(other, { 'manifest/a.json': '{}\n' })
        await writeFile(
            join(setup.copy, 'configuration.json'),
            '{"denyList":["80 Templates","90 Locked Shed","10 Garden"]}\n'
        )
        await git(setup.copy, 'commit', '--quiet', '--all', '--message', 'A stricter deny list')
        await sealHead(setup.copy)
        await git(setup.copy, 'fetch', '--quiet', 'origin')
        await git(
            setup.copy,
            'merge',
            '--quiet',
            '--strategy=ours',
            '--message',
            'Keep the copy',
            'origin/main'
        )

        const message = await rejectionOf(status(setup.device))

        expect(message).not.toContain('push it (git push')
        expect(message).toContain('manifest/a.json')
    })

    // A configuration committed with Windows line ends is the file of its last
    // commit, also in a copy that converts line ends.
    test('a configuration committed with Windows line ends is the file of the commit', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const file = join(setup.copy, 'configuration.json')
        // Git for Windows converts line ends by default: the commit must keep them.
        await git(setup.copy, 'config', 'core.autocrlf', 'false')
        await writeFile(file, (await Bun.file(file).text()).replaceAll('\n', '\r\n'))
        await git(setup.copy, 'commit', '--quiet', '--all', '--message', 'Windows line ends')
        await sealHead(setup.copy)
        await git(setup.copy, 'push', '--quiet', 'origin', 'HEAD:main')
        await git(setup.copy, 'config', 'core.autocrlf', 'true')

        expect((await status(setup.device)).counts.new).toBeGreaterThan(0)
    })

    // A filter of git attributes makes git compare the copy with what the
    // filter gives, not with the bytes that the tool reads. Here git sees the
    // committed deny list, and the tool would read one folder less.
    test.skipIf(process.platform === 'win32')(
        'a configuration that a git filter makes look committed stops the status',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            const file = join(setup.copy, 'configuration.json')
            const committed = await Bun.file(file).text()
            const entry = ', "90 Locked Shed"'
            expect(committed).toContain(entry)
            await git(
                setup.copy,
                'config',
                'filter.back.clean',
                `sed 's/"80 Templates"]/"80 Templates"${entry}]/'`
            )
            await writeFile(
                join(setup.copy, '.git', 'info', 'attributes'),
                'configuration.json filter=back\n'
            )
            await writeFile(file, committed.replace(entry, ''))
            await git(setup.copy, 'add', 'configuration.json')
            expect(await git(setup.copy, 'status', '--porcelain')).toBe('')

            expect(await rejectionOf(status(setup.device))).toContain('configuration.json')
        }
    )

    // Issue 71: each way out that the message proposes gets the tool to run
    // again, or to the next way out. A file that git assumes unchanged is
    // staged by no `git add`, so that advice comes first.
    test('the advice for an edited configuration that git assumes unchanged does not loop', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await git(setup.copy, 'update-index', '--assume-unchanged', 'configuration.json')
        const file = join(setup.copy, 'configuration.json')
        await writeFile(file, '{"denyList":["80 Templates","90 Locked Shed","10 Garden"]}\n')

        const message = await rejectionOf(status(setup.device))
        expect(message).toContain('git update-index --no-skip-worktree --no-assume-unchanged')
        expect(message.match(/configuration\.json,/g)).toBeNull()
        await git(
            setup.copy,
            'update-index',
            '--no-skip-worktree',
            '--no-assume-unchanged',
            'configuration.json'
        )

        expect(await rejectionOf(status(setup.device))).toContain('git add configuration.json')
    })

    test.skipIf(process.platform === 'win32')(
        'the advice for a configuration replaced by a link puts the file back',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            const file = join(setup.copy, 'configuration.json')
            await rm(file)
            await symlink('elsewhere.json', file)

            const message = await rejectionOf(status(setup.device))
            expect(message).toContain('git checkout HEAD -- configuration.json')
            expect(message).not.toContain('commit configuration.json')
            await git(setup.copy, 'checkout', 'HEAD', '--', 'configuration.json')

            expect((await status(setup.device)).new).toContain(NOTE)
        }
    )

    test('the advice for a configuration added and then removed from the disk takes it out of the index', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await git(setup.copy, 'rm', '--quiet', 'configuration.json')
        await git(setup.copy, 'commit', '--quiet', '--message', 'No deny list')
        await sealHead(setup.copy)
        await git(setup.copy, 'push', '--quiet', 'origin', 'HEAD:main')
        const file = join(setup.copy, 'configuration.json')
        await writeFile(file, '{"denyList":["80 Templates","90 Locked Shed"]}\n')
        await git(setup.copy, 'add', 'configuration.json')
        await rm(file)

        const message = await rejectionOf(status(setup.device))
        expect(message).toContain('git rm --cached --quiet configuration.json')
        expect(message).not.toContain('git checkout HEAD -- configuration.json')
        await git(setup.copy, 'rm', '--cached', '--quiet', 'configuration.json')

        // The index follows the last commit again: the run now stops because
        // the content store has no configuration (R67).
        expect(await rejectionOf(status(setup.device))).toContain('has no configuration.json')
    })

    test.skipIf(process.platform === 'win32')(
        'a manifest folder that is a symbolic link stops the status',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            const elsewhere = join(stores.root, 'elsewhere')
            await mkdir(elsewhere)
            await writeFile(join(elsewhere, 'x.json'), '{}\n')
            await symlink(elsewhere, join(setup.copy, 'manifest'))
            await commitAll(setup.copy)

            expect(await rejectionOf(status(setup.device))).toContain('symbolic link')
        }
    )
})

describe('commit of a publication of the queue', () => {
    // A note name can hold the characters of a git pattern.
    test('holds only the files of the publication when a note name is a pattern for git', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const pattern = '10 Garden/Beds [ab].md'
        await writeFile(join(setup.vault, pattern), 'Beds\n')
        // A file of the copy that the pattern would name, and that no publication wrote.
        await mkdir(join(setup.copy, 'notes/10 Garden'), { recursive: true })
        await writeFile(join(setup.copy, 'notes/10 Garden/Beds a.md'), 'Not of this publication\n')

        await publishNotes(setup, { include: [pattern] })

        const files = await git(setup.copy, 'show', '--name-only', '--format=', 'HEAD')
        expect(files.split('\n').filter((file) => file.startsWith('notes/'))).toEqual([
            'notes/10 Garden/Beds [ab].md'
        ])
    })
})

describe('git commands of a publication', () => {
    // The paths go to git on standard input. A file for them was relative to
    // the folder of the process, but git runs inside the copy.
    test('a copy of the content store in a relative folder takes new notes and updates', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const device = testDevice({
            vault: setup.vault,
            contentStore: relative(process.cwd(), setup.copy),
            attachmentStorage: stores.attachmentStorage
        })
        let planned = await plan(device, { include: [NOTE, 'Welcome.md'] })
        await publish(device, planned.id, RUN)
        await append(join(setup.vault, 'Welcome.md'), EDIT)
        planned = await plan(device, { include: [SECOND] })

        const report = await publish(device, planned.id, { ...RUN, time: LATER })

        expect(report.published).toEqual([SECOND])
        expect(report.updated).toEqual(['Welcome.md'])
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
        expect(await git(stores.contentStore, 'rev-list', '--count', 'main')).toBe('3')
        expect((await status(device)).unchanged).toEqual([SECOND, NOTE, 'Welcome.md'])
    })

    // The paths of this commit are more than the system takes as arguments
    // of one command (about 2 MB on Linux). The Rust test goes through a whole
    // publication of that size.
    test.skipIf(process.platform === 'win32')(
        'a commit larger than the limit of the system for arguments is possible',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            const long = 'x'.repeat(230)
            const paths = Array.from(
                { length: 9000 },
                (_, index) =>
                    `notes/Big ${String(Math.floor(index / 100)).padStart(2, '0')}/${String(index).padStart(4, '0')} ${long}.md`
            )
            expect(paths.reduce((sum, path) => sum + path.length, 0)).toBeGreaterThan(
                2 * 1024 * 1024
            )
            await writeFiles(setup.copy, Object.fromEntries(paths.map((path) => [path, 'Text\n'])))

            await setup.device.store.commitAndPush('A large commit', paths)

            expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
            const files = await git(stores.contentStore, 'ls-tree', '-r', '--name-only', 'main')
            expect(files.split('\n').filter((file) => file.startsWith('notes/Big')).length).toBe(
                9000
            )
        },
        120_000
    )

    // Two publications on one copy must not share a file of paths.
    test('needs no file of paths in the git folder', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await mkdir(join(setup.copy, '.git', 'vault-publish', 'paths'), { recursive: true })

        const report = await publishNotes(setup, { include: [NOTE] })

        expect(report.published).toEqual([NOTE])
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
    })
})

describe('commit that fails', () => {
    // A first publication into a content store with no commit cannot happen:
    // the content store needs its configuration first (R67).
    test('a copy of a content store with no commit stops: it has no configuration', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = join(stores.root, 'copy')
        await git(stores.root, 'clone', '--quiet', stores.contentStore, copy)
        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })

        expect(await rejectionOf(plan(device, { include: [NOTE] }))).toContain(
            'has no configuration.json'
        )
        expect(await git(copy, 'status', '--porcelain')).toBe('')
    })

    /** A hook of the copy that refuses every commit. */
    async function refuseCommits(copy: string): Promise<void> {
        const hook = join(copy, '.git', 'hooks', 'pre-commit')
        await mkdir(join(copy, '.git', 'hooks'), { recursive: true })
        await writeFile(hook, '#!/bin/sh\nexit 1\n')
        await chmod(hook, 0o755)
    }

    // Files that stay in the copy would be read as published at the next run.
    test('leaves nothing in the copy, and the note is not read as published', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: ['Welcome.md'] })
        await append(join(setup.vault, 'Welcome.md'), EDIT)
        await refuseCommits(setup.copy)
        const before = {
            vault: await picture(setup.vault),
            store: await git(setup.copy, 'ls-files', '--stage')
        }
        const planned = await plan(setup.device, { include: [NOTE] })

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('commit')

        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
        expect(await git(setup.copy, 'ls-files', '--stage')).toBe(before.store)
        expect(await Bun.file(join(setup.copy, 'notes', NOTE)).exists()).toBe(false)
        expect(await Bun.file(join(setup.copy, 'notes/Welcome.md')).text()).not.toContain(
            'A second paragraph.'
        )
        expect(await picture(setup.vault)).toEqual(before.vault)
        const queue = await status(setup.device)
        expect(queue.new).toContain(NOTE)
        expect(queue.changed).toEqual(['Welcome.md'])
        expect(queue.unchanged).toEqual([])
    })

    /** Every file of the copy but its git folder, with a hash of its bytes. */
    async function filesOf(copy: string): Promise<Record<string, string>> {
        return Object.fromEntries(
            Object.entries(await picture(copy)).filter(([path]) => !path.startsWith('.git/'))
        )
    }

    // A step of the undo that fails must not stop the later steps. Here git
    // cannot write its index, so neither the commit nor its undo can use it.
    test('puts every file back when git cannot write its index', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: ['Welcome.md'] })
        await append(join(setup.vault, 'Welcome.md'), EDIT)
        const planned = await plan(setup.device, { include: [NOTE] })
        await writeFile(join(setup.copy, '.git', 'index.lock'), '')
        const before = await filesOf(setup.copy)

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('commit')

        expect(await filesOf(setup.copy)).toEqual(before)
        await rm(join(setup.copy, '.git', 'index.lock'))
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
        const queue = await status(setup.device)
        expect(queue.new).toContain(NOTE)
        expect(queue.changed).toEqual(['Welcome.md'])
    })

    // The undo takes back the paths of the publication only.
    test('keeps the other staged work of the copy', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await writeFile(join(setup.copy, 'README.md'), 'Staged\n')
        await git(setup.copy, 'add', 'README.md')
        await writeFile(join(setup.copy, 'README.md'), 'Staged, then edited\n')
        await refuseCommits(setup.copy)
        const planned = await plan(setup.device, { include: [NOTE] })

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('commit')

        expect(await git(setup.copy, 'status', '--porcelain')).toBe('AM README.md')
        expect(await git(setup.copy, 'show', ':README.md')).toBe('Staged')
    })

    test('keeps the other staged work of the copy after a refused push', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        await refusePushes(stores.contentStore)
        await writeFile(join(setup.copy, 'README.md'), 'Staged\n')
        await git(setup.copy, 'add', 'README.md')
        const head = await git(setup.copy, 'rev-parse', 'HEAD')

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('refused')

        expect(await git(setup.copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('A  README.md')
        expect(await Bun.file(join(setup.copy, 'notes', NOTE)).exists()).toBe(false)
    })

    // A push that fails, and an undo whose first step fails: git cannot move
    // the branch back (a hook stands for a lock of the reference). The second
    // step still runs, and the commit that stayed stops the next run: it
    // would else be pushed later, also for a note that came under a guard.
    test.skipIf(process.platform === 'win32')(
        'a commit that git cannot take back stops the next run',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            await publishNotes(setup, { include: ['Welcome.md'] })
            const before = await git(setup.copy, 'rev-parse', 'HEAD')
            const hooks = join(setup.copy, '.git', 'hooks')
            await mkdir(hooks, { recursive: true })
            await writeFile(join(hooks, 'post-commit'), '#!/bin/sh\ntouch .git/committed\n')
            await writeFile(
                join(hooks, 'reference-transaction'),
                // The first move after the commit is its seal (R104): it goes
                // through, so that the push and the undo come after it. The
                // fetch after the failed push moves only refs/remotes: it
                // goes through too (issue 224).
                [
                    '#!/bin/sh',
                    'if [ "$1" = prepared ] && [ -f .git/committed ] && grep -qv " refs/remotes/"; then',
                    '    [ -f .git/sealed ] && exit 1',
                    '    touch .git/sealed',
                    'fi',
                    'exit 0',
                    ''
                ].join('\n')
            )
            await chmod(join(hooks, 'post-commit'), 0o755)
            await chmod(join(hooks, 'reference-transaction'), 0o755)
            await git(
                setup.copy,
                'remote',
                'set-url',
                '--push',
                'origin',
                join(stores.root, 'nowhere')
            )
            const planned = await plan(setup.device, { include: [NOTE] })

            const message = await rejectionOf(publish(setup.device, planned.id, RUN))

            expect(message).toContain('refused')
            expect(message).toContain('could not take the publication back')
            expect(await git(setup.copy, 'rev-parse', 'HEAD')).not.toBe(before)
            // The second step ran: the index holds the files of before.
            expect(await git(setup.copy, 'diff', '--cached', '--name-only', before)).toBe('')
            expect(await Bun.file(join(setup.copy, 'notes', NOTE)).exists()).toBe(false)
            await rm(join(hooks, 'reference-transaction'))
            // The journal of the run is still there: status writes nothing,
            // and the next plan takes the commit back, which the content
            // store never got (R46).
            expect(await rejectionOf(status(setup.device))).toContain('stopped halfway')
            expect((await plan(setup.device, { include: [NOTE] })).plan.publish).toEqual([NOTE])
            expect(await git(setup.copy, 'rev-parse', 'HEAD')).toBe(before)
        }
    )

    // A commit of the copy that the content store has on another branch is
    // not ahead of the content store.
    test('a copy whose commits the content store has on another branch can publish', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await pushToStore(setup.copy, { 'README.md': 'A file of another branch\n' })
        await writeFile(join(setup.copy, 'README.md'), 'A newer text\n')
        await git(setup.copy, 'commit', '--quiet', '--all', '--message', 'On another branch')
        await sealHead(setup.copy)
        await git(setup.copy, 'push', '--quiet', 'origin', 'HEAD:other')

        expect((await status(setup.device)).new).toContain(NOTE)
    })

    // Another device published first into an empty content store: the
    // publication stops before its push, and the copy must then take the
    // publication of the other device with a plain pull.
    test('a first publication after another device stops, and the copy can pull', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const first = await makeContentStoreCopyOf(stores, 'first')
        const second = await makeContentStoreCopyOf(stores, 'second')
        const firstDevice = testDevice({
            vault,
            contentStore: first,
            attachmentStorage: stores.attachmentStorage
        })
        const secondDevice = testDevice({
            vault,
            contentStore: second,
            attachmentStorage: stores.attachmentStorage
        })
        const planned = await plan(secondDevice, { include: ['Welcome.md'] })
        await publish(firstDevice, (await plan(firstDevice, { include: ['Welcome.md'] })).id, RUN)

        expect(
            await rejectionOf(publish(secondDevice, planned.id, { ...RUN, time: LATER }))
        ).toContain('git pull --ff-only')

        await git(second, 'pull', '--quiet', '--ff-only', 'origin', 'main')
        expect((await status(secondDevice)).unchanged).toEqual(['Welcome.md'])
    })
})

describe('correction of the state property', () => {
    // TEST-20: no correction when the push fails.
    test('a refused push of an update puts the copy back and corrects nothing', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        // A setting of the machine that converts line ends must not change a file that is put back.
        await git(setup.copy, 'config', 'core.autocrlf', 'true')
        await publishNotes(setup, { include: [NOTE, 'Welcome.md'] })
        const published = await Bun.file(join(setup.copy, 'notes', NOTE)).text()
        await append(join(setup.vault, NOTE), EDIT)
        const planned = await plan(setup.device, { include: [SECOND], remove: ['Welcome.md'] })
        // Another device pushes between the fetch and the push of this one.
        await refusePushes(stores.contentStore)
        const before = {
            vault: await picture(setup.vault),
            head: await git(setup.copy, 'rev-parse', 'HEAD')
        }

        expect(
            await rejectionOf(publish(setup.device, planned.id, { ...RUN, time: LATER }))
        ).toContain('refused')

        expect(await git(setup.copy, 'rev-parse', 'HEAD')).toBe(before.head)
        expect(await git(setup.copy, 'status', '--porcelain')).toBe('')
        // The file of the update has its committed text again, and the file of the removal is back.
        expect(await Bun.file(join(setup.copy, 'notes', NOTE)).text()).toBe(published)
        expect(await Bun.file(join(setup.copy, 'notes/Welcome.md')).exists()).toBe(true)
        expect(await Bun.file(join(setup.copy, 'notes', SECOND)).exists()).toBe(false)
        expect(await picture(setup.vault)).toEqual(before.vault)
    })
})

describe('forced removal', () => {
    const IGNORED = '---\npublish_ignore: true\n---\nA text that must never go out\n'

    // PUB-21: if a forced removal fails, the whole publication stops. Here
    // the folder of the cleaned note of the second removal cannot be written,
    // so its removal fails, and the first removal is put back.
    test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
        'that fails stops the whole publication, and every file is put back',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            await publishNotes(setup, { include: [SECOND, 'Welcome.md'] })
            await writeFile(join(setup.vault, SECOND), IGNORED)
            await writeFile(join(setup.vault, 'Welcome.md'), IGNORED)
            const planned = await plan(setup.device, { include: [NOTE] })
            expect(planned.plan.forcedRemove).toEqual([SECOND, 'Welcome.md'])
            const before = {
                vault: await picture(setup.vault),
                commit: await git(setup.copy, 'rev-parse', 'HEAD'),
                manifest: (await readdir(join(setup.copy, 'manifest'))).sort()
            }
            const notes = join(setup.copy, 'notes')
            await chmod(notes, 0o555)
            let message: string
            try {
                message = await rejectionOf(
                    publish(setup.device, planned.id, { ...RUN, time: LATER })
                )
            } finally {
                await chmod(notes, 0o755)
            }

            expect(message).toContain('Welcome.md')
            expect(message).toContain('guard')
            expect(message).toContain('Nothing is published')
            expect(await git(setup.copy, 'rev-parse', 'HEAD')).toBe(before.commit)
            expect(await git(stores.contentStore, 'rev-parse', 'main')).toBe(before.commit)
            // The first removal was put back, and no other note was published.
            expect(await Bun.file(join(setup.copy, 'notes', SECOND)).exists()).toBe(true)
            expect((await readdir(join(setup.copy, 'manifest'))).sort()).toEqual(before.manifest)
            expect(await git(setup.copy, 'status', '--porcelain', '--', 'manifest', 'notes')).toBe(
                ''
            )
            expect(await Bun.file(join(setup.copy, 'notes', NOTE)).exists()).toBe(false)
            // Without a push, no property is corrected.
            expect(await picture(setup.vault)).toEqual(before.vault)
            // Both notes still wait for their removal.
            expect((await status(setup.device)).toRemove).toEqual([SECOND, 'Welcome.md'])
        }
    )
})

// Each device has its own copy of the content store (issue 70). A copy that
// did not pull reads an older manifest: a note that came under a guard since
// would stay live. So `plan` and `publish` fetch first and stop when the copy
// is behind, and `status` stays offline and says how far behind the last
// fetch is.
describe('copy that is behind the content store', () => {
    test('stops plan and publish until the pull, and the plan then holds the forced removal', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const first = await makeContentStoreCopyOf(stores, 'first')
        const second = await makeContentStoreCopyOf(stores, 'second')
        const firstDevice = testDevice({
            vault,
            contentStore: first,
            attachmentStorage: stores.attachmentStorage
        })
        const secondDevice = testDevice({
            vault,
            contentStore: second,
            attachmentStorage: stores.attachmentStorage
        })
        const waiting = await plan(secondDevice, { include: ['Welcome.md'] })
        await publish(firstDevice, (await plan(firstDevice, { include: [NOTE] })).id, RUN)
        await writeFile(
            join(vault, NOTE),
            '---\npublish_ignore: true\n---\nA text that must never go out\n'
        )

        // Offline: the second copy knows nothing of the publication yet.
        expect((await status(secondDevice)).behind).toBe(0)
        const planned = await rejectionOf(plan(secondDevice, { include: ['Welcome.md'] }))
        expect(planned).toContain('behind')
        expect(planned).toContain('git pull --ff-only')
        expect(await rejectionOf(publish(secondDevice, waiting.id, RUN))).toContain(
            'git pull --ff-only'
        )
        // The fetch of the plan is the last fetch now.
        expect((await status(secondDevice)).behind).toBe(1)

        await git(second, 'pull', '--quiet', '--ff-only', 'origin', 'main')

        expect((await status(secondDevice)).behind).toBe(0)
        expect((await plan(secondDevice, { include: [] })).plan.forcedRemove).toEqual([NOTE])
    })

    // The fetch names the branch: with the fetch setting of the copy removed
    // or changed by hand, a plain fetch would leave origin/main as it was.
    test.each([
        ['removed', ['--unset', 'remote.origin.fetch']],
        ['changed', ['remote.origin.fetch', '+refs/heads/main:refs/remotes/upstream/main']]
    ])('a copy whose fetch setting was %s still stops plan and publish', async (_case, setting) => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const first = await makeContentStoreCopyOf(stores, 'first')
        const second = await makeContentStoreCopyOf(stores, 'second')
        const firstDevice = testDevice({
            vault,
            contentStore: first,
            attachmentStorage: stores.attachmentStorage
        })
        const secondDevice = testDevice({
            vault,
            contentStore: second,
            attachmentStorage: stores.attachmentStorage
        })
        await publish(firstDevice, (await plan(firstDevice, { include: [NOTE] })).id, RUN)
        await git(second, 'pull', '--quiet', '--ff-only', 'origin', 'main')
        await git(second, 'config', ...setting)
        await publish(firstDevice, (await plan(firstDevice, { include: ['Welcome.md'] })).id, {
            ...RUN,
            time: LATER
        })

        expect(await rejectionOf(plan(secondDevice, { include: [] }))).toContain(
            'git pull --ff-only'
        )
    })

    test('a copy that never fetched stops plan until the pull', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const first = await makeContentStoreCopyOf(stores, 'first')
        await publish(
            testDevice({ vault, contentStore: first, attachmentStorage: stores.attachmentStorage }),
            (
                await plan(
                    testDevice({
                        vault,
                        contentStore: first,
                        attachmentStorage: stores.attachmentStorage
                    }),
                    { include: [NOTE] }
                )
            ).id,
            RUN
        )
        const fresh = join(stores.root, 'fresh')
        await mkdir(fresh)
        await git(fresh, 'init', '--quiet', '--initial-branch=main')
        await git(fresh, 'remote', 'add', 'origin', stores.contentStore)
        const device = testDevice({
            vault,
            contentStore: fresh,
            attachmentStorage: stores.attachmentStorage
        })

        expect(await rejectionOf(plan(device, { include: ['Welcome.md'] }))).toContain(
            'git pull --ff-only origin main'
        )

        await git(fresh, 'pull', '--quiet', '--ff-only', 'origin', 'main')
        expect((await status(device)).unchanged).toEqual([NOTE])
    })

    test('status needs no network, a plan uses the last fetch, and publish stops when the content store cannot be reached', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await publishNotes(setup, { include: [NOTE] })
        await rename(stores.contentStore, `${stores.contentStore}.away`)

        expect((await status(setup.device)).unchanged).toEqual([NOTE])
        const planned = await plan(setup.device, { include: [SECOND] })
        expect(planned).toMatchObject({ offline: true, plan: { publish: [SECOND] } })
        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain(
            'cannot be reached'
        )
        await rename(`${stores.contentStore}.away`, stores.contentStore)
        expect(await publishNotes(setup, { include: [SECOND] })).toMatchObject({
            published: [SECOND]
        })
    })
})
