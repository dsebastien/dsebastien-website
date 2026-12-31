import { describe, expect, spyOn, test } from 'bun:test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    anotherDevicePushesFirst,
    makeTestStores,
    sealHead,
    setNetwork
} from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import { pullContentStore } from '../publishing/node/device.ts'
import { NOT_SEALED, STORE_MOVED } from './center.ts'
import { StoreMoved } from '../publishing/ports.ts'
import {
    NOTE,
    git,
    setUp,
    fakeDeploy,
    deployEnd,
    live,
    scheduler,
    quietly,
    pending,
    mainOf,
    quietCheckDone
} from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the cases of git itself, on real git:
// a copy that is behind and its pull, a push that another device made first and the quiet retries,
// a state that the tool did not seal, and a push whose answer was lost with the recovery of the
// run. It runs the operations of the logic on a device with a real git content store
// (`makeTestStores()`): a copy of the fixture vault, a copy of the content store and an attachment
// storage made for the test. The set-up is in `center-test-setup.ts`.

describe('the publication center', () => {
    test('pulls a copy that is behind, then checks again', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        const other = `${copy}-other`
        await git('clone', '--quiet', stores.contentStore, other)
        await git('-C', other, 'config', 'user.name', 'Another device')
        await git('-C', other, 'config', 'user.email', 'another@example.invalid')
        await writeFile(join(other, 'renames.json'), '{}\n')
        await git('-C', other, 'add', 'renames.json')
        await git('-C', other, 'commit', '--quiet', '--message', 'Publish')
        await sealHead(other)
        await git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')
        await center.check()
        expect(center.state.queue?.behind).toBe(1)

        await center.pull()

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.behind).toBe(0)
    }, 60_000)

    // R218, issue 6: a change of the list on a copy that is behind writes nothing over it.
    test('the hidden properties of another device stay: a change waits for the pull, then keeps them', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        const other = `${copy}-other`
        await git('clone', '--quiet', stores.contentStore, other)
        await git('-C', other, 'config', 'user.name', 'Another device')
        await git('-C', other, 'config', 'user.email', 'another@example.invalid')
        const file = join(other, 'configuration.json')
        const configuration = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        await writeFile(
            file,
            JSON.stringify({ ...configuration, privateProperties: ['lent_to', 'Shelf mark'] })
        )
        await git('-C', other, 'commit', '--quiet', '--all', '--message', 'Edit: hide (applied)')
        await sealHead(other)
        await git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')

        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        await center.hideProperty('price')
        expect(center.state.error).toBeDefined()
        expect(center.state.settings?.privateProperties).toEqual(['lent_to', 'pledged_via'])
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(
            await git('-C', other, 'rev-parse', 'HEAD')
        )

        await center.pull()
        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.privateProperties).toEqual(['lent_to', 'Shelf mark'])
        await center.hideProperty('price')
        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.privateProperties).toEqual(['lent_to', 'Shelf mark', 'price'])
    }, 120_000)
})

describe('a push whose answer was lost, in the publication center (issue 224)', () => {
    test('a push that arrived is done: the vault is corrected, the deploy starts, nothing goes twice', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const { center, copy, vault } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const before = await mainOf(stores)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'answers' })

        await center.publish()

        expect(center.state.error).toBeUndefined()
        await deployEnd(center)
        expect(center.state.report?.kind).toBe('publication')
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await Bun.file(join(vault, NOTE)).text()).toContain('public_note: true')
        const after = await mainOf(stores)
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(after)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main^')).toBe(before)
        expect(center.state.queue?.new ?? []).not.toContain(NOTE)
        await quietCheckDone(center)
    }, 60_000)

    test('a push that did not arrive, while the content store stopped answering, is published once when it answers', async () => {
        await using stores = await makeTestStores()
        const fake = fakeDeploy(live)
        const later = scheduler()
        const { center, copy } = await setUp(
            stores,
            true,
            fake.deploy,
            undefined,
            (device) => device,
            later.host
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const before = await mainOf(stores)
        await setNetwork(stores, copy, { push: 'drops', fetch: 'fails after the push' })

        const publishing = quietly(() => center.publish())
        await pending(later)
        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })
        later.fire()
        await publishing
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('publication')
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main^')).toBe(before)
        await quietCheckDone(center)
    }, 60_000)
})

describe('the push is the conditional write of a click (issue 232, item 4b)', () => {
    test('a push that another device made first is refused, and the click publishes the same ticks on top of it with no line (S3)', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const theirs = await anotherDevicePushesFirst(stores, copy)
        const lines = center.state.log.length

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        ).toEqual([NOTE])
        await git('--git-dir', stores.contentStore, 'merge-base', '--is-ancestor', theirs, 'main')
        expect(await git('--git-dir', stores.contentStore, 'show', `main:notes/${NOTE}`)).toContain(
            '# Frost dates'
        )
        // No line says it (rule 23).
        const said = center.state.log.slice(lines).map((line) => line.text)
        expect(said.filter((text) => /refused|another|again/iu.test(text))).toEqual([])
    }, 120_000)

    test('a refused push whose content store holds a state that the tool did not seal leaves the copy where it was, and asks the author (rule 21)', async () => {
        await using stores = await makeTestStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const theirs = await anotherDevicePushesFirst(stores, copy, false)
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        const warnings: string[] = []
        const warned = spyOn(console, 'warn').mockImplementation((text: unknown) => {
            warnings.push(String(text))
        })
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(theirs)
        expect(center.state.error).toBeDefined()
        expect(center.state.report).toBeUndefined()
        expect(warnings.some((text) => text.includes(`confirm-state --head ${theirs}`))).toBe(true)
        // A plain line that says what to do, and the button of the confirmation (rules 21 and 23).
        expect(center.state.error).toBe(NOT_SEALED)
        expect(center.state.confirmHead).toBe(theirs)
    }, 120_000)

    test('a check of a state that the tool did not seal gives a plain line and the button of the confirmation (rules 21 and 23)', async () => {
        await using stores = await makeTestStores()
        // Under another key, no commit of the store has a valid seal (R104).
        const { center, copy } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            seal: { environment: () => '6f'.repeat(32), envFile: () => Promise.resolve(undefined) }
        }))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.check()
        } finally {
            warned.mockRestore()
        }

        expect(center.state.error).toBe(NOT_SEALED)
        expect(center.state.confirmHead).toBe(head)
    }, 120_000)

    test('the copy moves to the head whose seal the click checked, not to a head that came after the check (S3)', async () => {
        await using stores = await makeTestStores()
        const heads: string[] = []
        let later = ''
        const { copy, center } = await setUp(stores, true, undefined, undefined, undefined, {
            pull: async (to) => {
                // Another publication, not sealed, arrives after the check of the seal.
                const other = join(stores.root, 'other-device')
                await rm(join(copy, '.git', 'hooks', 'pre-push'), { force: true })
                if (later === '') {
                    await writeFile(join(other, 'notes', 'Later.md'), 'A later note\n')
                    await git('-C', other, 'add', '--', 'notes/Later.md')
                    await git('-C', other, 'commit', '--quiet', '--message', 'A later publication')
                    await git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')
                    later = await git('-C', other, 'rev-parse', 'HEAD')
                }
                await pullContentStore({ contentStore: copy, ...(to === undefined ? {} : { to }) })
                heads.push(await git('-C', copy, 'rev-parse', 'HEAD'))
            }
        })
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const theirs = await anotherDevicePushesFirst(stores, copy)

        const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.publish()
        } finally {
            warned.mockRestore()
        }

        expect(heads[0]).toBe(theirs)
        expect(heads).not.toContain(later)
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(later)
        // The later state is not sealed: the next refused push stops there (rule 21).
        expect(center.state.error).toBeDefined()
    }, 120_000)

    test('four refused pushes in a row give one plain line, and the ticks stay (S3)', async () => {
        await using stores = await makeTestStores()
        const pushes = { tried: 0 }
        const { center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                commitAndPush: () => {
                    pushes.tried += 1
                    return Promise.reject(
                        new StoreMoved(
                            'the push to the content store was refused: another device changed the content store first'
                        )
                    )
                }
            }
        }))
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const head = await git('--git-dir', stores.contentStore, 'rev-parse', 'main')

        await center.publish()

        expect(pushes.tried).toBe(4)
        expect(center.state.error).toBe(STORE_MOVED)
        expect(center.label()).toBe('Publish: 1 new')
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main')).toBe(head)
    }, 120_000)
})
