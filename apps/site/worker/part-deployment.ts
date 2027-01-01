import {
    LONG_CACHE_PATHS,
    workerConfiguration,
    type DeployTarget,
    type WorkerConfiguration
} from './deployment.ts'
import { RESOLVER_MAP_FILE, SECURITY_HEADERS } from '@dsebastien-website/resolver'

// The deployment of a part of the site as a Worker of its own (prototype of
// issue 309): its configuration, and the guard that lets a run touch the
// Worker of the part only. The name of that Worker comes from the target file,
// so no name of the host is here.

/** The part that this prototype deploys. */
export const PART = 'fr'

/** The name of the Worker of the part: the Worker of the site, then the part. */
export function partWorkerName(target: DeployTarget): string {
    return `${target.worker}-${PART}`
}

/** The configuration of the Worker of the part. It has no attachments, no reports and no rate limit. */
export interface PartConfiguration extends Pick<
    WorkerConfiguration,
    | 'name'
    | 'account_id'
    | 'main'
    | 'compatibility_date'
    | 'workers_dev'
    | 'preview_urls'
    | 'routes'
    | 'assets'
    | 'observability'
> {
    readonly vars: { readonly NOINDEX: 'true'; readonly MAP_PARTS: string }
}

/**
 * The configuration of the Worker of the part.
 *
 * @param paths `main`: the entry of the Worker; `files`: the folder that holds the folder `fr`
 * @param mapParts the count of the parts of the resolver map of the output
 */
export function partConfiguration(
    target: DeployTarget,
    paths: { readonly main: string; readonly files: string },
    mapParts: number
): PartConfiguration {
    if (!target.noindex) {
        throw new Error('the prototype of the part goes to a preview host only (noindex)')
    }
    const site = workerConfiguration(target, { main: paths.main, dist: paths.files }, mapParts)
    return {
        name: partWorkerName(target),
        account_id: site.account_id,
        main: site.main,
        compatibility_date: site.compatibility_date,
        workers_dev: false,
        preview_urls: false,
        routes: [
            { pattern: `${target.host}/${PART}`, zone_name: target.zone },
            { pattern: `${target.host}/${PART}/*`, zone_name: target.zone }
        ],
        assets: {
            ...site.assets,
            run_worker_first: site.assets.run_worker_first.map((rule) =>
                rule.startsWith('!/') ? `!/${PART}${rule.slice(1)}` : rule
            )
        },
        vars: { NOINDEX: 'true', MAP_PARTS: String(mapParts) },
        observability: { enabled: true }
    }
}

/**
 * Why a configuration could touch something else than the Worker of the part,
 * or `undefined`: its name, and every one of its routes.
 */
export function partRefusal(target: DeployTarget, value: unknown): string | undefined {
    const { name, routes, env, route } = (value ?? {}) as Record<string, unknown>
    const wanted = partWorkerName(target)
    if (name !== wanted || wanted === target.worker) {
        return 'the configuration does not name the Worker of the part'
    }
    if (env !== undefined || route !== undefined) {
        return 'the configuration has an environment or a second route field'
    }
    const allowed = [`${target.host}/${PART}`, `${target.host}/${PART}/*`]
    const patterns = Array.isArray(routes)
        ? routes.map((one: unknown) => (one as { pattern?: unknown }).pattern)
        : []
    return patterns.length === allowed.length && patterns.every((one, at) => one === allowed[at])
        ? undefined
        : 'the configuration has a route outside the part'
}

/**
 * The variables by which Workers Builds changes what wrangler does: the name
 * of the connected Worker takes the place of the name of the configuration
 * (`WRANGLER_CI_OVERRIDE_NAME`), and wrangler refuses any other Worker
 * (`WRANGLER_CI_MATCH_TAG`). The output file tells the build which Worker got
 * a version.
 */
const HOST_VARIABLES = /^(?:WRANGLER_CI_|WRANGLER_OUTPUT_FILE_)/u

/** The environment of wrangler for the part: nothing of the connected Worker stays in it. */
export function partEnvironment(
    environment: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
    return Object.fromEntries(
        Object.entries(environment).filter(([name]) => !HOST_VARIABLES.test(name.toUpperCase()))
    )
}

/** What wrangler says when the name of another Worker took the place of the one of the configuration. */
export const NAME_REPLACED = /Failed to match Worker name|Overriding using the CI provided/u

/** The `_headers` file of the part: the rules of the site, under the prefix. */
export function partHeadersFile(): string {
    return [
        ...LONG_CACHE_PATHS.flatMap((path) => [
            `/${PART}${path}`,
            '  Cache-Control: public, max-age=31536000, immutable'
        ]),
        '/*',
        ...Object.entries(SECURITY_HEADERS).map(([name, value]) => `  ${name}: ${value}`),
        '  X-Robots-Tag: noindex',
        ''
    ].join('\n')
}

/** The `.assetsignore` file of the part: the whole resolver map stays off the host. */
export const PART_ASSETS_IGNORE = `/${PART}/${RESOLVER_MAP_FILE}\n`
