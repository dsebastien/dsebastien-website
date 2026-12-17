import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    GENERATED_FILES_MISSING,
    SYNC_TOKEN_VARIABLE,
    syncLockFolder,
    takeLock
} from './content-sync-lock.ts'
import { TEST_CACHE_VARIABLE } from './build-environment.ts'
import { startSiteBuild } from './test-build.ts'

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
// its sync reads `content-modules.mjs` and `content-assets.mjs` when it
// resolves and loads their modules, and the bundler loads each file some time
// after Astro checked that it exists: a removal between the two stops that
// build (`Could not load .astro/content-modules.mjs`, issue 271). So the test
// takes the lock as `exclusive`: it waits, holding the lock, until no build of
// another test file is past its sync and still running (`recordBuild`); the
// wait for the lock and the wait for those builds have 120 s each.
//
// The check that exactly one build of a round finds the files missing rests
// on Astro: its content sync writes `.astro/content-modules.mjs` before the
// hook `astro:build:start`, where a build releases the lock, so the next
// build of the round finds the file (the runs of the test confirm it).
//
// After the removal, the test hands the lock to its own builds (a token in
// their environment, `Lock.handOff`): no build of another file takes it
// first and writes the files back, so the first sync of each round is a build
// of the test, and it finds the files missing (GENERATED_FILES_MISSING).
const SITE = fileURLToPath(new URL('..', import.meta.url))
const BUILDS = 8
const ROUNDS = 2

interface Result {
    readonly name: string
    readonly exitCode: number
    readonly error: string
    /** True when the sync of the build found the generated files missing. */
    readonly missing: boolean
}

const results: Result[] = []
/** The builds of each round. */
const rounds: Result[][] = []
const caches: string[] = []
let folder: string | undefined

async function build(name: string, token: string): Promise<Result> {
    if (folder === undefined) throw new Error('no folder')
    const cache = join(SITE, 'node_modules', `.astro-${String(process.pid)}-${name}`)
    caches.push(cache)
    const child = startSiteBuild(join(folder, name), {
        env: { [TEST_CACHE_VARIABLE]: cache, [SYNC_TOKEN_VARIABLE]: token },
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
        const token = `parallel-builds-${String(process.pid)}-${String(round)}`
        const lock = await takeLock(syncLockFolder(SITE), {
            exclusive: true,
            waitMs: 120_000
        })
        try {
            await rm(join(SITE, '.astro'), { recursive: true, force: true })
            lock.handOff(token)
            const names = Array.from(
                { length: BUILDS },
                (_, at) => `${String(round)}-${String(at)}`
            )
            const started = await Promise.all(names.map((name) => build(name, token)))
            rounds.push(started)
            results.push(...started)
        } finally {
            // Free also when no build of the round took the lock.
            lock.release()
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

    test('each round starts from the missing files: its first sync is one of its builds', () => {
        expect(rounds.map((round) => round.filter((result) => result.missing).length)).toEqual(
            Array.from({ length: ROUNDS }, () => 1)
        )
    })
})
