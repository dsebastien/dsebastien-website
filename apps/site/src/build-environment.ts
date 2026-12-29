import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { HOST_NAME } from './host-name.ts'

// The settings of a build of the site that come from its environment.

/** The variable of the cache folder of a build that a test starts. */
export const TEST_CACHE_VARIABLE = 'SITE_CACHE_FOLDER'

/**
 * The cache folder of a build that a test starts (set by
 * `scripts/test-environment.ts`): test files run at the same time, and two
 * builds that share the data store or the dependencies of Vite break. A build
 * of real notes has none: its cache is the default one of Astro.
 */
export function testCacheFolder(
    environment: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
    return environment[TEST_CACHE_VARIABLE]
}

/**
 * True in a build of Workers Builds (issue 290). Its log is not on a machine
 * of the author, so no line of it names a note, a folder or a file of the
 * content store that is not public: it has counts only.
 */
export function isCloudBuild(
    environment: Readonly<Record<string, string | undefined>> = process.env
): boolean {
    return environment['WORKERS_CI'] === '1'
}

/** The variable of the number of pages that the build renders at once (issue 232). */
export const BUILD_CONCURRENCY_VARIABLE = 'SITE_BUILD_CONCURRENCY'

/**
 * The number of pages that the build renders at once when the variable is not
 * set: the fastest value of the dry runs of a full content store, and its
 * peak of memory is the one of a build at 1 (decision R157). `build.concurrency`
 * renders in one thread, so a higher number only overlaps the waits of the pages.
 */
export const DEFAULT_BUILD_CONCURRENCY = 4

const WHOLE_NUMBER = /^[1-9][0-9]*$/

/**
 * The `build.concurrency` of Astro (issue 232): the whole number of
 * `SITE_BUILD_CONCURRENCY`, else the default. Any other value stops the build.
 */
export function buildConcurrency(
    environment: Readonly<Record<string, string | undefined>> = process.env
): number {
    const value = environment[BUILD_CONCURRENCY_VARIABLE] ?? ''
    const text = value.trim()
    if (text === '') {
        return DEFAULT_BUILD_CONCURRENCY
    }
    const pages = Number(text)
    if (!WHOLE_NUMBER.test(text) || !Number.isSafeInteger(pages)) {
        throw new Error(
            `${BUILD_CONCURRENCY_VARIABLE} must be a whole number of 1 or more (the pages that the build renders at once), not "${value}"`
        )
    }
    return pages
}

/** The variable of the release that a deployment builds (issue 23): `<content revision>:<site revision>`. */
export const RELEASE_VARIABLE = 'SITE_RELEASE'

/** The two revisions of a release, as its deployment record names them. */
export interface ReleaseRevisions {
    /** The commit of the content store. */
    readonly content: string
    /** The commit of the code of the site. */
    readonly site: string
}

const RELEASE = /^([0-9a-f]{40,64}):([0-9a-f]{40,64})$/u

/** The value of `SITE_RELEASE` that a deployment gives to its build. */
export function releaseVariable(release: ReleaseRevisions): Record<string, string> {
    return { [RELEASE_VARIABLE]: `${release.content}:${release.site}` }
}

/**
 * The release that this build is for, or `undefined` for a build that no
 * deployment started. Any other value stops the build.
 */
export function releaseOfBuild(
    environment: Readonly<Record<string, string | undefined>> = process.env
): ReleaseRevisions | undefined {
    const value = environment[RELEASE_VARIABLE] ?? ''
    if (value === '') {
        return undefined
    }
    const [, content, site] = RELEASE.exec(value) ?? []
    if (content === undefined || site === undefined) {
        throw new Error(`${RELEASE_VARIABLE} must be two revisions with a colon between them`)
    }
    return { content, site }
}

/** The variable of the host that a deployment builds for (issue 23). */
export const TARGET_HOST_VARIABLE = 'SITE_TARGET_HOST'

/** The value of `SITE_TARGET_HOST` that a deployment gives to its build. */
export function hostVariable(host: string): Record<string, string> {
    return { [TARGET_HOST_VARIABLE]: host }
}

/**
 * The origin of the host that this build is for: the host of the target of the
 * deployment, else the canonical host. Only what names the MCP server reads it,
 * since a preview host has a server of its own. Every other address of the
 * build names the canonical host, on every host (IDX-16). A value that is no
 * host name stops the build.
 */
export function hostOriginOfBuild(
    environment: Readonly<Record<string, string | undefined>> = process.env
): string {
    const host = environment[TARGET_HOST_VARIABLE] ?? ''
    if (host === '') {
        return SITE_ORIGIN
    }
    if (!HOST_NAME.test(host)) {
        throw new Error(`${TARGET_HOST_VARIABLE} must be a host name in small letters`)
    }
    return `https://${host}`
}
