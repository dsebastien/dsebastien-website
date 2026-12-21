import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { r2Claims } from './r2.ts'

// One deployment at a time per target across places (issue 290, point 1,
// R191). The file lock of `deploy-lock.ts` holds on one machine only, and a
// build at Cloudflare cannot see it. The shared lock is made of claim objects
// in the object storage of the target, which both places reach with the
// deploy token and the REST API (`r2.ts`): no new secret, no Worker code, no
// Durable Object.
//
// Taking it: write one claim, then list the claims. Another claim that is not
// expired stops the run, which takes its own claim back. Two runs that claim
// at the same moment both see the other one and both stop: accepted and safe,
// the author starts again. An expired claim of another run is ignored and
// deleted. A claim is the name of an object and its body is one byte that nobody reads, so no read is
// needed: `<prefix><start ms>-<expiry ms>-<place>-<id>`. The place is `machine`
// or `cloud`, never a host name or a user name. A claim that cannot be deleted
// at the end only warns: it expires.
//
// The prefix is in the namespace `-/` that the site reserves, so a note
// cannot be there, the Worker serves an object only by the key of an
// attachment that a release names, and `imageKeyOf()` says that a claim is
// neither an attachment nor a variant: the cleanup never deletes it, and
// `isClaimName()` keeps it out of the count of the files that are not keys.

/** The folder of the claims in the object storage of the target. */
export const CLAIM_PREFIX = '-/deploy-claims/'

/** The age after which the claim of a build at Cloudflare is the claim of a run that stopped: the limit of a build is 20 minutes. */
export const CLOUD_EXPIRES_AFTER_MS = 25 * 60_000

/**
 * The expiry of the claim of a machine run: 3 hours. The longest real deploy
 * measured took 74 minutes (a first upload of every attachment), and a claim
 * is not renewed, so its expiry must cover a whole run. A run of another
 * machine that died blocks the target for 3 hours at most; a run of this
 * clone that died is found by its record (see {@link ClaimRecord}) at once.
 */
export const MACHINE_EXPIRES_AFTER_MS = 3 * 60 * 60_000

/**
 * The key of the claim that this clone took, kept in a file next to its file
 * lock. A run holds the file lock when it takes a claim, so a claim with the
 * recorded key is the leftover of an earlier run of this clone that died.
 */
export interface ClaimRecord {
    read(): Promise<string | undefined>
    write(key: string): Promise<void>
    clear(): Promise<void>
}

/** The record in a file. */
export function fileRecord(file: string): ClaimRecord {
    return {
        async read() {
            const text = await readFile(file, 'utf8').catch(() => undefined)
            const key = text?.trim()
            return key === undefined || key === '' ? undefined : key
        },
        async write(key) {
            await mkdir(dirname(file), { recursive: true })
            await writeFile(file, `${key}\n`)
        },
        async clear() {
            await rm(file, { force: true })
        }
    }
}

/** Where a deployment runs. */
export type Place = 'machine' | 'cloud'

/** What the shared lock needs from the object storage: three calls, no read of a body. */
export interface ClaimStorage {
    /** The names of the objects whose name starts with the prefix. */
    list(prefix: string): Promise<string[]>
    /** Stores an object with an empty body under the name. */
    put(key: string, bytes: Uint8Array): Promise<void>
    /** Removes the object of this name. True when it existed. */
    remove(name: string): Promise<boolean>
}

/** What a claim says. */
export interface Claim {
    readonly startedAt: number
    readonly expiresAt: number
    readonly place: Place
    readonly id: string
}

const CLAIM_NAME = /^(\d{1,15})-(\d{1,15})-(machine|cloud)-([0-9a-z]{1,64})$/u

/** The name of the object of a claim. */
export function claimKeyOf(claim: Claim): string {
    return `${CLAIM_PREFIX}${String(claim.startedAt)}-${String(claim.expiresAt)}-${claim.place}-${claim.id}`
}

function claimOf(name: string): Claim | undefined {
    if (!name.startsWith(CLAIM_PREFIX)) {
        return undefined
    }
    const match = CLAIM_NAME.exec(name.slice(CLAIM_PREFIX.length))
    const [, started, expires, place, id] = match ?? []
    if (started === undefined || expires === undefined || id === undefined) {
        return undefined
    }
    return {
        startedAt: Number(started),
        expiresAt: Number(expires),
        place: place === 'cloud' ? 'cloud' : 'machine',
        id
    }
}

/** True for a name that is in the folder of the claims: the cleanup of the attachments must not count or touch it. */
export function isClaimName(name: string): boolean {
    return name.startsWith(CLAIM_PREFIX)
}

/** `cloud` in a build of Workers Builds (`WORKERS_CI` is `1`), else `machine`. */
export function placeOf(environment: Record<string, string | undefined>): Place {
    return environment['WORKERS_CI'] === '1' ? 'cloud' : 'machine'
}

/** What taking the shared lock needs. */
export interface SharedLockOptions {
    readonly storage: ClaimStorage
    readonly place: Place
    readonly now: () => Date
    /** A new id for the claim of this run: letters and digits, a random one by default. */
    readonly id?: () => string
    /** Where a warning goes (a release that failed, a leftover claim that was deleted). */
    readonly warn: (text: string) => void
    /** The record of the claim of this clone. Only a caller that holds the file lock gives one. */
    readonly record?: ClaimRecord
}

/** The shared lock that this run holds. */
export interface SharedLock {
    /** Takes the claim back. A failure only warns: the claim expires. */
    release(): Promise<void>
}

/** A refusal: plain words only, with no id, key or host, as the refusal of the file lock. */
function refusal(other: Claim): Error {
    const where = other.place === 'cloud' ? 'at Cloudflare' : 'from a machine'
    return new Error(
        `another deployment of this target runs ${where} (since ${new Date(other.startedAt).toISOString().slice(0, 19)}Z): wait for it to end`
    )
}

function unreachable(cause: unknown, options: SharedLockOptions): Error {
    // The technical text goes to the log only, never into the result.
    options.warn(
        `the lock of the deployments: ${cause instanceof Error ? cause.message : String(cause)}`
    )
    return new Error(
        'the lock of the deployments cannot be taken because the object storage cannot be reached, so the deployment stops'
    )
}

/**
 * Takes the shared lock of the deployments of a target. It throws when
 * another run holds a claim that is not expired, or when the object storage
 * cannot be reached (the run stops: fail closed).
 */
export async function takeSharedLock(options: SharedLockOptions): Promise<SharedLock> {
    const { storage } = options
    const now = options.now().getTime()
    const own: Claim = {
        startedAt: now,
        expiresAt:
            now + (options.place === 'cloud' ? CLOUD_EXPIRES_AFTER_MS : MACHINE_EXPIRES_AFTER_MS),
        place: options.place,
        id: (options.id ?? (() => randomUUID().replaceAll('-', '')))()
    }
    const key = claimKeyOf(own)
    // The claim that an earlier run of this clone left, when that run died.
    const leftover = await options.record?.read().catch(() => undefined)
    const takeBack = async (): Promise<void> => {
        try {
            await storage.remove(key)
            await options.record?.clear()
        } catch (error) {
            options.warn(
                `the claim of this run could not be deleted (${error instanceof Error ? error.message : String(error)}): it expires by itself`
            )
        }
    }
    try {
        await storage.put(key, new Uint8Array([1]))
    } catch (error) {
        // The write may have reached the storage before it failed.
        await takeBack()
        throw unreachable(error, options)
    }
    try {
        await options.record?.write(key)
    } catch (error) {
        options.warn(
            `the record of the claim could not be written (${error instanceof Error ? error.message : String(error)}): a run that dies leaves its claim until it expires`
        )
    }
    let names: string[]
    try {
        names = await storage.list(CLAIM_PREFIX)
    } catch (error) {
        await takeBack()
        throw unreachable(error, options)
    }
    let live: Claim | undefined
    for (const name of names) {
        const other = name === key ? undefined : claimOf(name)
        if (other === undefined) {
            continue
        }
        if (other.expiresAt <= now) {
            try {
                await storage.remove(name)
            } catch (error) {
                options.warn(
                    `a claim that expired could not be deleted (${error instanceof Error ? error.message : String(error)})`
                )
            }
            continue
        }
        if (name === leftover) {
            // The file lock is held by this run, so the run of that claim is dead.
            try {
                await storage.remove(name)
                options.warn(
                    `took over the claim of a deployment of this clone that stopped (since ${new Date(other.startedAt).toISOString().slice(0, 19)}Z)`
                )
            } catch (error) {
                options.warn(
                    `the claim of a deployment of this clone that stopped could not be deleted (${error instanceof Error ? error.message : String(error)})`
                )
                live ??= other
            }
            continue
        }
        live ??= other
    }
    if (live !== undefined) {
        await takeBack()
        throw refusal(live)
    }
    return {
        async release() {
            try {
                await storage.remove(key)
                await options.record?.clear()
            } catch (error) {
                options.warn(
                    `the claim of this run could not be deleted (${error instanceof Error ? error.message : String(error)}): it expires after its time`
                )
            }
        }
    }
}

/** What reaches the bucket of a target: the account, the bucket and the deploy token. */
export interface SharedLockAccess {
    readonly accountId: string
    readonly bucket: string
    readonly token: string
}

/**
 * Takes the shared lock of the target with the deploy token, for the place
 * that the environment says (R191). The three commands that take the file
 * lock (`deploy`, `deploy:revert`, `variants`) take this one after it.
 */
export function takeSharedLockFor(
    access: SharedLockAccess,
    /** The file next to the file lock where the key of the claim is recorded. */
    recordFile: string,
    environment: Record<string, string | undefined> = process.env
): Promise<SharedLock> {
    return takeSharedLock({
        storage: r2Claims(access),
        place: placeOf(environment),
        now: () => new Date(),
        warn: (text) => {
            console.warn(text)
        },
        record: fileRecord(recordFile)
    })
}
