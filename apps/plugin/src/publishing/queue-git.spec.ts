import { beforeAll, describe, expect, test } from 'bun:test'
import { chmod, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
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
    pushToStore,
    NOTE,
    SECOND,
    LATER,
    RUN,
    EDIT,
    setUp,
    makeTemplates,
    publishNotes,
    append,
    picture,
    makeContentStoreCopyOf
} from './queue-test-setup.ts'

// The publication queue (issue 33), the cases of git itself, on real git
// (`makeTestStores()`, issue 247): the git commands of a commit, a commit that
// fails, a refused push, a forced removal and a copy that is behind the content
// store. A copy that differs from its last commit is in `queue-git-manifest.spec.ts`,
// the scenarios of a run that stops halfway in `queue-git-halfway-*.spec.ts`. The
// other cases are in `queue.spec.ts`, on the content store in memory; the set-up is
// in `queue-test-setup.ts`.

beforeAll(makeTemplates, 60_000)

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
            Object.entries(await picture(copy)).filter(
                // The paths of the picture have the separator of the system.
                ([path]) => !path.replaceAll('\\', '/').startsWith('.git/')
            )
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
