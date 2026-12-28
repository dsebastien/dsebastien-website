import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { checkContentCopy, checkCopyForUpload, withdrawnAttachmentKeys } from './content-copy.ts'
import { lockHeldBy, takeDeployLock } from './deploy-lock.ts'
import {
    deploymentRecordFrom,
    fileCountWarning,
    releaseImages,
    usedAttachmentKeys,
    type DeploymentRecord
} from './deployment.ts'
import {
    LIVE_CHECKS,
    type AheadResult,
    type AheadRun,
    type DeployResult,
    type RunProgress
} from './release.ts'
import {
    CLAIM_PREFIX,
    claimOf,
    placeOf,
    type ClaimStorage,
    type SharedLock
} from './shared-lock.ts'

// The cloud mode of the deployment (issue 290, R201): the command on the
// machine of the author uploads what a build at Cloudflare cannot (it has no
// attachment folder), starts that build, waits, and gives the result of a
// deployment. The build runs `scripts/deploy.ts` again, at Cloudflare. The
// time, the network, git and the storage are ports, so the specs use fakes.
//
// The address of the deploy hook is a secret: no line, error, result, argument
// or environment of a child holds it. So no text of a failed call is shown.

export const PLACE_VARIABLE = 'NOTES_DEPLOY_PLACE'
export const HOOK_VARIABLE = 'NOTES_PRODUCTION_DEPLOY_HOOK'

/** The branch whose push starts the build of the production Worker. */
export const PRODUCTION_BRANCH = 'deploy/production'

/** The most time until the claim of a new build shows. */
export const BUILD_START_LIMIT_MS = 15 * 60_000

/** The most time of a build from the moment that its claim is first seen. */
export const BUILD_LIMIT_MS = 21 * 60_000

/**
 * How long the polls go on after the claim of a build left with nothing live.
 * That claim can be of an earlier build: a queued one clones and installs
 * before its own claim.
 */
export const CLAIM_GONE_MS = 3 * 60_000

/** The most time of the whole wait, from the start of the build. */
export const BUILD_BOUND_MS = 40 * 60_000

/** The reads in a row that must agree: after a switch, both releases answer for some seconds. */
const READS = LIVE_CHECKS.inARow

/** The pause between two polls. A stop request is read each second of it. */
export const POLL_MS = 12_000

const LOOK = 'look at the builds of the Worker in the Cloudflare dashboard'

/** Errors of `fetch` that say that no connection was made, so no request left. */
const NEVER_CONNECTED = new Set([
    'ConnectionRefused',
    'ECONNREFUSED',
    'ENOTFOUND',
    'FailedToOpenSocket'
])

/** What git or ssh say when no connection was made. */
const GIT_NEVER_CONNECTED =
    /Could not resolve host|Failed to connect to|Couldn't connect to|ssh: connect to host/u

/**
 * Where the deployment builds: `cloud` when `NOTES_DEPLOY_PLACE` says so,
 * `machine` when it is absent or empty, and always in a build at Cloudflare.
 */
export function deployPlaceOf(
    environment: Readonly<Record<string, string | undefined>>
): 'machine' | 'cloud' {
    const value = environment[PLACE_VARIABLE] ?? ''
    if (placeOf(environment) === 'cloud' || value === '') {
        return 'machine'
    }
    if (value !== 'cloud') {
        throw new Error(`${PLACE_VARIABLE} must be "cloud" or empty, so nothing is deployed`)
    }
    return 'cloud'
}

/** The address of the deploy hook, taken out of the environment, so that no later child gets it. */
export function takeDeployHook(
    environment: Record<string, string | undefined>
): string | undefined {
    const hook = environment[HOOK_VARIABLE]
    delete environment['NOTES_PRODUCTION_DEPLOY_HOOK']
    return hook
}

/** True for an https address of cloudflare.com with no user name. */
export function isDeployHook(address: string): boolean {
    const url = URL.parse(address)
    return (
        url?.protocol === 'https:' &&
        url.username === '' &&
        url.password === '' &&
        (url.hostname === 'cloudflare.com' || url.hostname.endsWith('.cloudflare.com'))
    )
}

export interface DeployFlags {
    readonly takedown: boolean
    readonly dryRun: boolean
    readonly dist: boolean
    readonly switch: boolean
    readonly newContentStore: boolean
}

/** Why the machine deploys a run in the cloud mode, from its arguments and target; `undefined` when the cloud can. */
export function reasonForMachine(
    flags: DeployFlags,
    target: { readonly host: string; readonly noindex: boolean }
): string | undefined {
    const words: readonly (readonly [boolean, string])[] = [
        [flags.takedown, '--takedown'],
        [flags.dryRun, '--dry-run'],
        [flags.dist, '--dist'],
        [flags.switch, '--switch'],
        [flags.newContentStore, '--new-content-store']
    ]
    const given = words.find(([set]) => set)
    if (given !== undefined) {
        return `${given[1]} is given`
    }
    if (target.host !== new URL(SITE_ORIGIN).host) {
        return 'the target is not the canonical host'
    }
    return target.noindex ? 'the target is marked noindex' : undefined
}

/**
 * The reads of the copy of the content store for an upload ahead of a build
 * (`uploadAhead()`), for `bun run variants` and the cloud mode. `guard` must
 * run before `unmoved`.
 */
export function copyUploadPorts(
    store: string,
    environment: Readonly<Record<string, string | undefined>>,
    liveRecord: () => Promise<Parameters<typeof checkCopyForUpload>[2]>
): Pick<AheadRun, 'unmoved' | 'withdrawnKeys' | 'usedKeys' | 'images'> & {
    /** The checks of the copy. It gives the commit of the copy. */
    readonly guard: () => Promise<string>
} {
    let head: string | undefined
    return {
        guard: async () => {
            head = await checkCopyForUpload(store, environment, await liveRecord())
            return head
        },
        unmoved: async () => {
            if ((await checkContentCopy(store, false)) !== head) {
                throw new Error('the copy of the content store moved: run the command again')
            }
        },
        withdrawnKeys: () => withdrawnAttachmentKeys(store),
        usedKeys: () => usedAttachmentKeys(store),
        images: () => releaseImages(store)
    }
}

/** The shared lock of a run, which it can let go and take again. Both calls can come twice. */
export interface SharedHold {
    take(): Promise<void>
    release(): Promise<void>
}

export interface DeployLocks {
    /** The file of the lock of the machine. */
    readonly file: string
    readonly pid: number
    readonly parentPid: number
    readonly now: () => Date
    readonly isAlive: (pid: number) => boolean
    readonly environment: Readonly<Record<string, string | undefined>>
    /** True in the cloud mode: the task takes the shared lock when it needs it. */
    readonly cloud: boolean
    /** True for a run that only restarts itself after a pull (`--from-main`). */
    readonly restarts: boolean
    /** Takes the shared lock. `undefined` for a run that takes none. */
    readonly takeShared: (() => Promise<SharedLock>) | undefined
    /** The warning of a lock that the parent took over. */
    readonly inheritedWarning?: string
}

export interface Held {
    readonly warning: string | undefined
    readonly shared: SharedHold
    /** True in a restart whose parent holds the shared lock itself (code from before the cloud mode). */
    readonly parentHoldsClaim: boolean
    /** The variables that the restart of `--from-main` needs. */
    readonly restartEnvironment: Record<string, string>
}

/** Set for a restart whose parent left the shared lock to it. */
const CLAIM_OF_RESTART = 'NOTES_DEPLOY_CLAIM_OF_RESTART'

/**
 * Runs the task under the lock of the deployments of the target: one at a
 * time per target on this machine. The restart of `--from-main` runs under the
 * lock of its parent, with its claim. After the file lock, a run that changes
 * the host takes the shared lock too (issue 290, R191). In the cloud mode the
 * build takes the shared lock, so the run takes it only around its own writes,
 * and a parent leaves it to its restart. The file lock stays until the end.
 */
export async function underDeployLocks<T>(
    options: DeployLocks,
    task: (held: Held) => Promise<T>
): Promise<T> {
    let claim: SharedLock | undefined
    const hold = (take: DeployLocks['takeShared']): SharedHold => ({
        async take() {
            claim ??= await take?.()
        },
        async release() {
            const held = claim
            claim = undefined
            await held?.release()
        }
    })
    const inherited = await lockHeldBy(options.file, options.parentPid)
    const parentHoldsClaim = inherited && options.environment[CLAIM_OF_RESTART] !== '1'
    const shared = hold(parentHoldsClaim ? undefined : options.takeShared)
    const leaves = options.cloud && options.restarts
    const run = async (warning: string | undefined): Promise<T> => {
        try {
            if (!options.cloud) {
                await shared.take()
            }
            return await task({
                warning,
                shared,
                parentHoldsClaim,
                restartEnvironment: { [CLAIM_OF_RESTART]: leaves ? '1' : '' }
            })
        } finally {
            await shared.release()
        }
    }
    if (inherited) {
        return await run(options.inheritedWarning)
    }
    const lock = await takeDeployLock(options.file, options)
    try {
        return await run(lock.warning)
    } finally {
        await lock.release()
    }
}

/**
 * The variables of the restart of `--from-main`, once the clone is at the
 * pulled code. Code with no cloud mode takes no shared lock in a restart, and
 * would give the hook to the programs that it starts: this run takes the lock
 * itself then, and gives no hook.
 */
export async function restartVariables(
    held: Held,
    hook: string | undefined,
    pulledHasCloudMode: boolean
): Promise<Record<string, string>> {
    if (!pulledHasCloudMode) {
        await held.shared.take()
        return { [CLAIM_OF_RESTART]: '' }
    }
    return { ...held.restartEnvironment, ...(hook === undefined ? {} : { [HOOK_VARIABLE]: hook }) }
}

/** Stops a command with the programs that it started. */
export async function stopTree(pid: number): Promise<void> {
    const windows = process.platform === 'win32'
    const killer = Bun.spawn(
        windows
            ? ['taskkill', '/pid', String(pid), '/T', '/F']
            : ['pkill', '-TERM', '-P', String(pid)],
        { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] }
    )
    await killer.exited
    if (!windows) {
        try {
            process.kill(pid, 'SIGTERM')
        } catch {
            // It ended already.
        }
    }
}

/**
 * Runs a command with a time limit on all of it. A program that it started
 * can keep its output open (a git hook), so at the limit its tree is stopped
 * and the read of its output ends. The code is then not 0.
 */
export async function commandWithin(
    command: string[],
    options: {
        readonly env: Record<string, string | undefined>
        readonly milliseconds: number
    }
): Promise<GitAnswer> {
    const child = Bun.spawn(command, { env: options.env, stdio: ['ignore', 'pipe', 'pipe'] })
    const readers = [child.stdout.getReader(), child.stderr.getReader()] as const
    const textOf = async (reader: (typeof readers)[number]): Promise<string> => {
        const decoder = new TextDecoder()
        let text = ''
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
            text += decoder.decode(chunk.value, { stream: true })
        }
        return text + decoder.decode()
    }
    let stopping: Promise<unknown> | undefined
    const timer = setTimeout(() => {
        stopping = stopTree(child.pid).then(async () => {
            child.kill('SIGKILL')
            await Promise.all(readers.map((reader) => reader.cancel()))
        })
    }, options.milliseconds)
    const [stdout, stderr, code] = await Promise.all([
        textOf(readers[0]),
        textOf(readers[1]),
        child.exited
    ])
    clearTimeout(timer)
    await stopping
    return { code: stopping !== undefined && code === 0 ? 1 : code, stdout, stderr }
}

export interface GitAnswer {
    readonly code: number
    readonly stdout: string
    readonly stderr: string
}

export interface CloudRun {
    /** The address of the site, with its slash at the end. */
    readonly url: string
    /** The address of the deploy hook: a secret. */
    readonly hook: string | undefined
    readonly now: () => Date
    readonly wait: (milliseconds: number) => Promise<void>
    readonly log: (line: string) => void
    readonly progress: RunProgress & { stopRequested(): Promise<boolean> }
    /** The deployment record that the host gives now (bounded), `undefined` for none. */
    readonly readRecord: () => Promise<unknown>
    /** The checks of the copy of the content store; it gives its commit (`copyUploadPorts()`). */
    readonly guard: () => Promise<string>
    readonly removalsBetween: (from: string, to: string) => Promise<string[] | undefined>
    /** The keys that the guards withdrew at this revision of the copy (`withdrawn.json`). */
    readonly withdrawnAt: (revision: string) => Promise<readonly string[]>
    /** True when `head` is `revision` or one of its ancestors; `undefined` or a failure when the copy cannot say. */
    readonly descendsFromHead: (head: string, revision: string) => Promise<boolean | undefined>
    readonly fetchStore: () => Promise<unknown>
    readonly claims: Pick<ClaimStorage, 'list'>
    readonly shared: SharedHold
    /** `uploadAhead()` of this copy. */
    readonly upload: () => Promise<AheadResult>
    /** git in the clone of the deploys, with a time limit. */
    readonly git: (args: readonly string[]) => Promise<GitAnswer>
    /** One POST to the address; it gives the status. It throws when there is no answer. */
    readonly post: (address: string) => Promise<number>
}

export type CloudOutcome =
    | {
          readonly kind: 'machine'
          /** Why the machine deploys, in plain words. */
          readonly reason: string
          /** For the result, when the build could not start. */
          readonly warning?: string
          /** The files that this run uploaded already. */
          readonly uploaded: number
          readonly warnings: readonly string[]
      }
    | { readonly kind: 'cloud'; readonly result: DeployResult }

/** Why the build did not start, or `undefined` when it started or may have. */
async function startBuild(run: CloudRun, hook: string): Promise<string | undefined> {
    const main = (await run.git(['rev-parse', 'refs/remotes/origin/main'])).stdout.trim()
    const ref = `refs/heads/${PRODUCTION_BRANCH}`
    const production = async (): Promise<string | undefined> => {
        const answer = await run.git(['ls-remote', 'origin', ref])
        return answer.code === 0 ? (answer.stdout.split('\t')[0] ?? '').trim() : undefined
    }
    if ((await production()) !== main) {
        // A fast-forward or nothing: never a force, and never around a git hook.
        const push = await run.git(['push', '--porcelain', 'origin', `${main}:${ref}`])
        const upToDate = push.code === 0 && /^=\t/mu.test(push.stdout)
        if (!upToDate) {
            if (push.code === 0) {
                run.log(`pushed main to ${PRODUCTION_BRANCH}: the build starts at Cloudflare`)
                return undefined
            }
            if (/^!\t/mu.test(push.stdout)) {
                return `the push to ${PRODUCTION_BRANCH} was refused`
            }
            if (GIT_NEVER_CONNECTED.test(push.stderr)) {
                return 'the remote of the clone could not be reached'
            }
            // The answer can be lost after the branch moved.
            const now = await production()
            return now === undefined || now === main
                ? undefined
                : `the push to ${PRODUCTION_BRANCH} failed`
        }
    }
    let status: number
    try {
        status = await run.post(hook)
    } catch (error) {
        // The error is never shown: it can hold the address.
        const code =
            typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
        if (typeof code === 'string' && NEVER_CONNECTED.has(code)) {
            return 'the connection to the deploy hook was never made'
        }
        run.log('the deploy hook gave no answer: the build may run, so this run waits for it')
        return undefined
    }
    if (status < 200 || status >= 300) {
        return `the deploy hook answered with the status ${String(status)}`
    }
    run.log('called the deploy hook: the build starts at Cloudflare')
    return undefined
}

interface Ahead {
    readonly head: string
    readonly builtAt: string
    /** The names of the claims that were there before the build. */
    readonly claims: ReadonlySet<string>
    readonly uploaded: number
    readonly warnings: readonly string[]
}

/** The record that the host gives now, or `undefined` for none or a failed read. */
async function recordNow(run: CloudRun): Promise<DeploymentRecord | undefined> {
    return deploymentRecordFrom(await run.readRecord().catch(() => undefined))
}

/**
 * The live record before the build: the newest of some reads, as a host can
 * answer with the release before for some seconds. It throws when one read
 * fails or gives no record.
 */
async function liveBefore(run: CloudRun): Promise<DeploymentRecord> {
    let newest: DeploymentRecord | undefined
    for (let read = 1; read <= READS; read += 1) {
        const record = deploymentRecordFrom(await run.readRecord())
        if (record === undefined) {
            throw new Error('no record of the live release')
        }
        // The times have one form, so their order is the order of the texts.
        newest = newest === undefined || record.builtAt > newest.builtAt ? record : newest
        if (read < READS) {
            await run.wait(LIVE_CHECKS.pause)
        }
    }
    if (newest === undefined) {
        throw new Error('no record of the live release')
    }
    return newest
}

/** Waits for the release of the build, within its limits. */
async function waitForBuild(run: CloudRun, ahead: Ahead): Promise<DeployResult> {
    const result = (
        build: DeployResult['build'],
        error: string | null,
        revision: string = ahead.head,
        warnings: readonly string[] = ahead.warnings
    ): DeployResult => ({
        build,
        deploy: build,
        live: build === 'ok',
        url: run.url,
        contentRevision: revision,
        uploaded: ahead.uploaded,
        deleted: 0,
        warnings,
        error
    })
    const holdsHead = async (revision: string): Promise<boolean> => {
        if (revision === ahead.head) {
            return true
        }
        const ask = (): Promise<boolean | undefined> =>
            run.descendsFromHead(ahead.head, revision).catch(() => undefined)
        const known = await ask()
        if (known !== undefined) {
            return known
        }
        // Another device pushed it: the copy does not know it yet.
        await run.fetchStore().catch(() => undefined)
        return (await ask()) === true
    }
    /** The content revision and the files of the release of the build, when the host gives it now. */
    const released = async (): Promise<{ revision: string; files?: number } | undefined> => {
        const record = await recordNow(run)
        const revision = record?.contentRevision ?? undefined
        return record !== undefined &&
            revision !== undefined &&
            record.builtAt !== ahead.builtAt &&
            (await holdsHead(revision))
            ? { revision, ...(record.files === undefined ? {} : { files: record.files }) }
            : undefined
    }
    const start = run.now().getTime()
    /** The claims of builds seen so far. */
    const builds = new Set<string>()
    /** When the newest of them was first seen. */
    let seen: number | undefined
    let gone: number | undefined
    for (;;) {
        let release = await released()
        for (let read = 1; read < READS && release !== undefined; read += 1) {
            await run.wait(LIVE_CHECKS.pause)
            release = await released()
        }
        if (release !== undefined) {
            // The warnings of the build stay in its log at Cloudflare: this one comes from its record.
            const warning = fileCountWarning(release.files)
            return result(
                'ok',
                null,
                release.revision,
                warning === undefined ? ahead.warnings : [...ahead.warnings, warning]
            )
        }
        const claims = await run.claims.list(CLAIM_PREFIX).catch(() => undefined)
        const now = run.now().getTime()
        if (claims !== undefined) {
            const building = claims
                .map(({ name }) => name)
                .filter((name) => !ahead.claims.has(name) && claimOf(name)?.place === 'cloud')
            if (building.length > 0) {
                // A new claim, also a queued build after an earlier one, has its own time.
                if (building.some((name) => !builds.has(name))) {
                    seen = now
                }
                for (const name of building) {
                    builds.add(name)
                }
                gone = undefined
            } else if (seen !== undefined) {
                gone ??= now
            }
        }
        if (seen === undefined && now - start >= BUILD_START_LIMIT_MS) {
            return result(
                'failed',
                `no build was seen at Cloudflare in 15 minutes, and the new version is not online (a build can have started and failed): ${LOOK}`
            )
        }
        if (now - start >= BUILD_BOUND_MS) {
            return result(
                'failed',
                `the new version is not online 40 minutes after the start of the build at Cloudflare: ${LOOK}`
            )
        }
        if (gone !== undefined && now - gone >= CLAIM_GONE_MS) {
            return result(
                'failed',
                `the build at Cloudflare ended and the new version is not online: ${LOOK}`
            )
        }
        if (gone === undefined && seen !== undefined && now - seen >= BUILD_LIMIT_MS) {
            return result(
                'failed',
                `the new version is not online 21 minutes after the build at Cloudflare started: ${LOOK}`
            )
        }
        for (let slept = 0; slept < POLL_MS; slept += 1000) {
            if (await run.progress.stopRequested()) {
                return result(
                    'skipped',
                    `the author stopped the waiting only: the build at Cloudflare goes on and can still put the new version online (${LOOK})`
                )
            }
            await run.wait(1000)
        }
    }
}

/**
 * The deployment of a release in the cloud mode. It gives the result of the
 * build, or says that the machine deploys: before anything, when the content
 * needs it, or after the upload, when the build could not start. It throws
 * when a step before the start fails. Nothing after a start deploys from the
 * machine.
 */
export async function deployInCloud(run: CloudRun): Promise<CloudOutcome> {
    const machine = (reason: string): CloudOutcome => ({
        kind: 'machine',
        reason,
        uploaded: 0,
        warnings: []
    })
    const { progress } = run
    progress.start('check')
    let head: string
    let builtAt: string
    try {
        const live = await liveBefore(run)
        if (live.contentRevision === null) {
            throw new Error('no live content revision')
        }
        head = await run.guard()
        const removals = await run.removalsBetween(live.contentRevision, head)
        if (removals === undefined) {
            throw new Error('the copy lacks a revision')
        }
        if (removals.length > 0) {
            return machine('the release takes notes away, which counts as a takedown')
        }
        // A withdrawn file is public until a deployment deletes it: never wait for a build.
        const before = new Set(await run.withdrawnAt(live.builtFrom ?? live.contentRevision))
        if ((await run.withdrawnAt(head)).some((key) => !before.has(key))) {
            return machine('the guards withdrew a file since the live release')
        }
        builtAt = live.builtAt
    } catch {
        // The deployment on the machine gives the cause, and deletes what must leave.
        return machine('whether the release takes notes or files away cannot be told')
    }
    const { hook } = run
    if (hook === undefined || !isDeployHook(hook)) {
        throw new Error(
            `${HOOK_VARIABLE} must be an https address of cloudflare.com in the cloud mode, so nothing is deployed`
        )
    }
    progress.end('check')
    await run.shared.take()
    let ahead: AheadResult
    try {
        ahead = await run.upload()
    } finally {
        // The build takes the shared lock, and stops when it finds another claim.
        await run.shared.release()
    }
    const uploaded = ahead.attachments + ahead.variants
    const claims = await run.claims.list(CLAIM_PREFIX)
    await progress.checkpoint()
    if (claims.some(({ name }) => claimOf(name)?.place === 'machine')) {
        // The build would refuse it: a release of the claim of this run that failed, or another machine.
        return {
            kind: 'machine',
            reason: 'a claim of a machine is in the object storage, which a build refuses',
            warning:
                'a claim of a machine was still in the object storage, so no build started at Cloudflare and this machine deployed',
            uploaded,
            warnings: ahead.warnings
        }
    }
    // A step that never stops by force: a stop ends the waiting, with a result.
    progress.start('live')
    const failure = await startBuild(run, hook)
    if (failure !== undefined) {
        return {
            kind: 'machine',
            reason: `the build at Cloudflare could not start: ${failure}`,
            warning: `the build at Cloudflare could not start (${failure}), so this machine deployed`,
            uploaded,
            warnings: ahead.warnings
        }
    }
    const result = await waitForBuild(run, {
        head,
        builtAt,
        claims: new Set(claims.map((claim) => claim.name)),
        uploaded,
        warnings: ahead.warnings
    })
    if (result.error === null) {
        progress.end('live')
    }
    return { kind: 'cloud', result }
}
