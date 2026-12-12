import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
    crashingStore,
    type CrashPoint,
    makeTestStores,
    refusePushes,
    rejectionOf
} from '@dsebastien-website/testing'
import { edit, guards, status, unlock } from './tool.ts'
import {
    CONFIGURATION,
    WITH_PRIVATE,
    AGENT,
    git,
    setUp,
    textOf,
    inStore
} from './guard-edits-test-setup.ts'

// The edits of the guards (issue 42), the cases of git itself, on real git
// (`makeTestStores()`, issue 247): a refused push that puts the files of the
// copy back, and an edit that stops halfway, whose next run puts the copy
// back. The other cases are in `guard-edits.spec.ts`, on the content store in
// memory; the set-up is in `guard-edits-test-setup.ts`.

describe('an edit of the guards', () => {
    test('a refused push puts the files back and applies nothing', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUp(stores)
        const head = await git(copy, 'rev-parse', 'HEAD')
        await refusePushes(stores.contentStore)

        const message = await rejectionOf(edit(device, { action: 'deny', path: 'Private' }, AGENT))

        expect(message).toContain('Nothing is applied')
        expect(message).toContain('the files of the copy are as they were before')
        expect(await textOf(join(copy, 'configuration.json'))).toBe(CONFIGURATION)
        expect(await textOf(join(copy, 'edits.json'))).toBeNull()
        expect(await git(copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await git(copy, 'status', '--porcelain')).toBe('')
        expect(await device.local.readLock()).toBeUndefined()
        expect(await device.local.loadJournal()).toBeUndefined()
        expect((await guards(device)).denyList).toEqual(['Locked'])
    }, 60_000)

    test.each<[CrashPoint]>([['write'], ['commit']])(
        'that stops halfway (%s) holds the lock with the command edit, and the next run puts the copy back',
        async (at) => {
            await using stores = await makeTestStores()
            const { copy, device } = await setUp(stores)
            const head = await git(copy, 'rev-parse', 'HEAD')
            const stopped = crashingStore(device.store, copy, at)
            void edit(
                { ...device, store: stopped.store },
                { action: 'deny', path: 'Private' },
                AGENT
            )
            await stopped.reached

            expect(await device.local.readLock()).toContain('"command": "edit"')
            const journal = JSON.parse((await device.local.loadJournal()) ?? '{}') as {
                paths: string[]
                plan: string
            }
            expect(journal.paths).toEqual(['configuration.json', 'edits.json'])
            expect(journal.plan).toMatch(/^[0-9a-f]{16}$/u)
            expect(await rejectionOf(status(device))).toContain('stopped halfway')

            expect(await unlock(device)).toBe(true)
            const event = await edit(device, { action: 'deny', path: 'Private' }, AGENT)

            expect(event.state).toBe('applied')
            expect(event.id).toBe(journal.plan)
            // One commit of the edit after the head before the stopped run.
            expect(await git(copy, 'rev-list', '--count', `${head}..HEAD`)).toBe('1')
            expect(await inStore(stores, 'configuration.json')).toBe(WITH_PRIVATE)
            expect((await guards(device)).edits).toEqual([event])
            expect(await device.local.loadJournal()).toBeUndefined()
        },
        60_000
    )
})
