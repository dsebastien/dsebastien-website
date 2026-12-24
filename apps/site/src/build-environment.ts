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
