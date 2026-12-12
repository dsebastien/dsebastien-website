import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { rejectionOf, setNetwork, makeMemoryStores } from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import {
    CONFIRMATION_NOT_KNOWN,
    PUSH_NOT_KNOWN,
    PUSH_WAITS,
    TAKEDOWN_NOT_KNOWN,
    UNPUBLISH_NOT_KNOWN
} from './messages.ts'
import {
    NOTE,
    git,
    setUp,
    fakeDeploy,
    memoryMarker,
    deployEnd,
    live,
    scheduler,
    quietly,
    pending,
    mainOf
} from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): a push whose answer was lost (issue
// 224), on a network of the content store in memory. It runs the operations of the logic on a
// device with the content store in memory (`makeMemoryStores()`, issue 247): a copy of the fixture
// vault, a copy of the content store and an attachment storage made for the test. The set-up is in
// `center-test-setup.ts`.

describe('a push whose answer was lost, in the publication center (issue 224)', () => {
    test('a content store that stops answering after the push: the center waits, then finishes the publication', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const later = scheduler()
        const { center, copy, vault } = await setUp(
            stores,
            true,
            fake.deploy,
            undefined,
            (device) => device,
            later.host
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        const publishing = quietly(() => center.publish())
        await pending(later)

        expect(center.state.activity).toBe('publishing')
        expect(center.state.notReady).toBe(PUSH_WAITS)
        expect(center.state.error).toBeUndefined()
        expect(fake.runs).toEqual([])

        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })
        later.fire()
        await publishing
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(center.state.notReady).toBeUndefined()
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(await mainOf(stores))
        // Done as after a normal push: the vault is corrected, and the report shows.
        expect(await Bun.file(join(vault, NOTE)).text()).toContain('public_note: true')
        const { report } = center.state
        expect(report?.kind === 'publication' ? report.report.published : []).toEqual([NOTE])
        expect(report?.kind === 'publication' ? report.report.propertySet : []).toEqual([NOTE])
    }, 60_000)

    test('a click after a push whose result was not known settles it first: the deploy starts, and the vault is corrected', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center, copy, vault } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const before = await mainOf(stores)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })
        await quietly(() => center.publish())
        expect(center.state.error).toBe(PUSH_NOT_KNOWN)
        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })

        await quietly(() => center.publish())

        expect(center.state.error).toBeUndefined()
        await deployEnd(center)
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(await Bun.file(join(vault, NOTE)).text()).toContain('public_note: true')
        const { report } = center.state
        expect(report?.kind === 'publication' ? report.report.published : []).toEqual([NOTE])
        expect(await git('--git-dir', stores.contentStore, 'rev-parse', 'main^')).toBe(before)
    }, 60_000)

    test('a takedown whose result is not known keeps its marker, and the next check settles it and deploys it as a takedown', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const marker = memoryMarker()
        const { center, copy, vault } = await setUp(stores, true, fake.deploy, () => marker)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        await quietly(() => center.takedown([NOTE]))

        expect(center.state.error).toBe(TAKEDOWN_NOT_KNOWN)
        expect(center.state.takedownWaits).toBe(true)
        expect(marker.held.size).toBe(1)

        // The network is back: the next check settles the takedown.
        await setNetwork(stores, copy, { push: 'answers', fetch: 'answers' })
        await quietly(() => center.check())
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(fake.runs.at(-1)).toEqual({ push: 'ok', takedown: true })
        expect([...marker.held.values()]).toEqual([{ commit: await mainOf(stores) }])
        expect(await Bun.file(join(vault, NOTE)).text()).not.toContain('public_note')
        expect(center.state.queue?.unchanged ?? []).not.toContain(NOTE)
    }, 60_000)

    test('a confirmation of the state whose result is not known shows one plain line', async () => {
        await using stores = await makeMemoryStores()
        // Under another key, no commit of the store has a valid seal: the
        // author must confirm the state (R104).
        const { center, copy } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            seal: { environment: () => '6f'.repeat(32), envFile: () => Promise.resolve(undefined) }
        }))
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        await quietly(() => center.confirmState(head))

        expect(center.state.error).toBe(CONFIRMATION_NOT_KNOWN)
    }, 60_000)

    test('an agent unpublish whose result is not known gets the plain line of an unpublish', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center, copy } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await deployEnd(center)
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        let message = ''
        await quietly(async () => {
            message = await rejectionOf(center.serve({ tool: 'unpublish', paths: [NOTE] }))
        })

        expect(message).toStartWith(UNPUBLISH_NOT_KNOWN)
        expect(message).toContain('Details: ')
        expect(center.state.error).toBe(UNPUBLISH_NOT_KNOWN)
    }, 60_000)

    test('with no way to wait, a push whose result is not known shows one plain line', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center, copy } = await setUp(stores, true, fake.deploy)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await setNetwork(stores, copy, { push: 'arrives', fetch: 'fails after the push' })

        await quietly(() => center.publish())

        expect(center.state.error).toBe(PUSH_NOT_KNOWN)
        expect(center.state.failure).toBe(PUSH_NOT_KNOWN)
        expect(fake.runs).toEqual([])
    }, 60_000)
})
