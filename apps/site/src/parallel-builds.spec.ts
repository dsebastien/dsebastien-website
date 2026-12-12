import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GENERATED_FILES_MISSING, syncLockFolder, takeLock } from './content-sync-lock.ts'
import { TEST_CACHE_VARIABLE } from './test-cache.ts'

// Builds of the site that tests start at the same time (`bun run test` runs
// the spec files in several processes). Each process has its own cache of
// Astro (SITE_CACHE_FOLDER), but every build writes the generated files of
// the project folder `.astro/` in its content sync: two builds that write a
// missing file at the same time broke one of them (`ENOENT` on the rename of
// `content-modules.mjs.tmp`, a fresh clone of CI). The test removes the
// folder `.astro/` (the modules, the assets, the types), as on a fresh clone,
// then starts eight builds at once, twice, each as a process of its own.
//
// The builds of other test files run meanwhile. The test removes the folder
// while it holds the lock of the content sync, as a build holds it while it
// writes there: no sync writes the folder during the removal. A build past
// its sync reads only `content-modules.mjs` and `content-assets.mjs` from
// it, when it resolves their modules: a file that is missing then gives an
// empty list, as the file itself does here (the site has no content modules
// and no content assets). Only a removal between the check and the read of
// one file, in the same step of the bundle, would fail such a build: removals
// every 5 ms under the lock during 24 builds never did.
//
// A build of another file can take the lock first after the removal and
// write the files back: then no build of the round meets them missing. Each
// build says when its sync finds them missing (GENERATED_FILES_MISSING); a
// round where none does starts again, so each counted round starts from the
// missing files.
const SITE = fileURLToPath(new URL('..', import.meta.url))
const BUILDS = 8
const ROUNDS = 2
/** The most starts of a round. */
const ATTEMPTS = 3

interface Result {
    readonly name: string
    readonly exitCode: number
    readonly error: string
    /** True when the sync of the build found the generated files missing. */
    readonly missing: boolean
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
        env: { ...process.env, [TEST_CACHE_VARIABLE]: cache },
        stdout: 'pipe',
        stderr: 'pipe'
    })
    const [out, err, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited
    ])
    const error = `${out}\n${err}`.split('\n').find((line) => /ENOENT|EPERM|EBUSY/u.test(line))
    return {
        name,
        exitCode,
        error: error?.trim() ?? '',
        missing: out.includes(GENERATED_FILES_MISSING)
    }
}

beforeAll(async () => {
    const cache = join(SITE, '.cache')
    await mkdir(cache, { recursive: true })
    folder = await mkdtemp(join(cache, 'parallel-builds-'))
    for (let round = 1; round <= ROUNDS; round += 1) {
        for (let attempt = 1; ; attempt += 1) {
            const lock = await takeLock(syncLockFolder(SITE))
            try {
                await rm(join(SITE, '.astro'), { recursive: true, force: true })
            } finally {
                lock.release()
            }
            const names = Array.from(
                { length: BUILDS },
                (_, at) => `${String(round)}-${String(attempt)}-${String(at)}`
            )
            const started = await Promise.all(names.map(build))
            if (started.some((result) => result.missing)) {
                results.push(...started)
                break
            }
            // A failed build of a round that starts again still fails the test.
            results.push(
                ...started.filter((result) => result.exitCode !== 0 || result.error !== '')
            )
            if (attempt === ATTEMPTS) {
                throw new Error(
                    `round ${String(round)}: in ${String(ATTEMPTS)} starts, a build of another file wrote the generated files first`
                )
            }
        }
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
