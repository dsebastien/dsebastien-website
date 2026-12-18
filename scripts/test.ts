import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { isAbsolute, join, relative, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSpec } from './affected-specs.ts'

// The runner of the tests: `bun run test`. It runs the spec files in several
// worker processes at the same time, each file in a fresh global
// (`bun test --parallel`, which implies `--isolate`).
//
//     bun run test [<spec or folder>...] [--jobs N] [--shard i/n] [<flags of bun test>]
//
// `--jobs N`: the number of workers (default: the CPU cores, at most
// MAXIMUM_JOBS; 1 runs the files one after the other). `--shard i/n`: only
// part i of n of the files, as the parts of the job `checks` of CI do
// (TEST_SHARD gives the default). A path selects the spec files whose path
// holds it; a path that selects no file fails the run.
//
// The durations of the files balance the parts and start the slowest files
// first: `scripts/test-durations.json` (committed, the same on every machine,
// so that the parts of CI agree), and `.cache/test-durations.json` (this
// machine, written after each run). `--record-durations` writes the measured
// durations of a whole run into the committed file instead.
//
// The files of SERIAL cannot run next to the others: they run after the
// workers, one after the other, in one more process. A process that runs
// longer than RUN_LIMIT_MS is stopped with its children, and fails the run.
// A test with no time limit of its own has TEST_LIMIT_MS, not the 5 s of
// `bun test`; a `--timeout` of the run replaces it.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const COMMITTED_DURATIONS = 'scripts/test-durations.json'
export const LOCAL_DURATIONS = '.cache/test-durations.json'

/**
 * The spec files that need the machine for themselves, with the reason. A
 * build of the site needs no place here: each build that a test starts has
 * the cache of its process (`apps/site/src/build-environment.ts`), and syncs
 * its content under a lock (`apps/site/src/content-sync-lock.ts`), also to
 * remove the generated files.
 */
export const SERIAL: Readonly<Record<string, string>> = {
    'apps/plugin/src/app/deploy.spec.ts':
        'its deploy runs below the normal priority under a time limit of 300 ms, and next to busy workers it started its program after the limit (issue 256)',
    'apps/plugin/src/publishing/queue-git.spec.ts':
        'it runs real git processes under the default time limit of a test, and next to the browser specs they passed 5 s (CI of 2026-12-14)'
}

/**
 * The most workers by default. The heavy files build the site and drive
 * browsers on several cores each: on 24 cores, 8 workers ran the suite
 * faster than 12 or 24, whose load made the slowest file slower still and
 * tests with a time limit fail.
 */
export const MAXIMUM_JOBS = 8

/**
 * The longest time of the workers, and of the serial group: a guard against
 * a process that never ends, far above a whole run (about 7 minutes).
 */
export const RUN_LIMIT_MS = 20 * 60_000

/**
 * The time limit of one test when the run gives none (`--timeout` of bun
 * test; its own default is 5 s), and when the test sets none. Many tests start
 * git or other programs: with all workers busy, a test of about 1 s alone
 * passed 5 s and failed (issue 282). A hang still fails at this limit: bun
 * test then stops the processes of the test, and the error of the helper that
 * waits for one names its command.
 */
export const TEST_LIMIT_MS = 60_000

const USAGE =
    'Usage: bun run test [<spec or folder>...] [--jobs N] [--shard i/n] [--record-durations] [<flags of bun test>]'

/** The flags of the runner and of `bun test` that take a value, as `--flag value` or `--flag=value`. */
const VALUE_FLAGS = new Set([
    '--jobs',
    '--shard',
    '-t',
    '--test-name-pattern',
    '--timeout',
    '--rerun-each',
    '--retry',
    '--seed',
    '--max-concurrency',
    '--reporter',
    '--reporter-outfile',
    '--coverage-reporter',
    '--coverage-dir',
    '-r',
    '--preload'
])

/** The flags with no value; `--bail` takes one only as `--bail=N`. */
const BARE_FLAGS = new Set([
    '--record-durations',
    '--bail',
    '-u',
    '--update-snapshots',
    '--todo',
    '--only',
    '--concurrent',
    '--randomize',
    '--coverage',
    '--dots',
    '--only-failures',
    '--no-orphans'
])

/** A flag of the command line, with its value and the arguments that gave it. */
export interface Option {
    readonly name: string
    readonly value: string | undefined
    readonly args: readonly string[]
}

/**
 * Splits arguments into the flags of the runner and of `bun test`, and the
 * paths. A flag that the runner does not know is refused: its value would
 * become a path.
 */
export function splitArguments(args: readonly string[]): {
    options: Option[]
    patterns: string[]
} {
    const options: Option[] = []
    const patterns: string[] = []
    for (let at = 0; at < args.length; at += 1) {
        const arg = args[at] ?? ''
        if (!arg.startsWith('-')) {
            patterns.push(arg)
            continue
        }
        const equals = arg.startsWith('--') ? arg.indexOf('=') : -1
        const name = equals < 0 ? arg : arg.slice(0, equals)
        if (VALUE_FLAGS.has(name)) {
            if (equals >= 0) {
                options.push({ name, value: arg.slice(equals + 1), args: [arg] })
                continue
            }
            const value = args[at + 1]
            if (value === undefined) throw new Error(`${name} needs a value\n${USAGE}`)
            options.push({ name, value, args: [arg, value] })
            at += 1
        } else if (BARE_FLAGS.has(name) && (equals < 0 || name === '--bail')) {
            options.push({
                name,
                value: equals < 0 ? undefined : arg.slice(equals + 1),
                args: [arg]
            })
        } else {
            throw new Error(`${name}: not a flag that the runner knows or lets through\n${USAGE}`)
        }
    }
    return { options, patterns }
}

/** A part of the suite: part i of n. */
export interface Shard {
    readonly part: number
    readonly parts: number
}

/** A run of the tests, as the arguments ask for it. */
export interface TestRun {
    readonly jobs: number
    readonly shard: Shard | undefined
    readonly record: boolean
    /** The flags for `bun test`, each with its value. */
    readonly flags: readonly string[]
    /** The spec files, folders and patterns of the run. */
    readonly patterns: readonly string[]
}

function readShard(value: string): Shard {
    const match = /^(\d+)\/(\d+)$/u.exec(value)
    const part = Number(match?.[1])
    const parts = Number(match?.[2])
    if (match === null || part < 1 || part > parts) {
        throw new Error(`--shard ${value}: part i of n, 1 <= i <= n\n${USAGE}`)
    }
    return { part, parts }
}

/** Reads the arguments; throws with the usage on a wrong value. */
export function parseArguments(
    args: readonly string[],
    environment: Readonly<Record<string, string | undefined>> = {},
    cores = availableParallelism()
): TestRun {
    const { options, patterns } = splitArguments(args)
    let jobs = Math.min(cores, MAXIMUM_JOBS)
    let shardValue = environment['TEST_SHARD'] || undefined
    let record = false
    const flags: string[] = []
    for (const option of options) {
        if (option.name === '--jobs') {
            if (!/^[1-9]\d*$/u.test(option.value ?? '')) {
                throw new Error(`--jobs ${option.value ?? ''}\n${USAGE}`)
            }
            jobs = Number(option.value)
        } else if (option.name === '--shard') {
            shardValue = option.value
        } else if (option.name === '--record-durations') {
            record = true
        } else {
            flags.push(...option.args)
        }
    }
    const shard = shardValue === undefined ? undefined : readShard(shardValue)
    if (record && (shard !== undefined || patterns.length > 0)) {
        throw new Error(`--record-durations needs the whole suite: no path and no part\n${USAGE}`)
    }
    return { jobs, shard, record, flags, patterns }
}

/** A path of a run, relative to the root, with forward slashes, as it is compared with a file. */
export function normalizedPattern(pattern: string, root = ROOT): string {
    const path = /^[A-Za-z]:[\\/]/u.test(pattern)
        ? win32.relative(root, pattern)
        : isAbsolute(pattern)
          ? relative(root, pattern)
          : pattern
    return path
        .replaceAll('\\', '/')
        .replace(/^(?:\.\/)+/u, '')
        .replace(/\/+$/u, '')
}

/** The spec files that a run selects: all without a path, else the files whose path holds one. */
export function selectFiles(
    files: readonly string[],
    patterns: readonly string[],
    root = ROOT
): string[] {
    if (patterns.length === 0) return [...files]
    const wanted = patterns.map((pattern) => normalizedPattern(pattern, root))
    return files.filter((file) => wanted.some((pattern) => file.includes(pattern)))
}

/** The spec files of the repository: tracked and new, as `bun test` would find them. */
function specFiles(): string[] {
    const listed = Bun.spawnSync(
        ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' }
    )
    if (listed.exitCode !== 0) throw new Error(`git ls-files: ${listed.stderr.toString()}`)
    return listed.stdout
        .toString()
        .split('\0')
        .filter((path) => isSpec(path) && existsSync(join(ROOT, path)))
        .sort()
}

/** The durations of the files in milliseconds, from the files of durations. */
function readDurations(files: readonly string[]): Map<string, number> {
    const durations = new Map<string, number>()
    for (const file of files) {
        try {
            const parsed: unknown = JSON.parse(readFileSync(join(ROOT, file), 'utf8'))
            const entries =
                typeof parsed === 'object' && parsed !== null && 'files' in parsed
                    ? parsed.files
                    : undefined
            if (typeof entries !== 'object' || entries === null) continue
            for (const [path, value] of Object.entries(entries)) {
                if (typeof value === 'number' && !durations.has(path)) durations.set(path, value)
            }
        } catch {
            // A missing file gives no duration.
        }
    }
    return durations
}

/**
 * The files of a part: the serial files first, then the others, the longest
 * first, each into the part with the least time so far. A file with no
 * duration counts as the median one. Each file goes into exactly one part,
 * and every part computes the same split.
 */
export function shardFiles(
    workers: readonly string[],
    serial: readonly string[],
    shard: Shard,
    durations: ReadonlyMap<string, number>
): { workers: string[]; serial: string[] } {
    const known = [...durations.values()].sort((a, b) => a - b)
    const median = known[Math.floor(known.length / 2)] ?? 1000
    const time = (file: string): number => durations.get(file) ?? median
    const loads = Array.from({ length: shard.parts }, () => 0)
    const place = (files: readonly string[]): string[] => {
        const mine: string[] = []
        const order = [...files].sort((a, b) => time(b) - time(a) || (a < b ? -1 : 1))
        for (const file of order) {
            const least = loads.indexOf(Math.min(...loads))
            loads[least] = (loads[least] ?? 0) + time(file)
            if (least === shard.part - 1) mine.push(file)
        }
        return mine.sort()
    }
    const mineSerial = place(serial)
    return { workers: place(workers), serial: mineSerial }
}

/** The files of the workers and of the serial group for a run. */
export function planRun(
    run: TestRun,
    files: readonly string[],
    durations: ReadonlyMap<string, number>,
    options: {
        /** The root of the paths of the run. */
        readonly root?: string
        /** The serial group, SERIAL by default. */
        readonly serial?: Readonly<Record<string, string>>
    } = {}
): { workers: string[]; serial: string[] } {
    const root = options.root ?? ROOT
    const serialFiles = options.serial ?? SERIAL
    const selected = selectFiles(files, run.patterns, root)
    if (selected.length === 0) {
        throw new Error(`no spec file matches ${run.patterns.join(', ')}`)
    }
    const workers = selected.filter((file) => !(file in serialFiles))
    const serial = selected.filter((file) => file in serialFiles)
    return run.shard === undefined
        ? { workers, serial }
        : shardFiles(workers, serial, run.shard, durations)
}

/** The command of `bun test` for some files: in workers, or one after the other. */
export function bunTest(
    run: TestRun,
    files: readonly string[],
    parallel: boolean,
    bun = process.execPath
): string[] {
    const durations = run.record ? [COMMITTED_DURATIONS] : [LOCAL_DURATIONS, COMMITTED_DURATIONS]
    const limited = run.flags.some((flag) => flag === '--timeout' || flag.startsWith('--timeout='))
    return [
        bun,
        'test',
        parallel && run.jobs > 1 ? `--parallel=${String(run.jobs)}` : '--isolate',
        ...durations.map((file) => `--timings=${file}`),
        '--update-timings',
        ...(limited ? [] : [`--timeout=${String(TEST_LIMIT_MS)}`]),
        ...run.flags,
        ...files.map((file) => `./${file}`)
    ]
}

/** Stops a process and every process that it started. */
export function stopTree(pid: number): void {
    if (process.platform === 'win32') {
        Bun.spawnSync(['taskkill', '/PID', String(pid), '/T', '/F'], {
            stdout: 'ignore',
            stderr: 'ignore'
        })
        return
    }
    const listed = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid='], { stdout: 'pipe' })
    const children = new Map<number, number[]>()
    for (const line of listed.stdout.toString().split('\n')) {
        const [child, parent] = line.trim().split(/\s+/u).map(Number)
        if (child === undefined || parent === undefined || Number.isNaN(child)) continue
        children.set(parent, [...(children.get(parent) ?? []), child])
    }
    const tree: number[] = []
    const visit = (one: number): void => {
        tree.push(one)
        for (const child of children.get(one) ?? []) visit(child)
    }
    visit(pid)
    for (const one of tree.reverse()) {
        try {
            process.kill(one, 'SIGKILL')
        } catch {
            // It ended already.
        }
    }
}

/** Runs a command; stops it with its children when it runs past the limit. */
export async function runLimited(
    command: string[],
    options: { env?: Record<string, string | undefined>; limitMs: number; quiet?: boolean }
): Promise<{ code: number; stopped: boolean }> {
    const output = options.quiet === true ? 'ignore' : 'inherit'
    const child = Bun.spawn(command, {
        cwd: ROOT,
        env: options.env ?? process.env,
        stdin: 'inherit',
        stdout: output,
        stderr: output
    })
    const guard = { stopped: false }
    const timer = setTimeout(() => {
        guard.stopped = true
        stopTree(child.pid)
    }, options.limitMs)
    const code = await child.exited
    clearTimeout(timer)
    return { code: guard.stopped ? 124 : code, stopped: guard.stopped }
}

/** True when a process has ended: only ESRCH says so, EPERM is a process of another user. */
export function processEnded(
    pid: number,
    kill: (pid: number, signal: number) => unknown = (one, signal) => process.kill(one, signal)
): boolean {
    try {
        kill(pid, 0)
        return false
    } catch (error) {
        return (error as { code?: unknown }).code === 'ESRCH'
    }
}

/** Removes the cache folders of the site builds of test processes that ended. */
function removeEndedCaches(): void {
    const folder = join(ROOT, 'apps', 'site', 'node_modules')
    let names: string[]
    try {
        names = readdirSync(folder).filter((name) => /^\.astro-\d+$/u.test(name))
    } catch {
        return
    }
    for (const name of names) {
        if (processEnded(Number(name.slice('.astro-'.length)))) {
            rmSync(join(folder, name), { recursive: true, force: true })
        }
    }
}

async function main(): Promise<number> {
    let run: TestRun
    let plan: { workers: string[]; serial: string[] }
    try {
        run = parseArguments(process.argv.slice(2), process.env)
        plan = planRun(run, specFiles(), readDurations([COMMITTED_DURATIONS]))
    } catch (error) {
        process.stderr.write(`test: ${error instanceof Error ? error.message : String(error)}\n`)
        return 2
    }
    const started = performance.now()
    const part =
        run.shard === undefined ? '' : `, part ${String(run.shard.part)}/${String(run.shard.parts)}`
    if (plan.workers.length + plan.serial.length === 0) {
        process.stdout.write(`test: no spec file in this part${part}.\n`)
        return 0
    }
    const limit = `${String(RUN_LIMIT_MS / 60_000)} min`
    let exit = 0
    if (plan.workers.length > 0) {
        const workers = await runLimited(bunTest(run, plan.workers, true), {
            limitMs: RUN_LIMIT_MS
        })
        if (workers.stopped) {
            process.stderr.write(
                `test: the workers ran past ${limit} and were stopped; their files:\n  ${plan.workers.join('\n  ')}\n`
            )
        }
        exit = workers.code
    }
    if (plan.serial.length > 0) {
        process.stdout.write(`\ntest: then, alone: ${plan.serial.join(', ')}\n`)
        const serial = await runLimited(bunTest(run, plan.serial, false), {
            limitMs: RUN_LIMIT_MS
        })
        if (serial.stopped) {
            process.stderr.write(
                `test: the serial group ran past ${limit} and was stopped; its files: ${plan.serial.join(', ')}\n`
            )
        }
        if (exit === 0) exit = serial.code
    }
    removeEndedCaches()
    const seconds = Math.round((performance.now() - started) / 1000)
    const files = plan.workers.length + plan.serial.length
    process.stdout.write(
        `test: ${String(files)} files, ${String(run.jobs)} workers${part}, ${String(seconds)} s, exit code ${String(exit)}.\n`
    )
    return exit
}

if (import.meta.main) {
    process.exit(await main())
}
