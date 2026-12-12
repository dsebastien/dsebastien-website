import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { takeLock } from './content-sync-lock.ts'

// Builds of the site that tests start at the same time (`bun run test` runs
// the spec files in several processes). Each process has its own cache of
// Astro (SITE_CACHE_FOLDER), but every build writes the generated files of
// the project folder `.astro/` in its content sync: two builds that write a
// missing file at the same time broke one of them (`ENOENT` on the rename of
// `content-modules.mjs.tmp`, a fresh clone of CI). The test removes the
// folder `.astro/` (the modules, the assets, the types), as on a fresh clone,
// then starts eight builds at once, twice, each as a process of its own.
//
// The builds of other test files run meanwhile: the test removes the folder
// while it holds the lock of the content sync, as a build holds it while it
// writes there, so no sync writes the folder then. A build that is past its
// sync reads the folder only when it finds its files, else it uses an empty
// list: about 3,400 removals under the lock during 24 builds broke none, and
// 13 of 16 builds failed when the removals took no lock. A build of another
// file can take the lock first after a removal: then it writes the missing
// files, next to the eight builds of the round.
const SITE = fileURLToPath(new URL('..', import.meta.url))
/** The folder of the lock of the content sync, as `astro.config.ts` names it. */
const SYNC_LOCK = join(SITE, 'node_modules', '.astro-sync-lock')
const BUILDS = 8
const ROUNDS = 2

interface Result {
    readonly name: string
    readonly exitCode: number
    readonly error: string
}

const results: Result[] = []
const caches: string[] = []
let folder: string | undefined

async function build(name: string): Promise<Result> {
    if (folder === undefined) throw new Error('no folder')
    const cache = join(SITE, 'node_modules', `.astro-${String(process.pid)}-${name}`)
    caches.push(cache)
    const child = Bun.spawn(['bun', 'run', 'build', '--outDir', join(folder, name)], {
        cwd: SITE,
        env: { ...process.env, SITE_CACHE_FOLDER: cache },
        stdout: 'pipe',
        stderr: 'pipe'
    })
    const [out, err, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited
    ])
    const error = `${out}\n${err}`.split('\n').find((line) => /ENOENT|EPERM|EBUSY/u.test(line))
    return { name, exitCode, error: error?.trim() ?? '' }
}

beforeAll(async () => {
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    folder = await mkdtemp(join(cache, 'parallel-builds-'))
    for (let round = 1; round <= ROUNDS; round += 1) {
        const lock = await takeLock(SYNC_LOCK)
        try {
            await rm(join(SITE, '.astro'), { recursive: true, force: true })
        } finally {
            lock.release()
        }
        const names = Array.from({ length: BUILDS }, (_, at) => `${String(round)}-${String(at)}`)
        results.push(...(await Promise.all(names.map(build))))
    }
}, 600_000)

afterAll(async () => {
    // Remove only the folders that this test made.
    if (folder !== undefined) await rm(folder, { recursive: true, force: true })
    for (const cache of caches) await rm(cache, { recursive: true, force: true })
})

describe('builds of the site at the same time', () => {
    test('all complete, also when the generated files of .astro/ are missing', () => {
        expect(results).toHaveLength(BUILDS * ROUNDS)
        for (const result of results) {
            expect({ name: result.name, exitCode: result.exitCode, error: result.error }).toEqual({
                name: result.name,
                exitCode: 0,
                error: ''
            })
        }
    })
})
