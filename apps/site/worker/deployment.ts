// The deployment of a release to a host (issue 30, HOST-01, IDX-26): the
// configuration of the Worker that wrangler deploys, and the `_headers` file
// of the static files. The names of a host come from a target file that is
// kept in a private place: no name of an account or of a host is in this
// repository. `scripts/deploy.ts` writes both files and runs wrangler.

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
    ASSET_FOLDERS,
    BROTLI_FOLDERS,
    hasVariants,
    imageVariants,
    MAP_HEAD_FILE,
    mapHeadFrom,
    mapPartFile,
    mapPartFrom,
    MAX_VARIANT_PIXELS,
    MCP_SERVER_CARD_FILE,
    PAGE_POLICY_FILE,
    pagePolicyFrom,
    RESOLVER_MAP_FILE,
    SECURITY_HEADERS,
    VARIANT_WIDTHS,
    type ImageVariant,
    type MapHead
} from '@dsebastien-website/resolver'
import {
    ANALYTICS_VARIABLE,
    analyticsFrom,
    type AnalyticsSettings
} from '../src/analytics/analytics.ts'
import { readPublishedCanvases, readPublishedNotes } from '../src/content-store.ts'
import { FULL_TEXT_BASE, TITLES_FOLDER } from '../src/search/paths.ts'
import { HOST_NAME } from '../src/host-name.ts'
import { AGENT_SEARCH_RATE, SEARCH_LIMITER_BINDING } from './agent-search.ts'

/** Where a release goes. */
export interface DeployTarget {
    /** The account of the host: 32 hexadecimal digits. */
    readonly accountId: string
    /** The name of the Worker. */
    readonly worker: string
    /** The name of the bucket of the attachment storage. */
    readonly bucket: string
    /** The host name that readers ask for. */
    readonly host: string
    /**
     * The zone of the account whose route sends the host to the Worker: a
     * custom hostname of this zone (Cloudflare for SaaS), or a name of the
     * zone that has a proxied DNS record.
     */
    readonly zone: string
    /** True on a preview host: every answer says `noindex` (IDX-26). */
    readonly noindex: boolean
    /**
     * The analytics of the host (AN-01): the site id and the addresses of the
     * proxy. Without them, the site of the target has no analytics.
     */
    readonly analytics?: AnalyticsSettings
    /**
     * The site id of production in the analytics, for the events of the
     * reports of the policy (issue 210): a preview target names it, since its
     * pages have no analytics. Without it, the site id of `analytics`.
     */
    readonly reportSiteId?: string
}

const CHECKS: Record<
    Exclude<keyof DeployTarget, 'analytics' | 'reportSiteId'>,
    (value: unknown) => boolean
> = {
    accountId: (value) => typeof value === 'string' && /^[0-9a-f]{32}$/u.test(value),
    worker: (value) =>
        typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(value),
    bucket: (value) =>
        typeof value === 'string' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(value),
    host: (value) => typeof value === 'string' && HOST_NAME.test(value),
    zone: (value) => typeof value === 'string' && HOST_NAME.test(value),
    noindex: (value) => typeof value === 'boolean'
}

/** Reads a target file. It throws with the name of the first field that is wrong. */
export function targetFrom(value: unknown): DeployTarget {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('the target of a deployment must be an object')
    }
    const fields: Record<string, unknown> = { ...value }
    for (const key of Object.keys(fields)) {
        if (!Object.hasOwn(CHECKS, key) && key !== 'analytics' && key !== 'reportSiteId') {
            throw new Error(`the target of a deployment has an unknown field: ${key}`)
        }
    }
    for (const [key, check] of Object.entries(CHECKS)) {
        if (!check(fields[key])) {
            throw new Error(`the target of a deployment has a wrong or missing ${key}`)
        }
    }
    const reportSiteId = fields['reportSiteId']
    if (
        reportSiteId !== undefined &&
        (typeof reportSiteId !== 'string' || !HOST_NAME.test(reportSiteId))
    ) {
        throw new Error('the target of a deployment has a wrong reportSiteId')
    }
    return {
        accountId: String(fields['accountId']),
        worker: String(fields['worker']),
        bucket: String(fields['bucket']),
        host: String(fields['host']),
        zone: String(fields['zone']),
        noindex: fields['noindex'] === true,
        ...(Object.hasOwn(fields, 'analytics')
            ? { analytics: analyticsFrom(fields['analytics']) }
            : {}),
        ...(typeof reportSiteId === 'string' ? { reportSiteId } : {})
    }
}

/**
 * The variable of the analytics for the build of a target (AN-01): the
 * settings of the target, or an empty value, so that a variable of the shell
 * never gives a build analytics that its target does not have.
 */
export function analyticsVariable(target: DeployTarget): Record<string, string> {
    return {
        [ANALYTICS_VARIABLE]: target.analytics === undefined ? '' : JSON.stringify(target.analytics)
    }
}

/** A route of the Worker, as wrangler takes it. */
export interface WorkerRoute {
    readonly pattern: string
    readonly zone_name: string
}

/** The configuration of the Worker, as wrangler takes it. */
export interface WorkerConfiguration {
    readonly name: string
    readonly account_id: string
    readonly main: string
    readonly compatibility_date: string
    readonly workers_dev: false
    readonly preview_urls: false
    readonly routes: readonly WorkerRoute[]
    readonly assets: {
        readonly directory: string
        readonly binding: 'ASSETS'
        readonly html_handling: 'none'
        readonly not_found_handling: 'none'
        readonly run_worker_first: readonly string[]
    }
    readonly r2_buckets: readonly [
        { readonly binding: 'ATTACHMENTS'; readonly bucket_name: string }
    ]
    /**
     * `CSP_REPORT_SITE_ID`: the site id of the events of the reports of the
     * policy (issue 210); absent when the target names none.
     */
    readonly vars: {
        readonly NOINDEX: 'true' | 'false'
        readonly MAP_PARTS?: string
        readonly CSP_REPORT_SITE_ID?: string
    }
    /** The rate limit of the search endpoint for agents (issue 218): the binding `SEARCH_LIMITER`. */
    readonly ratelimits: readonly [
        {
            readonly name: typeof SEARCH_LIMITER_BINDING
            readonly namespace_id: string
            readonly simple: { readonly limit: number; readonly period: 10 | 60 }
        }
    ]
    /** The Durable Object of the daily cap of the reports of the policy (issue 210). */
    readonly durable_objects: {
        readonly bindings: readonly [
            { readonly name: typeof CAP_BINDING; readonly class_name: typeof CAP_CLASS }
        ]
    }
    /** The migration that makes the class of the cap, with SQLite storage. */
    readonly migrations: readonly [
        { readonly tag: string; readonly new_sqlite_classes: readonly [typeof CAP_CLASS] }
    ]
    readonly observability: { readonly enabled: true }
}

/** The binding and the class of the Durable Object of the cap of the reports (issue 210). */
const CAP_BINDING = 'CSP_REPORT_CAP'
const CAP_CLASS = 'CspReportCap'

/**
 * The namespace of the rate limit of a Worker: a positive integer that the
 * name of the Worker gives (FNV-1a), so the same Worker always has the same
 * namespace, and two Workers of the account have another one in practice.
 * The namespace is in the configuration: no step in the dashboard.
 */
export function rateLimitNamespace(worker: string): string {
    let hash = 0x811c9dc5
    for (const byte of new TextEncoder().encode(worker)) {
        hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
    }
    return String(1000 + (hash % 900_000_000))
}

/**
 * The configuration of the Worker of a target. The static files give a file
 * only by its exact name (`html_handling` and `not_found_handling` are
 * `none`): with another value they redirect the `.html` paths and the Worker
 * answers 500 (issue 117). The Worker runs first for every path but the
 * folders of the files that the pages load, and it runs for the ones of these
 * folders with Brotli copies (`BROTLI_FOLDERS`, issue 228). The host is always a route of
 * the zone, never a custom domain: wrangler replaces the DNS record of a
 * custom domain without a question when it runs with no terminal, so a wrong
 * host would take over a live name. A route changes no DNS record.
 *
 * @param paths `main`: the entry of the Worker; `dist`: the output of the build.
 * @param mapParts the count of the parts of the resolver map of the output
 * (issue 121): the first request of an instance reads the part of its path
 * while it reads the head of the map.
 */
export function workerConfiguration(
    target: DeployTarget,
    paths: { readonly main: string; readonly dist: string },
    mapParts?: number
): WorkerConfiguration {
    const reportSiteId = reportSiteIdOf(target)
    return {
        name: target.worker,
        account_id: target.accountId,
        main: paths.main,
        compatibility_date: '2026-11-01',
        workers_dev: false,
        preview_urls: false,
        routes: [{ pattern: `${target.host}/*`, zone_name: target.zone }],
        assets: {
            directory: paths.dist,
            binding: 'ASSETS',
            html_handling: 'none',
            not_found_handling: 'none',
            run_worker_first: [
                '/*',
                ...ASSET_FOLDERS.filter((folder) => !BROTLI_FOLDERS.includes(folder)).map(
                    (folder) => `!/${folder}/*`
                )
            ]
        },
        r2_buckets: [{ binding: 'ATTACHMENTS', bucket_name: target.bucket }],
        vars: {
            NOINDEX: target.noindex ? 'true' : 'false',
            ...(mapParts === undefined ? {} : { MAP_PARTS: String(mapParts) }),
            ...(reportSiteId === undefined ? {} : { CSP_REPORT_SITE_ID: reportSiteId })
        },
        ratelimits: [
            {
                name: SEARCH_LIMITER_BINDING,
                namespace_id: rateLimitNamespace(target.worker),
                simple: AGENT_SEARCH_RATE
            }
        ],
        // The names are in the code: a deployment needs no step in the
        // dashboard, and the host applies a migration tag only once.
        durable_objects: { bindings: [{ name: CAP_BINDING, class_name: CAP_CLASS }] },
        migrations: [{ tag: 'csp-report-cap-1', new_sqlite_classes: [CAP_CLASS] }],
        observability: { enabled: true }
    }
}

/** The site id of the events of the reports of a target: its own, or the one of its analytics. */
function reportSiteIdOf(target: DeployTarget): string | undefined {
    return target.reportSiteId ?? target.analytics?.siteId
}

/**
 * The rules of the files that are kept for a year, because their names hold a
 * hash of their content: the files of the pages, the link previews, and the
 * search files that are named by their hash (the parts of the title index
 * under `titles/`, and the fragments, the index parts, the filters and the
 * meta file of Pagefind). A search file with a fixed name (the keys file
 * `titles.json`, `pagefind-entry.json`, the scripts and the engines) is not
 * here: it keeps its check at each use.
 */
export const LONG_CACHE_PATHS: readonly string[] = [
    '/_astro/*',
    '/-/link-previews/*',
    `${TITLES_FOLDER}/*`,
    `${FULL_TEXT_BASE}fragment/*`,
    `${FULL_TEXT_BASE}index/*`,
    `${FULL_TEXT_BASE}filter/*`,
    `${FULL_TEXT_BASE}pagefind.*.pf_meta`
]

/**
 * The whole `_headers` file of the static files: the deployment writes it
 * into the output, over any file of that name. On every host, the files of
 * `LONG_CACHE_PATHS` are kept for a year: they are named
 * with a hash of their bytes, and the host gives them `max-age=0,
 * must-revalidate` by default. On a preview host, it marks every static file
 * noindex; that is what covers the files that the host gives without the
 * Worker (`/_astro/`, `/-/search/`, `/-/folders/`,
 * `/-/link-previews/`), because the Worker marks its own answers. Every static file gets the security headers that
 * the Worker gives to its answers (SEC-01).
 */
export function headersFile(target: DeployTarget): string {
    const immutable = LONG_CACHE_PATHS.map(
        (path) => `${path}\n  Cache-Control: public, max-age=31536000, immutable\n`
    ).join('')
    const every = [
        '/*',
        ...Object.entries(SECURITY_HEADERS).map(([name, value]) => `  ${name}: ${value}`),
        ...(target.noindex ? ['  X-Robots-Tag: noindex'] : [])
    ]
    return `${immutable}${every.join('\n')}\n`
}

/**
 * Why a folder is not the output of a build, or `undefined` when it is. A
 * deployment puts the whole folder on the host: a wrong folder (an empty
 * `--dist` is the working folder) would publish files that are no release.
 */
export async function checkOutput(folder: string): Promise<string | undefined> {
    const kind = await stat(folder).catch(() => undefined)
    if (kind?.isDirectory() !== true) {
        return `${folder} is not a folder`
    }
    const map = await stat(join(folder, MAP_HEAD_FILE)).catch(() => undefined)
    if (map?.isFile() !== true) {
        return `${folder} is not the output of a build: it has no resolver map (${MAP_HEAD_FILE})`
    }
    // Every part of the map must be there and be right: a host that lacks one,
    // or reads one that is not right, answers 500 for each path of that part
    // (issue 121).
    let head: MapHead
    try {
        head = mapHeadFrom(
            JSON.parse(await readFile(join(folder, MAP_HEAD_FILE), 'utf8')) as unknown
        )
    } catch (error) {
        return error instanceof Error ? error.message : String(error)
    }
    for (let index = 0; index < head.parts; index += 1) {
        const file = join(folder, mapPartFile(index))
        const part = await stat(file).catch(() => undefined)
        if (part?.isFile() !== true) {
            return `the output lacks a part of its resolver map: ${mapPartFile(index)}`
        }
        try {
            mapPartFrom(JSON.parse(await readFile(file, 'utf8')) as unknown, head, index)
        } catch (error) {
            return error instanceof SyntaxError
                ? `${mapPartFile(index)} is not JSON`
                : error instanceof Error
                  ? error.message
                  : String(error)
        }
    }
    return undefined
}

/**
 * The whole `.assetsignore` file of the static files (issue 121): the files
 * of the output that the deployment does not upload. The whole resolver map
 * is for the checks of the build; the hosts read the map in parts, and the
 * whole map of the published notes comes near the size limit of a static file.
 */
export const ASSETS_IGNORE = `/${RESOLVER_MAP_FILE}
`

/** The files of the output that the host never gets, by their names in the output. */
const NOT_UPLOADED = new Set([RESOLVER_MAP_FILE, '.assetsignore'])

/** The attributes of the analytics tag of a page, or `undefined` when it has none. */
function analyticsTagOf(html: string): AnalyticsSettings | undefined {
    const tag = /<script\b[^>]*\sdata-domain="[^"]*"[^>]*>/u.exec(html)?.[0]
    if (tag === undefined) {
        return undefined
    }
    const attribute = (name: string): string =>
        new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag)?.[1] ?? ''
    return {
        siteId: attribute('data-domain'),
        script: attribute('src'),
        event: attribute('data-api')
    }
}

/**
 * Why an output has no right policy of its pages (SEC-01, issue 79), or
 * `undefined` when it has one. Every build writes it; the Worker and the
 * plain server keep a fallback policy only for a rollback to an older build,
 * so a deployment never puts a new output without it on the host.
 */
export async function checkOutputPolicy(folder: string): Promise<string | undefined> {
    const text = await readFile(join(folder, ...PAGE_POLICY_FILE.split('/')), 'utf8').catch(
        () => undefined
    )
    if (text === undefined) {
        return `the output has no ${PAGE_POLICY_FILE}: build it again`
    }
    try {
        pagePolicyFrom(text)
    } catch (error) {
        return error instanceof Error ? error.message : String(error)
    }
    return undefined
}

/**
 * Why the analytics of a built output are not the ones of the target, or
 * `undefined` when they are (AN-01). A deployment of `--dist` does not build:
 * the home page of the output says which site id and which proxy its pages
 * name, and an output for another target, or with analytics that the target
 * does not have, never goes to the host.
 */
export async function checkOutputAnalytics(
    folder: string,
    target: DeployTarget
): Promise<string | undefined> {
    const html = await readFile(join(folder, 'index.html'), 'utf8').catch(() => '')
    const built = analyticsTagOf(html)
    const wanted = target.analytics
    if (built === undefined && wanted === undefined) {
        return undefined
    }
    if (built === undefined) {
        return `the output has no analytics, and the target has the site id ${wanted?.siteId ?? ''}: build it for this target`
    }
    if (wanted === undefined) {
        return `the output has the analytics of the site id ${built.siteId}, and the target has none: build it for this target`
    }
    if (
        built.siteId !== wanted.siteId ||
        built.script !== wanted.script ||
        built.event !== wanted.event
    ) {
        return `the output has the analytics of the site id ${built.siteId}, not the ones of the target (${wanted.siteId}): build it for this target`
    }
    return undefined
}

/**
 * Why the MCP server that a built output names is not the one of the target
 * (issue 23), or `undefined` when it is. The files that name the server name
 * the host of the build, so an output of `--dist` for another host would send
 * the agents there. An output with no server card names no server.
 */
export async function checkOutputServer(
    folder: string,
    target: DeployTarget
): Promise<string | undefined> {
    const text = await readFile(join(folder, ...MCP_SERVER_CARD_FILE.split('/')), 'utf8').catch(
        () => undefined
    )
    if (text === undefined) {
        return undefined
    }
    let host: string | undefined
    try {
        const card = JSON.parse(text) as { remotes: { url: string }[] }
        host = card.remotes.map(({ url }) => new URL(url).host)[0]
    } catch {
        host = undefined
    }
    return host === target.host
        ? undefined
        : `the output names the MCP server of ${host ?? 'no host'}, not the one of the target (${target.host}): build it for this target`
}

/** The limits of the host for one release: a Worker version and its static files (BUILD-08). */
export interface HostLimits {
    /** The most files of the static files of one Worker version. */
    readonly files: number
    /** The largest size of one static file, in bytes. */
    readonly fileSize: number
}

/** The limits of the host on its paid plan (R75): 100,000 files, 25 MiB per file. */
export const HOST_LIMITS: HostLimits = { files: 100_000, fileSize: 25 * 1024 * 1024 }

/** The count of files from which a deployment warns (issue 232): 10,000 before the limit of the host. */
export const FILE_WARNING = 90_000

/** The class of a file of the output, for the counts: its first folder, two levels under `-/`. */
function classOf(name: string): string {
    const parts = name.split('/')
    if (parts.length === 1) {
        return '/'
    }
    return parts[0] === '-' && parts.length > 2 ? `-/${parts[1] ?? ''}` : (parts[0] ?? '/')
}

/** The names of the files of the output that go to the host, relative to its folder. */
async function hostedNames(folder: string): Promise<string[]> {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    return entries
        .filter((entry) => entry.isFile())
        .map((entry) =>
            join(entry.parentPath, entry.name)
                .slice(folder.length + 1)
                .replaceAll('\\', '/')
        )
        .filter((name) => !NOT_UPLOADED.has(name))
}

/** The number of files of the output that go to the host. */
export async function hostedFiles(folder: string): Promise<number> {
    return (await hostedNames(folder)).length
}

/**
 * The warning of a release that comes near the limit of files of the host
 * (issue 232), or `undefined`: above the limit, `checkOutputLimits()` stops it.
 */
export function fileCountWarning(files: number | undefined): string | undefined {
    return files === undefined || files < FILE_WARNING
        ? undefined
        : `the site has ${String(files)} files, and the host refuses a new version above ${String(HOST_LIMITS.files)}: make room before then`
}

/**
 * Why the output of a build breaks a limit of the host, or `undefined` when
 * it does not (BUILD-08). It counts every file of the output, the files that
 * the deployment writes into it too, and names the counts of each class of
 * files, so the message says what grew. A file above the size limit is named
 * by its name in the output: a name of the build, never a vault path.
 */
export async function checkOutputLimits(
    folder: string,
    limits: HostLimits = HOST_LIMITS
): Promise<string | undefined> {
    const names = await hostedNames(folder)
    const files = names.length
    const counts = new Map<string, number>()
    const large: string[] = []
    for (const name of names) {
        counts.set(classOf(name), (counts.get(classOf(name)) ?? 0) + 1)
        if ((await stat(join(folder, name))).size > limits.fileSize) {
            large.push(name)
        }
    }
    if (files > limits.files) {
        const classes = [...counts.entries()]
            .sort(([one], [two]) => (one < two ? -1 : one > two ? 1 : 0))
            .map(([name, count]) => `${name}: ${String(count)}`)
            .join(', ')
        return `the release has ${String(files)} files, and the host takes ${String(limits.files)} at most (${classes})`
    }
    if (large.length > 0) {
        return `the host takes files of ${String(limits.fileSize)} bytes at most, and these are larger: ${large.sort().join(', ')}`
    }
    return undefined
}

/** The build that a deployment record names: its revisions and its time. */
export interface ReleaseBuild {
    /**
     * The commit of the copy of the content store that the build read.
     * `null` for an output that was built elsewhere (`--dist`).
     */
    readonly contentRevision: string | null
    /** The commit of the code of the site. */
    readonly siteRevision: string
    /** The time when the build ended, in UTC, to the second. */
    readonly builtAt: string
}

/**
 * The deployment record of a release (STORE-08): the file
 * `/-/deployment.json` of the output. The deployment writes it after the
 * build; it reads it on the host to know that its release is live, and the
 * tool reads it to show what is live.
 */
export interface DeploymentRecord extends ReleaseBuild {
    /**
     * The build of the release that was live when this one was deployed, so
     * that a revert knows where it goes. `null` when the host had no record.
     * Missing in a record of a release deployed before it existed.
     */
    readonly previous?: ReleaseBuild | null
    /**
     * True when this release moved the host to another content store (issue
     * 127): `previous` came from a content store that the copy did not know.
     * Missing otherwise.
     */
    readonly newContentStore?: true
    /**
     * The sealed commit whose files the build read, when it is not the
     * content revision (R104): a takedown on a state that is not sealed
     * builds the last trusted sealed state without the notes that it
     * removes, and names the commit of the takedown as its content revision.
     * Missing otherwise.
     */
    readonly builtFrom?: string
    /**
     * The generation of the image variants that the pages of the release
     * name (issue 87, R92): the cleanup keeps the variants of that generation
     * while it keeps the release. Missing in a record of a release with no
     * variants.
     */
    readonly variants?: number
    /**
     * The number of files that the release put on the host (issue 232), so
     * that a machine that waits for a build at Cloudflare can warn before
     * the limit. Missing in a record of a release deployed before it existed.
     */
    readonly files?: number
}

const REVISION = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u

/** Reads the three fields of a build. `undefined` when they are not one. */
function releaseBuildFrom(value: unknown): ReleaseBuild | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined
    }
    const fields: Record<string, unknown> = { ...value }
    const { contentRevision, siteRevision, builtAt } = fields
    if (
        (contentRevision !== null &&
            (typeof contentRevision !== 'string' || !REVISION.test(contentRevision))) ||
        typeof siteRevision !== 'string' ||
        !REVISION.test(siteRevision) ||
        typeof builtAt !== 'string' ||
        !TIME.test(builtAt)
    ) {
        return undefined
    }
    return { contentRevision, siteRevision, builtAt }
}

/** Reads a deployment record, as the host gives it. `undefined` when it is not one. */
export function deploymentRecordFrom(value: unknown): DeploymentRecord | undefined {
    const build = releaseBuildFrom(value)
    if (build === undefined || typeof value !== 'object' || value === null) {
        return undefined
    }
    let move: {
        newContentStore?: true
        variants?: number
        files?: number
        builtFrom?: string
    } = {}
    if ('newContentStore' in value && value.newContentStore !== undefined) {
        if (value.newContentStore !== true) {
            return undefined
        }
        move = { newContentStore: true }
    }
    if ('variants' in value && value.variants !== undefined) {
        if (
            typeof value.variants !== 'number' ||
            !Number.isSafeInteger(value.variants) ||
            value.variants < 1
        ) {
            return undefined
        }
        move = { ...move, variants: value.variants }
    }
    if ('files' in value && value.files !== undefined) {
        if (
            typeof value.files !== 'number' ||
            !Number.isSafeInteger(value.files) ||
            value.files < 1
        ) {
            return undefined
        }
        move = { ...move, files: value.files }
    }
    if ('builtFrom' in value && value.builtFrom !== undefined) {
        if (typeof value.builtFrom !== 'string' || !REVISION.test(value.builtFrom)) {
            return undefined
        }
        move = { ...move, builtFrom: value.builtFrom }
    }
    if (!('previous' in value) || value.previous === undefined) {
        return { ...build, ...move }
    }
    if (value.previous === null) {
        return { ...build, previous: null, ...move }
    }
    const previous = releaseBuildFrom(value.previous)
    return previous === undefined ? undefined : { ...build, previous, ...move }
}

/** The variables that can hold the token of a deployment, in their order. */
const TOKEN_VARIABLES = ['NOTES_DEPLOY_CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_TOKEN'] as const

/** The words of the names of the variables that can hold a secret, in any letter case (a deploy hook is one). */
const SECRET_WORDS = /TOKEN|SECRET|KEY|PASSWORD|HOOK/iu

/**
 * The environment without every variable whose name holds TOKEN, SECRET,
 * KEY, PASSWORD or HOOK, in any letter case: the steps that run code of packages
 * (the pull, the install, the build) never get the token of the deployment
 * or another secret of the machine.
 */
export function withoutTokens(
    environment: Record<string, string | undefined>
): Record<string, string | undefined> {
    return Object.fromEntries(
        Object.entries(environment).filter(([name]) => !SECRET_WORDS.test(name))
    )
}

/**
 * The heap limit of Node for the build of the site, in MB (issue 209): the
 * build of a full content store goes past the default limit of about 4 GB.
 * Node takes only the memory that it needs: this is a ceiling. 6144 keeps a
 * margin of 2 GB over 4096, the lowest limit that passed a full build, and
 * fits a build machine of 8 GB (issue 232, R184).
 */
export const BUILD_HEAP_MB = 6144

const HEAP_OPTION = /--max[-_]old[-_]space[-_]size\b/

/**
 * The `NODE_OPTIONS` of the build step: the options of the environment, and
 * the heap limit of the build unless the environment sets one already.
 */
export function buildHeapVariable(environment: Record<string, string | undefined>): {
    NODE_OPTIONS: string
} {
    const options = (environment['NODE_OPTIONS'] ?? '').trim()
    if (HEAP_OPTION.test(options)) {
        return { NODE_OPTIONS: options }
    }
    const heap = `--max-old-space-size=${String(BUILD_HEAP_MB)}`
    return { NODE_OPTIONS: options === '' ? heap : `${options} ${heap}` }
}

/**
 * The API token of a deployment: `NOTES_DEPLOY_CLOUDFLARE_API_TOKEN`, else
 * `CLOUDFLARE_API_TOKEN`. The deployment gives it to wrangler as
 * `CLOUDFLARE_API_TOKEN`. `undefined` when neither is set.
 */
export function deployToken(environment: Record<string, string | undefined>): string | undefined {
    for (const name of TOKEN_VARIABLES) {
        const value = environment[name]
        if (value !== undefined && value !== '') {
            return value
        }
    }
    return undefined
}

/**
 * The keys of the attachments that a release uses: the keys of the
 * attachments of the published entries (notes and canvases) of the manifest of the copy of the
 * content store, each one time, in their order. The build reads the same
 * manifest with the same reader.
 */
export async function usedAttachmentKeys(store: string): Promise<string[]> {
    const keys = new Set<string>()
    // The attachments of the cards of a canvas too (issue 165).
    for (const note of [
        ...(await readPublishedNotes(store)),
        ...(await readPublishedCanvases(store))
    ]) {
        for (const attachment of note.attachments) {
            keys.add(attachment.key)
        }
    }
    return [...keys].sort()
}

/** An image of a release that gets variants (issue 87, PERF-25). */
export interface ReleaseImage {
    /** The key of its file. */
    readonly key: string
    /** A name of its file, which gives its kind. */
    readonly name: string
    /** Its width and height in pixels, from the manifest. */
    readonly width: number
    readonly height: number
    /**
     * The variants that the pages of the release offer, from the size of the
     * manifest. None for an image above `MAX_VARIANT_PIXELS`: the deploy
     * warns about it.
     */
    readonly variants: readonly ImageVariant[]
}

/**
 * The images of a release whose variants its pages offer: each key one time,
 * with the variants of the first attachment of that key that has some, by
 * the order of the keys. The build reads the same manifest with the same
 * reader and the same rule (`imageVariants()`), so the deploy makes the
 * variants that the pages name. An image of a kind and a width with variants
 * but of more than `MAX_VARIANT_PIXELS` comes with none, so the deploy can
 * name it.
 */
export async function releaseImages(store: string): Promise<ReleaseImage[]> {
    const images = new Map<string, ReleaseImage>()
    // The attachments of the cards of a canvas too (issue 165).
    for (const note of [
        ...(await readPublishedNotes(store)),
        ...(await readPublishedCanvases(store))
    ]) {
        for (const attachment of note.attachments) {
            if (
                images.has(attachment.key) ||
                attachment.width === undefined ||
                attachment.height === undefined
            ) {
                continue
            }
            const { key, name, width, height } = attachment
            const variants = imageVariants(name, width, height)
            const tooLarge =
                hasVariants(name) &&
                width > VARIANT_WIDTHS[0] &&
                width * height > MAX_VARIANT_PIXELS
            if (variants.length > 0 || tooLarge) {
                images.set(key, { key, name, width, height, variants })
            }
        }
    }
    return [...images.values()].sort((one, two) =>
        one.key < two.key ? -1 : one.key > two.key ? 1 : 0
    )
}
