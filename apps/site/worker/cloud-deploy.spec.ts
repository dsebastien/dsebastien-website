import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    commandWithin,
    restartVariables,
    deployInCloud,
    deployPlaceOf,
    isDeployHook,
    reasonForMachine,
    takeDeployHook,
    underDeployLocks,
    type CloudOutcome,
    type CloudRun,
    type DeployLocks
} from './cloud-deploy.ts'
import type { DeployResult } from './release.ts'
import { CLAIM_PREFIX } from './shared-lock.ts'

const HOOK_SECRET = 'invented-hook-id'
const HOOK = `https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/${HOOK_SECRET}`
const LIVE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const LATER = 'c'.repeat(40)
const MAIN = 'd'.repeat(40)
const OLDER = 'e'.repeat(40)
const MINUTE = 60_000

const record = (contentRevision: string, builtAt: string): unknown => ({
    contentRevision,
    siteRevision: MAIN,
    builtAt
})
const BEFORE = record(LIVE, '2027-01-01T00:00:00Z')
const AFTER = record(HEAD, '2027-01-01T01:00:00Z')

const claim = (place: 'cloud' | 'machine', id: string): string =>
    `${CLAIM_PREFIX}1-2-${place}-${id}`

interface Git {
    readonly code: number
    readonly stdout: string
    readonly stderr: string
}
const ok = (stdout = ''): Git => ({ code: 0, stdout, stderr: '' })
const fail = (stderr: string, stdout = ''): Git => ({ code: 1, stdout, stderr })

/** A world of fakes: the clock moves only in `wait()`. */
function world(
    options: {
        /** What `origin` has at `deploy/production`. `null`: it cannot be read. */
        production?: string | null | (() => string | null)
        push?: Git
        status?: number | (() => never)
        /** The record that the host gives, by the minutes since the start of the build. */
        live?: (minutes: number) => unknown
        /** The claims of the bucket, by the minutes since the start of the build. */
        claims?: (minutes: number) => string[]
        before?: unknown
        removals?: string[] | undefined | (() => never)
        guard?: () => Promise<string>
        hook?: string | undefined
        stopAt?: number
        /** The claims that are there before the build, beside an old one of the cloud. */
        existing?: string[]
        /** The withdrawn keys by the revision. */
        withdrawn?: (revision: string) => string[] | Error
        descends?: (head: string, revision: string) => boolean | undefined
    } = {}
) {
    let time = 0
    let started: number | undefined
    const events: string[] = []
    const lines: string[] = []
    const minutes = (): number => (started === undefined ? -1 : (time - started) / MINUTE)
    const run: CloudRun = {
        url: 'https://notes.example/',
        hook: 'hook' in options ? options.hook : HOOK,
        now: () => new Date(time),
        wait: (milliseconds) => {
            time += milliseconds
            return Promise.resolve()
        },
        log: (line) => {
            lines.push(line)
        },
        progress: {
            start: (step) => {
                events.push(`start ${step}`)
            },
            end: (step) => {
                events.push(`end ${step}`)
            },
            within: (_step, work) => work(),
            count: () => undefined,
            markTakedown: () => undefined,
            checkpoint: () => Promise.resolve(),
            stopRequested: () =>
                Promise.resolve(options.stopAt !== undefined && minutes() >= options.stopAt)
        },
        readRecord: () => {
            const value =
                started === undefined
                    ? 'before' in options
                        ? options.before
                        : BEFORE
                    : (options.live?.(minutes()) ?? BEFORE)
            return value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
        },
        guard: options.guard ?? (() => Promise.resolve(HEAD)),
        removalsBetween: () => {
            const { removals } = options
            if (typeof removals === 'function') {
                return Promise.reject(new Error('no history'))
            }
            return Promise.resolve('removals' in options ? removals : [])
        },
        descendsFromHead: (head, revision) =>
            Promise.resolve(
                options.descends === undefined ? false : options.descends(head, revision)
            ),
        withdrawnAt: (revision) => {
            const keys = options.withdrawn?.(revision) ?? []
            return keys instanceof Error ? Promise.reject(keys) : Promise.resolve(keys)
        },
        fetchStore: () => {
            events.push('fetch store')
            return Promise.resolve()
        },
        claims: {
            list: () => {
                events.push('list claims')
                const names =
                    started === undefined
                        ? [claim('cloud', 'old'), ...(options.existing ?? [])]
                        : [claim('cloud', 'old'), ...(options.claims?.(minutes()) ?? [])]
                return Promise.resolve(names.map((name) => ({ name })))
            }
        },
        shared: {
            take: () => {
                events.push('take claim')
                return Promise.resolve()
            },
            release: () => {
                events.push('release claim')
                return Promise.resolve()
            }
        },
        upload: () => {
            events.push('upload')
            return Promise.resolve({ attachments: 3, images: 1, variants: 4, warnings: ['one'] })
        },
        git: (args) => {
            const [command] = args
            if (command === 'rev-parse') {
                return Promise.resolve(ok(`${MAIN}\n`))
            }
            if (command === 'ls-remote') {
                const value =
                    typeof options.production === 'function'
                        ? options.production()
                        : options.production === undefined
                          ? OLDER
                          : options.production
                return Promise.resolve(
                    value === null ? fail('no network') : ok(`${value}\trefs/heads/x\n`)
                )
            }
            events.push(`git ${args.join(' ')}`)
            const result = options.push ?? ok('*\trefs/x\n')
            started = time
            return Promise.resolve(result)
        },
        post: (address) => {
            expect(address).toBe(HOOK)
            events.push('POST')
            started = time
            if (typeof options.status === 'function') {
                return new Promise(() => options.status).then(() => 0)
            }
            return Promise.resolve(options.status ?? 200)
        }
    }
    return { run, events, lines, minutes, at: () => time }
}

/** A `post` that throws an error with this code, as `fetch` does; its message holds the address. */
function throwing(run: CloudRun, events: string[], code: string): CloudRun {
    return {
        ...run,
        post: async (address) => {
            await run.post(address)
            events.push(code)
            throw Object.assign(new Error(`cannot reach ${address}`), { code })
        }
    }
}

function resultOf(outcome: CloudOutcome): DeployResult {
    if (outcome.kind !== 'cloud') {
        throw new Error(`the machine deploys: ${outcome.reason}`)
    }
    return outcome.result
}

/** A build that claims at once, and is live after `after` minutes. */
const builds = (after: number) => ({
    claims: (minutes: number) => (minutes < after ? [claim('cloud', 'new')] : []),
    live: (minutes: number) => (minutes < after ? BEFORE : AFTER)
})

const CLEAN_FLAGS = {
    takedown: false,
    dryRun: false,
    dist: false,
    switch: false,
    newContentStore: false
}
const CANONICAL = { host: 'notes.dsebastien.net', noindex: false }

describe('the switch of the cloud mode', () => {
    test('is off when the variable is absent or empty, on with cloud, else an error', () => {
        expect(deployPlaceOf({})).toBe('machine')
        expect(deployPlaceOf({ NOTES_DEPLOY_PLACE: '' })).toBe('machine')
        expect(deployPlaceOf({ NOTES_DEPLOY_PLACE: 'cloud' })).toBe('cloud')
        expect(() => deployPlaceOf({ NOTES_DEPLOY_PLACE: 'Cloud' })).toThrow('NOTES_DEPLOY_PLACE')
    })

    test('is off in a build at Cloudflare, which must not start a build', () => {
        expect(deployPlaceOf({ NOTES_DEPLOY_PLACE: 'cloud', WORKERS_CI: '1' })).toBe('machine')
    })

    test('takes the address of the hook out of the environment', () => {
        const environment: Record<string, string | undefined> = {
            NOTES_PRODUCTION_DEPLOY_HOOK: HOOK,
            PATH: 'x'
        }
        expect(takeDeployHook(environment)).toBe(HOOK)
        expect(environment).toEqual({ PATH: 'x' })
    })

    test('takes only an https address of cloudflare.com as the hook', () => {
        expect(isDeployHook(HOOK)).toBe(true)
        for (const address of [
            'http://api.cloudflare.com/x',
            'https://cloudflare.com.example/x',
            'https://examplecloudflare.com/x',
            'https://user:pass@api.cloudflare.com/x',
            'not an address'
        ]) {
            expect(isDeployHook(address)).toBe(false)
        }
    })
})

describe('the runs that the machine deploys, by their arguments and target', () => {
    test('is none for a plain run to the canonical host', () => {
        expect(reasonForMachine(CLEAN_FLAGS, CANONICAL)).toBeUndefined()
    })

    test.each([
        ['takedown', '--takedown'],
        ['dryRun', '--dry-run'],
        ['dist', '--dist'],
        ['switch', '--switch'],
        ['newContentStore', '--new-content-store']
    ])('is one with %s', (flag, word) => {
        expect(reasonForMachine({ ...CLEAN_FLAGS, [flag]: true }, CANONICAL)).toContain(word)
    })

    test('is one for another host or a noindex target', () => {
        expect(reasonForMachine(CLEAN_FLAGS, { ...CANONICAL, host: 'preview.example' })).toContain(
            'canonical'
        )
        expect(reasonForMachine(CLEAN_FLAGS, { ...CANONICAL, noindex: true })).toContain('noindex')
    })
})

describe('the runs that the machine deploys, by the content', () => {
    test.each([
        ['a removal lies ahead', { removals: ['remove a note'] }, 'takes notes away'],
        ['the copy does not know a revision', { removals: undefined }, 'cannot be told'],
        ['the history cannot be read', { removals: () => undefined as never }, 'cannot be told'],
        ['the live record cannot be read', { before: new Error('down') }, 'cannot be told'],
        ['the host has no record', { before: undefined }, 'cannot be told'],
        [
            'the copy is refused',
            { guard: () => Promise.reject(new Error('has changes')) },
            'cannot be told'
        ]
    ])('when %s', async (_name, options, words) => {
        const { run, events } = world(options)
        const outcome = await deployInCloud(run)
        expect(outcome).toMatchObject({ kind: 'machine', uploaded: 0 })
        expect(outcome.kind === 'machine' && outcome.reason).toContain(words)
        expect(outcome.kind === 'machine' && outcome.warning).toBeUndefined()
        expect(events).not.toContain('upload')
        expect(events).not.toContain('POST')
    })
})

describe('the start of the build', () => {
    test('uploads under the claim, releases it, lists the claims, then pushes and calls no hook', async () => {
        const { run, events } = world(builds(2))
        await deployInCloud(run)
        const push = `git push --porcelain origin ${MAIN}:refs/heads/deploy/production`
        expect(events.filter((event) => !event.startsWith('list')).slice(0, 7)).toEqual([
            'start check',
            'end check',
            'take claim',
            'upload',
            'release claim',
            'start live',
            push
        ])
        expect(events.indexOf('list claims')).toBeLessThan(events.indexOf(push))
        expect(events.indexOf('list claims')).toBeGreaterThan(events.indexOf('release claim'))
        expect(events).not.toContain('POST')
    })

    test('releases the claim when the upload fails, and starts nothing', async () => {
        const { run, events } = world()
        const failing = { ...run, upload: () => Promise.reject(new Error('refused')) }
        expect(deployInCloud(failing)).rejects.toThrow('refused')
        await Bun.sleep(0)
        expect(events).toContain('release claim')
        expect(events.join()).not.toContain('git push')
    })

    test('calls the hook one time, with no push, when the branch is at main', async () => {
        const { run, events } = world({ production: MAIN, ...builds(2) })
        expect(resultOf(await deployInCloud(run)).live).toBe(true)
        expect(events.filter((event) => event === 'POST')).toHaveLength(1)
        expect(events.join()).not.toContain('git push')
    })

    test('calls the hook when the push had nothing to push', async () => {
        const { run, events } = world({
            production: null,
            push: ok('To x\n=\trefs/x\t[up to date]\nDone\n'),
            ...builds(2)
        })
        await deployInCloud(run)
        expect(events.filter((event) => event === 'POST')).toHaveLength(1)
    })

    test.each([
        ['the address is missing', undefined],
        ['the address is not one of Cloudflare', `https://example.com/${HOOK_SECRET}`]
    ])('deploys nothing when %s', async (_name, hook) => {
        const { run, events, lines } = world({ hook })
        const failure = await deployInCloud(run).then(
            () => '',
            (error: unknown) => String(error)
        )
        expect(failure).toContain('NOTES_PRODUCTION_DEPLOY_HOOK')
        expect(failure + lines.join()).not.toContain(HOOK_SECRET)
        expect(events).not.toContain('upload')
    })
})

describe('a build that cannot start', () => {
    const machine = async (run: CloudRun): Promise<string> => {
        const outcome = await deployInCloud(run)
        expect(outcome).toMatchObject({ kind: 'machine', uploaded: 7 })
        expect(JSON.stringify(outcome)).not.toContain(HOOK_SECRET)
        return outcome.kind === 'machine' ? (outcome.warning ?? '') : ''
    }

    test.each([
        ['a refused push', fail('error: failed to push', '!\ta:b\t[rejected] (non-fast-forward)')],
        ['a branch that the remote refuses', fail('', '!\ta:b\t[remote rejected] (declined)')],
        ['no name of the host', fail("fatal: unable to access 'x': Could not resolve host: y")],
        ['no connection', fail('fatal: Failed to connect to y port 443: Connection refused')],
        ['a hook of the clone that refused', fail('error: failed to push some refs')]
    ])('is %s, and the machine deploys with a warning', async (_name, push) => {
        const { run, events } = world({ push })
        expect(await machine(run)).toContain('could not start')
        expect(events).not.toContain('POST')
    })

    test('is an error status of the hook', async () => {
        const { run, events } = world({ production: MAIN, status: 404 })
        expect(await machine(run)).toContain('404')
        expect(events.filter((event) => event === 'POST')).toHaveLength(1)
    })

    test.each(['ConnectionRefused', 'ENOTFOUND', 'FailedToOpenSocket'])(
        'is a connection to the hook that was never made (%s)',
        async (code) => {
            const { run, events, lines } = world({ production: MAIN })
            expect(await machine(throwing(run, events, code))).toContain('never made')
            expect(lines.join()).not.toContain(HOOK_SECRET)
        }
    )

    test.each(['TimeoutError', 'ECONNRESET', 'ConnectionClosed'])(
        'is not a request that may have arrived (%s): it waits, with one POST only',
        async (code) => {
            const { run, events, lines } = world({ production: MAIN, ...builds(3) })
            const result = resultOf(await deployInCloud(throwing(run, events, code)))
            expect(result).toMatchObject({ live: true, error: null })
            expect(events.filter((event) => event === 'POST')).toHaveLength(1)
            expect(lines.join() + JSON.stringify(result)).not.toContain(HOOK_SECRET)
        }
    )

    test('is not a push whose answer was lost when the branch is at main', async () => {
        let asked = 0
        const { run } = world({
            production: () => (asked++ === 0 ? OLDER : MAIN),
            push: fail('fatal: the remote end hung up unexpectedly'),
            ...builds(2)
        })
        expect(resultOf(await deployInCloud(run)).live).toBe(true)
    })

    test('waits after a lost push when the branch cannot be read', async () => {
        let asked = 0
        const { run } = world({
            production: () => (asked++ === 0 ? OLDER : null),
            push: fail('fatal: the remote end hung up unexpectedly'),
            ...builds(2)
        })
        expect(resultOf(await deployInCloud(run)).live).toBe(true)
    })
})

describe('the wait for the build', () => {
    test('gives the result of a deployment when the head is live', async () => {
        const { run, events } = world(builds(4))
        expect(resultOf(await deployInCloud(run))).toEqual({
            build: 'ok',
            deploy: 'ok',
            live: true,
            url: 'https://notes.example/',
            contentRevision: HEAD,
            uploaded: 7,
            deleted: 0,
            warnings: ['one'],
            error: null
        })
        expect(events.at(-1)).toBe('end live')
    })

    // Issue 232: the log of the build is at Cloudflare, so its record tells the count.
    test('warns when the release of the build comes near the limit of files', async () => {
        const live = (files: number) => (minutes: number) =>
            minutes < 5 ? BEFORE : { ...(AFTER as object), files }
        const near = world({ ...builds(5), live: live(90_000) })
        const { warnings } = resultOf(await deployInCloud(near.run))
        expect(warnings).toHaveLength(2)
        expect(warnings[1]).toContain('90000 files')
        const far = world({ ...builds(5), live: live(89_999) })
        expect(resultOf(await deployInCloud(far.run)).warnings).toEqual(['one'])
    })

    test('takes a descendant of the head, after a fetch of a revision that it lacks', async () => {
        let fetched = false
        const { run } = world({
            claims: () => [claim('cloud', 'new')],
            live: () => record(LATER, '2027-01-01T01:00:00Z'),
            descends: (head, revision) =>
                fetched ? head === HEAD && revision === LATER : undefined
        })
        const result = resultOf(
            await deployInCloud({
                ...run,
                fetchStore: () => {
                    fetched = true
                    return Promise.resolve()
                }
            })
        )
        expect(result).toMatchObject({ live: true, contentRevision: LATER })
    })

    test('takes the same content with a new time of build', async () => {
        const { run } = world({
            before: record(HEAD, '2027-01-01T00:00:00Z'),
            claims: () => [claim('cloud', 'new')],
            live: () => AFTER
        })
        expect(resultOf(await deployInCloud(run)).live).toBe(true)
    })

    test('does not take the record from before, nor one without the head', async () => {
        const { run, minutes } = world({
            before: record(HEAD, '2027-01-01T00:00:00Z'),
            claims: () => [claim('cloud', 'new')],
            live: (at) =>
                at < 5
                    ? record(HEAD, '2027-01-01T00:00:00Z')
                    : record(OLDER, '2027-01-01T01:00:00Z')
        })
        expect(resultOf(await deployInCloud(run)).live).toBe(false)
        expect(minutes()).toBeGreaterThanOrEqual(21)
    })

    test('goes on after a poll that fails', async () => {
        const { run } = world({
            claims: () => [claim('cloud', 'new')],
            live: (at) => (at < 3 ? new Error('down') : AFTER)
        })
        expect(resultOf(await deployInCloud(run)).live).toBe(true)
    })

    test('fails after 15 minutes with no new cloud claim: old and machine claims do not count', async () => {
        const { run, minutes, events } = world({ claims: () => [claim('machine', 'other')] })
        const result = resultOf(await deployInCloud(run))
        expect(minutes()).toBeGreaterThanOrEqual(15)
        expect(minutes()).toBeLessThan(16)
        expect(result).toMatchObject({ build: 'failed', deploy: 'failed', live: false })
        expect(result.error).toContain('builds of the Worker')
        expect(events).not.toContain('take claim again')
        expect(events.filter((event) => event === 'take claim')).toHaveLength(1)
    })

    test('fails 21 minutes after the claim was first seen', async () => {
        const { run, minutes } = world({
            claims: (at) => (at >= 10 ? [claim('cloud', 'new')] : [])
        })
        const result = resultOf(await deployInCloud(run))
        expect(minutes()).toBeGreaterThanOrEqual(31)
        expect(minutes()).toBeLessThan(32)
        expect(result.error).toContain('21 minutes')
    })

    test('fails 3 minutes after the claim left with no new release', async () => {
        const { run, minutes } = world({
            claims: (at) => (at < 3 ? [claim('cloud', 'new')] : [])
        })
        const result = resultOf(await deployInCloud(run))
        expect(minutes()).toBeGreaterThanOrEqual(6)
        expect(minutes()).toBeLessThan(7)
        expect(result).toMatchObject({ live: false })
        expect(result.error).toContain('builds of the Worker')
    })

    test('waits for a queued build after the claim of an earlier one left', async () => {
        const { run } = world({
            claims: (at) =>
                at < 3
                    ? [claim('cloud', 'earlier')]
                    : at >= 5 && at < 20
                      ? [claim('cloud', 'ours')]
                      : [],
            live: (at) => (at < 20 ? BEFORE : AFTER)
        })
        expect(resultOf(await deployInCloud(run))).toMatchObject({ live: true, error: null })
    })

    test('gives the claim of a queued build 21 minutes of its own', async () => {
        const { run, minutes } = world({
            claims: (at) =>
                at < 14 ? [claim('cloud', 'earlier')] : at >= 15 ? [claim('cloud', 'ours')] : []
        })
        const result = resultOf(await deployInCloud(run))
        expect(minutes()).toBeGreaterThanOrEqual(36)
        expect(minutes()).toBeLessThan(37)
        expect(result.error).toContain('21 minutes')
    })

    test('never waits more than 40 minutes from the start of the build', async () => {
        const { run, minutes } = world({
            claims: (at) =>
                Math.floor(at) % 2 === 0 ? [claim('cloud', `n${String(Math.floor(at))}`)] : []
        })
        const result = resultOf(await deployInCloud(run))
        expect(minutes()).toBeGreaterThanOrEqual(40)
        expect(minutes()).toBeLessThan(41)
        expect(result.error).toContain('40 minutes')
    })

    test('says that no build was seen, not that none started', async () => {
        const { run } = world()
        const { error } = resultOf(await deployInCloud(run))
        expect(error).toContain('no build was seen')
        expect(error).toContain('builds of the Worker')
    })

    test('ends the waiting only at a stop of the author', async () => {
        const { run, minutes, events } = world({
            claims: () => [claim('cloud', 'new')],
            stopAt: 2
        })
        const result = resultOf(await deployInCloud(run))
        expect(minutes()).toBeLessThan(2.1)
        expect(result).toMatchObject({ build: 'skipped', deploy: 'skipped', live: false })
        expect(result.error).toContain('goes on')
        expect(events.filter((event) => event === 'take claim')).toHaveLength(1)
    })

    test('never says the address of the hook, whatever fails', async () => {
        for (const options of [
            { production: MAIN },
            { production: MAIN, status: 500 },
            { production: MAIN, stopAt: 1 },
            { production: MAIN, claims: () => [claim('cloud', 'new')] }
        ]) {
            const { run, lines } = world(options)
            const outcome = await deployInCloud(run)
            expect(JSON.stringify(outcome) + lines.join()).not.toContain(HOOK_SECRET)
        }
    })
})

describe('a claim of a machine that stays in the storage', () => {
    test('keeps the build from a start that it would refuse: the machine deploys', async () => {
        const { run, events } = world({ existing: [claim('machine', 'mine')], ...builds(2) })
        const outcome = await deployInCloud(run)
        expect(outcome).toMatchObject({ kind: 'machine', uploaded: 7 })
        expect(outcome.kind === 'machine' && outcome.warning).toContain('claim of a machine')
        expect(events.join()).not.toContain('git push')
        expect(events).not.toContain('POST')
    })
})

describe('the files that the guards withdrew', () => {
    test.each([
        [
            'the copy withdraws a key that the live release does not',
            (r: string) => (r === HEAD ? ['k'] : [])
        ],
        ['the lists cannot be read', () => new Error('no list')]
    ])('deploys on the machine when %s', async (_name, withdrawn) => {
        const { run, events } = world({ withdrawn, ...builds(2) })
        expect(await deployInCloud(run)).toMatchObject({ kind: 'machine', uploaded: 0 })
        expect(events).not.toContain('upload')
    })

    test('builds at Cloudflare when the live release withdrew them already', async () => {
        const { run } = world({ withdrawn: () => ['k'], ...builds(2) })
        expect((await deployInCloud(run)).kind).toBe('cloud')
    })
})

describe('a host that answers with an older record for some seconds', () => {
    /** The host gives these records first, then what the world gives. */
    const answering = (run: CloudRun, answers: unknown[]): CloudRun => ({
        ...run,
        readRecord: () => (answers.length > 0 ? Promise.resolve(answers.shift()) : run.readRecord())
    })

    test('keeps the newest of the reads before the build', async () => {
        const stale = record(OLDER, '2026-12-01T00:00:00Z')
        const { run } = world({
            before: record(HEAD, '2027-01-01T00:00:00Z'),
            claims: () => [claim('cloud', 'new')],
            live: (at) =>
                at < 4 ? record(HEAD, '2027-01-01T00:00:00Z') : record(HEAD, '2027-01-01T01:00:00Z')
        })
        const result = resultOf(await deployInCloud(answering(run, [stale])))
        expect(result.live).toBe(true)
        const { run: again, minutes } = world({
            before: record(HEAD, '2027-01-01T00:00:00Z'),
            claims: () => [claim('cloud', 'new')],
            live: (at) =>
                at < 4 ? record(HEAD, '2027-01-01T00:00:00Z') : record(HEAD, '2027-01-01T01:00:00Z')
        })
        await deployInCloud(answering(again, [stale]))
        expect(minutes()).toBeGreaterThanOrEqual(4)
    })

    test('takes a success from 3 reads in a row only', async () => {
        let reads = 0
        const { run, minutes } = world({
            claims: () => [claim('cloud', 'new')],
            // One answer of the new release, then the old one again, until minute 4.
            live: (at) => (at >= 4 || reads++ === 0 ? AFTER : BEFORE)
        })
        expect(resultOf(await deployInCloud(run)).live).toBe(true)
        expect(minutes()).toBeGreaterThanOrEqual(4)
    })
})

describe('the restart after a pull', () => {
    const held = (events: string[]) => ({
        warning: undefined,
        parentHoldsClaim: false,
        restartEnvironment: { NOTES_DEPLOY_CLAIM_OF_RESTART: '1' },
        shared: {
            take: () => {
                events.push('take claim')
                return Promise.resolve()
            },
            release: () => Promise.resolve()
        }
    })

    test('gets the hook and the shared lock when the pulled code has the cloud mode', async () => {
        const events: string[] = []
        expect(await restartVariables(held(events), HOOK, true)).toEqual({
            NOTES_DEPLOY_CLAIM_OF_RESTART: '1',
            NOTES_PRODUCTION_DEPLOY_HOOK: HOOK
        })
        expect(events).toEqual([])
    })

    test('gets neither when the pulled code has no cloud mode: the parent takes the lock', async () => {
        const events: string[] = []
        expect(await restartVariables(held(events), HOOK, false)).toEqual({
            NOTES_DEPLOY_CLAIM_OF_RESTART: ''
        })
        expect(events).toEqual(['take claim'])
    })
})

describe('a command with a time limit', () => {
    const ROOT = fileURLToPath(new URL('../../..', import.meta.url))

    // The shape of a push with a hook: git, a shell, a program that holds the output.
    test('stops the whole tree, also when a child of it keeps the output open', async () => {
        await mkdir(join(ROOT, '.cache'), { recursive: true })
        const folder = await mkdtemp(join(ROOT, '.cache', 'cloud-tree-'))
        const late = join(folder, 'late').replaceAll('\\', '/')
        try {
            const start = Date.now()
            const answer = await commandWithin(
                ['git', '-c', `alias.slow=!sleep 15; echo late > '${late}'`, 'slow'],
                { env: process.env, milliseconds: 2000 }
            )
            expect(Date.now() - start).toBeLessThan(10_000)
            expect(answer.code).not.toBe(0)
            await Bun.sleep(Math.max(start + 17_000 - Date.now(), 0))
            expect(
                await stat(late).then(
                    () => 'written',
                    () => 'absent'
                )
            ).toBe('absent')
        } finally {
            await rm(folder, { recursive: true, force: true })
        }
    }, 40_000)

    test('gives the output and the code of a command that ends in time', async () => {
        const answer = await commandWithin([process.execPath, '-e', 'console.log("done")'], {
            env: process.env,
            milliseconds: 30_000
        })
        expect(answer).toMatchObject({ code: 0, stdout: 'done\n' })
    })
})

describe('the two locks', () => {
    const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
    const folders: string[] = []
    afterEach(async () => {
        await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })))
    })

    async function locks(more: Partial<DeployLocks> = {}) {
        await mkdir(join(ROOT, '.cache'), { recursive: true })
        const folder = await mkdtemp(join(ROOT, '.cache', 'cloud-locks-'))
        folders.push(folder)
        const events: string[] = []
        const options: DeployLocks = {
            file: join(folder, 'lock'),
            pid: process.pid,
            parentPid: -1,
            now: () => new Date(),
            isAlive: () => true,
            environment: {},
            cloud: false,
            restarts: false,
            takeShared: () => {
                events.push('claim')
                return Promise.resolve({
                    release: () => {
                        events.push('release')
                        return Promise.resolve()
                    }
                })
            },
            ...more
        }
        const locked = (): Promise<boolean> =>
            stat(options.file).then(
                () => true,
                () => false
            )
        return { options, events, locked }
    }

    test('takes both at once when the cloud mode is off', async () => {
        const { options, events, locked } = await locks()
        await underDeployLocks(options, async () => {
            expect(events).toEqual(['claim'])
            expect(await locked()).toBe(true)
        })
        expect(events).toEqual(['claim', 'release'])
        expect(await locked()).toBe(false)
    })

    test('keeps the file lock while the claim is released in the cloud mode', async () => {
        const { options, events, locked } = await locks({ cloud: true })
        await underDeployLocks(options, async ({ shared }) => {
            expect(events).toEqual([])
            await shared.take()
            await shared.take()
            await shared.release()
            expect(await locked()).toBe(true)
            expect(await readFile(options.file, 'utf8')).toContain(String(process.pid))
            await shared.take()
        })
        expect(events).toEqual(['claim', 'release', 'claim', 'release'])
    })

    test('leaves the claim to the restart of --from-main in the cloud mode', async () => {
        const parent = await locks({ cloud: true, restarts: true })
        let environment: Record<string, string> = {}
        await underDeployLocks(parent.options, async (held) => {
            environment = held.restartEnvironment
            const child = await locks({
                cloud: true,
                file: parent.options.file,
                parentPid: process.pid,
                environment
            })
            await underDeployLocks(child.options, async ({ shared, parentHoldsClaim }) => {
                expect(parentHoldsClaim).toBe(false)
                await shared.take()
            })
            expect(child.events).toEqual(['claim', 'release'])
            expect(await parent.locked()).toBe(true)
        })
        expect(parent.events).toEqual([])
    })

    test('knows a parent with older code, which holds the claim', async () => {
        const parent = await locks()
        await underDeployLocks(parent.options, async () => {
            const child = await locks({
                cloud: true,
                file: parent.options.file,
                parentPid: process.pid
            })
            await underDeployLocks(child.options, async ({ shared, parentHoldsClaim }) => {
                expect(parentHoldsClaim).toBe(true)
                await shared.take()
            })
            expect(child.events).toEqual([])
        })
    })
})
