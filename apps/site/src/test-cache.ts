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
