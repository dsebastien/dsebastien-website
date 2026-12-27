import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isCloudBuild } from '../src/build-environment.ts'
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
// deleted. A claim is an object with a body of one byte that nobody reads; its
// name is `<prefix><start ms>-<expiry ms>-<place>-<id>`, with the place
// `machine` or `cloud`, never a host name or a user name.
//
// Time comes from the storage, never from the local clock: the list gives the
// upload time of each object, "now" is the upload time of the own claim just
// written, and a claim is expired when now minus its upload time is over the
// limit of its place. The times in the name are for a person to read. Only a
// storage that gives no upload time falls back to the local clock and the
// times of the names; a claim whose expiry is then more than its limit ahead
// is invalid and ignored. Clock skew stays possible in that case only.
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

/** The most time that the release of a claim, or the delete of a leftover, may take. */
export const RELEASE_BOUND_MS = 10_000

/**
 * The keys of the claims that this clone wrote and did not delete yet, kept in
 * a file next to its file lock. A run holds the file lock when it takes a
 * claim, so a claim with a recorded key is the leftover of a run of this clone
 * that died. A key enters the list before its claim is written and leaves it
 * after the claim was deleted.
 */
export interface ClaimRecord {
    /** The keys. It throws when the record cannot be read: that counts as empty. */
    read(): Promise<string[]>
    /** Replaces the keys. */
    write(keys: readonly string[]): Promise<void>
}

/** The record in a file, one key per line. */
export function fileRecord(file: string): ClaimRecord {
    return {
        async read() {
            let text: string
            try {
                text = await readFile(file, 'utf8')
            } catch (error) {
                if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
                    return []
                }
                throw error
            }
            return text
                .split('\n')
                .map((line) => line.trim())
                .filter((line) => line !== '')
        },
        async write(keys) {
            if (keys.length === 0) {
                await rm(file, { force: true })
                return
            }
            await mkdir(dirname(file), { recursive: true })
            await writeFile(file, `${keys.join('\n')}\n`)
        }
    }
}

/** Where a deployment runs. */
export type Place = 'machine' | 'cloud'

/** An object of the claim folder, with its upload time when the storage gives it. */
export interface ClaimObject {
    readonly name: string
    /** The upload time of the object, in milliseconds, as the storage gives it. */
    readonly uploadedAt?: number
}

/** What the shared lock needs from the object storage: three calls, no read of a body. */
export interface ClaimStorage {
    /** The objects whose name starts with the prefix. */
    list(prefix: string): Promise<ClaimObject[]>
    /** Stores an object. */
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

/** The claim that the name of an object says, or `undefined` for another name. */
export function claimOf(name: string): Claim | undefined {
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
    return isCloudBuild(environment) ? 'cloud' : 'machine'
}

function limitOf(place: Place): number {
    return place === 'cloud' ? CLOUD_EXPIRES_AFTER_MS : MACHINE_EXPIRES_AFTER_MS
}

/** What taking the shared lock needs. */
export interface SharedLockOptions {
    readonly storage: ClaimStorage
    /** The storage for the release and the delete of a leftover, with a short budget of its own. By default `storage`. */
    readonly releaseStorage?: ClaimStorage
    readonly place: Place
    /** The local clock: used only when the storage gives no upload time. */
    readonly now: () => Date
    /** A new id for the claim of this run: letters and digits, a random one by default. */
    readonly id?: () => string
    /** Where a warning goes (a release that failed, a leftover claim that was deleted). */
    readonly warn: (text: string) => void
    /** The record of the claims of this clone. Only a caller that holds the file lock gives one. */
    readonly record?: ClaimRecord
    /** The bound of a release, in milliseconds. */
    readonly releaseBoundMs?: number
}

/** The shared lock that this run holds. */
export interface SharedLock {
    /** Takes the claim back, within a short bound. A failure only warns: the claim expires. */
    release(): Promise<void>
}

/**
 * The object storage cannot be reached, or refuses the token: the lock cannot
 * be taken. A command that must not depend on the storage (the revert) may go on.
 */
export class ClaimUnavailable extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'ClaimUnavailable'
    }
}

/** A refusal: plain words only, with no id, key or host, as the refusal of the file lock. */
function refusal(place: Place, since: number): Error {
    const where = place === 'cloud' ? 'at Cloudflare' : 'from a machine'
    return new Error(
        `another deployment of this target runs ${where} (since ${new Date(since).toISOString().slice(0, 19)}Z): wait for it to end`
    )
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

function unavailable(cause: unknown, options: SharedLockOptions): ClaimUnavailable {
    // The technical text goes to the log only, never into the result.
    options.warn(`the lock of the deployments: ${messageOf(cause)}`)
    const status =
        typeof cause === 'object' && cause !== null && 'status' in cause ? cause.status : undefined
    return new ClaimUnavailable(
        status === 401 || status === 403
            ? 'the lock of the deployments cannot be taken because the host refused the token of the deployment'
            : 'the lock of the deployments cannot be taken because the object storage cannot be reached'
    )
}

/** The promise, or a failure when it takes more than `ms`. */
async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error('it took too long'))
        }, ms)
    })
    try {
        return await Promise.race([work, late])
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Takes the shared lock of the deployments of a target. It throws when
 * another run holds a claim that is not expired, and a `ClaimUnavailable`
 * when the object storage cannot be reached or refuses the token (the run
 * stops: fail closed).
 */
export async function takeSharedLock(options: SharedLockOptions): Promise<SharedLock> {
    const { storage, warn } = options
    const releaser = options.releaseStorage ?? storage
    const bound = options.releaseBoundMs ?? RELEASE_BOUND_MS
    const record = options.record

    // The keys of the claims that this clone wrote and did not delete.
    let kept: string[] = []
    try {
        kept = (await record?.read()) ?? []
    } catch (error) {
        warn(`the record of the claims cannot be read and counts as empty (${messageOf(error)})`)
    }
    const save = async (): Promise<void> => {
        try {
            await record?.write(kept)
        } catch (error) {
            warn(
                `the record of the claims could not be written (${messageOf(error)}): a run that dies leaves its claim until it expires`
            )
        }
    }

    // The file lock is held by this run, so the runs of the recorded claims are dead.
    const stuck = new Set<string>()
    for (const key of [...kept]) {
        try {
            if (await bounded(releaser.remove(key), bound)) {
                warn('took over the claim of a deployment of this clone that stopped')
            }
            kept = kept.filter((item) => item !== key)
        } catch (error) {
            stuck.add(key)
            warn(
                `the claim of a deployment of this clone that stopped could not be deleted yet (${messageOf(error)})`
            )
        }
    }

    const start = options.now().getTime()
    const own: Claim = {
        startedAt: start,
        expiresAt: start + limitOf(options.place),
        place: options.place,
        id: (options.id ?? (() => randomUUID().replaceAll('-', '')))()
    }
    const key = claimKeyOf(own)
    const forget = async (): Promise<boolean> => {
        try {
            await bounded(releaser.remove(key), bound)
            kept = kept.filter((item) => item !== key)
            await save()
            return true
        } catch (error) {
            warn(`the claim of this run could not be deleted (${messageOf(error)}): it expires`)
            return false
        }
    }

    // The key is recorded before its claim is written: a run that is killed meanwhile leaves a known claim.
    kept = [...kept, key]
    await save()
    try {
        await storage.put(key, new Uint8Array([1]))
    } catch (error) {
        // The write may have reached the storage before it failed.
        await forget()
        throw unavailable(error, options)
    }
    let objects: ClaimObject[]
    try {
        objects = await storage.list(CLAIM_PREFIX)
    } catch (error) {
        await forget()
        throw unavailable(error, options)
    }

    // The storage clock: "now" is the upload time of the own claim just written.
    const uploaded = objects.find((object) => object.name === key)?.uploadedAt
    const now = uploaded ?? start
    let live: { place: Place; since: number } | undefined
    for (const object of objects) {
        const other =
            object.name === key || stuck.has(object.name) ? undefined : claimOf(object.name)
        if (other === undefined) {
            continue
        }
        const since =
            uploaded === undefined ? other.startedAt : (object.uploadedAt ?? other.startedAt)
        if (uploaded === undefined && other.expiresAt > now + limitOf(other.place)) {
            // An expiry that far ahead cannot be a real claim: ignored, not deleted.
            continue
        }
        const expired =
            uploaded === undefined || object.uploadedAt === undefined
                ? other.expiresAt <= now
                : now - object.uploadedAt >= limitOf(other.place)
        if (expired) {
            try {
                await bounded(releaser.remove(object.name), bound)
            } catch (error) {
                warn(`a claim that expired could not be deleted (${messageOf(error)})`)
            }
            continue
        }
        live ??= { place: other.place, since }
    }
    if (live !== undefined) {
        await forget()
        throw refusal(live.place, live.since)
    }
    return {
        async release() {
            await forget()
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
    /** The file next to the file lock where the keys of the claims are recorded. */
    recordFile: string,
    environment: Record<string, string | undefined> = process.env
): Promise<SharedLock> {
    return takeSharedLock({
        storage: r2Claims(access),
        // A request of the release runs 10 seconds at most, its pauses after a 429 included.
        releaseStorage: r2Claims({ ...access, budgetMs: RELEASE_BOUND_MS }),
        place: placeOf(environment),
        now: () => new Date(),
        warn: (text) => {
            console.warn(text)
        },
        record: fileRecord(recordFile)
    })
}
