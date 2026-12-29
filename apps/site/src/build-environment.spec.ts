import { describe, expect, test } from 'bun:test'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import {
    buildConcurrency,
    DEFAULT_BUILD_CONCURRENCY,
    hostOriginOfBuild,
    hostVariable,
    releaseOfBuild,
    releaseVariable,
    testCacheFolder
} from './build-environment.ts'

// The cache folder of a build that a test starts (`build-environment.ts`).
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

// The pages that the build renders at once (`build.concurrency` of Astro, issue 232).
describe('the concurrency of a build', () => {
    test('is the default when the variable is not set or empty', () => {
        expect(buildConcurrency({})).toBe(DEFAULT_BUILD_CONCURRENCY)
        expect(buildConcurrency({ SITE_BUILD_CONCURRENCY: '' })).toBe(DEFAULT_BUILD_CONCURRENCY)
        expect(buildConcurrency({ SITE_BUILD_CONCURRENCY: '  ' })).toBe(DEFAULT_BUILD_CONCURRENCY)
    })

    test('is the whole number that the variable gives, with spaces around it', () => {
        expect(buildConcurrency({ SITE_BUILD_CONCURRENCY: '1' })).toBe(1)
        expect(buildConcurrency({ SITE_BUILD_CONCURRENCY: '24' })).toBe(24)
        expect(buildConcurrency({ SITE_BUILD_CONCURRENCY: ' 8 ' })).toBe(8)
    })

    test('stops the build with a plain message on any other value', () => {
        for (const value of ['0', '-2', '2.5', '1e3', '0x10', '08', 'four', '4 pages', '+4']) {
            expect(() => buildConcurrency({ SITE_BUILD_CONCURRENCY: value })).toThrow(
                `SITE_BUILD_CONCURRENCY must be a whole number of 1 or more (the pages that the build renders at once), not "${value}"`
            )
        }
        expect(() => buildConcurrency({ SITE_BUILD_CONCURRENCY: '99999999999999999999' })).toThrow(
            'SITE_BUILD_CONCURRENCY must be a whole number of 1 or more'
        )
    })
})

// The release that a deployment gives to its build (issue 23).
describe('the release of a build', () => {
    const release = { content: 'a'.repeat(40), site: 'b'.repeat(40) }

    test('is the one that the deployment names', () => {
        expect(releaseOfBuild(releaseVariable(release))).toEqual(release)
    })

    test('is none for a build that no deployment started', () => {
        expect(releaseOfBuild({})).toBeUndefined()
        expect(releaseOfBuild({ SITE_RELEASE: '' })).toBeUndefined()
    })

    test('stops the build when it is no pair of revisions', () => {
        for (const value of ['main', `${release.content}:`, `${release.content}:HEAD`]) {
            expect(() => releaseOfBuild({ SITE_RELEASE: value }), value).toThrow('SITE_RELEASE')
        }
    })
})

// The host that a deployment builds for (issue 23): a preview must name itself.
describe('the origin of the host of a build', () => {
    test('is the host of the target of the deployment', () => {
        expect(hostOriginOfBuild(hostVariable('preview.example.com'))).toBe(
            'https://preview.example.com'
        )
    })

    test('is the canonical host for a build that no deployment started', () => {
        expect(hostOriginOfBuild({})).toBe(SITE_ORIGIN)
        expect(hostOriginOfBuild({ SITE_TARGET_HOST: '' })).toBe(SITE_ORIGIN)
    })

    test('stops the build when it is no host name', () => {
        for (const value of [
            'https://preview.example.com',
            'Preview.example.com',
            'a b.com',
            'x'
        ]) {
            expect(() => hostOriginOfBuild({ SITE_TARGET_HOST: value }), value).toThrow(
                'SITE_TARGET_HOST must be a host name'
            )
        }
    })
})
