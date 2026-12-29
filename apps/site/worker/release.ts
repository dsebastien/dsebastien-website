import { createHash } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StepId } from '@dsebastien-website/deploy-progress'
import { MAX_ATTACHMENT_SIZE } from '../../plugin/src/publishing/attachments.ts'
import {
    DEPLOYMENT_RECORD_FILE,
    imageKeyOf,
    isAttachmentKey,
    MAX_VARIANT_PIXELS,
    SITE_ORIGIN,
    EncoderUnavailableError,
    TooManyPixelsError,
    VARIANT_GENERATION,
    variantGenerationOf,
    variantKey,
    variantKeysOf
} from '@dsebastien-website/resolver'
import type { AttachmentStorage } from '../../plugin/src/publishing/ports.ts'
import {
    checkOutput,
    ASSETS_IGNORE,
    checkOutputLimits,
    fileCountWarning,
    hostedFiles,
    deploymentRecordFrom,
    HOST_LIMITS,
    type DeploymentRecord,
    type HostLimits,
    type ReleaseBuild,
    type ReleaseImage
} from './deployment.ts'
import { isClaimName, type Place } from './shared-lock.ts'
import {
    changedUrls,
    INDEXNOW_ENDPOINT,
    indexNowBatches,
    sitemapDates,
    type IndexNowBatch
} from '../src/indexnow.ts'
import type { ReleaseRevisions } from '../src/build-environment.ts'
import { locsOf, SITEMAP_INDEX_PATH } from '../src/sitemaps.ts'

// The run of a deployment (issue 32, BUILD-07, BUILD-08, STORE-08, PUB-42):
//
// 1. the forced files leave the object storage at once (issue 120): the
//    files that the guards withdrew, and the files of the notes of a
//    takedown or of a forced removal that the new release does not use;
// 2. the attachments: each key that the release uses and that the object
//    storage lacks goes up from the attachment folder of the machine; a key
//    in neither place stops the run before the build; then, but in a
//    takedown, each variant of an image of the release that the storage
//    lacks is made from the file of the folder and goes up (issue 87, R92):
//    the storage is the cache of the variants, so an image is encoded one
//    time, and a variant that cannot be made is a warning;
// 3. the build, then its deployment record and its headers file, then the
//    limits of the host;
// 4. the deployment (one new Worker version, one switch);
// 5. the host is read until it gives the record of this build: live;
// 6. the search engines (issue 54): the live `robots.txt` is compared with
//    the build output (AI-06), and IndexNow gets the URLs of the sitemaps
//    that are new, changed or removed since the live sitemaps, which are
//    read right before the deployment (IDX-35);
// 7. the object storage loses each key that neither the new release nor
//    the release before it uses, so one revert keeps its files.
//
// A failure deletes no other file than the ones of step 1 (decision F4 of
// the author on issue 120). The steps that reach a host are ports: the
// command line (`scripts/deploy.ts`) gives the real ones, the tests give
// fakes.
//
// A variant of an image is a file derived from it (issue 87, R92): every
// step reads a name of the storage as the key of its image (`imageKeyOf()`),
// so a variant leaves and stays with its image; the cleanup also keeps it
// only in a generation that a kept release names. A step that deletes by
// key, without a list of the storage, deletes the variants of the key too
// (`withVariants()`). A variant never blocks a deployment, and a takedown
// makes none.

/** The files of the attachment folder of the machine, by their keys. */
export interface AttachmentFolder {
    exists(key: string): Promise<boolean>
    /** The number of bytes of the file of the key, from the file system: no byte is read. */
    size(key: string): Promise<number>
    read(key: string): Promise<Uint8Array>
}

/** The deployment record that the host gives, read a bounded number of times. */
export interface LiveRecord {
    /** Reads the record that the host gives now. */
    readonly read: () => Promise<unknown>
    /** How many times it reads the host at most. */
    readonly checks: number
    /** The pause between two reads, in milliseconds. */
    readonly pause: number
    /**
     * How many reads in a row must give the record. After a switch, the old
     * and the new release answer in turn for some seconds.
     */
    readonly inARow: number
}

/** The checks of the host after a deployment or a revert: 30 reads, 1 second apart, 3 in a row. */
export const LIVE_CHECKS = { checks: 30, pause: 1000, inARow: 3 } as const

/**
 * The keys of the notes that the history of the copy took away (issue 120,
 * review round 2). A removal that the live release does not hold yet beats
 * every release: its files leave at once, unless the new release uses them
 * (business rule 16). A removal that the live release holds follows the
 * kept rule: its files leave when neither the new release nor the live
 * release uses them, so a later note that uses such a file openly keeps it.
 */
export interface RemovedKeys {
    /** The keys of the removals that the live release does not hold. */
    readonly notLive: readonly string[]
    /** The keys of the removals that the live release holds. */
    readonly inLive: readonly string[]
    /** What the read of the history warns about (a file that is no entry), for the result. */
    readonly warnings?: readonly string[]
}

/** What a run of a deployment takes. */
/**
 * What a deployment tells of its steps and asks about a stop (issue 231).
 * `scripts/deploy.ts` gives a `DeployProgress`; a run with none tells nothing.
 */
export interface RunProgress {
    start(step: StepId, total?: number): void
    end(step: StepId): void
    /** Runs the work as a step inside the open one, which ends and starts again around it. */
    within<T>(step: StepId, work: () => Promise<T>, total?: number): Promise<T>
    count(step: StepId, done: number, total?: number): void
    /** A point where the deployment can stop safely: it throws when the author asked. */
    checkpoint(): Promise<void>
    /** The deployment holds a takedown that its arguments did not say: it never stops. */
    markTakedown(): void
}

export interface DeployRun {
    /** The steps, the counts and the stop request (issue 231). */
    readonly progress?: RunProgress
    /** The address of the site on the host, with its slash at the end. */
    readonly url: string
    /** The commit of the copy of the content store that the build reads. `null` for `--dist`. */
    readonly contentRevision: string | null
    /** The commit of the code of the site. */
    readonly siteRevision: string
    /** The clock, for the time of the build. */
    readonly now: () => Date
    /**
     * The keys of the attachments that the release uses, or the read of
     * them. A read that throws stops the run after the withdrawn files left.
     */
    readonly usedKeys: readonly string[] | (() => Promise<readonly string[]>)
    /**
     * The keys of the attachments of the notes that a takedown or a forced
     * removal took away, in the whole history of the copy (issue 120), apart
     * by whether the live release of this content revision (`null`: none)
     * holds the removal. A read that throws fails closed (decision of the
     * author of 2026-11-26): every file that the new release does not use
     * leaves at once, as on a first deployment, with a warning that names
     * the cause, and the run goes on.
     */
    readonly removedKeys?: (live: string | null) => Promise<RemovedKeys>
    /**
     * Why the copy cannot be built (it has changes, it is behind its content
     * store), found after the fetch (review round 3). The run deletes the
     * withdrawn files when that is safe, then refuses with it.
     */
    readonly copyRefusal?: string
    /** True when the commit of the copy is the `main` of the content store, after the fetch. */
    readonly copyAtMain?: boolean
    /**
     * The keys that the guards withdrew (`withdrawn.json` of the copy, decision of the author R78, after R45,
     * issue 120): they leave the object storage at once, also when the
     * release uses them (unless the copy does not know the live revision),
     * and are never uploaded.
     */
    readonly withdrawnKeys?: readonly string[]
    /**
     * The keys that a release of this content revision uses, from the copy,
     * or `undefined` when the copy cannot read that revision. The cleanup
     * keeps them for the release before (issue 120). Without it, no
     * revision can be read.
     */
    readonly releaseKeys?: (revision: string) => Promise<readonly string[] | undefined>
    /**
     * The subjects of the commits after `from` up to `to` in the copy that
     * deleted a manifest entry (a takedown, a forced removal, any other
     * commit; issue 120), read from their content. When one lies between the
     * live release and this one, the run counts as a takedown. `undefined`
     * when the copy cannot say.
     */
    readonly removalsBetween?: (from: string, to: string) => Promise<string[] | undefined>
    /** The object storage of the host. Without it (a dry run), no attachment moves. */
    readonly storage?: AttachmentStorage
    /** The attachment folder of the machine. */
    readonly attachments: AttachmentFolder
    /** Where the run is: a build at Cloudflare (`cloud`) has no attachment folder (R196). */
    readonly place?: Place
    /**
     * The images of the release whose pages offer variants (issue 87, R92),
     * or the read of them. A read that throws gives a warning: the pages
     * give the files of the images. Without it, the release has none.
     */
    readonly images?: readonly ReleaseImage[] | (() => Promise<readonly ReleaseImage[]>)
    /**
     * Makes the variants of an image from the bytes of its file, in the
     * order of its variants. It throws when it cannot: a warning. Without
     * it, a variant that the storage lacks gives a warning.
     */
    readonly encode?: (bytes: Uint8Array, image: ReleaseImage) => Promise<readonly Uint8Array[]>
    /** True when a takedown started the run. */
    readonly takedown: boolean
    /**
     * The sealed commit whose files the build reads, when it is not the
     * content revision (R104, rule 11 of "The seal of the content store"): a
     * takedown on a state that is not sealed builds the last trusted sealed
     * state without the notes that it removes. The record names it.
     */
    readonly builtFrom?: string
    /**
     * True when the revision is `builtFrom` or one of its ancestors, false
     * when it is not, `undefined` when the copy does not know it. Without
     * it, a run with `builtFrom` over a live release is refused.
     */
    readonly builtFromDescendsFrom?: (revision: string) => Promise<boolean | undefined>
    /**
     * True when the revision is the revision of the copy or one of its
     * ancestors, false when it is not, `undefined` when the copy does not
     * know it. Without it, a live release of the content store is refused.
     */
    readonly descendsFrom?: (revision: string) => Promise<boolean | undefined>
    /**
     * True when the author moves the host to another content store (issue
     * 127, `--new-content-store`): the live content revision must then be
     * one that the copy does not know. The tools never set it.
     */
    readonly newContentStore?: boolean
    /**
     * True when the content store of the copy has the revision (issue 127).
     * It throws when it cannot say. Without it, a move is refused.
     */
    readonly contentStoreHas?: (revision: string) => Promise<boolean>
    /** Checks right before the deployment that the copy is still what the build read. It throws when not. */
    readonly beforeDeploy?: () => Promise<void>
    /** The whole `_headers` file of the output. */
    readonly headers: string
    /**
     * Builds the site and gives the folder of its output. It throws when the
     * build fails. It gets the revisions of the deployment record, which the
     * build writes into its facts (issue 23), or nothing when the record names
     * no content revision.
     */
    readonly build: (release: ReleaseRevisions | undefined) => Promise<string>
    /** What the build warns about after it succeeded (the store catalog it could not use, issue 56), for the result. */
    readonly buildWarnings?: () => Promise<readonly string[]>
    /** The limits of the host. By default `HOST_LIMITS`. */
    readonly limits?: HostLimits
    /**
     * Puts the output on the host as one new release. It throws when it
     * fails. In a dry run it checks the bundle only.
     */
    readonly deploy: (dist: string) => Promise<void>
    /** True for a dry run: it never counts as a deployment. */
    readonly dryRun?: boolean
    /** Reads the deployment record that the host gives. Without it (a dry run), no wait. */
    readonly live?: LiveRecord
    readonly wait: (milliseconds: number) => Promise<void>
    /** Takes a line of progress for the author. */
    readonly log: (line: string) => void
    /**
     * The link previews that the places share (issue 290, R197,
     * `shared-previews.ts`): `join` right before the build, `share` once the
     * release is seen live. Each gives its warnings. Never in a dry run.
     */
    readonly previews?: {
        join(): Promise<readonly string[]>
        share(): Promise<readonly string[]>
    }
    /** The search engines after a release that is seen live (issue 54). Without it, nothing. */
    readonly search?: SearchHost
    /**
     * True for the first deployment of the real host (`--switch`, R85):
     * IndexNow gets every URL of the sitemaps, whatever the old host listed.
     */
    readonly atSwitch?: boolean
}

/**
 * The live host as a search engine reads it, and IndexNow (issue 54). Only
 * a deployment that is seen live uses it, never a dry run.
 */
export interface SearchHost {
    /** The text of a file of the live host, by its path; `null` when it answers 404. It throws on another failure. */
    read(path: string): Promise<string | null>
    /**
     * Sends one batch to IndexNow. It throws when IndexNow does not take it.
     * Absent for a host marked noindex or that is not the canonical host:
     * then no URL is sent, and no sitemap is read.
     */
    readonly submit?: (batch: IndexNowBatch) => Promise<void>
    /**
     * The URLs that IndexNow did not take yet, kept in the object storage of
     * the target between two deployments (review of issue 54, R195): the next
     * deployment, from any place, sends them first. Without it, they are lost.
     */
    readonly pending?: {
        read(): Promise<readonly string[]>
        write(urls: readonly string[]): Promise<void>
    }
    /**
     * The file of this machine that held these URLs before the list was
     * shared: its URLs join the list, then it is removed. `undefined` when
     * there is no file.
     */
    readonly earlier?: {
        read(): Promise<readonly string[] | undefined>
        remove(): Promise<void>
    }
}

/**
 * The URLs of the sitemaps of a host, with their dates: none when it has no
 * `/sitemap.xml`. An old host can give a plain sitemap there (`<urlset>`):
 * it is read as the one sitemap, never as an index.
 */
async function sitemapsOf(
    read: (path: string) => Promise<string | null>
): Promise<Map<string, string>> {
    const index = await read(SITEMAP_INDEX_PATH)
    if (index === null) {
        return new Map()
    }
    if (!/<sitemapindex[\s>]/u.test(index)) {
        return sitemapDates([index])
    }
    const files: string[] = []
    for (const loc of locsOf(index)) {
        const text = await read(new URL(loc).pathname)
        if (text !== null) {
            files.push(text)
        }
    }
    return sitemapDates(files)
}

/** A file of the output of a build, or `null` when it has none. */
async function outputFile(dist: string, path: string): Promise<string | null> {
    return await readFile(join(dist, ...path.slice(1).split('/')), 'utf8').catch(() => null)
}

/** The result of a step of a deployment. */
export type StepResult = 'ok' | 'failed' | 'skipped'

/**
 * The result of a deployment, as the publishing tool reads it (PUB-42): the
 * last line of the standard output is `DEPLOY-RESULT ` and this, as one line
 * of JSON. `documentation/Configuration.md` states it.
 */
export interface DeployResult {
    readonly build: StepResult
    readonly deploy: StepResult
    /** True when the host gives the deployment record of this build. */
    readonly live: boolean
    readonly url: string
    /** The commit of the copy of the content store of the release. `null` for `--dist`. */
    readonly contentRevision: string | null
    /** The files uploaded to the object storage. */
    readonly uploaded: number
    /** The files deleted from the object storage. */
    readonly deleted: number
    readonly warnings: readonly string[]
    /** Why the run failed. `null` when it succeeded. */
    readonly error: string | null
}

/** The mark of the result line. */
export const RESULT_MARK = 'DEPLOY-RESULT'

/** The last line of the standard output of a deployment. */
export function resultLine(result: DeployResult): string {
    return `${RESULT_MARK} ${JSON.stringify(result)}`
}

/**
 * The result of a deployment that stopped before its first step (wrong
 * arguments, a target file that cannot be read, the lock, a copy with
 * changes or behind its content store, keys that cannot be read). After a
 * takedown it warns that a file can still be public, as the takedown of the
 * tool does: no file of the takedown was deleted.
 *
 * @param url the address of the site, or `''` when the target is not known
 */
export function stoppedResult(error: unknown, url: string, takedown: boolean): DeployResult {
    return {
        build: 'skipped',
        deploy: 'skipped',
        live: false,
        url,
        contentRevision: null,
        uploaded: 0,
        deleted: 0,
        warnings: takedown
            ? [
                  'a file can still be public: the deployment stopped before its first step, so no file of the takedown was deleted'
              ]
            : [],
        error: error instanceof Error ? error.message : String(error)
    }
}

/** How many uploads or deletions run at the same time. */
const PARALLEL = 8

/**
 * Runs the task on each item, a few at a time. After the first failure it
 * starts no new task, waits for the ones that run, then throws that failure.
 */
async function eachItem<T>(
    items: readonly T[],
    task: (item: T) => Promise<void>,
    parallel = PARALLEL
): Promise<void> {
    let next = 0
    let failure: { error: unknown } | undefined
    const worker = async (): Promise<void> => {
        while (failure === undefined && next < items.length) {
            const item = items[next]
            next += 1
            if (item === undefined) {
                continue
            }
            try {
                await task(item)
            } catch (error) {
                failure ??= { error }
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, worker))
    if (failure !== undefined) {
        throw failure.error
    }
}

/** The keys, each with every name that a variant of it can have: a deletion without a list of the storage. */
function withVariants(keys: readonly string[]): string[] {
    return keys.flatMap((key) => (isAttachmentKey(key) ? [key, ...variantKeysOf(key)] : [key]))
}

/** True for a name of the storage whose image has one of these keys: the file or a variant of it. */
function belongsTo(keys: ReadonlySet<string>): (name: string) => boolean {
    return (name) => {
        const key = imageKeyOf(name)
        return key !== undefined && keys.has(key)
    }
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/**
 * A refusal: the release must not replace the live one. It deletes nothing,
 * also after a takedown, because a newer release can be live.
 */
class Refusal extends Error {}

/**
 * The record of the live release: `null` when the host has none (404, a
 * first deployment). It throws a refusal when the record cannot be read.
 */
async function liveRecordOf(live: Pick<LiveRecord, 'read'>): Promise<DeploymentRecord | null> {
    let value: unknown
    try {
        value = await live.read()
    } catch (error) {
        throw new Refusal(
            `the record of the live release cannot be read, so the command cannot know that this release is not older: ${messageOf(error)}`
        )
    }
    if (value === undefined) {
        return null
    }
    const record = deploymentRecordFrom(value)
    if (record === undefined) {
        throw new Refusal('the host gives a deployment record that cannot be read')
    }
    return record
}

/** The record of the live release of a host, as `liveRecordOf()`, for a run with no deployment. */
export async function recordOfHost(
    url: string,
    fetch?: Parameters<typeof readHostRecord>[1]
): Promise<DeploymentRecord | null> {
    return await liveRecordOf({ read: () => readHostRecord(url, fetch) })
}

/**
 * Refuses a release that must not replace the live release (issue 32): its
 * content must descend from the live content, so a takedown never comes
 * back with older content. A host with no record (a first deployment) takes
 * any release; an output built elsewhere (`--dist`) never replaces a release
 * of the content store. With `run.newContentStore`, `checkMove()` decides
 * instead.
 */
async function checkOver(run: DeployRun, live: DeploymentRecord | null): Promise<void> {
    if (run.newContentStore === true) {
        await checkMove(run, live)
        return
    }
    if (live === null || live.contentRevision === null) {
        return
    }
    if (run.contentRevision === null) {
        throw new Refusal(
            `--dist would replace the live release of the content store ${live.contentRevision}`
        )
    }
    const descends = await run.descendsFrom?.(live.contentRevision)
    if (descends === undefined) {
        throw new Refusal(
            `the copy of the content store does not know the live content revision ${live.contentRevision}: fetch the copy, or check the target`
        )
    }
    if (!descends) {
        throw new Refusal(
            `the live content revision ${live.contentRevision} is not in the history of this copy (${run.contentRevision}): older or other content would go live`
        )
    }
    // A build of a sealed state (R104): its files must not be older than
    // the files of the live release, which can be a build of a sealed
    // state itself.
    if (run.builtFrom !== undefined) {
        const source = live.builtFrom ?? live.contentRevision
        if ((await run.builtFromDescendsFrom?.(source)) !== true) {
            throw new Refusal(
                `the live release was built from ${source}, and the sealed state ${run.builtFrom} of this takedown does not hold it: older content would go live`
            )
        }
    }
}

/**
 * Refuses a move to another content store (issue 127) that is no move: the
 * host has no release of a content store, the copy knows the live content
 * revision or its content store has it (the same store), the command
 * cannot ask the content store, or the run is `--dist` or a takedown.
 */
async function checkMove(run: DeployRun, live: DeploymentRecord | null): Promise<void> {
    if (run.contentRevision === null) {
        throw new Refusal('--dist cannot move the host to another content store')
    }
    if (run.takedown) {
        throw new Refusal(
            'a takedown cannot move the host to another content store: deploy the takedown from the content store of the live release first'
        )
    }
    if (live === null || live.contentRevision === null) {
        throw new Refusal(
            'the host has no release of a content store, so there is nothing to move: deploy without --new-content-store'
        )
    }
    const descends = await run.descendsFrom?.(live.contentRevision)
    if (descends === true) {
        throw new Refusal(
            `the copy knows the live content revision ${live.contentRevision}, so it is the same content store: deploy without --new-content-store`
        )
    }
    if (descends === false) {
        throw new Refusal(
            `the live content revision ${live.contentRevision} is not in the history of this copy (${run.contentRevision}), but the copy knows it: older or other content of the same content store would go live`
        )
    }
    // A copy that is only behind does not know the live revision either.
    let has: boolean
    try {
        if (run.contentStoreHas === undefined) {
            throw new Error('nothing can ask the content store of the copy')
        }
        has = await run.contentStoreHas(live.contentRevision)
    } catch (error) {
        throw new Refusal(
            `the command cannot know that the live content revision ${live.contentRevision} is in another content store: ${messageOf(error)}`
        )
    }
    if (has) {
        throw new Refusal(
            `the content store of the copy has the live content revision ${live.contentRevision}, so it is the same content store: fetch the copy and deploy without --new-content-store`
        )
    }
    run.log(
        `moving the host to another content store: this release replaces the live content revision ${live.contentRevision}`
    )
}

/** The three fields of the build of a record. */
function buildOf(record: DeploymentRecord): ReleaseBuild {
    return {
        contentRevision: record.contentRevision,
        siteRevision: record.siteRevision,
        builtAt: record.builtAt
    }
}

/** The time of a build, in UTC, to the second. */
function timeOf(date: Date): string {
    return `${date.toISOString().slice(0, 19)}Z`
}

/**
 * After a release that is seen live: the check of `robots.txt` (AI-06), then
 * the URLs that changed since the sitemaps of `before` go to IndexNow, only
 * the URLs of the host of the release. A failure is a warning: the release
 * is live, and the next deployment sends its own changes.
 */
async function tellSearchEngines(
    run: DeployRun,
    search: SearchHost,
    dist: string,
    before: Map<string, string>,
    warnings: string[]
): Promise<void> {
    try {
        const robots = await search.read('/robots.txt')
        if (robots !== (await outputFile(dist, '/robots.txt'))) {
            warnings.push(
                'the live robots.txt is not the one of the build: check that the managed robots.txt of the host is off (AI-06)'
            )
        }
    } catch (failure) {
        warnings.push(`the live robots.txt cannot be read (${messageOf(failure)})`)
    }
    if (search.submit === undefined) {
        return
    }
    const origin = new URL(run.url).origin
    const after = await sitemapsOf((path) => outputFile(dist, path))
    // The URLs that a deployment before kept come first, once each: the shared
    // list, then the old file of this machine.
    let kept: readonly string[] = []
    let unread: string | undefined
    try {
        kept = (await search.pending?.read()) ?? []
    } catch (failure) {
        unread = messageOf(failure)
    }
    let earlier: readonly string[] | undefined
    try {
        earlier = await search.earlier?.read()
    } catch (failure) {
        warnings.push(`the URLs kept for IndexNow cannot be read (${messageOf(failure)})`)
    }
    const waiting = [...kept, ...(earlier ?? [])]
    const urls = [
        ...new Set(
            [...waiting, ...changedUrls(before, after)].filter(
                (url) => new URL(url).origin === origin
            )
        )
    ]
    let sent = 0
    let refused = false
    try {
        for (const batch of indexNowBatches(origin, urls)) {
            await search.submit(batch)
            sent += batch.urlList.length
        }
        run.log(`IndexNow: ${String(sent)} URL(s) sent`)
    } catch (failure) {
        run.log(`IndexNow: ${messageOf(failure)}`)
        refused = true
    }
    const left = urls.slice(sent)
    // A list that could not be read is never written: it would lose its URLs.
    let unsaved: string | undefined
    if (unread !== undefined) {
        unsaved = `cannot be read (${unread}) and stays as it is`
    } else if (waiting.length > 0 || left.length > 0) {
        try {
            await search.pending?.write(left)
        } catch (failure) {
            unsaved = `cannot be written (${messageOf(failure)})`
        }
    }
    if (refused) {
        warnings.push(
            `IndexNow did not take ${String(left.length)} URL(s)${unsaved === undefined ? ': they wait for the next deployment' : ''}`
        )
    }
    if (unsaved !== undefined) {
        // A URL that waited before is still where it was: only the others are lost.
        const known = new Set(waiting)
        const lost = left.filter((url) => !known.has(url)).length
        const end =
            lost > 0
                ? `: ${String(lost)} URL(s) could not be saved`
                : unread === undefined
                  ? ': the next deployment sends its URLs again'
                  : ''
        warnings.push(`the list of the URLs that wait for IndexNow ${unsaved}${end}`)
    }
    // The old file goes only once its URLs are in the shared list, or when it has none.
    if (earlier !== undefined && (unsaved === undefined || earlier.length === 0)) {
        try {
            await search.earlier?.remove()
        } catch (failure) {
            warnings.push(
                `the old file of the URLs kept for IndexNow cannot be removed (${messageOf(failure)})`
            )
        }
    }
}

/** One step of the shared link previews, with its warnings: they are a cache, so a failure is one too. */
async function previewStep(run: DeployRun, step: 'join' | 'share'): Promise<readonly string[]> {
    if (run.dryRun === true) {
        return []
    }
    try {
        return (await run.previews?.[step]()) ?? []
    } catch (failure) {
        return [`the shared link previews were left out (${messageOf(failure)})`]
    }
}

/** Runs a deployment. It never throws: a failure is in the result. */
export async function deployRelease(run: DeployRun): Promise<DeployResult> {
    const progress = run.progress
    const cloud = run.place === 'cloud'
    const withdrawn = new Set(run.withdrawnKeys ?? [])
    // The keys of the copy, once read (`readKeys()`).
    let used = new Set<string>()
    let forced = new Set<string>(withdrawn)
    /** The keys of the removals that the live release holds, that the new release does not use. */
    let earlier: string[] = []
    /** The cause, when the history of the copy cannot be read: then every file that the new release does not use is forced. */
    let unknownHistory: string | undefined
    /** The step that stopped the run before the list of the storage, for the warning of a takedown. */
    let stoppedAt: string | undefined
    const warnings: string[] = []
    // A takedown, or a run whose copy holds a takedown or a forced removal
    // that the live release does not have yet: its pages must go.
    let takedown = run.takedown
    /** The failures that come after the error of the run, when there is one. */
    const failures: string[] = []
    let build: StepResult = 'skipped'
    let deploy: StepResult = 'skipped'
    let live = false
    let uploaded = 0
    let deleted = 0
    let stored: string[] | undefined

    /** The files of failed deletions. The log of a build at Cloudflare names no removed file. */
    const filesOf = (failed: readonly string[]): string =>
        cloud
            ? `${String(failed.length)} file(s): run the deployment on the machine to see them`
            : failed.join('; ')

    /** Adds the warnings of the history of the copy. They name files of the manifest, so in the cloud only their count. */
    function warnOfHistory(found: readonly string[] | undefined): void {
        if (cloud && found !== undefined && found.length > 0) {
            warnings.push(
                `${String(found.length)} warning(s) of the history of the copy: run the deployment on the machine to see them`
            )
        } else {
            warnings.push(...(found ?? []))
        }
    }

    /** Deletes these keys. It gives the failures, one text per key. */
    async function remove(
        storage: AttachmentStorage,
        keys: readonly string[],
        apart = true
    ): Promise<string[]> {
        const failed: string[] = []
        let done = 0
        const work = async (): Promise<void> => {
            await eachItem(keys, async (key) => {
                try {
                    if (await storage.remove(key)) {
                        deleted += 1
                    }
                } catch (error) {
                    failed.push(`${key}: ${messageOf(error)}`)
                }
                done += 1
                progress?.count(apart ? 'removal' : 'cleanup', done, keys.length)
            })
        }
        // A removal never stops (rule 16): it is a step of its own, inside the open one.
        if (apart && progress !== undefined && keys.length > 0) {
            await progress.within('removal', work, keys.length)
        } else {
            await work()
        }
        return failed.sort()
    }

    /**
     * Reads the keys of the copy. A withdrawn file counts for no note: the
     * page shows it as missing (R45). The files that leave at once (issue
     * 120): the files that the guards withdrew, and the files of the notes
     * of a takedown or of a forced removal that the live release does not
     * hold and that the new release does not use. Business rule 16 wins over
     * a release that still uses such a file for another note.
     */
    async function readKeys(): Promise<void> {
        let keys: readonly string[]
        try {
            keys = typeof run.usedKeys === 'function' ? await run.usedKeys() : run.usedKeys
        } catch (failure) {
            await removeWithoutRelease(messageOf(failure))
            throw failure
        }
        used = new Set(keys.filter((key) => !withdrawn.has(key)))
        let removed: RemovedKeys
        try {
            removed = (await run.removedKeys?.(
                replaced?.contentRevision === undefined || run.newContentStore === true
                    ? null
                    : replaced.contentRevision
            )) ?? { notLive: [], inLive: [] }
        } catch (error) {
            // Decision of the author of 2026-11-26: fail closed.
            unknownHistory = messageOf(error)
            warnings.push(
                `the history of the copy cannot be read (${unknownHistory}), so every file that the new release does not use was deleted from the attachment storage, as on a first deployment`
            )
            removed = { notLive: [], inLive: [] }
        }
        warnOfHistory(removed.warnings)
        forced = new Set([...withdrawn, ...removed.notLive.filter((key) => !used.has(key))])
        earlier = removed.inLive.filter((key) => !used.has(key) && !forced.has(key))
    }

    /**
     * When the keys of the new release cannot be read (last look, L1), the
     * files of every removal of the history leave all the same, with no
     * filter of a release; when the history cannot be read either, every
     * file that the live release does not use leaves (a reading, easy to
     * change). The run then stops, with a warning that a file can still be
     * public.
     */
    async function removeWithoutRelease(cause: string): Promise<void> {
        const storage = run.storage
        if (storage === undefined) {
            return
        }
        let keys: string[]
        let how: string
        try {
            const removed = (await run.removedKeys?.(
                replaced?.contentRevision === undefined || run.newContentStore === true
                    ? null
                    : replaced.contentRevision
            )) ?? { notLive: [], inLive: [] }
            warnOfHistory(removed.warnings)
            keys = withVariants(
                [...new Set([...removed.notLive, ...removed.inLive])].filter(
                    (key) => !withdrawn.has(key)
                )
            )
            how = 'the files of every takedown and forced removal were deleted'
        } catch (history) {
            const live = await keysOfLive()
            if (live === undefined) {
                warnings.push(
                    `a file can still be public: the keys of the new release cannot be read (${cause}), and neither the history of the copy (${messageOf(history)}) nor the files of the live release can be read, so no file of a takedown was deleted`
                )
                return
            }
            const inLive = new Set(live)
            let names: string[]
            try {
                names = await storage.list()
            } catch (listing) {
                warnings.push(
                    `a file can still be public: the keys of the new release cannot be read (${cause}), nor the history of the copy (${messageOf(history)}), and the attachment storage could not be listed (${messageOf(listing)}), so no file of a takedown was deleted`
                )
                return
            }
            keys = names.filter((name) => {
                const key = imageKeyOf(name)
                return key !== undefined && !inLive.has(key)
            })
            how = `the history of the copy cannot be read either (${messageOf(history)}), so every file that the live release does not use was deleted`
        }
        const failed = await remove(
            storage,
            [...new Set(keys)].filter((key) => !withdrawn.has(key)).sort()
        )
        if (failed.length > 0) {
            failures.push(
                `the attachment storage kept files that must leave it: ${filesOf(failed)}`
            )
        }
        warnings.push(
            `a file can still be public: the keys of the new release cannot be read (${cause}); ${how}, and the run stops`
        )
    }

    /** The keys of the live release, read one time: `undefined` when they cannot be known. */
    let liveKeys: Promise<readonly string[] | undefined> | undefined
    function keysOfLive(): Promise<readonly string[] | undefined> {
        const revision = replaced?.contentRevision
        liveKeys ??=
            revision === undefined || revision === null
                ? Promise.resolve(undefined)
                : Promise.resolve(run.releaseKeys?.(revision)).catch((error: unknown) => {
                      run.log(`the keys of ${revision} cannot be read: ${messageOf(error)}`)
                      return undefined
                  })
        return liveKeys
    }

    /**
     * True when the withdrawn files may leave before the check of the live
     * release (review round 2): the host has no release or no record that
     * can be read, or the copy knows the live revision. When the copy does
     * not know it, a newer release of another machine can be live, and the
     * run is refused with no deletion. A move deletes them after its check.
     */
    async function withdrawnGoFirst(unread: boolean): Promise<boolean> {
        if (withdrawn.size === 0 || unread || replaced === undefined || replaced === null) {
            return true
        }
        if (run.newContentStore === true) {
            return false
        }
        const revision = replaced.contentRevision
        if (revision === null) {
            return true
        }
        try {
            return (await run.descendsFrom?.(revision)) !== undefined
        } catch {
            return false
        }
    }

    /**
     * How many names of the storage are not keys. Such a name can be a path of
     * the vault. A claim of the shared lock is not one of them: the run holds
     * its own claim, and the cleanup never counts or deletes a claim (R191).
     * The list of IndexNow (R195) and the shared link previews (R197) are not
     * one of them either.
     */
    function othersOf(names: readonly string[]): number {
        return names.filter(
            (name) =>
                imageKeyOf(name) === undefined &&
                !isClaimName(name) &&
                !isPendingName(name) &&
                name !== SHARED_PREVIEWS_KEY
        ).length
    }

    /**
     * Deletes the forced files that the storage has, right after its list:
     * they leave at once, also when a later step fails. A failure goes on
     * with the release and fails the run at its end: the file can still be
     * public. It gives the names that stay.
     */
    async function removeForced(
        storage: AttachmentStorage,
        names: readonly string[]
    ): Promise<string[]> {
        // The withdrawn files left before the check of the live release. A
        // history that cannot be read forces every file that the new release
        // does not use.
        const keys = names.filter((name) => {
            const key = imageKeyOf(name)
            return (
                !withdrawn.has(name) &&
                key !== undefined &&
                (forced.has(key) || (unknownHistory !== undefined && !used.has(key)))
            )
        })
        // The files of a removal that the live release holds go when the
        // live release does not use them either: a takedown whose cleanup
        // failed before, also when this run fails.
        const waiting = names.filter(belongsTo(new Set(earlier)))
        if (waiting.length > 0) {
            const live = await keysOfLive()
            if (live === undefined) {
                warnings.push(
                    'a file can still be public: the copy cannot read the files of the live release, so the files of earlier takedowns and forced removals stay until a deployment that can'
                )
            } else {
                const inLive = belongsTo(new Set(live))
                keys.push(...waiting.filter((name) => !inLive(name)))
            }
        }
        keys.sort()
        const failed = await remove(storage, keys)
        if (failed.length > 0) {
            warnings.push(
                'a file can still be public: the attachment storage kept files of a takedown, of a forced removal or under a guard'
            )
            failures.push(
                `the attachment storage kept files that must leave it: ${filesOf(failed)}`
            )
        }
        // As the takedown of the tool: such a name can be a file of the takedown.
        const others = othersOf(names)
        if (takedown && others > 0) {
            warnings.push(
                `a file can still be public: the attachment storage has ${String(others)} file(s) that are not keys, left as they are`
            )
            failures.push(
                `after a takedown, the attachment storage has ${String(others)} file(s) that are not keys`
            )
        }
        const gone = new Set(keys)
        return names.filter((name) => !gone.has(name))
    }

    /**
     * Deletes the withdrawn files before the check of the live release (a
     * refused run still deletes them; review rounds 1 to 3 of issue 120). A
     * failure goes on as in `removeForced()`.
     */
    async function removeWithdrawn(storage: AttachmentStorage): Promise<void> {
        const failed = await remove(storage, withVariants([...withdrawn].sort()))
        if (failed.length > 0) {
            warnings.push(
                'a file can still be public: the attachment storage kept files under a guard'
            )
            failures.push(
                `the attachment storage kept files that must leave it: ${filesOf(failed)}`
            )
        }
    }

    /**
     * True when a takedown or a forced removal lies between the live release
     * and this one, or when the copy cannot say: it gives its warning.
     */
    async function removalsSinceLive(live: DeploymentRecord | null | undefined): Promise<boolean> {
        const from = live?.contentRevision
        if (
            from === undefined ||
            from === null ||
            run.contentRevision === null ||
            run.newContentStore === true ||
            run.removalsBetween === undefined
        ) {
            return false
        }
        let between: string[] | undefined
        try {
            between = await run.removalsBetween(from, run.contentRevision)
        } catch (error) {
            run.log(`the removals since ${from} cannot be read: ${messageOf(error)}`)
            between = undefined
        }
        if (between === undefined) {
            warnings.push(
                `the copy cannot say whether a takedown or a forced removal lies between the live release (${from}) and this one, so the deployment counts as a takedown`
            )
            return true
        }
        if (between.length === 0) {
            return false
        }
        warnings.push(
            `a takedown or a forced removal lies between the live release and this one (${cloud ? `${String(between.length)} commit(s)` : between.join('; ')}), so the deployment counts as a takedown: its pages can still be live until a deployment is seen live`
        )
        return true
    }

    /**
     * The keys that the cleanup after a release that is live keeps: the
     * keys of the new release and of the release before it, without the
     * forced keys. `undefined` when the files of the release before cannot
     * be known: then only the forced files leave.
     */
    async function keptKeys(): Promise<Set<string> | undefined> {
        // A first deployment has no release before, and a revert across a
        // move to another content store is refused. With a history that
        // cannot be read, only the new release stays.
        if (
            replaced === null ||
            replaced === undefined ||
            run.newContentStore === true ||
            unknownHistory !== undefined
        ) {
            return new Set(used)
        }
        const revision = replaced.contentRevision
        const keys = await keysOfLive()
        if (keys === undefined) {
            warnings.push(
                revision === null
                    ? 'the release before was built from an output (--dist), so its files are not known: only the files of takedowns, of forced removals and under a guard were deleted from the attachment storage'
                    : `the copy cannot read the files of the release before (${revision}): only the files of takedowns, of forced removals and under a guard were deleted from the attachment storage`
            )
            return undefined
        }
        return new Set([...used, ...keys.filter((key) => !forced.has(key))])
    }

    /** Deletes each key of the storage that neither the new release nor the release before uses. */
    async function cleanUp(storage: AttachmentStorage, names: readonly string[]): Promise<void> {
        const kept = await keptKeys()
        if (kept === undefined) {
            return
        }
        const others = othersOf(names)
        // Only their count goes into the result, which the tools show and an
        // agent reads. After a takedown, the forced step warned already.
        if (others > 0 && !takedown) {
            warnings.push(
                `the attachment storage has ${String(others)} file(s) that are not keys, left as they are`
            )
        }
        // A variant stays with its image only in a generation that a kept
        // release names: this one, and the one of the release before (R92).
        const generations = new Set([VARIANT_GENERATION])
        if (replaced?.variants !== undefined && run.newContentStore !== true) {
            generations.add(replaced.variants)
        }
        const keep = (name: string): boolean => {
            const key = imageKeyOf(name)
            const generation = variantGenerationOf(name)
            return (
                key !== undefined &&
                kept.has(key) &&
                (generation === undefined || generations.has(generation))
            )
        }
        const unused = names.filter((name) => imageKeyOf(name) !== undefined && !keep(name)).sort()
        const failed = await remove(storage, unused, false)
        if (failed.length > 0) {
            throw new Error(
                `the attachment storage kept files that no release uses: ${filesOf(failed)}`
            )
        }
        run.log(`deleted ${String(deleted)} files that no release uses from the attachment storage`)
    }

    let error: string | null = null
    // The release that this one replaces: `undefined` in a dry run, or
    // before it was read.
    let replaced: DeploymentRecord | null | undefined
    try {
        progress?.start('check')
        // The live release first: the withdrawn files leave before its
        // check (a refused run still deletes them), unless the copy does
        // not know the live revision (review round 2).
        let unread: Error | undefined
        try {
            replaced = run.live === undefined ? undefined : await liveRecordOf(run.live)
        } catch (failure) {
            unread = failure instanceof Error ? failure : new Error(messageOf(failure))
        }
        const storage = run.storage
        if (run.copyRefusal !== undefined) {
            // Review round 3: the copy cannot be built. The withdrawn files
            // leave when the copy is the main of the content store, or knows
            // the live revision; then the run is refused.
            // Last look, L2: the copy must hold the live revision; a newer
            // release whose commit the fetch brought is no such revision.
            const known =
                replaced?.contentRevision === undefined || replaced.contentRevision === null
                    ? false
                    : (await run
                          .descendsFrom?.(replaced.contentRevision)
                          .catch(() => undefined)) === true
            if (storage !== undefined && (run.copyAtMain === true || known)) {
                await removeWithdrawn(storage)
            }
            stoppedAt = 'the copy of the content store cannot be built'
            throw new Refusal(run.copyRefusal)
        }
        const first = storage !== undefined && (await withdrawnGoFirst(unread !== undefined))
        if (first) {
            await removeWithdrawn(storage)
        }
        if (unread !== undefined) {
            throw unread
        }
        if (replaced !== undefined) {
            await checkOver(run, replaced)
        }
        if (!first && storage !== undefined) {
            await removeWithdrawn(storage)
        }
        // A read of the keys of the release that fails stops the run here:
        // the withdrawn files are gone already. A history that cannot be
        // read fails closed and goes on.
        try {
            await readKeys()
        } catch (failure) {
            stoppedAt = `the keys of the release cannot be read (${messageOf(failure)})`
            throw failure
        }
        if (!takedown && (await removalsSinceLive(replaced))) {
            takedown = true
        }
        if (takedown) {
            progress?.markTakedown()
        }
        if (run.storage !== undefined) {
            let names: string[]
            try {
                names = await run.storage.list()
            } catch (failure) {
                stoppedAt = 'the attachment storage could not be listed'
                throw failure
            }
            stored = await removeForced(run.storage, names)
        }
        progress?.end('check')
        await progress?.checkpoint()
        if (run.storage !== undefined) {
            await upload(run, [...used], run.storage, new Set(stored), () => {
                uploaded += 1
            })
            // A takedown makes no variant: its pages give the files of the
            // images until a later deployment (R92, `bun run variants`).
            if (!takedown) {
                let images: readonly ReleaseImage[] = []
                try {
                    images =
                        (typeof run.images === 'function' ? await run.images() : run.images) ?? []
                } catch (failure) {
                    warnings.push(
                        `no variant of an image was made, so the pages give the files of the images: ${messageOf(failure)}`
                    )
                }
                const made = await makeVariants(
                    run,
                    images.filter((image) => used.has(image.key)),
                    run.storage,
                    new Set(stored),
                    progress
                )
                uploaded += made.uploaded
                warnings.push(...made.warnings)
            }
        }

        let dist: string
        let record: DeploymentRecord
        await progress?.checkpoint()
        try {
            progress?.start('build')
            warnings.push(...(await previewStep(run, 'join')))
            dist = await run.build(
                run.contentRevision === null
                    ? undefined
                    : { content: run.contentRevision, site: run.siteRevision }
            )
            warnings.push(...((await run.buildWarnings?.()) ?? []))
            progress?.end('build')
            // A wrong folder gets no file: the check comes before the writes.
            const output = await checkOutput(dist)
            if (output !== undefined) {
                throw new Error(output)
            }
            await writeFile(join(dist, '_headers'), run.headers)
            await writeFile(join(dist, '.assetsignore'), ASSETS_IGNORE)
            // The record itself is one more file of the host.
            const files = (await hostedFiles(dist)) + 1
            record = {
                contentRevision: run.contentRevision,
                siteRevision: run.siteRevision,
                builtAt: timeOf(run.now()),
                variants: VARIANT_GENERATION,
                files,
                ...(run.builtFrom === undefined ? {} : { builtFrom: run.builtFrom }),
                ...(replaced === undefined
                    ? {}
                    : { previous: replaced === null ? null : buildOf(replaced) }),
                ...(replaced !== undefined && run.newContentStore === true
                    ? { newContentStore: true as const }
                    : {})
            }
            await writeFile(
                join(dist, DEPLOYMENT_RECORD_FILE),
                `${JSON.stringify(record, null, 4)}\n`
            )
            // The files that the deployment writes count too.
            const limits = await checkOutputLimits(dist, run.limits ?? HOST_LIMITS)
            if (limits !== undefined) {
                throw new Error(limits)
            }
            const warning = fileCountWarning(files)
            if (warning !== undefined) {
                warnings.push(warning)
            }
            build = 'ok'
        } catch (failure) {
            build = 'failed'
            throw failure
        }

        try {
            await run.beforeDeploy?.()
        } catch (failure) {
            throw new Refusal(messageOf(failure))
        }
        if (run.live !== undefined && replaced !== undefined) {
            const now = await liveRecordOf(run.live)
            const same =
                now === null || replaced === null
                    ? now === replaced
                    : sameRecord(buildOf(now), replaced)
            if (!same) {
                throw new Refusal(
                    `another release went live during the build (content ${now?.contentRevision ?? 'none'}): deploy again`
                )
            }
        }
        // The live sitemaps, right before the deployment: what IndexNow
        // knows. At the switch, and when they cannot be read, none: every
        // URL of the sitemaps goes (R85, review of issue 54).
        let before = new Map<string, string>()
        if (
            run.search?.submit !== undefined &&
            run.dryRun !== true &&
            run.live !== undefined &&
            run.atSwitch !== true
        ) {
            try {
                before = await sitemapsOf((path) => run.search?.read(path) ?? Promise.resolve(null))
            } catch (failure) {
                warnings.push(
                    `the live sitemaps cannot be read (${messageOf(failure)}), so every URL of the sitemaps went to IndexNow`
                )
            }
        }
        // The last point where the deployment can stop: the switch cannot.
        await progress?.checkpoint()
        try {
            progress?.start('switch')
            await run.deploy(dist)
            progress?.end('switch')
            deploy = run.dryRun === true ? 'skipped' : 'ok'
        } catch (failure) {
            deploy = 'failed'
            throw failure
        }

        if (run.live !== undefined) {
            progress?.start('live')
            live = (await waitForRecord(run.live, run.wait, (seen) => sameRecord(record, seen)))
                .accepted
            progress?.end('live')
            if (live) {
                run.log(`live: ${run.url}`)
            } else {
                warnings.push(
                    `the host did not give the record of this build yet: check ${new URL(DEPLOYMENT_RECORD_FILE, run.url).href}`
                )
            }
        }

        if (run.storage !== undefined && stored !== undefined && !live) {
            // The release before can still be live, with files that the new
            // one does not use: only the forced files left (F4).
            warnings.push(
                'the release was not seen live, so no file that a release uses was deleted from the attachment storage'
            )
        } else if (run.storage !== undefined && stored !== undefined) {
            try {
                progress?.start('cleanup')
                await cleanUp(run.storage, stored)
                progress?.end('cleanup')
            } catch (failure) {
                // A file that stays costs nothing, but the files of a takedown must go.
                if (takedown) {
                    throw failure
                }
                warnings.push(messageOf(failure))
            }
        }
        // The pages of a takedown must go: a release that was not seen live
        // is no success, and the tools keep the takedown waiting.
        if (takedown && run.live !== undefined && !live) {
            throw new Error(
                run.takedown
                    ? 'the release of the takedown was not seen live, so the takedown waits for a deploy that is seen live'
                    : 'the release was not seen live, and it holds a takedown or a forced removal that the live release does not have: deploy again until a release is seen live'
            )
        }
        // The address of a note that was taken down leaves the object here,
        // so it comes before the search engines.
        if (live) {
            warnings.push(...(await previewStep(run, 'share')))
        }
        // The search engines come last: a slow one never holds back the
        // cleanup of a takedown (review of issue 54).
        if (live && run.search !== undefined) {
            progress?.start('search')
            await tellSearchEngines(run, run.search, dist, before, warnings)
            progress?.end('search')
        }
    } catch (failure) {
        error = messageOf(failure)
        // A failure deletes no other file than the forced ones (F4), which
        // left right after the list of the storage.
        if (takedown && stored === undefined && failure instanceof Refusal) {
            warnings.push(
                'a file can still be public: the deployment was refused, so no file of the takedown was deleted'
            )
        } else if (takedown && stored === undefined && run.storage !== undefined) {
            // Review round 3, T7: the warning names the step that stopped the run.
            warnings.push(
                `a file can still be public: ${stoppedAt ?? `the deployment stopped (${messageOf(failure)})`}, so no file of the takedown was deleted`
            )
        }
    }
    if (failures.length > 0) {
        error = [...(error === null ? [] : [error]), ...failures].join('; ')
    }
    return {
        build,
        deploy,
        live,
        url: run.url,
        contentRevision: run.contentRevision,
        uploaded,
        deleted,
        warnings,
        error
    }
}

/** What a build at Cloudflare says when the storage lacks a file (issue 290, R196). */
const UPLOAD_AHEAD =
    'run `bun run variants` on the machine that has the attachment folder, then start the build again'

/**
 * Uploads each used key that the storage lacks, from the attachment folder.
 * It first checks every key: a key in neither place stops it before any
 * upload. A file of the folder that is not the file of its key stops it
 * before it is uploaded, after the uploads that run end. It calls `uploaded`
 * after each upload.
 */
async function upload(
    run: Pick<DeployRun, 'attachments' | 'log' | 'place' | 'progress'>,
    usedKeys: readonly string[],
    storage: AttachmentStorage,
    stored: ReadonlySet<string>,
    uploaded: () => void,
    recheck?: Recheck
): Promise<void> {
    const progress = run.progress
    const wanted = [...new Set(usedKeys)].filter((key) => !stored.has(key)).sort()
    const missing: string[] = []
    for (const key of wanted) {
        if (!(await run.attachments.exists(key))) {
            missing.push(key)
        }
    }
    if (missing.length > 0) {
        if (run.place === 'cloud') {
            throw new Error(
                `the attachment storage lacks the attachments of these keys, and a build at Cloudflare has no attachment folder: ${UPLOAD_AHEAD}: ${missing.join(', ')}`
            )
        }
        throw new Error(
            `the attachments of these keys are neither in the attachment folder nor in the attachment storage: ${missing.join(', ')}`
        )
    }
    // A file above the size limit is never read and never uploaded (issue 72).
    const tooLarge: string[] = []
    for (const key of wanted) {
        const size = await run.attachments.size(key)
        if (size > MAX_ATTACHMENT_SIZE) {
            tooLarge.push(`${key} (${String(size)} bytes)`)
        }
    }
    if (tooLarge.length > 0) {
        throw new Error(
            `the attachments of these keys are above the size limit of ${String(MAX_ATTACHMENT_SIZE)} bytes, and none is uploaded: ${tooLarge.join(', ')}`
        )
    }
    progress?.start('upload', wanted.length)
    let sent = 0
    await inBatches(
        wanted,
        (key) => key,
        recheck,
        async (key) => {
            await progress?.checkpoint()
            const bytes = await run.attachments.read(key)
            if (createHash('sha256').update(bytes).digest('hex') !== key) {
                throw new Error(
                    `the file ${key} of the attachment folder is not the file of its key`
                )
            }
            await storage.put(key, bytes)
            uploaded()
            sent += 1
            progress?.count('upload', sent, wanted.length)
        }
    )
    progress?.end('upload')
    run.log(`uploaded ${String(sent)} attachments to the attachment storage`)
}

/** The check of the copy during a run that uploads: it gives the keys withdrawn now, and throws when the copy moved. */
type Recheck = () => Promise<ReadonlySet<string>>

/** How many files leave the machine between two checks of the copy (`uploadAhead()`). */
const UPLOAD_BATCH = 20

/** `eachItem()`, with the check before each batch: an item whose key is withdrawn by then is left out. */
async function inBatches<T>(
    items: readonly T[],
    keyOf: (item: T) => string,
    recheck: Recheck | undefined,
    task: (item: T) => Promise<void>,
    parallel?: number
): Promise<void> {
    if (recheck === undefined) {
        await eachItem(items, task, parallel)
        return
    }
    for (let start = 0; start < items.length; start += UPLOAD_BATCH) {
        const withdrawn = await recheck()
        await eachItem(
            items.slice(start, start + UPLOAD_BATCH).filter((item) => !withdrawn.has(keyOf(item))),
            task,
            parallel
        )
    }
}

/** How many images are encoded at the same time: each holds its pixels in memory. */
const PARALLEL_ENCODES = 4

/** The images of more pixels than this are encoded one at a time, alone. */
export const LARGE_IMAGE_PIXELS = 16_000_000

/**
 * How long a run encodes images at most, in milliseconds: 10 minutes. The
 * images that wait get their variants at the next deployment (review round 3).
 */
export const VARIANT_TIME_LIMIT = 10 * 60_000

/** What the making of the variants of images needs (issue 87, R92). */
export interface VariantRun {
    /** The attachment folder of the machine, where the file of each image is. */
    readonly attachments: AttachmentFolder
    /** Makes the variants of an image, as `DeployRun.encode`. */
    readonly encode?: DeployRun['encode']
    readonly log: (line: string) => void
    /** The clock of the time limit. */
    readonly now: () => Date
    /** The time limit of the encodes of the run. By default `VARIANT_TIME_LIMIT`. */
    readonly encodeTimeLimit?: number
    /** Where the run is, as `DeployRun.place`. */
    readonly place?: Place
    /** Runs before each batch of images: an image of a key that it gives stays on the machine. */
    readonly recheck?: Recheck
}

/** What the making of the variants did. */
export interface VariantResult {
    /** The variants uploaded. */
    readonly uploaded: number
    /** One line per image that has no variant or lacks some, with its name and its key. */
    readonly warnings: string[]
}

/**
 * Makes each variant of the images that the storage lacks from the file of
 * the folder, and uploads it (issue 87, R92). An image whose variants the
 * storage has is never read. A variant never blocks a deployment: an image
 * whose file is not in the folder, is above the size limit, is not the file
 * of its key or cannot be encoded, and a variant that cannot be uploaded,
 * give a warning with the name and the key of the image, and its pages give
 * the file of the image instead (the resolver). An image of more than
 * `MAX_VARIANT_PIXELS` has none, with a warning. The images of more than
 * `LARGE_IMAGE_PIXELS` are encoded one at a time, then the others four at a
 * time. No image starts after the time limit of the run: the ones that wait
 * give one warning, and the next run makes them. A build at Cloudflare has no
 * attachment folder: the images whose files it lacks give one warning, with
 * their keys and never a name (R196). It throws only when `recheck` does.
 *
 * @param stored the names that the storage has
 */
export async function makeVariants(
    run: VariantRun,
    images: readonly ReleaseImage[],
    storage: AttachmentStorage,
    stored: ReadonlySet<string>,
    progress?: RunProgress
): Promise<VariantResult> {
    const warnings: string[] = []
    let uploaded = 0
    const cloud = run.place === 'cloud'
    const what = (image: ReleaseImage): string =>
        cloud ? `the image ${image.key}` : `the image ${image.name} (${image.key})`
    const tooLarge = (image: ReleaseImage): void => {
        warnings.push(
            `${what(image)} has more than ${String(MAX_VARIANT_PIXELS / 1_000_000)} million pixels, so it has no variant and its pages give its file`
        )
    }
    const fail = (image: ReleaseImage, why: string): void => {
        warnings.push(
            `the variants of ${what(image)} were not made, so its pages give its file: ${why}`
        )
    }
    const wanted: ReleaseImage[] = []
    for (const image of images) {
        if (image.variants.length === 0) {
            tooLarge(image)
        } else if (
            image.variants.some((variant) => !stored.has(variantKey(image.key, variant.step)))
        ) {
            wanted.push(image)
        }
    }
    const ready: ReleaseImage[] = []
    const absent: string[] = []
    for (const image of wanted) {
        try {
            if (!(await run.attachments.exists(image.key))) {
                if (cloud) {
                    absent.push(image.key)
                    continue
                }
                fail(image, 'its file is not in the attachment folder')
            } else if ((await run.attachments.size(image.key)) > MAX_ATTACHMENT_SIZE) {
                fail(image, 'its file is above the size limit')
            } else if (run.encode === undefined) {
                fail(image, 'nothing on this machine makes the variants of an image')
            } else {
                ready.push(image)
            }
        } catch (error) {
            fail(image, messageOf(error))
        }
    }
    if (absent.length > 0) {
        warnings.push(
            `the attachment storage lacks variants of ${String(absent.length)} images, so their pages give their files: ${UPLOAD_AHEAD}: ${absent.join(', ')}`
        )
    }
    const encode = run.encode
    const limit = run.encodeTimeLimit ?? VARIANT_TIME_LIMIT
    const start = run.now().getTime()
    let waiting = 0
    /** The failure of the encoder, after which no image is encoded, and the images it left. */
    let unavailable: { why: string; images: number } | undefined
    let made = 0
    const make = async (image: ReleaseImage): Promise<void> => {
        await progress?.checkpoint()
        try {
            await makeOne(image)
        } finally {
            made += 1
            progress?.count('images', made, ready.length)
        }
    }
    const makeOne = async (image: ReleaseImage): Promise<void> => {
        if (encode === undefined) {
            return
        }
        if (unavailable !== undefined) {
            unavailable.images += 1
            return
        }
        if (run.now().getTime() - start >= limit) {
            waiting += 1
            return
        }
        let files: readonly Uint8Array[]
        try {
            const bytes = await run.attachments.read(image.key)
            if (createHash('sha256').update(bytes).digest('hex') !== image.key) {
                throw new Error('the file of the attachment folder is not the file of its key')
            }
            files = await encode(bytes, image)
            if (files.length !== image.variants.length) {
                throw new Error(
                    `${String(files.length)} variants were made, not ${String(image.variants.length)}`
                )
            }
        } catch (error) {
            if (error instanceof EncoderUnavailableError) {
                unavailable ??= { why: error.message, images: 0 }
                unavailable.images += 1
            } else if (error instanceof TooManyPixelsError) {
                // An image that moves: its frames together are too large.
                tooLarge(image)
            } else {
                fail(image, messageOf(error))
            }
            return
        }
        for (const [index, variant] of image.variants.entries()) {
            const name = variantKey(image.key, variant.step)
            const bytes = files[index]
            if (bytes === undefined || stored.has(name)) continue
            try {
                await storage.put(name, bytes)
                uploaded += 1
            } catch (error) {
                fail(image, `the upload of ${name} failed: ${messageOf(error)}`)
            }
        }
    }
    const large = (image: ReleaseImage): boolean => image.width * image.height > LARGE_IMAGE_PIXELS
    progress?.start('images', ready.length)
    const imageKey = (image: ReleaseImage): string => image.key
    await inBatches(ready.filter(large), imageKey, run.recheck, make, 1)
    await inBatches(
        ready.filter((image) => !large(image)),
        imageKey,
        run.recheck,
        make,
        PARALLEL_ENCODES
    )
    progress?.end('images')
    if (unavailable !== undefined) {
        warnings.push(
            `the variants of ${String(unavailable.images)} images were not made, so their pages give their files: sharp cannot load on this machine (${unavailable.why})`
        )
    }
    if (waiting > 0) {
        warnings.push(
            `the variants of ${String(waiting)} images were not made in the time limit of ${String(limit / 60_000)} minutes of this run, so their pages give their files: the next deployment or bun run variants makes them`
        )
    }
    run.log(`uploaded ${String(uploaded)} variants of images to the attachment storage`)
    return { uploaded, warnings: warnings.sort() }
}

/** What an upload ahead of a build takes (issue 290, R196). */
export interface AheadRun extends VariantRun {
    readonly storage: AttachmentStorage
    /** The checks of the copy of the content store (`checkCopyForUpload()`). It throws when it refuses. */
    readonly guard: () => Promise<unknown>
    /** Checks, after the reads of the copy, that it is still what `guard` checked. It throws when not. */
    readonly unmoved: () => Promise<void>
    /** The keys of the attachments of the published entries of the copy. */
    readonly usedKeys: () => Promise<readonly string[]>
    /** The keys that the guards withdrew (`withdrawn.json` of the copy). */
    readonly withdrawnKeys: () => Promise<readonly string[]>
    readonly images: () => Promise<readonly ReleaseImage[]>
    /** The steps, the counts and the stop request, as `DeployRun.progress`. */
    readonly progress?: RunProgress
}

/** What an upload ahead of a build did. */
export interface AheadResult {
    /** The attachments uploaded. */
    readonly attachments: number
    /** The images of the release that have variants. */
    readonly images: number
    /** The variants uploaded. */
    readonly variants: number
    readonly warnings: readonly string[]
}

/**
 * Uploads what a build with no attachment folder needs (issue 290, R196,
 * `bun run variants`): each attachment of the published entries that the
 * storage lacks, with the checks of a deployment (`upload()`), then the
 * missing variants of their images. Nothing leaves the machine before the
 * copy passed its checks, a withdrawn key never does, and nothing is
 * deleted. The withdrawn keys and the copy are checked again before each batch
 * of files, so a key withdrawn during the run stays on the machine from there. It throws when an attachment is not in the storage at its end; a
 * variant that cannot be made is a warning.
 *
 * No page names these files yet, so the site serves none of them. The next
 * deployment treats them as any file of the storage: a takedown or a guard
 * deletes them, and so does the cleanup of a release that does not use them.
 */
export async function uploadAhead(run: AheadRun): Promise<AheadResult> {
    await run.guard()
    const withdrawn = new Set(await run.withdrawnKeys())
    const used = (await run.usedKeys()).filter((key) => !withdrawn.has(key))
    const images = (await run.images()).filter((image) => !withdrawn.has(image.key))
    await run.unmoved()
    const recheck: Recheck = async () => {
        const now = new Set(await run.withdrawnKeys())
        await run.unmoved()
        return now
    }
    const stored = new Set(await run.storage.list())
    let attachments = 0
    await upload(
        run,
        used,
        run.storage,
        stored,
        () => {
            attachments += 1
        },
        recheck
    )
    const made = await makeVariants({ ...run, recheck }, images, run.storage, stored, run.progress)
    return {
        attachments,
        images: images.length,
        variants: made.uploaded,
        warnings: made.warnings
    }
}

/**
 * Reads the record that the host gives until `accept` takes it on
 * `inARow` reads in a row, at most `checks` times. It gives that record, or
 * `undefined` and the last record that it read.
 */
async function waitForRecord(
    live: LiveRecord,
    wait: (milliseconds: number) => Promise<void>,
    accept: (record: DeploymentRecord | undefined) => boolean
): Promise<{ accepted: boolean; last: DeploymentRecord | undefined }> {
    let row = 0
    let last: DeploymentRecord | undefined
    for (let check = 1; check <= live.checks; check += 1) {
        last = deploymentRecordFrom(await live.read().catch(() => undefined))
        row = accept(last) ? row + 1 : 0
        if (row >= live.inARow) {
            return { accepted: true, last }
        }
        if (check < live.checks) {
            await wait(live.pause)
        }
    }
    return { accepted: false, last }
}

/** What a revert takes (BUILD-07). */
export interface RevertRun {
    /** Makes the release before the live one live again. It throws when it fails. */
    readonly rollback: () => Promise<void>
    /**
     * The subjects of the commits after `from` up to `to` in the copy of the
     * content store that deleted a manifest entry (a takedown, a forced
     * removal, any other commit; issue 120), read from their content, or
     * `undefined` when the copy does not know them.
     */
    readonly removalsBetween: (from: string, to: string) => Promise<string[] | undefined>
    readonly live: LiveRecord
    readonly wait: (milliseconds: number) => Promise<void>
}

/** What a revert did: the records that the host gave before and after it. */
export interface RevertResult {
    readonly before: DeploymentRecord
    readonly after: DeploymentRecord | undefined
    /** True when the host gave the record of the release before on reads in a row. */
    readonly changed: boolean
}

/**
 * Goes back to the release before (BUILD-07). The live record names the
 * release that it replaced; a revert that would bring back a note that a
 * takedown or a forced removal took away in between is refused (a commit
 * that deleted a manifest entry, whatever its subject says, issue 120), and
 * so is a live release that names no release before it,
 * and a live release that moved the host to another content store.
 * Then it rolls back and reads the host until it gives the record of the
 * release before on reads in a row, a bounded number of times. It throws
 * when it refuses.
 */
export async function revertRelease(run: RevertRun): Promise<RevertResult> {
    const value = await run.live.read()
    const before = value === undefined ? undefined : deploymentRecordFrom(value)
    const target = before?.previous
    if (before === undefined || target === undefined || target === null) {
        throw new Error(
            'the live release names no release before it with a record: deploy a new release instead'
        )
    }
    if (before.newContentStore === true) {
        throw new Error(
            'the live release moved the host to another content store, so the release before has other content: deploy a new release instead'
        )
    }
    if (before.contentRevision !== null && target.contentRevision !== null) {
        const removals = await run.removalsBetween(target.contentRevision, before.contentRevision)
        if (removals === undefined) {
            throw new Error(
                `the copy of the content store does not know ${target.contentRevision} and ${before.contentRevision}: fetch the copy`
            )
        }
        if (removals.length > 0) {
            throw new Error(
                `a takedown or a forced removal lies between the release before and the live one (${removals.join('; ')}): deploy a new release instead`
            )
        }
    }
    await run.rollback()
    const { accepted, last } = await waitForRecord(run.live, run.wait, (seen) =>
        sameRecord(target, seen)
    )
    return { before, after: last, changed: accepted }
}

/** True when two records name the same build. */
function sameRecord(one: ReleaseBuild, two: ReleaseBuild | undefined): boolean {
    return (
        two !== undefined &&
        one.contentRevision === two.contentRevision &&
        one.siteRevision === two.siteRevision &&
        one.builtAt === two.builtAt
    )
}

/**
 * The deployment record that a host gives (STORE-08), as JSON, or
 * `undefined` when it answers "not found" (no record). Any other failure
 * throws. The record is never kept, so each
 * read asks the host.
 */
export async function readHostRecord(
    url: string,
    fetch: (url: URL, init: RequestInit) => Promise<Response> = (address, init) =>
        globalThis.fetch(address, init)
): Promise<unknown> {
    const response = await fetch(new URL(DEPLOYMENT_RECORD_FILE, url), { cache: 'no-store' })
    if (response.status === 404) {
        await response.body?.cancel()
        return undefined
    }
    if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`the host answers ${String(response.status)} for ${DEPLOYMENT_RECORD_FILE}`)
    }
    return (await response.json()) as unknown
}

/** The time limit of each call to the host or to IndexNow, in milliseconds (review of issue 54). */
export const SEARCH_TIME_LIMIT = 10_000

/**
 * The object of the bucket of the target that holds the URLs that IndexNow
 * did not take (issue 290, R195): every place that deploys shares it. The name
 * is in the namespace `-/` that the site reserves, and it is neither an
 * attachment nor a variant (`imageKeyOf()`): the Worker never serves it, and
 * the cleanup never deletes, counts or reports it (`isPendingName()`).
 */
export const INDEXNOW_PENDING_KEY = '-/deploy-state/indexnow-pending.json'

/** True for the name of the list of IndexNow in the object storage. */
export function isPendingName(name: string): boolean {
    return name === INDEXNOW_PENDING_KEY
}

/**
 * The object of the same bucket that holds the link previews that the places
 * share (issue 290, R197), under the same rules: never served, and never
 * deleted, counted or reported by the cleanup.
 */
export const SHARED_PREVIEWS_KEY = '-/deploy-state/link-previews.json'

/** What a state object needs from the object storage of the target. */
export interface StateStorage {
    /** The text of an object; `undefined` when it does not exist. It throws on any other failure. */
    read(key: string): Promise<string | undefined>
    /** Stores an object. */
    put(key: string, bytes: Uint8Array): Promise<void>
}

/** The URLs of a JSON list of texts; it throws, naming `what`, for any other text. */
function urlListFrom(text: string, what: string): string[] {
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        value = undefined
    }
    if (
        !Array.isArray(value) ||
        !value.every((item): item is string => typeof item === 'string' && URL.canParse(item))
    ) {
        throw new Error(`${what} is not a list of URLs`)
    }
    return value
}

/**
 * The URLs that IndexNow did not take, in the object storage of the target.
 * The run holds the shared lock of the deployments, so no other run writes
 * between its read and its write. An object that does not exist holds none.
 */
export function pendingUrls(storage: StateStorage): NonNullable<SearchHost['pending']> {
    return {
        read: async () => {
            const text = await storage.read(INDEXNOW_PENDING_KEY)
            try {
                return text === undefined ? [] : urlListFrom(text, 'it')
            } catch (error) {
                throw new Error(
                    `${messageOf(error)}: delete the object ${INDEXNOW_PENDING_KEY} of the bucket of the target, and the next deployment starts a new list`,
                    { cause: error }
                )
            }
        },
        write: (urls) =>
            storage.put(
                INDEXNOW_PENDING_KEY,
                new TextEncoder().encode(`${JSON.stringify(urls, null, 4)}\n`)
            )
    }
}

/** The file of this machine that held the list before it was shared (issue 290). */
export function earlierPendingUrls(file: string): NonNullable<SearchHost['earlier']> {
    return {
        read: async () => {
            let text: string
            try {
                text = await readFile(file, 'utf8')
            } catch (error) {
                if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
                    return undefined
                }
                throw error
            }
            return urlListFrom(text, file)
        },
        remove: () => rm(file, { force: true })
    }
}

/**
 * The search engines of a deployment target (issue 54), with `fetch` as a
 * port: the live files are read from the host of the target, and IndexNow
 * gets batches only for the canonical host of the site, when the target is
 * not marked noindex (IDX-26): never from a preview host.
 */
export function searchHostOf(
    target: { readonly host: string; readonly noindex: boolean },
    fetch: (url: URL, init: RequestInit) => Promise<Response> = (address, init) =>
        globalThis.fetch(address, init),
    /** Where the URLs that IndexNow did not take wait, and the old file of this machine. */
    kept?: { readonly storage: StateStorage; readonly file: string }
): SearchHost {
    const url = `https://${target.host}/`
    const read = async (path: string): Promise<string | null> => {
        const response = await fetch(new URL(path, url), {
            cache: 'no-store',
            signal: AbortSignal.timeout(SEARCH_TIME_LIMIT)
        })
        if (response.status === 404) {
            await response.body?.cancel()
            return null
        }
        if (!response.ok) {
            await response.body?.cancel()
            throw new Error(`the host answers ${String(response.status)} for ${path}`)
        }
        return await response.text()
    }
    if (target.noindex || target.host !== new URL(SITE_ORIGIN).host) {
        return { read }
    }
    return {
        read,
        ...(kept === undefined
            ? {}
            : { pending: pendingUrls(kept.storage), earlier: earlierPendingUrls(kept.file) }),
        submit: async (batch) => {
            const response = await fetch(new URL(INDEXNOW_ENDPOINT), {
                method: 'POST',
                signal: AbortSignal.timeout(SEARCH_TIME_LIMIT),
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify(batch)
            })
            await response.body?.cancel()
            if (response.status !== 200 && response.status !== 202) {
                throw new Error(`IndexNow answers ${String(response.status)}`)
            }
        }
    }
}
