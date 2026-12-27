import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { MAP_HEAD_FILE, mapHeadFrom, SITE_ORIGIN } from '@dsebastien-website/resolver'
import {
    analyticsVariable,
    buildHeapVariable,
    checkOutputAnalytics,
    checkOutputPolicy,
    deploymentRecordFrom,
    deployToken,
    headersFile,
    releaseImages,
    targetFrom,
    usedAttachmentKeys,
    withoutTokens,
    workerConfiguration,
    type DeployTarget
} from '../apps/site/worker/deployment.ts'
import {
    checkContentCopy,
    contentStoreHas,
    descendsFrom,
    inspectContentCopy,
    releaseAttachmentKeys,
    removalsBetween,
    removedAttachmentKeys,
    sealOfCopy,
    takedownStore,
    withdrawnAttachmentKeys,
    withoutNames
} from '../apps/site/worker/content-copy.ts'
import {
    copyUploadPorts,
    deployInCloud,
    deployPlaceOf,
    HOOK_VARIABLE,
    reasonForMachine,
    takeDeployHook,
    underDeployLocks,
    type Held
} from '../apps/site/worker/cloud-deploy.ts'
import {
    inheritedLockWarning,
    lockWarningFor,
    processIsAlive
} from '../apps/site/worker/deploy-lock.ts'
import { attachmentFolder, encodeVariants } from '../apps/site/worker/image-variants.ts'
import {
    DeployProgress,
    PageCounter,
    PublicOutput,
    progressOptionsOf
} from '../apps/site/worker/deploy-progress.ts'
import { r2Claims, r2State, r2Storage } from '../apps/site/worker/r2.ts'
import { sharedPreviewsFor } from '../apps/site/worker/shared-previews.ts'
import { placeOf, takeSharedLockFor } from '../apps/site/worker/shared-lock.ts'
import {
    LINK_PREVIEWS_USED,
    previewSettingsOf
} from '../apps/site/src/link-previews/build-previews.ts'
import { STORE_CATALOG_URL } from '../apps/site/src/site.ts'
import {
    deployRelease,
    LIVE_CHECKS,
    readHostRecord,
    recordOfHost,
    searchHostOf,
    RESULT_MARK,
    resultLine,
    stoppedResult,
    uploadAhead,
    type DeployResult
} from '../apps/site/worker/release.ts'

// The deployment of a release (issues 30 and 32, HOST-01, BUILD-07, PUB-42):
// it puts the output of a build on a host as one new Worker version. It runs
// on the machine that publishes (decision R76): the content build never runs
// in the public CI.
//
//     bun run deploy --target <file> --content-store <folder> --attachments <folder>
//                    [--takedown] [--from-main] [--dry-run] [--switch]
//                    [--new-content-store <host name>]
//     bun run deploy --target <file> --dist <folder> [--dry-run]
//
// `--target` names a private JSON file with the names of the host (see
// `DeployTarget` in `apps/site/worker/deployment.ts`): it is never in this
// repository. `--content-store` builds the site from the copy of the content
// store, after the attachments of the release went from `--attachments` to
// the object storage; `--dist` deploys an output that is built already, and
// touches no attachment. `--from-main` first brings this clone to the last
// `main` and runs the deployment with that code (the clone of the deploys).
// The logic is `deployRelease()` of `apps/site/worker/release.ts`; this file
// gives it the real steps. The token comes from
// `NOTES_DEPLOY_CLOUDFLARE_API_TOKEN`, else `CLOUDFLARE_API_TOKEN`; `--dry-run`
// checks the bundle with wrangler, reaches no host and needs no token. The
// last line of the standard output is the result (`resultLine()`).
// `--new-content-store` moves the host to another content store, whose copy
// does not know the live content revision (issue 127): the author gives the
// host name of the target again, and the tools never pass it.
// `--switch` is for the one first deployment of the real host (decision R85):
// IndexNow gets every URL of the sitemaps, whatever the old host listed. The
// tools never pass it. The URLs that IndexNow did not take wait in the object
// storage of the target (`-/deploy-state/indexnow-pending.json`, R195) for the
// next deployment, from any place. The URLs of the file of this machine that
// held them before (`.cache/deploy/<worker>/indexnow-pending.json`) join that
// list, then the file is removed.
// The previews of the link cards are shared in the same way
// (`-/deploy-state/link-previews.json`, R197): the build of any place starts
// with the cache of its clone joined with them, and once the release is live
// the object holds the previews that it uses, and no other. A dry run and
// `--dist` touch neither the object nor, for it, the cache of the clone.
// With `NOTES_DEPLOY_PLACE=cloud` (issue 290, R201) a plain deployment of the
// canonical host is built at Cloudflare: this run uploads the attachments,
// starts the build with a push of `main` to `deploy/production` or with the
// deploy hook (`NOTES_PRODUCTION_DEPLOY_HOOK`, a secret), and waits for it
// (`apps/site/worker/cloud-deploy.ts`).

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SITE = join(ROOT, 'apps', 'site')
const WRANGLER = join(SITE, 'node_modules', '.bin', 'wrangler')

/** The most time of one request for a shared state object, its pauses after a 429 included. */
const STATE_BUDGET_MS = 60_000

/** The most time of one request of the wait for a build at Cloudflare, and of its hook. */
const POLL_REQUEST_MS = 10_000
const HOOK_REQUEST_MS = 30_000

/** The most time of a git command that starts a build. */
const PUSH_MS = 120_000

/** The address of the deploy hook, a secret: it leaves the environment, so no child gets it. */
const HOOK = takeDeployHook(process.env)

/**
 * The progress of this deploy (issue 231): its events go to the output and
 * into the progress file of the device that `DEPLOY_PROGRESS_FILE` names. A
 * closed output (a reload of Obsidian) never stops the deploy.
 */
function safeWrite(text: string): void {
    try {
        process.stdout.write(text)
    } catch {
        // A closed pipe: the progress file goes on.
    }
}
process.stdout.on('error', () => undefined)
process.stderr.on('error', () => undefined)
const progress = new DeployProgress(
    progressOptionsOf(process.env, (line) => {
        safeWrite(`${line}\n`)
    })
)

/**
 * Where this run is. Others can read the log of a build at Cloudflare, so in
 * the cloud no line and no result names a note, a folder or a file of the
 * manifest: counts and commits only (issue 290).
 */
const PLACE = placeOf(process.env)

const OPTIONS = {
    'target': { type: 'string' },
    'content-store': { type: 'string' },
    'attachments': { type: 'string' },
    'dist': { type: 'string' },
    'takedown': { type: 'boolean', default: false },
    'from-main': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'switch': { type: 'boolean', default: false },
    'new-content-store': { type: 'string' }
} as const

async function isFolder(path: string): Promise<boolean> {
    return (await stat(path).catch(() => undefined))?.isDirectory() === true
}

async function run(
    command: string[],
    options: {
        cwd?: string
        environment?: Record<string, string>
        /** Sees each piece of the standard output of the command (the pages of a build). */
        onOutput?: (text: string) => void
        /** True when the output can name a note: a build at Cloudflare shows its public lines only (issue 290). */
        namesNotes?: boolean
        /** True when the author's stop request ends the command at once. */
        stoppable?: boolean
    } = {}
): Promise<void> {
    const child = Bun.spawn(command, {
        cwd: options.cwd ?? ROOT,
        // A step gets the token only when it names it: never the install or the build.
        env: { ...withoutTokens(process.env), ...options.environment },
        // The output goes through this process, so that a closed pipe never reaches the command.
        stdio: ['ignore', 'pipe', 'pipe']
    })
    const forward = async (stream: ReadableStream<Uint8Array>, error: boolean): Promise<void> => {
        const decoder = new TextDecoder()
        const reader = stream.getReader()
        const show = (text: string): void => {
            try {
                ;(error ? process.stderr : process.stdout).write(text)
            } catch {
                // A closed pipe.
            }
        }
        const shown =
            options.namesNotes === true && PLACE === 'cloud'
                ? new PublicOutput(error ? 'errors' : 'text')
                : undefined
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
            const text = decoder.decode(chunk.value, { stream: true })
            show(shown === undefined ? text : shown.add(text))
            // The errors never name a page: only the standard output is counted.
            if (!error) {
                options.onOutput?.(text)
            }
        }
        if (shown !== undefined) {
            show(shown.end())
            if (shown.hidden > 0) {
                show(
                    `${String(shown.hidden)} line(s) of the output of the build can name a note and are not shown: run the deployment on the machine to see them\n`
                )
            }
        }
    }
    const stop = { asked: false }
    const watch =
        options.stoppable === true
            ? setInterval(() => {
                  void progress.stopRequested().then(async (asked) => {
                      if (asked && !stop.asked) {
                          stop.asked = true
                          await stopTree(child.pid)
                      }
                  })
              }, 1000)
            : undefined
    const code = await Promise.all([
        forward(child.stdout, false),
        forward(child.stderr, true),
        child.exited
    ]).then((done) => done[2])
    clearInterval(watch)
    if (stop.asked) {
        await progress.checkpoint()
    }
    if (code !== 0) {
        throw new Error(`${command.join(' ')} ended with the code ${String(code)}`)
    }
}

/** Stops a command with the programs that it started. */
async function stopTree(pid: number): Promise<void> {
    const killer =
        process.platform === 'win32'
            ? Bun.spawn(['taskkill', '/pid', String(pid), '/T', '/F'], {
                  env: process.env,
                  stdio: ['ignore', 'ignore', 'ignore']
              })
            : Bun.spawn(['pkill', '-TERM', '-P', String(pid)], {
                  env: process.env,
                  stdio: ['ignore', 'ignore', 'ignore']
              })
    await killer.exited
    if (process.platform !== 'win32') {
        process.kill(pid, 'SIGTERM')
    }
}

/** The output of a git command in a folder, without its end of line. */
async function git(folder: string, ...command: string[]): Promise<string> {
    const child = Bun.spawn(['git', '-C', folder, ...command], {
        env: process.env,
        stdio: ['ignore', 'pipe', 'inherit']
    })
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    if (code !== 0) {
        throw new Error(`git ${command.join(' ')} ended with the code ${String(code)} in ${folder}`)
    }
    return text.trimEnd()
}

/** True when the arguments ask for a takedown: also when they cannot be read, a takedown counts. */
const TAKEDOWN = Bun.argv.slice(2).includes('--takedown')

/** The result of a run that stopped before its first step. */
function stopped(error: unknown, target?: DeployTarget): DeployResult {
    return stoppedResult(error, target === undefined ? '' : `https://${target.host}/`, TAKEDOWN)
}

/**
 * The revision that the live release of the host was built from (R104): the
 * lower bound of the seal of a copy with no mark. `undefined` when the host
 * has no release of a content store, or when its record cannot be read (the
 * run then refuses at its check of the live release).
 */
async function liveSourceOf(url: string): Promise<string | undefined> {
    try {
        const record = deploymentRecordFrom(await readHostRecord(url))
        return record?.builtFrom ?? record?.contentRevision ?? undefined
    } catch {
        return undefined
    }
}

/** The lock of the deployments of a target in this clone. */
function lockFileOf(target: DeployTarget): string {
    return join(ROOT, '.cache', 'deploy', target.worker, 'lock')
}

/** Prints the result as the last line, and gives the exit code. */
function finish(result: DeployResult): number {
    safeWrite(`${resultLine(result)}\n`)
    return result.error === null ? 0 : 1
}

/**
 * `--from-main`: brings the clone of the deploys to the last `main`, then
 * runs the deployment again without the flag, so that the new code runs. A
 * clone with changes or on another branch stops it.
 */
async function fromMain(
    args: readonly string[],
    target: DeployTarget,
    held: Held
): Promise<number> {
    const changes = await git(ROOT, 'status', '--porcelain')
    if (changes !== '') {
        throw new Error(
            `the clone of the deploys has changes; it must be a clean clone of main:\n${changes}`
        )
    }
    const branch = await git(ROOT, 'rev-parse', '--abbrev-ref', 'HEAD')
    if (branch !== 'main') {
        throw new Error(`the clone of the deploys is on the branch ${branch}, not on main`)
    }
    await run(['git', 'fetch', '--quiet', 'origin'])
    await run(['git', 'pull', '--ff-only'])
    const head = await git(ROOT, 'rev-parse', 'HEAD')
    const main = await git(ROOT, 'rev-parse', 'refs/remotes/origin/main')
    if (head !== main) {
        throw new Error(
            `the clone of the deploys is at ${head} after the pull, not at origin/main (${main})`
        )
    }
    await run(['bun', 'install', '--frozen-lockfile'])
    const child = Bun.spawn(
        ['bun', join(ROOT, 'scripts', 'deploy.ts'), ...args.filter((arg) => arg !== '--from-main')],
        {
            cwd: ROOT,
            // The restart is this deployment: it alone gets the hook.
            env: {
                ...process.env,
                ...lockWarningFor(held.warning),
                ...held.restartEnvironment,
                ...(HOOK === undefined ? {} : { [HOOK_VARIABLE]: HOOK })
            },
            stdio: ['inherit', 'pipe', 'inherit']
        }
    )
    // The output goes on as it comes; a run that ends with no result gets one.
    let last = ''
    let pending = ''
    const decoder = new TextDecoder()
    const take = (text: string): void => {
        const lines = `${pending}${text}`.split('\n')
        pending = lines.pop() ?? ''
        last = lines.filter((line) => line.trim() !== '').at(-1) ?? last
    }
    const reader = child.stdout.getReader()
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        try {
            process.stdout.write(chunk.value)
        } catch {
            // A closed pipe: the inner deploy writes its progress file itself.
        }
        take(decoder.decode(chunk.value, { stream: true }))
    }
    take(`${decoder.decode()}\n`)
    const code = await child.exited
    if (!last.startsWith(`${RESULT_MARK} `)) {
        return finish(
            stopped(
                new Error(`the deployment ended with the code ${String(code)} and no result`),
                target
            )
        )
    }
    return code
}

interface DeployValues {
    'content-store'?: string | undefined
    'attachments'?: string | undefined
    'dist'?: string | undefined
    'takedown': boolean
    'dry-run': boolean
    'switch': boolean
    'new-content-store'?: string | undefined
    'target': string
}

function say(line: string): void {
    safeWrite(`${line}\n`)
}

/** A fetch of one request with a time limit: a poll never hangs. */
function bounded(url: string | URL, init: RequestInit): Promise<Response> {
    return fetch(url, { ...init, signal: AbortSignal.timeout(POLL_REQUEST_MS) })
}

/**
 * The deployment in the cloud mode (issue 290): the build at Cloudflare, or
 * the machine when the release needs it or the build could not start.
 */
async function cloudDeploy(
    target: DeployTarget,
    values: DeployValues,
    held: Held
): Promise<DeployResult> {
    const onMachine = async (reason: string): Promise<DeployResult> => {
        say(`cloud mode: this machine deploys, because ${reason}`)
        await held.shared.take()
        return await deploy(target, values)
    }
    const reason = held.parentHoldsClaim
        ? 'the clone of the deploys was older than the cloud mode when this deployment started'
        : reasonForMachine(
              {
                  takedown: values.takedown,
                  dryRun: values['dry-run'],
                  dist: values.dist !== undefined,
                  switch: values.switch,
                  newContentStore: values['new-content-store'] !== undefined
              },
              target
          )
    if (reason !== undefined) {
        return await onMachine(reason)
    }
    const token = deployToken(process.env)
    const store = values['content-store']
    const attachments = values.attachments
    if (token === undefined || store === undefined || attachments === undefined) {
        return await onMachine('an argument or the token is missing')
    }
    const url = `https://${target.host}/`
    const access = { accountId: target.accountId, bucket: target.bucket, token }
    const copy = resolve(store)
    const ports = copyUploadPorts(copy, process.env, () => recordOfHost(url, bounded))
    await progress.begin(false)
    const outcome = await deployInCloud({
        url,
        hook: HOOK,
        now: () => new Date(),
        wait: (milliseconds) => Bun.sleep(milliseconds),
        log: say,
        progress,
        readRecord: () => readHostRecord(url, bounded),
        guard: ports.guard,
        removalsBetween: (from, to) => removalsBetween(copy, from, to),
        descendsFromHead: (head, revision) => descendsFrom(copy, head, revision),
        fetchStore: () => inspectContentCopy(copy),
        claims: r2Claims({ ...access, budgetMs: POLL_REQUEST_MS, fetch: bounded }),
        shared: held.shared,
        upload: () =>
            uploadAhead({
                ...ports,
                storage: r2Storage(access),
                attachments: attachmentFolder(resolve(attachments)),
                encode: encodeVariants,
                now: () => new Date(),
                progress,
                log: say
            }),
        git: async (args) => {
            const child = Bun.spawn(['git', '-C', ROOT, ...args], {
                env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
                stdio: ['ignore', 'pipe', 'pipe'],
                timeout: PUSH_MS
            })
            const [stdout, stderr, code] = await Promise.all([
                new Response(child.stdout).text(),
                new Response(child.stderr).text(),
                child.exited
            ])
            return { code, stdout, stderr }
        },
        post: async (address) => {
            const response = await fetch(address, {
                method: 'POST',
                redirect: 'manual',
                signal: AbortSignal.timeout(HOOK_REQUEST_MS)
            })
            await response.body?.cancel()
            return response.status
        }
    })
    if (outcome.kind === 'cloud') {
        return outcome.result
    }
    const result = await onMachine(outcome.reason)
    return {
        ...result,
        uploaded: outcome.uploaded + result.uploaded,
        warnings: [
            ...new Set([
                ...(outcome.warning === undefined ? [] : [outcome.warning]),
                ...outcome.warnings,
                ...result.warnings
            ])
        ]
    }
}

async function deploy(target: DeployTarget, values: DeployValues): Promise<DeployResult> {
    try {
        await progress.begin(values.takedown)
        const dryRun = values['dry-run']
        const move = values['new-content-store']
        if (move !== undefined) {
            // The host stays out of the message: the author types it, and never copies it.
            if (move !== target.host) {
                throw new Error(
                    `--new-content-store does not match the host of the target file ${values.target}`
                )
            }
            if (values.dist !== undefined) {
                throw new Error('--dist cannot move the host to another content store')
            }
            if (values.takedown) {
                throw new Error('a takedown cannot move the host to another content store')
            }
        }
        if (values.switch) {
            // The switch is the first deployment of the real host, with its content.
            if (target.noindex || target.host !== new URL(SITE_ORIGIN).host) {
                throw new Error('--switch is only for the canonical host, not marked noindex')
            }
            if (values.dist !== undefined || values.takedown) {
                throw new Error('--switch needs --content-store, and no takedown')
            }
        }
        if ((values['content-store'] === undefined) === (values.dist === undefined)) {
            throw new Error('give one of --content-store <folder> and --dist <folder>')
        }
        const token = deployToken(process.env)
        if (!dryRun && token === undefined) {
            throw new Error(
                'NOTES_DEPLOY_CLOUDFLARE_API_TOKEN and CLOUDFLARE_API_TOKEN are not set'
            )
        }
        const store =
            values['content-store'] === undefined ? undefined : resolve(values['content-store'])
        if (store !== undefined && !(await isFolder(store))) {
            throw new Error(`${store} is not a folder`)
        }
        const attachments =
            values.attachments === undefined ? undefined : resolve(values.attachments)
        if (store !== undefined && attachments === undefined && !dryRun) {
            throw new Error('--attachments <folder> is required with --content-store')
        }
        if (attachments !== undefined && !(await isFolder(attachments))) {
            throw new Error(`${attachments} is not a folder`)
        }
        if (values.takedown && store === undefined) {
            throw new Error('--takedown needs --content-store')
        }
        const url = `https://${target.host}/`
        const folder = join(ROOT, '.cache', 'deploy', target.worker)
        // The warnings of the store catalog of the build (issue 56).
        const catalogReport = join(folder, 'store-catalog-warnings.txt')
        // The notes whose page the build left out: their properties cannot be read (issue 224).
        const brokenReport = join(folder, 'broken-notes.txt')
        // The record names this commit, so the keys and the build come from it.
        // The fetch comes first (a fetch that fails refuses with no deletion);
        // a copy that cannot be built is refused inside the run, after the
        // withdrawn files left when that is safe (review round 3 of issue 120).
        const inspected = store === undefined ? undefined : await inspectContentCopy(store, PLACE)
        // The seal of the state (R104, rules 10 and 11). A copy with no mark
        // takes the revision that the live release was built from as its
        // lower bound; a move to another content store has none.
        const floor =
            store === undefined || dryRun || move !== undefined
                ? undefined
                : await liveSourceOf(url)
        const seal =
            store === undefined
                ? {}
                : await withoutNames(PLACE, 'the seal of the content store', () =>
                      sealOfCopy(store, process.env, floor, PLACE)
                  )
        // A takedown on a state that is not sealed never waits: it builds the
        // trusted sealed state without the notes that the last commit lacks,
        // so its pages leave and no change of another pusher goes live. Every
        // other deploy of such a state is refused as a copy that cannot be built.
        const fromSealed =
            values.takedown && inspected?.refusal === undefined && seal.refusal !== undefined
                ? seal.trusted
                : undefined
        const copy =
            inspected === undefined ||
            inspected.refusal !== undefined ||
            seal.refusal === undefined ||
            fromSealed !== undefined
                ? inspected
                : { ...inspected, refusal: seal.refusal }
        const buildStore =
            store === undefined || fromSealed === undefined ? store : join(folder, 'takedown-store')
        // When the content store of the takedown cannot be written, the run
        // still deletes the withdrawn files and the files of every takedown,
        // then stops: its keys cannot be read (review of R104).
        let unbuilt: Error | undefined
        if (store !== undefined && fromSealed !== undefined && buildStore !== undefined) {
            try {
                const { removed } = await withoutNames(PLACE, 'the sealed state', () =>
                    takedownStore(store, fromSealed, buildStore)
                )
                process.stdout.write(
                    `the state of the content store is not sealed: the takedown builds the sealed state ${fromSealed} without ${String(removed.length)} file(s) that the last commit lacks\n`
                )
            } catch (failure) {
                unbuilt = new Error(
                    `the content store of the takedown cannot be written from the sealed state ${fromSealed}: ${failure instanceof Error ? failure.message : String(failure)}`
                )
            }
        }
        const contentRevision = copy?.head ?? null
        // The files that the guards withdrew are read first: when a later
        // read of the copy fails, the run still deletes them before it stops
        // (issue 120, decision of the author R78, after R45). The keys of the
        // release and the history are read inside the run. On a state that
        // is not sealed they come from the trusted sealed state only, never
        // from the last commit (R104): none when there is no such state.
        const withdrawnKeys =
            store === undefined
                ? []
                : await withoutNames(PLACE, 'the list of the withdrawn files', async () =>
                      seal.refusal === undefined
                          ? await withdrawnAttachmentKeys(store)
                          : seal.trusted === undefined
                            ? []
                            : await withdrawnAttachmentKeys(store, seal.trusted)
                  )
        // The link previews that the places share (R197), also for a noindex target.
        const previewsUsed = join(folder, 'link-previews-used.txt')
        const previews = sharedPreviewsFor({ dryRun, token, contentStore: store }, (secret) => ({
            storage: r2State({
                accountId: target.accountId,
                bucket: target.bucket,
                token: secret,
                budgetMs: STATE_BUDGET_MS
            }),
            // The folder that the build reads: it runs in the folder of the site.
            cache: previewSettingsOf({ ...process.env, LINK_PREVIEWS: 'fetch' }, SITE).cache,
            used: previewsUsed,
            place: PLACE,
            now: () => new Date(),
            log: (line) => {
                process.stdout.write(`${line}\n`)
            }
        }))
        const result = await deployRelease({
            progress,
            ...(previews === undefined ? {} : { previews }),
            url,
            contentRevision,
            siteRevision: await git(ROOT, 'rev-parse', 'HEAD'),
            now: () => new Date(),
            usedKeys: () =>
                unbuilt !== undefined
                    ? Promise.reject(unbuilt)
                    : buildStore === undefined
                      ? Promise.resolve([])
                      : withoutNames(PLACE, 'the manifest of the copy', () =>
                            usedAttachmentKeys(buildStore)
                        ),
            // The variants of the images (issue 87): made here, from the attachment folder.
            images: () =>
                buildStore === undefined
                    ? Promise.resolve([])
                    : withoutNames(PLACE, 'the images of the release', () =>
                          releaseImages(buildStore)
                      ),
            encode: encodeVariants,
            // The files of the takedowns and of the forced removals leave at once (issue 120).
            ...(store === undefined
                ? {}
                : {
                      removedKeys: (live: string | null) =>
                          withoutNames(PLACE, 'the history of the copy', () =>
                              removedAttachmentKeys(store, live)
                          )
                  }),
            withdrawnKeys,
            ...(copy?.refusal === undefined ? {} : { copyRefusal: copy.refusal }),
            ...(copy === undefined ? {} : { copyAtMain: copy.atMain }),
            // A dry run reaches no host. `--dist` has no manifest: the
            // storage must not be cleaned by it.
            ...(dryRun || token === undefined || store === undefined
                ? {}
                : {
                      storage: r2Storage({
                          accountId: target.accountId,
                          bucket: target.bucket,
                          token
                      })
                  }),
            attachments: attachmentFolder(attachments),
            // A build at Cloudflare has no attachment folder: its messages say what to run (R196).
            place: PLACE,
            takedown: values.takedown,
            ...(store === undefined || fromSealed === undefined
                ? {}
                : {
                      builtFrom: fromSealed,
                      builtFromDescendsFrom: (revision: string) =>
                          descendsFrom(store, revision, fromSealed)
                  }),
            newContentStore: move !== undefined,
            dryRun,
            ...(store === undefined
                ? {}
                : {
                      descendsFrom: (revision: string) => descendsFrom(store, revision),
                      releaseKeys: (revision: string) =>
                          withoutNames(PLACE, 'the manifest of a release', () =>
                              releaseAttachmentKeys(store, revision)
                          ),
                      removalsBetween: (from: string, to: string) =>
                          withoutNames(PLACE, 'the history of the copy', () =>
                              removalsBetween(store, from, to)
                          ),
                      contentStoreHas: (revision: string) => contentStoreHas(store, revision),
                      beforeDeploy: async () => {
                          // No fetch: the copy must still be what the build read.
                          if ((await checkContentCopy(store, false, PLACE)) !== contentRevision) {
                              throw new Error(
                                  'the copy of the content store moved during the build'
                              )
                          }
                      }
                  }),
            headers: headersFile(target),
            build: async () => {
                if (store === undefined) {
                    // A built output keeps the analytics of its build: they
                    // must be the ones of the target (AN-01).
                    const dist = resolve(values.dist ?? '')
                    const refusal = await checkOutputAnalytics(dist, target)
                    if (refusal !== undefined) {
                        throw new Error(refusal)
                    }
                    return dist
                }
                // The ads read the live store catalog, unless STORE_CATALOG names
                // another source (BUILD-06, CAT-01).
                // Its warnings go into the result line.
                const catalog = process.env['STORE_CATALOG']
                await mkdir(folder, { recursive: true })
                await writeFile(catalogReport, '')
                await writeFile(brokenReport, '')
                const pagesFile = join(folder, 'build-pages.txt')
                const before = Number(await readFile(pagesFile, 'utf8').catch(() => '0'))
                const counter = new PageCounter()
                await run(['bun', 'run', 'build:site'], {
                    namesNotes: true,
                    stoppable: true,
                    onOutput: (text) => {
                        const pages = counter.add(text)
                        // The total is the count of the last build, until this one passes it.
                        progress.count(
                            'build',
                            pages,
                            Number.isSafeInteger(before) && before > 0
                                ? Math.max(before, pages)
                                : undefined
                        )
                    },
                    environment: {
                        CONTENT_STORE: buildStore ?? store,
                        STORE_CATALOG:
                            catalog === undefined || catalog === '' ? STORE_CATALOG_URL : catalog,
                        STORE_CATALOG_REPORT: catalogReport,
                        BROKEN_NOTES_REPORT: brokenReport,
                        // The previews of the link cards: the cache, and a fetch of
                        // what it lacks (CARD-06, issue 86).
                        LINK_PREVIEWS: 'fetch',
                        [LINK_PREVIEWS_USED]: previews === undefined ? '' : previewsUsed,
                        // The analytics of the target, or none (AN-01).
                        ...analyticsVariable(target),
                        // A heap limit of Node that a full content store needs (issue 209).
                        ...buildHeapVariable(process.env)
                    }
                })
                const pages = counter.end()
                if (pages > 0) {
                    await writeFile(pagesFile, `${String(pages)}\n`)
                }
                return join(SITE, 'dist')
            },
            buildWarnings: async () =>
                [
                    ...(await readFile(catalogReport, 'utf8').catch(() => '')).split('\n'),
                    ...(await readFile(brokenReport, 'utf8').catch(() => '')).split('\n')
                ].filter((line) => line !== ''),
            deploy: async (dist) => {
                // A new output has the policy of its pages (SEC-01, issue 79):
                // the fallback of the Worker is for a rollback only.
                const policy = await checkOutputPolicy(dist)
                if (policy !== undefined) {
                    throw new Error(policy)
                }
                await mkdir(folder, { recursive: true })
                const configuration = join(folder, 'wrangler.json')
                const main = join(SITE, 'worker', 'worker.ts')
                // The count of the parts of the map goes to the Worker (issue 121).
                const head = mapHeadFrom(
                    JSON.parse(await readFile(join(dist, MAP_HEAD_FILE), 'utf8')) as unknown
                )
                const worker = workerConfiguration(target, { main, dist }, head.parts)
                await writeFile(configuration, `${JSON.stringify(worker, null, 4)}\n`)
                await run(
                    [
                        WRANGLER,
                        'deploy',
                        '--config',
                        configuration,
                        ...(dryRun ? ['--dry-run', '--outdir', join(folder, 'bundle')] : [])
                    ],
                    token === undefined ? {} : { environment: { CLOUDFLARE_API_TOKEN: token } }
                )
            },
            ...(dryRun || token === undefined
                ? {}
                : {
                      live: { ...LIVE_CHECKS, read: () => readHostRecord(url) },
                      // IndexNow only from the canonical host, never noindex (issue 54).
                      search: searchHostOf(target, undefined, {
                          storage: r2State({
                              accountId: target.accountId,
                              bucket: target.bucket,
                              token,
                              budgetMs: STATE_BUDGET_MS
                          }),
                          file: join(folder, 'indexnow-pending.json')
                      }),
                      atSwitch: values.switch
                  }),
            wait: (milliseconds) => Bun.sleep(milliseconds),
            log: (line) => {
                process.stdout.write(`${line}\n`)
            }
        })
        if (fromSealed !== undefined && buildStore !== undefined) {
            await rm(buildStore, { recursive: true, force: true })
        }
        return {
            ...result,
            warnings: [
                ...result.warnings,
                ...(dryRun ? ['a dry run: nothing went to the host'] : []),
                ...(store === undefined && !dryRun
                    ? ['--dist: the attachment storage was not touched']
                    : [])
            ]
        }
    } catch (error) {
        return stopped(error, target)
    }
}

async function main(): Promise<number> {
    const args = Bun.argv.slice(2)
    let values: ReturnType<
        typeof parseArgs<{ args: string[]; options: typeof OPTIONS; strict: true }>
    >['values']
    try {
        values = parseArgs({ args, options: OPTIONS, strict: true }).values
    } catch (error) {
        return finish(stopped(error))
    }
    // The host is known as soon as the target file can be read.
    let target: DeployTarget
    try {
        if (values.target === undefined) {
            throw new Error('--target <file> is required')
        }
        target = targetFrom(JSON.parse(await readFile(resolve(values.target), 'utf8')))
    } catch (error) {
        return finish(stopped(error))
    }
    try {
        const cloud = deployPlaceOf(process.env) === 'cloud'
        const token = deployToken(process.env)
        const shared =
            values['dry-run'] || token === undefined
                ? undefined
                : { accountId: target.accountId, bucket: target.bucket, token }
        const file = lockFileOf(target)
        const inherited = inheritedLockWarning(process.env)
        const locks = {
            file,
            pid: process.pid,
            parentPid: process.ppid,
            now: () => new Date(),
            isAlive: processIsAlive,
            environment: process.env,
            cloud,
            restarts: values['from-main'],
            // A failed claim, or a storage that cannot be reached, stops the run.
            takeShared:
                shared === undefined
                    ? undefined
                    : () => takeSharedLockFor(shared, join(dirname(file), 'claim')),
            ...(inherited === undefined ? {} : { inheritedWarning: inherited })
        }
        return await underDeployLocks(locks, async (held) => {
            const { warning } = held
            if (warning !== undefined) {
                console.warn(warning)
            }
            if (values['from-main']) {
                try {
                    return await fromMain(args, target, held)
                } catch (error) {
                    return finish(stopped(error, target))
                }
            }
            const given = { ...values, target: values.target ?? '' }
            let result: DeployResult
            try {
                result = cloud
                    ? await cloudDeploy(target, given, held)
                    : await deploy(target, given)
            } catch (error) {
                result = stopped(error, target)
            }
            const shown =
                warning === undefined
                    ? result
                    : { ...result, warnings: [warning, ...result.warnings] }
            await progress.finish(shown.error === null, { ...shown })
            return finish(shown)
        })
    } catch (error) {
        // The lock is held by another run.
        return finish(stopped(error, target))
    }
}

process.exitCode = await main()
