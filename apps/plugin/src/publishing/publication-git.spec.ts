import { beforeAll, describe, expect, test } from 'bun:test'
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    copyFixtureVault,
    makeTestStores,
    testDevice,
    anotherDevicePushesFirst,
    refusePushes,
    rejectionOf,
    setNetwork,
    type TestStores
} from '@dsebastien-website/testing'
import { plan, prepare, publish, publishPrepared, status, takedown } from './tool.ts'
import { StoreMoved } from './ports.ts'
import {
    NOTE,
    RUN,
    IGNORED_NOTE,
    NOTE_TEXT,
    setUp,
    setUpPublished,
    git,
    exists,
    picture
} from './publication-test-setup.ts'

// The first slice (issue 31), the cases of git itself, on real git
// (`makeTestStores()`, issue 247): a refused push, a push that another device
// made first, a push whose answer was lost, the hooks of git, a file that git
// skips, a copy with no commit, and folders that are no copy of the content
// store. The other cases are in `publication.spec.ts`, on the content store in
// memory; the set-up is in `publication-test-setup.ts`.

// The templates of the set-up (`makeFromTemplate()`), with the one of a
// published note, before the first test: else the first test that needs one
// makes it, within its own time limit. They took 2.1 s alone on Windows and
// 4.4 s beside a load of the parity tests in WSL: the limit is far above.
beforeAll(async () => {
    await using stores = await makeTestStores()
    await setUpPublished(stores)
}, 60_000)

// The guards never open by accident (business rules 2 to 4). Each case here
// was a way around a guard before it was closed.
describe('guards of a plan', () => {
    test('a folder that is not the root of its own git repository is not a content store', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const inside = join(setup.copy, 'inside')
        await mkdir(inside)
        const device = testDevice({
            vault: setup.vault,
            contentStore: inside,
            attachmentStorage: stores.attachmentStorage
        })

        expect(await rejectionOf(plan(device, { include: [NOTE] }))).toContain('git repository')
    })
})

describe('commit of a publication', () => {
    // Another device pushed first. Nothing is published, and nothing is left behind.
    test('a refused push leaves the vault, the copy and the content store as they were', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        await refusePushes(stores.contentStore)
        const before = {
            vault: await picture(setup.vault),
            copy: await picture(setup.copy),
            head: await git('-C', setup.copy, 'rev-parse', 'HEAD'),
            remote: await git('--git-dir', stores.contentStore, 'rev-parse', 'main')
        }

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('refused')

        expect(await picture(setup.vault)).toEqual(before.vault)
        expect(await picture(setup.copy)).toEqual(before.copy)
        expect(await git('-C', setup.copy, 'rev-parse', 'HEAD')).toBe(before.head)
        expect(await git('-C', setup.copy, 'status', '--porcelain')).toBe('')
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(before.remote)
    })

    // Another device pushes between the fetch of the publication and its push
    // (issue 36, PUB-94, PUB-97). The author pulls, and the next run publishes
    // on top of the other device, with no forced push.
    test('a push that another device made first is refused, and after a pull the next run publishes with no forced push', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        // Another device pushes when this one is about to push.
        const theirs = await anotherDevicePushesFirst(stores, setup.copy)
        const hook = join(setup.copy, '.git', 'hooks', 'pre-push')
        const planned = await plan(setup.device, { include: [NOTE] })
        const before = {
            vault: await picture(setup.vault),
            head: await git('-C', setup.copy, 'rev-parse', 'HEAD')
        }

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('refused')

        // Nothing is published and no property is corrected.
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(theirs)
        expect(await picture(setup.vault)).toEqual(before.vault)
        expect(await git('-C', setup.copy, 'rev-parse', 'HEAD')).toBe(before.head)
        expect(await rejectionOf(plan(setup.device, { include: [NOTE] }))).toContain(
            'git pull --ff-only origin main'
        )

        await rm(hook)
        await git('-C', setup.copy, 'pull', '--quiet', '--ff-only', 'origin', 'main')
        const again = await plan(setup.device, { include: [NOTE] })
        const report = await publish(setup.device, again.id, RUN)

        expect(report.published).toEqual([NOTE])
        expect(report.propertySet).toEqual([NOTE])
        // On top of the commit of the other device: no forced push took it back.
        await git('--git-dir', stores.contentStore, 'merge-base', '--is-ancestor', theirs, 'main')
        expect(await git('--git-dir', stores.contentStore, 'show', `main:notes/${NOTE}`)).toBe(
            NOTE_TEXT.trimEnd()
        )
    }, 60_000)

    // The push is the conditional write of a click (issue 232, item 4b): a
    // refusal because another device pushed first says that the content
    // store moved, so the click prepares the same ticks again.
    test('a push that another device made first is refused as a content store that moved, and nothing stays', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        await anotherDevicePushesFirst(stores, setup.copy)
        const prepared = await prepare(setup.device, { include: [NOTE] }, RUN)
        const head = await git('-C', setup.copy, 'rev-parse', 'HEAD')

        const error = await publishPrepared(setup.device, prepared, RUN).then(
            () => undefined,
            (thrown: unknown) => thrown
        )

        const causes: unknown[] = []
        for (let at = error; at instanceof Error; at = at.cause) {
            causes.push(at)
        }
        expect(causes.some((cause) => cause instanceof StoreMoved)).toBe(true)
        expect(await git('-C', setup.copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await git('-C', setup.copy, 'status', '--porcelain')).toBe('')
    }, 60_000)
})

// A push that arrived, but whose answer was lost (issue 224): git fails, and
// the tool asks the content store whether the commit of the run arrived.
// Every write of a publication is idempotent: nothing is published twice, and
// no old commit is ever pushed.
describe('a push whose answer was lost', () => {
    const NORMAL = { push: 'answers', fetch: 'answers' } as const

    const journalOf = (copy: string) => join(copy, '.git', 'vault-publish', 'journal.json')

    /** The commits of the branch main of the content store. */
    const storeCommits = async (stores: TestStores) =>
        (await git('--git-dir', stores.contentStore, 'rev-list', '--count', 'main')).trim()

    test('counts as done when the commit arrived: the vault is corrected, and nothing goes twice', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        const before = await storeCommits(stores)
        await setNetwork(stores, setup.copy, { push: 'arrives', fetch: 'answers' })

        const report = await publish(setup.device, planned.id, RUN)

        expect(report.published).toEqual([NOTE])
        expect(report.propertySet).toEqual([NOTE])
        expect(await Bun.file(join(setup.vault, NOTE)).text()).toContain('public_note: true')
        const head = await git('-C', setup.copy, 'rev-parse', 'HEAD')
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(head)
        expect(await git('-C', setup.copy, 'rev-parse', 'refs/remotes/origin/main')).toBe(head)
        expect(await git('-C', setup.copy, 'status', '--porcelain')).toBe('')
        expect(await exists(journalOf(setup.copy))).toBe(false)
        expect(Number(await storeCommits(stores))).toBe(Number(before) + 1)

        // The same ticks again: the note has no change, and nothing is pushed.
        await setNetwork(stores, setup.copy, NORMAL)
        const again = await plan(setup.device, { include: [] })
        expect(again.plan.publish).toEqual([])
        await publish(setup.device, again.id, { ...RUN, time: '2031-04-01T09:00:00Z' })
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(head)
    }, 60_000)

    test('keeps the commit and the journal when the content store cannot be reached, and the next run finds that it arrived', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        const before = await storeCommits(stores)
        const vault = await picture(setup.vault)
        await setNetwork(stores, setup.copy, { push: 'arrives', fetch: 'fails after the push' })

        const message = await rejectionOf(publish(setup.device, planned.id, RUN))

        expect(message).toContain('not known')
        // The commit stays, with its files, and the journal names its plan.
        const head = await git('-C', setup.copy, 'rev-parse', 'HEAD')
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(head)
        expect(await Bun.file(join(setup.copy, 'notes', NOTE)).text()).toBe(NOTE_TEXT)
        expect(await Bun.file(journalOf(setup.copy)).text()).toContain(`"plan": "${planned.id}"`)
        expect(await picture(setup.vault)).toEqual(vault)

        // The next run reaches the content store: the push arrived, so the
        // run is done, and the next publication corrects the property.
        await setNetwork(stores, setup.copy, NORMAL)
        const next = await plan(setup.device, { include: [] })
        expect(next.plan.publish).toEqual([])
        const report = await publish(setup.device, next.id, {
            ...RUN,
            time: '2031-04-01T09:00:00Z'
        })

        expect(report.propertySet).toEqual([NOTE])
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(head)
        expect(Number(await storeCommits(stores))).toBe(Number(before) + 1)
        expect(await exists(journalOf(setup.copy))).toBe(false)
    }, 60_000)

    test('keeps the commit and the journal when the content store cannot be reached, and the next run takes back a commit that did not arrive', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        const remote = await git('--git-dir', stores.contentStore, 'rev-parse', 'main')
        await setNetwork(stores, setup.copy, { push: 'drops', fetch: 'fails after the push' })

        expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('not known')

        const made = await git('-C', setup.copy, 'rev-parse', 'HEAD')
        expect(made).not.toBe(remote)
        expect(await Bun.file(journalOf(setup.copy)).text()).toContain(`"plan": "${planned.id}"`)

        // The next run takes the commit back, never pushes it, and publishes
        // the note again from the vault.
        await setNetwork(stores, setup.copy, NORMAL)
        const next = await plan(setup.device, { include: [NOTE] })
        expect(await git('-C', setup.copy, 'rev-parse', 'HEAD')).toBe(remote)
        const report = await publish(setup.device, next.id, {
            ...RUN,
            time: '2031-04-01T09:00:00Z'
        })

        expect(report.published).toEqual([NOTE])
        expect(report.propertySet).toEqual([NOTE])
        const pushed = await git('--git-dir', stores.contentStore, 'rev-parse', 'main')
        expect(pushed).not.toBe(made)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main^')).toBe(remote)
    }, 60_000)

    test('a refusal where the commit did not arrive still takes the commit back', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        const head = await git('-C', setup.copy, 'rev-parse', 'HEAD')
        await setNetwork(stores, setup.copy, { push: 'drops', fetch: 'answers' })

        const message = await rejectionOf(publish(setup.device, planned.id, RUN))

        expect(message).toContain('Nothing is published')
        expect(await git('-C', setup.copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await git('-C', setup.copy, 'status', '--porcelain')).toBe('')
        expect(await exists(journalOf(setup.copy))).toBe(false)
    }, 60_000)
})

// The takedown (issue 38, PUB-81, PUB-99): one commit with the removals, and
// nothing taken down when the copy is behind or the push is refused.
describe('takedown', () => {
    const LATER = { ...RUN, time: '2031-04-02T08:00:00Z' }

    test('a refused push takes nothing down and leaves everything as it was', async () => {
        await using stores = await makeTestStores()
        const setup = await setUpPublished(stores)
        await refusePushes(stores.contentStore)
        const before = {
            vault: await picture(setup.vault),
            copy: await picture(setup.copy),
            storage: await readdir(stores.attachmentStorage),
            head: await git('-C', setup.copy, 'rev-parse', 'HEAD'),
            remote: await git('--git-dir', stores.contentStore, 'rev-parse', 'main')
        }

        const refusal = await rejectionOf(takedown(setup.device, [NOTE], LATER))

        expect(refusal).toContain('refused')
        expect(refusal).toContain('Nothing is taken down')
        expect(await picture(setup.vault)).toEqual(before.vault)
        expect(await picture(setup.copy)).toEqual(before.copy)
        expect(await readdir(stores.attachmentStorage)).toEqual(before.storage)
        expect(await git('-C', setup.copy, 'rev-parse', 'HEAD')).toBe(before.head)
        expect(await git('-C', setup.copy, 'status', '--porcelain')).toBe('')
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(before.remote)
        expect(await exists(join(setup.copy, '.git', 'vault-publish', 'journal.json'))).toBe(false)
    })
})

// The corrections after the first review of issue 36.
describe('failure cases after the first review', () => {
    const OTHER_LOCK = '{\n  "command": "plan",\n  "process": 1\n}\n'

    // The author runs unlock while a publication runs, and another run takes
    // the copy. The publication stops: it never claims what the other run
    // can have taken back, and it never removes the lock of the other run.
    test.skipIf(process.platform === 'win32')(
        'a publication whose lock another run took after its commit corrects no property and keeps that lock',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            const lock = join(setup.copy, '.git', 'vault-publish', 'lock')
            const hook = join(setup.copy, '.git', 'hooks', 'pre-commit')
            await mkdir(join(setup.copy, '.git', 'hooks'), { recursive: true })
            await writeFile(
                hook,
                `#!/bin/sh\nprintf '%s' '${OTHER_LOCK}' > .git/vault-publish/lock\n`
            )
            await chmod(hook, 0o755)
            const planned = await plan(setup.device, { include: [NOTE] })
            const vault = await picture(setup.vault)

            expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain('lock')

            expect(await picture(setup.vault)).toEqual(vault)
            expect(await Bun.file(lock).text()).toBe(OTHER_LOCK)
        }
    )

    // Another run puts a file of the run back during the commit: the commit
    // then misses a forced removal, and it must never be pushed.
    test.skipIf(process.platform === 'win32')(
        'a commit that does not hold exactly the files of the run is never pushed',
        async () => {
            await using stores = await makeTestStores()
            const setup = await setUp(stores)
            await publish(setup.device, (await plan(setup.device, { include: [NOTE] })).id, RUN)
            await writeFile(join(setup.vault, NOTE), IGNORED_NOTE)
            const planned = await plan(setup.device, { include: [] })
            expect(planned.plan.forcedRemove).toEqual([NOTE])
            const remote = await git('--git-dir', stores.contentStore, 'rev-parse', 'main')
            const hook = join(setup.copy, '.git', 'hooks', 'pre-commit')
            await mkdir(join(setup.copy, '.git', 'hooks'), { recursive: true })
            await writeFile(hook, `#!/bin/sh\ngit checkout HEAD -- "notes/${NOTE}"\n`)
            await chmod(hook, 0o755)

            expect(await rejectionOf(publish(setup.device, planned.id, RUN))).toContain(
                'does not hold exactly its files'
            )

            expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(remote)
            expect(await git('-C', setup.copy, 'rev-parse', 'HEAD')).toBe(remote)
        }
    )

    // A cleaned note that git skips is not compared by git status: its
    // removal would stage nothing.
    test('a cleaned note that git skips stops the run', async () => {
        await using stores = await makeTestStores()
        const setup = await setUpPublished(stores)
        await git('-C', setup.copy, 'update-index', '--skip-worktree', '--', `notes/${NOTE}`)
        await rm(join(setup.copy, 'notes', NOTE))

        expect(await rejectionOf(status(setup.device))).toContain('--no-skip-worktree')
    })

    test('a folder that is not a copy of the content store gets no file of the tool', async () => {
        await using stores = await makeTestStores()
        const setup = await setUp(stores)
        const planned = await plan(setup.device, { include: [NOTE] })
        const folder = join(stores.root, 'not-a-copy')
        await mkdir(folder)
        const device = testDevice({
            vault: setup.vault,
            contentStore: folder,
            attachmentStorage: stores.attachmentStorage
        })

        expect(await rejectionOf(publish(device, planned.id, RUN))).toContain('not the root')
        expect(await rejectionOf(plan(device, { include: [NOTE] }))).toContain('not the root')
        expect(await readdir(folder)).toEqual([])
    })
})

// A wrong folder in the settings of the plugin must never read as a content
// store with an empty deny list (decision R67): every private folder would
// show as new.
// A run journal with no head: a first publication into a content store with
// no commit, which an older build could start (a run stops without the
// configuration since issue 39). The recovery still puts such a copy back
// (issue 106). The Rust tests have the same cases (`cli/tests/publication.rs`).
describe('a run journal with no head, which an older build left', () => {
    const PLAN = '0123456789abcdef'

    const FILES = ['manifest/0123456789abcdef.json', `notes/${NOTE}`]

    /** A copy of an empty content store, where a run wrote its files and its journal. */
    async function stoppedFirstRun(stores: TestStores, commit: boolean): Promise<string> {
        const copy = join(stores.root, 'first')
        // The settings of the copy with its clone: one git process, not four.
        await git(
            'clone',
            '--quiet',
            '--config=user.name=Test',
            '--config=user.email=test@example.invalid',
            '--config=commit.gpgsign=false',
            stores.contentStore,
            copy
        )
        await git('-C', copy, 'checkout', '--quiet', '-B', 'main')
        for (const path of FILES) {
            await mkdir(join(copy, path, '..'), { recursive: true })
            await writeFile(join(copy, path), 'written by the run\n')
        }
        await git('-C', copy, '-c', 'core.autocrlf=false', 'add', '--', ...FILES)
        if (commit) {
            await git('-C', copy, 'commit', '--quiet', '--message', `Publish\n\nPlan: ${PLAN}`)
        }
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(
            join(copy, '.git', 'vault-publish', 'journal.json'),
            `${JSON.stringify({ correctionOwed: false, paths: FILES, plan: PLAN, step: 'write' })}\n`
        )
        return copy
    }

    for (const commit of [false, true]) {
        test(`the files of a run that stopped ${commit ? 'after its commit, before its push' : 'before its commit'} leave the copy`, async () => {
            await using stores = await makeTestStores()
            const copy = await stoppedFirstRun(stores, commit)
            const device = testDevice({
                vault: await copyFixtureVault(stores),
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage
            })

            // The plan puts the copy back, then stops: the copy has no configuration.
            expect(await rejectionOf(plan(device, { include: [] }))).toContain(
                'has no configuration.json in its last commit'
            )

            for (const path of FILES) {
                expect(await exists(join(copy, path)), path).toBe(false)
            }
            expect(await exists(join(copy, '.git', 'vault-publish', 'journal.json'))).toBe(false)
            expect(await git('-C', copy, 'ls-files')).toBe('')
            // The copy has no commit again, so a pull can bring the first one.
            expect(await git('-C', copy, 'for-each-ref', 'refs/heads')).toBe('')
        })
    }
})

describe('a folder that is not the copy of the content store', () => {
    test('a copy with no origin stops every run', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = join(stores.root, 'alone')
        await mkdir(copy)
        await git('-C', copy, 'init', '--quiet', '--initial-branch', 'main')
        await git('-C', copy, 'config', 'user.name', 'Test')
        await git('-C', copy, 'config', 'user.email', 'test@example.invalid')
        await writeFile(join(copy, 'configuration.json'), '{"denyList": []}\n')
        await git('-C', copy, 'add', 'configuration.json')
        await git('-C', copy, 'commit', '--quiet', '--message', 'A repository with no origin')
        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })

        expect(await rejectionOf(status(device))).toContain('has no origin')
        expect(await rejectionOf(plan(device, { include: [] }))).toContain('has no origin')
    }, 60_000)
})
