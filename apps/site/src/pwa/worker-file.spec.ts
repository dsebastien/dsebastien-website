import { describe, expect, test } from 'bun:test'
import type { ResolverMap } from '@dsebastien-website/resolver'
import { filesOfPage, workerOfBuild } from './worker-file.ts'

// The version of the service worker of a build (issue 109, R118): a new shell,
// a new worker or a new set of published pages is a new version, so a release
// that removes a note makes each device check its kept pages (rule 16).

const OFFLINE =
    '<link rel="stylesheet" href="/_astro/site.abc.css"><script src="/_astro/a.js"></script>' +
    '<link href="/_astro/site.abc.css">'

const map = (paths: readonly string[]): ResolverMap => ({
    pages: Object.fromEntries(paths.map((path) => [path, `${path}.html`]))
})

const versionOf = (text: string): string => /"version":"([0-9a-f]{16})"/u.exec(text)?.[1] ?? ''

describe('the service worker of a build', () => {
    test('keeps the files of the offline page, each once', () => {
        expect(filesOfPage(OFFLINE)).toEqual(['/_astro/site.abc.css', '/_astro/a.js'])
    })

    test('has the same version for the same shell and the same published pages', () => {
        const one = workerOfBuild(OFFLINE, map(['/', '/Compost', '/Mint']))
        const two = workerOfBuild(OFFLINE, map(['/Mint', '/', '/Compost']))
        expect(versionOf(one)).toHaveLength(16)
        expect(versionOf(two)).toBe(versionOf(one))
    })

    test('has a new version when a page leaves or comes, or when the shell changes', () => {
        const base = versionOf(workerOfBuild(OFFLINE, map(['/', '/Compost', '/Mint'])))
        for (const other of [
            workerOfBuild(OFFLINE, map(['/', '/Mint'])),
            workerOfBuild(OFFLINE, map(['/', '/Compost', '/Mint', '/Sage'])),
            workerOfBuild(`${OFFLINE}<p>new</p>`, map(['/', '/Compost', '/Mint']))
        ]) {
            expect(versionOf(other)).not.toBe(base)
        }
    })
})
