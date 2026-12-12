import { readdirSync, rmSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The runner of the tests: `bun run test`. It runs the spec files in several
// worker processes at the same time, each file in a fresh global
// (`bun test --parallel`, which implies `--isolate`).
//
//     bun run test [<spec or folder>...] [--jobs N] [--shard i/n] [<flags of bun test>]
//
// `--jobs N`: the number of workers (default: the CPU cores; 1 runs the files
// one after the other). `--shard i/n`: only part i of n of the files, as the
// parts of the job `checks` of CI do (TEST_SHARD gives the default).
//
// The durations of the files balance the parts and start the slowest files
// first: `scripts/test-durations.json` (committed, the same on every machine,
// so that the parts of CI agree), and `.cache/test-durations.json` (this
// machine, written after each run). `--record-durations` writes the measured
// durations into the committed file instead.
//
// The files of SERIAL cannot run next to the others: they run in one more
// process, one after the other, while the workers run the rest.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const COMMITTED_DURATIONS = 'scripts/test-durations.json'
export const LOCAL_DURATIONS = '.cache/test-durations.json'

/**
 * The spec files that share a resource with the other files, with the reason.
 * Each build of the site that a test starts has a cache of its process
 * (SITE_CACHE_FOLDER of `scripts/test-environment.ts`); these use the default
 * cache of Astro, that no other process uses.
 */
export const SERIAL: Readonly<Record<string, string>> = {
    'apps/site/src/takedown-site.spec.ts':
        'reads the default cache of the builds of the site (node_modules/.astro)'
}

/** A run of the tests, as the arguments ask for it. */
export interface TestRun {
    readonly jobs: number
    readonly shard: string | undefined
    readonly record: boolean
    /** The flags for `bun test`, each with its value. */
    readonly flags: readonly string[]
    /** The spec files, folders and patterns for `bun test`. */
    readonly patterns: readonly string[]
}

const USAGE =
    'Usage: bun run test [<spec or folder>...] [--jobs N] [--shard i/n] [--record-durations]'

/** The flags of `bun test` whose value can be the next argument. */
const FLAGS_WITH_VALUE = new Set([
    '-t',
    '--test-name-pattern',
    '--timeout',
    '--rerun-each',
    '--retry',
    '--max-concurrency',
    '--seed',
    '--preload',
    '--reporter',
    '--reporter-outfile',
    '--coverage-reporter',
    '--coverage-dir'
])

/** Reads the arguments; throws with the usage on a wrong value. */
export function parseArguments(
    args: readonly string[],
    environment: Readonly<Record<string, string | undefined>> = {},
    cores = availableParallelism()
): TestRun {
    let jobs = cores
    let shard = environment['TEST_SHARD'] || undefined
    let record = false
    const flags: string[] = []
    const patterns: string[] = []
    for (let at = 0; at < args.length; at += 1) {
        const arg = args[at] ?? ''
        const equals = arg.startsWith('--') ? arg.indexOf('=') : -1
        const name = equals < 0 ? arg : arg.slice(0, equals)
        const inline = equals < 0 ? undefined : arg.slice(equals + 1)
        if (name === '--jobs' || name === '--shard') {
            let value = inline
            if (value === undefined) {
                at += 1
                value = args[at]
            }
            if (value === undefined) throw new Error(`${name} needs a value\n${USAGE}`)
            if (name === '--jobs') {
                if (!/^[1-9]\d*$/u.test(value)) throw new Error(`--jobs ${value}\n${USAGE}`)
                jobs = Number(value)
            } else {
                shard = value
            }
        } else if (arg === '--record-durations') {
            record = true
        } else if (name === '--parallel' || name === '--timings' || name === '--update-timings') {
            throw new Error(`${name}: the runner sets it\n${USAGE}`)
        } else if (arg.startsWith('-')) {
            flags.push(arg)
            const value = args[at + 1]
            if (inline === undefined && FLAGS_WITH_VALUE.has(name) && value !== undefined) {
                flags.push(value)
                at += 1
            }
        } else {
            patterns.push(arg)
        }
    }
    if (shard !== undefined) {
        const match = /^(\d+)\/(\d+)$/u.exec(shard)
        const part = Number(match?.[1])
        const parts = Number(match?.[2])
        if (match === null || part < 1 || part > parts) {
            throw new Error(`--shard ${shard}: part i of n, 1 <= i <= n\n${USAGE}`)
        }
    }
    return { jobs, shard, record, flags, patterns }
}

/** A path or pattern of a run as `bun test` compares it with a file. */
function normalized(pattern: string): string {
    return pattern.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/$/u, '')
}

/**
 * The files of SERIAL that a run selects: all of them without a path, else
 * the ones whose path holds one of the paths of the run, as `bun test` filters.
 */
export function serialFiles(run: TestRun): string[] {
    const patterns = run.patterns.map(normalized)
    return Object.keys(SERIAL).filter(
        (file) => patterns.length === 0 || patterns.some((pattern) => file.includes(pattern))
    )
}

/** The timings flags: the local file first, which a run updates. */
function timings(run: TestRun, update: boolean): string[] {
    const files = run.record ? [COMMITTED_DURATIONS] : [LOCAL_DURATIONS, COMMITTED_DURATIONS]
    return [...files.map((file) => `--timings=${file}`), ...(update ? ['--update-timings'] : [])]
}

/**
 * The command of `bun test` for the workers: every file but the ones of
 * SERIAL, or undefined when the run names only files of SERIAL.
 */
export function testCommand(run: TestRun, bun = process.execPath): string[] | undefined {
    if (run.patterns.length > 0 && run.patterns.every((one) => normalized(one) in SERIAL)) {
        return undefined
    }
    const command = [bun, 'test']
    command.push(run.jobs > 1 ? `--parallel=${String(run.jobs)}` : '--isolate')
    command.push(...timings(run, true))
    if (run.shard !== undefined) command.push(`--shard=${run.shard}`)
    for (const file of Object.keys(SERIAL)) command.push(`--path-ignore-patterns=${file}`)
    command.push(...run.flags, ...run.patterns)
    return command
}

/**
 * The command of `bun test` for the files of SERIAL that a run selects, one
 * after the other, or undefined when it selects none. Its durations are not
 * written: the workers write the file at the same time.
 */
export function serialCommand(run: TestRun, bun = process.execPath): string[] | undefined {
    const files = serialFiles(run)
    if (files.length === 0) return undefined
    const command = [bun, 'test', '--isolate', ...timings(run, false)]
    if (run.shard !== undefined) command.push(`--shard=${run.shard}`)
    command.push(...run.flags, ...files.map((file) => `./${file}`))
    return command
}

/** Removes the cache folders of the builds of test processes that ended. */
function removeEndedCaches(): void {
    const folder = join(ROOT, '.cache', 'site-cache')
    let names: string[]
    try {
        names = readdirSync(folder)
    } catch {
        return
    }
    for (const name of names) {
        try {
            process.kill(Number(name), 0)
        } catch {
            rmSync(join(folder, name), { recursive: true, force: true })
        }
    }
}

if (import.meta.main) {
    let run: TestRun
    try {
        run = parseArguments(process.argv.slice(2), process.env)
    } catch (error) {
        process.stderr.write(`test: ${error instanceof Error ? error.message : String(error)}\n`)
        process.exit(2)
    }
    const started = performance.now()
    const command = testCommand(run)
    const workers =
        command === undefined
            ? undefined
            : Bun.spawn(command, { cwd: ROOT, stdio: ['inherit', 'inherit', 'inherit'] })
    // The output of the serial group comes after the one of the workers.
    const serial = serialCommand(run)
    const group =
        serial === undefined
            ? undefined
            : Bun.spawn(serial, {
                  cwd: ROOT,
                  env: { ...process.env, SITE_CACHE_FOLDER: '' },
                  stdin: 'ignore',
                  stdout: 'pipe',
                  stderr: 'pipe'
              })
    const groupOutput =
        group === undefined
            ? undefined
            : Promise.all([new Response(group.stdout).text(), new Response(group.stderr).text()])
    const code = (await workers?.exited) ?? 0
    let serialCode = 0
    if (group !== undefined && groupOutput !== undefined) {
        const [out, err] = await groupOutput
        serialCode = await group.exited
        process.stdout.write(`\ntest: the serial group (${serialFiles(run).join(', ')}):\n`)
        process.stdout.write(out)
        process.stderr.write(err)
    }
    removeEndedCaches()
    const seconds = Math.round((performance.now() - started) / 1000)
    const part = run.shard === undefined ? '' : `, part ${run.shard}`
    const exit = code !== 0 ? code : serialCode
    process.stdout.write(
        `test: ${String(run.jobs)} workers${part}, ${String(seconds)} s, exit code ${String(exit)}.\n`
    )
    process.exit(exit)
}
