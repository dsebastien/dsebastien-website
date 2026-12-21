import { describe, expect, test } from 'bun:test'
import { rejectionOf } from '@dsebastien-website/testing'
import { imageKeyOf, variantKey } from '@dsebastien-website/resolver'
import {
    CLAIM_PREFIX,
    CLOUD_EXPIRES_AFTER_MS,
    MACHINE_EXPIRES_AFTER_MS,
    type ClaimRecord,
    claimKeyOf,
    isClaimName,
    placeOf,
    takeSharedLock,
    type ClaimStorage
} from './shared-lock.ts'

// The lock of the deployments across places (issue 290, point 1, R191): a
// claim object in the object storage of the target. These tests use a fake
// storage and never reach a host. The ids are invented.

const NOW = new Date('2031-04-01T08:00:00Z')

/** A fake storage: a set of names, with failures that a test switches on. */
function fakeStorage(names: string[] = []): {
    storage: ClaimStorage
    names: Set<string>
    fail: { put?: boolean; list?: boolean; remove?: boolean }
    /** Makes each put wait until `count` puts were made: runs that claim at once. */
    gate(count: number): void
    removed: string[]
} {
    const held = new Set(names)
    const fail: { put?: boolean; list?: boolean; remove?: boolean } = {}
    const removed: string[] = []
    let wanted = 0
    let made = 0
    let open: (() => void) | undefined
    const opened = new Promise<void>((done) => {
        open = done
    })
    return {
        names: held,
        fail,
        removed,
        gate(count) {
            wanted = count
        },
        storage: {
            async list(prefix) {
                await Promise.resolve()
                if (fail.list === true) {
                    throw new Error('the object storage refused to list the bucket (500)')
                }
                return [...held].filter((name) => name.startsWith(prefix))
            },
            async put(key) {
                await Promise.resolve()
                if (fail.put === true) {
                    throw new Error('the object storage refused to store the claim (500)')
                }
                held.add(key)
                made += 1
                if (wanted > 0 && made >= wanted) {
                    open?.()
                }
                if (wanted > 0) {
                    await opened
                }
            },
            async remove(name) {
                await Promise.resolve()
                if (fail.remove === true) {
                    throw new Error('the object storage refused to delete the claim (500)')
                }
                removed.push(name)
                return held.delete(name)
            }
        }
    }
}

function options(
    storage: ClaimStorage,
    id: string,
    extra: {
        place?: 'machine' | 'cloud'
        now?: Date
        warnings?: string[]
        record?: ClaimRecord
    } = {}
): Parameters<typeof takeSharedLock>[0] {
    return {
        storage,
        place: extra.place ?? 'machine',
        now: () => extra.now ?? NOW,
        id: () => id,
        warn: (text) => extra.warnings?.push(text),
        ...(extra.record === undefined ? {} : { record: extra.record })
    }
}

describe('the claim key', () => {
    test('holds the start, the expiry, the place and an id, and reads back', () => {
        const key = claimKeyOf({
            startedAt: NOW.getTime(),
            expiresAt: NOW.getTime() + 5,
            place: 'cloud',
            id: 'abc123'
        })
        expect(key).toBe(
            `${CLAIM_PREFIX}${String(NOW.getTime())}-${String(NOW.getTime() + 5)}-cloud-abc123`
        )
        expect(isClaimName(key)).toBe(true)
    })

    test('the place is machine, or cloud when WORKERS_CI is 1', () => {
        expect(placeOf({})).toBe('machine')
        expect(placeOf({ WORKERS_CI: '0' })).toBe('machine')
        expect(placeOf({ WORKERS_CI: '1' })).toBe('cloud')
    })

    test('the prefix is not an attachment or a variant for the cleanup code', () => {
        const key = claimKeyOf({ startedAt: 1, expiresAt: 2, place: 'machine', id: 'x' })
        expect(imageKeyOf(key)).toBeUndefined()
        expect(imageKeyOf(CLAIM_PREFIX)).toBeUndefined()
        // The reverse: a key or a variant is never a claim.
        const image = 'ab'.repeat(32)
        expect(isClaimName(image)).toBe(false)
        expect(isClaimName(variantKey(image, 800))).toBe(false)
    })
})

/** A fake record: the key of the claim of this clone. */
function fakeRecord(key?: string): ClaimRecord & { key: string | undefined } {
    const record: ClaimRecord & { key: string | undefined } = {
        key,
        read: () => Promise.resolve(record.key),
        write: (value) => {
            record.key = value
            return Promise.resolve()
        },
        clear: () => {
            record.key = undefined
            return Promise.resolve()
        }
    }
    return record
}

describe('takeSharedLock', () => {
    test('a free lock is taken and released', async () => {
        const fake = fakeStorage()
        const lock = await takeSharedLock(options(fake.storage, 'one'))
        expect([...fake.names]).toHaveLength(1)
        expect([...fake.names][0]?.startsWith(CLAIM_PREFIX)).toBe(true)
        await lock.release()
        expect(fake.names.size).toBe(0)
    })

    test('a live claim of another stops the run and stays', async () => {
        const fake = fakeStorage()
        await takeSharedLock(options(fake.storage, 'one', { place: 'cloud' }))
        const message = await rejectionOf(takeSharedLock(options(fake.storage, 'two')))
        expect(message).toContain('another deployment of this target runs')
        // Plain words: no id, no key, no host.
        expect(message).not.toContain('one')
        expect(message).not.toContain(CLAIM_PREFIX)
        expect(fake.names.size).toBe(1)
        expect([...fake.names][0]).toContain('-cloud-one')
    })

    test('an expired claim of another is taken over and deleted', async () => {
        const fake = fakeStorage()
        await takeSharedLock(options(fake.storage, 'old', { place: 'cloud' }))
        const later = new Date(NOW.getTime() + CLOUD_EXPIRES_AFTER_MS + 1)
        const lock = await takeSharedLock(options(fake.storage, 'new', { now: later }))
        expect([...fake.names]).toHaveLength(1)
        expect([...fake.names][0]).toContain('-machine-new')
        await lock.release()
        expect(fake.names.size).toBe(0)
    })

    test('a cloud claim expires after 25 minutes and a machine claim after 3 hours', async () => {
        const cloud = fakeStorage()
        await takeSharedLock(options(cloud.storage, 'a', { place: 'cloud' }))
        const at = (ms: number): Date => new Date(NOW.getTime() + ms)
        expect(CLOUD_EXPIRES_AFTER_MS).toBe(25 * 60_000)
        await rejectionOf(
            takeSharedLock(options(cloud.storage, 'b', { now: at(CLOUD_EXPIRES_AFTER_MS - 1) }))
        )
        const machine = fakeStorage()
        await takeSharedLock(options(machine.storage, 'a'))
        await rejectionOf(
            takeSharedLock(options(machine.storage, 'b', { now: at(MACHINE_EXPIRES_AFTER_MS - 1) }))
        )
        const lock = await takeSharedLock(
            options(machine.storage, 'c', { now: at(MACHINE_EXPIRES_AFTER_MS + 1) })
        )
        await lock.release()
    })

    test('two runs that claim at once both stop and leave no claim', async () => {
        const fake = fakeStorage()
        fake.gate(2)
        const results = await Promise.allSettled([
            takeSharedLock(options(fake.storage, 'one')),
            takeSharedLock(options(fake.storage, 'two', { place: 'cloud' }))
        ])
        expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
        expect(fake.names.size).toBe(0)
    })

    test('a release that fails only warns', async () => {
        const fake = fakeStorage()
        const warnings: string[] = []
        const lock = await takeSharedLock(options(fake.storage, 'one', { warnings }))
        fake.fail.remove = true
        await lock.release()
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain('expires')
        expect(fake.names.size).toBe(1)
    })

    test('the storage failing at the claim stops the run', async () => {
        const putting = fakeStorage()
        putting.fail.put = true
        const stopped = await rejectionOf(takeSharedLock(options(putting.storage, 'one')))
        expect(stopped).toContain('the deployment stops')
        expect(stopped).toContain('cannot be reached')
        const listing = fakeStorage()
        listing.fail.list = true
        const message = await rejectionOf(takeSharedLock(options(listing.storage, 'one')))
        expect(message).toContain('cannot be reached')
        // The own claim is taken back when the list failed.
        expect(listing.names.size).toBe(0)
    })

    test('a name under the prefix that is not a claim is neither a blocker nor deleted', async () => {
        const fake = fakeStorage([`${CLAIM_PREFIX}readme`])
        const lock = await takeSharedLock(options(fake.storage, 'one'))
        await lock.release()
        expect([...fake.names]).toEqual([`${CLAIM_PREFIX}readme`])
    })

    test('a machine claim lasts 3 hours and a cloud claim 25 minutes', () => {
        expect(MACHINE_EXPIRES_AFTER_MS).toBe(3 * 60 * 60_000)
        expect(CLOUD_EXPIRES_AFTER_MS).toBe(25 * 60_000)
    })

    test('records the claim of the run, and forgets it at the release', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        const lock = await takeSharedLock(options(fake.storage, 'one', { record }))
        expect(record.key).toBe([...fake.names][0])
        await lock.release()
        expect(record.key).toBeUndefined()
    })

    test('a live claim with the recorded key is the leftover of a dead run of this clone: deleted, with a warning', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        // The run that dies: it takes the claim and never releases it.
        await takeSharedLock(options(fake.storage, 'dead', { record }))
        const warnings: string[] = []
        const lock = await takeSharedLock(options(fake.storage, 'next', { record, warnings }))
        expect([...fake.names]).toHaveLength(1)
        expect([...fake.names][0]).toContain('-machine-next')
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain('stopped')
        expect(record.key).toBe([...fake.names][0])
        await lock.release()
        expect(fake.names.size).toBe(0)
    })

    test('a live claim that is not the recorded one still stops the run', async () => {
        const fake = fakeStorage()
        // A claim of another place, and a record of a claim that is gone.
        await takeSharedLock(options(fake.storage, 'other', { place: 'cloud' }))
        const record = fakeRecord(`${CLAIM_PREFIX}1-2-machine-gone`)
        const message = await rejectionOf(takeSharedLock(options(fake.storage, 'next', { record })))
        expect(message).toContain('another deployment of this target runs')
        expect(fake.names.size).toBe(1)
        expect([...fake.names][0]).toContain('-cloud-other')
        // The refused run took its own claim back and kept no record of it.
        expect(record.key).toBeUndefined()
    })
})
