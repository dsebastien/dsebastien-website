import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeTestStores, rejectionOf, sealHead } from '@dsebastien-website/testing'
import { status } from './tool.ts'
import {
    git,
    commitAll,
    pushToStore,
    NOTE,
    NOTE_ID,
    setUp,
    makeTemplates,
    setUpPublished
} from './queue-test-setup.ts'

// The publication queue (issue 33) on real git (`makeTestStores()`, issue 247):
// a copy whose manifest or configuration differs from its last commit, through
// symbolic links, line ends, the index and the filters of git, and the advice of
// the status. The other cases of git are in `queue-git.spec.ts`; the set-up is in
// `queue-test-setup.ts`.

// The templates, with the one of a published note, before the first test.
// They took 2.7 s alone on Windows and 3.2 s beside a load of the parity
// tests in WSL: the limit is far above.
beforeAll(async () => {
    await makeTemplates()
    await using stores = await makeTestStores()
    await setUpPublished(stores)
}, 60_000)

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
        const setup = await setUpPublished(stores)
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
        const setup = await setUpPublished(stores)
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
            const setup = await setUpPublished(stores)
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
        // The settings of the clone with it: one git process, not four.
        await git(
            stores.root,
            'clone',
            '--quiet',
            '--config=user.name=Test',
            '--config=user.email=test@example.invalid',
            '--config=commit.gpgsign=false',
            stores.contentStore,
            other
        )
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
