import { describe, expect, test } from 'bun:test'
import { rejectionOf } from '@dsebastien-website/testing'
import { imageKeyOf, variantKey } from '@dsebastien-website/resolver'
import {
    CLAIM_PREFIX,
    CLOUD_EXPIRES_AFTER_MS,
    ClaimUnavailable,
    MACHINE_EXPIRES_AFTER_MS,
    claimKeyOf,
    isClaimName,
    placeOf,
    takeSharedLock,
    type ClaimRecord,
    type ClaimStorage
} from './shared-lock.ts'

// The lock of the deployments across places (issue 290, point 1, R191): a
// claim object in the object storage of the target. These tests use a fake
// storage that keeps its own clock and never reach a host. The ids are invented.

const START = new Date('2031-04-01T08:00:00Z').getTime()

interface Fake {
    storage: ClaimStorage
    /** The objects with their upload time. */
    objects: Map<string, number | undefined>
    /** The clock of the storage. */
    clock: { ms: number }
    fail: { put?: boolean | Error; list?: boolean; remove?: string | true; hang?: boolean }
    /** True when the list gives the upload time (the real API does). */
    times: { given: boolean }
    /** Makes each put wait until `count` puts were made: runs that claim at once. */
    gate(count: number): void
}

function fakeStorage(): Fake {
    const objects = new Map<string, number | undefined>()
    const clock = { ms: START }
    const times = { given: true }
    const fail: Fake['fail'] = {}
    let wanted = 0
    let made = 0
    let open: (() => void) | undefined
    const opened = new Promise<void>((done) => {
        open = done
    })
    return {
        objects,
        clock,
        fail,
        times,
        gate(count) {
            wanted = count
        },
        storage: {
            async list(prefix) {
                await Promise.resolve()
                if (fail.hang === true) {
                    await new Promise<never>(() => undefined)
                }
                if (fail.list === true) {
                    throw new Error('the object storage refused to list the bucket (500)')
                }
                return [...objects]
                    .filter(([name]) => name.startsWith(prefix))
                    .map(([name, at]) =>
                        times.given && at !== undefined ? { name, uploadedAt: at } : { name }
                    )
            },
            async put(key) {
                await Promise.resolve()
                if (fail.put !== undefined && fail.put !== false) {
                    throw fail.put === true ? new Error('refused to store (500)') : fail.put
                }
                objects.set(key, clock.ms)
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
                if (fail.remove === true || fail.remove === name) {
                    throw new Error('refused to delete (500)')
                }
                return objects.delete(name)
            }
        }
    }
}

/** A fake record: the keys of the claims of this clone. */
function fakeRecord(keys: string[] = []): ClaimRecord & { keys: string[]; broken?: boolean } {
    const record: ClaimRecord & { keys: string[]; broken?: boolean } = {
        keys,
        read: () =>
            record.broken === true
                ? Promise.reject(new Error('unreadable'))
                : Promise.resolve([...record.keys]),
        write: (value) => {
            record.keys = [...value]
            return Promise.resolve()
        }
    }
    return record
}

function options(
    fake: Fake,
    id: string,
    extra: {
        place?: 'machine' | 'cloud'
        /** Moves the clock of the storage to this time before the take. */
        at?: number
        warnings?: string[]
        record?: ClaimRecord
        local?: number
    } = {}
): Parameters<typeof takeSharedLock>[0] {
    if (extra.at !== undefined) {
        fake.clock.ms = extra.at
    }
    return {
        storage: fake.storage,
        place: extra.place ?? 'machine',
        // The local clock is never the one that counts when the storage gives times.
        now: () => new Date(extra.local ?? START),
        id: () => id,
        warn: (text) => extra.warnings?.push(text),
        ...(extra.record === undefined ? {} : { record: extra.record }),
        releaseBoundMs: 50
    }
}

describe('the claim key', () => {
    test('holds the start, the expiry, the place and an id', () => {
        const key = claimKeyOf({
            startedAt: START,
            expiresAt: START + 5,
            place: 'cloud',
            id: 'abc123'
        })
        expect(key).toBe(`${CLAIM_PREFIX}${String(START)}-${String(START + 5)}-cloud-abc123`)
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

    test('the limits are 25 minutes for cloud and 3 hours for a machine', () => {
        expect(CLOUD_EXPIRES_AFTER_MS).toBe(25 * 60_000)
        expect(MACHINE_EXPIRES_AFTER_MS).toBe(3 * 60 * 60_000)
    })
})

describe('takeSharedLock', () => {
    test('a free lock is taken and released', async () => {
        const fake = fakeStorage()
        const lock = await takeSharedLock(options(fake, 'one'))
        expect(fake.objects.size).toBe(1)
        expect([...fake.objects.keys()][0]?.startsWith(CLAIM_PREFIX)).toBe(true)
        await lock.release()
        expect(fake.objects.size).toBe(0)
    })

    test('a live claim of another stops the run and stays', async () => {
        const fake = fakeStorage()
        await takeSharedLock(options(fake, 'one', { place: 'cloud' }))
        const message = await rejectionOf(takeSharedLock(options(fake, 'two')))
        expect(message).toContain('another deployment of this target runs at Cloudflare')
        // Plain words: no id, no key, no host.
        expect(message).not.toContain('one')
        expect(message).not.toContain(CLAIM_PREFIX)
        expect(fake.objects.size).toBe(1)
        expect([...fake.objects.keys()][0]).toContain('-cloud-one')
    })

    test('an expired claim of another is taken over and deleted, by the clock of the storage', async () => {
        const fake = fakeStorage()
        await takeSharedLock(options(fake, 'old', { place: 'cloud' }))
        const lock = await takeSharedLock(
            options(fake, 'new', { at: START + CLOUD_EXPIRES_AFTER_MS })
        )
        expect([...fake.objects.keys()]).toHaveLength(1)
        expect([...fake.objects.keys()][0]).toContain('-machine-new')
        await lock.release()
        expect(fake.objects.size).toBe(0)
    })

    test('a cloud claim lasts 25 minutes and a machine claim 3 hours', async () => {
        const cloud = fakeStorage()
        await takeSharedLock(options(cloud, 'a', { place: 'cloud' }))
        await rejectionOf(
            takeSharedLock(options(cloud, 'b', { at: START + CLOUD_EXPIRES_AFTER_MS - 1 }))
        )
        const machine = fakeStorage()
        await takeSharedLock(options(machine, 'a'))
        await rejectionOf(
            takeSharedLock(options(machine, 'b', { at: START + MACHINE_EXPIRES_AFTER_MS - 1 }))
        )
        const lock = await takeSharedLock(
            options(machine, 'c', { at: START + MACHINE_EXPIRES_AFTER_MS })
        )
        await lock.release()
    })

    test('a local clock that is far off changes nothing: the times of the storage count', async () => {
        const fake = fakeStorage()
        await takeSharedLock(options(fake, 'cloud', { place: 'cloud' }))
        // A machine whose clock is 26 minutes ahead, and one that is a year behind.
        for (const local of [START + CLOUD_EXPIRES_AFTER_MS + 60_000, START - 365 * 86_400_000]) {
            const message = await rejectionOf(takeSharedLock(options(fake, 'late', { local })))
            expect(message).toContain('another deployment of this target runs')
            expect(fake.objects.size).toBe(1)
        }
    })

    test('a time written in the name is never trusted', async () => {
        const fake = fakeStorage()
        // A name that says: it expires in year 3000.
        fake.objects.set(
            `${CLAIM_PREFIX}0-32503680000000-machine-x`,
            START - MACHINE_EXPIRES_AFTER_MS
        )
        const lock = await takeSharedLock(options(fake, 'one'))
        expect(fake.objects.size).toBe(1)
        await lock.release()
    })

    test('with no upload time: the local clock counts, and an expiry too far ahead is ignored, not deleted', async () => {
        const fake = fakeStorage()
        fake.times.given = false
        const far = `${CLAIM_PREFIX}${String(START)}-${String(START + 10 * MACHINE_EXPIRES_AFTER_MS)}-machine-far`
        fake.objects.set(far, START)
        await takeSharedLock(options(fake, 'live', { place: 'cloud' }))
        const message = await rejectionOf(takeSharedLock(options(fake, 'two')))
        expect(message).toContain('another deployment of this target runs')
        expect(fake.objects.has(far)).toBe(true)
        // The claim of the cloud run is expired for a local clock that is later.
        const lock = await takeSharedLock({
            ...options(fake, 'three'),
            now: () => new Date(START + CLOUD_EXPIRES_AFTER_MS + 1)
        })
        expect([...fake.objects.keys()].some((name) => name.includes('-cloud-live'))).toBe(false)
        expect(fake.objects.has(far)).toBe(true)
        await lock.release()
    })

    test('two runs that claim at once both stop and leave no claim', async () => {
        const fake = fakeStorage()
        fake.gate(2)
        const results = await Promise.allSettled([
            takeSharedLock(options(fake, 'one')),
            takeSharedLock(options(fake, 'two', { place: 'cloud' }))
        ])
        expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
        expect(fake.objects.size).toBe(0)
    })

    test('a release that fails only warns', async () => {
        const fake = fakeStorage()
        const warnings: string[] = []
        const lock = await takeSharedLock(options(fake, 'one', { warnings }))
        fake.fail.remove = true
        await lock.release()
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain('expires')
        expect(fake.objects.size).toBe(1)
    })

    test('a release that takes too long gives up after its bound and only warns', async () => {
        const fake = fakeStorage()
        const warnings: string[] = []
        const lock = await takeSharedLock({
            ...options(fake, 'one', { warnings }),
            releaseStorage: {
                ...fake.storage,
                remove: () => new Promise<boolean>(() => undefined)
            }
        })
        const began = Date.now()
        await lock.release()
        expect(Date.now() - began).toBeLessThan(2000)
        expect(warnings).toHaveLength(1)
    })

    test('the storage failing at the claim stops the run', async () => {
        const putting = fakeStorage()
        putting.fail.put = true
        const stopped = await rejectionOf(takeSharedLock(options(putting, 'one')))
        expect(stopped).toContain('cannot be reached')
        const listing = fakeStorage()
        listing.fail.list = true
        const message = await rejectionOf(takeSharedLock(options(listing, 'one')))
        expect(message).toContain('cannot be reached')
        // The own claim is taken back when the list failed.
        expect(listing.objects.size).toBe(0)
        const error = await takeSharedLock(options(listing, 'two')).catch((e: unknown) => e)
        expect(error).toBeInstanceOf(ClaimUnavailable)
    })

    test('a refused token says so, in plain words', async () => {
        for (const status of [401, 403]) {
            const fake = fakeStorage()
            fake.fail.put = Object.assign(new Error('the object storage refused to store x'), {
                status
            })
            const message = await rejectionOf(takeSharedLock(options(fake, 'one')))
            expect(message).toContain('the host refused the token')
            expect(message).not.toContain('cannot be reached')
            expect(message).not.toContain(String(status))
        }
    })

    test('a name under the prefix that is not a claim is neither a blocker nor deleted', async () => {
        const fake = fakeStorage()
        fake.objects.set(`${CLAIM_PREFIX}readme`, START)
        const lock = await takeSharedLock(options(fake, 'one'))
        await lock.release()
        expect([...fake.objects.keys()]).toEqual([`${CLAIM_PREFIX}readme`])
    })
})

describe('the record of the claims of this clone', () => {
    const dead = async (fake: Fake, record: ClaimRecord): Promise<string> => {
        // A run that dies: it takes the claim and never releases it.
        await takeSharedLock(options(fake, 'dead', { record }))
        return [...fake.objects.keys()][0] ?? ''
    }

    test('records the key of the claim, and forgets it at the release', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        const lock = await takeSharedLock(options(fake, 'one', { record }))
        expect(record.keys).toEqual([...fake.objects.keys()])
        await lock.release()
        expect(record.keys).toEqual([])
    })

    test('the key is recorded before the claim is written', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        fake.fail.put = true
        await rejectionOf(takeSharedLock(options(fake, 'one', { record })))
        // The write failed and the claim was taken back: nothing stays.
        expect(record.keys).toEqual([])
        const killed = fakeStorage()
        const seen: string[][] = []
        const original = killed.storage.put.bind(killed.storage)
        killed.storage.put = (key, bytes) => {
            seen.push([...record.keys])
            return original(key, bytes)
        }
        await takeSharedLock(options(killed, 'two', { record }))
        expect(seen[0]).toHaveLength(1)
    })

    test('a live claim with a recorded key is the leftover of a dead run: deleted, with a warning', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        await dead(fake, record)
        const warnings: string[] = []
        const lock = await takeSharedLock(
            options(fake, 'next', { record, warnings, at: START + 60_000 })
        )
        expect([...fake.objects.keys()]).toHaveLength(1)
        expect([...fake.objects.keys()][0]).toContain('-machine-next')
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain('stopped')
        await lock.release()
        expect(fake.objects.size).toBe(0)
        expect(record.keys).toEqual([])
    })

    test('a live claim that is not recorded still stops the run', async () => {
        const fake = fakeStorage()
        await takeSharedLock(options(fake, 'other', { place: 'cloud' }))
        const record = fakeRecord([`${CLAIM_PREFIX}1-2-machine-gone`])
        const message = await rejectionOf(takeSharedLock(options(fake, 'next', { record })))
        expect(message).toContain('another deployment of this target runs')
        expect(fake.objects.size).toBe(1)
        expect(record.keys).toEqual([])
    })

    for (const failure of ['put', 'list'] as const) {
        test(`the leftover is not forgotten when a later ${failure} fails`, async () => {
            const fake = fakeStorage()
            const record = fakeRecord()
            const key = await dead(fake, record)
            // B finds the leftover, deletes it or not, and fails: nothing is forgotten wrongly.
            fake.fail[failure] = true
            fake.fail.remove = key
            await rejectionOf(takeSharedLock(options(fake, 'b', { record, at: START + 60_000 })))
            expect(record.keys).toContain(key)
            fake.fail.put = false
            fake.fail.list = false
            fake.fail.remove = undefined
            const lock = await takeSharedLock(options(fake, 'c', { record, at: START + 120_000 }))
            expect(fake.objects.has(key)).toBe(false)
            await lock.release()
            expect(record.keys).toEqual([])
        })
    }

    test('a leftover whose delete fails once does not block the next healthy run', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        const key = await dead(fake, record)
        fake.fail.remove = key
        const warnings: string[] = []
        const lock = await takeSharedLock(
            options(fake, 'b', { record, warnings, at: START + 60_000 })
        )
        // Ours and dead: it does not stop the run, and it stays recorded.
        expect(record.keys).toContain(key)
        expect(warnings.join(' ')).toContain('could not be deleted yet')
        await lock.release()
        fake.fail.remove = undefined
        const next = await takeSharedLock(options(fake, 'c', { record, at: START + 120_000 }))
        expect(fake.objects.has(key)).toBe(false)
        await next.release()
    })

    test('a run killed while its list waits leaves a recorded claim that the next run deletes', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        await dead(fake, record)
        fake.fail.hang = true
        void takeSharedLock(options(fake, 'killed', { record, at: START + 60_000 }))
        await new Promise((done) => setTimeout(done, 20))
        fake.fail.hang = false
        const lock = await takeSharedLock(options(fake, 'c', { record, at: START + 120_000 }))
        expect([...fake.objects.keys()]).toHaveLength(1)
        expect([...fake.objects.keys()][0]).toContain('-machine-c')
        await lock.release()
        expect(record.keys).toEqual([])
    })

    test('a record that cannot be read counts as empty, with a warning', async () => {
        const fake = fakeStorage()
        const record = fakeRecord()
        record.broken = true
        const warnings: string[] = []
        const lock = await takeSharedLock(options(fake, 'one', { record, warnings }))
        expect(warnings.join(' ')).toContain('counts as empty')
        await lock.release()
    })
})
