import { describe, expect, test } from 'bun:test'
import { testCacheFolder } from './test-cache.ts'

// The cache folder of a build that a test starts (`test-cache.ts`).
describe('the cache folder of a build', () => {
    test('is the one that the variable names', () => {
        expect(testCacheFolder({ SITE_CACHE_FOLDER: '/tmp/cache-of-a-test' })).toBe(
            '/tmp/cache-of-a-test'
        )
    })

    test('is none for a build of real notes: the default cache of Astro', () => {
        expect(testCacheFolder({})).toBeUndefined()
    })

    test('of a test process is set by the preload of the tests', () => {
        expect(testCacheFolder()).toContain('.astro-')
    })
})
