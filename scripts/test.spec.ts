import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    COMMITTED_DURATIONS,
    LOCAL_DURATIONS,
    MAXIMUM_JOBS,
    SERIAL,
    TEST_LIMIT_MS,
    bunTest,
    normalizedPattern,
    parseArguments,
    planRun,
    processEnded,
    runLimited,
    shardFiles,
    splitArguments
} from './test.ts'

// The runner of `bun run test`: its arguments, the choice of the files, the
// parts, the commands of `bun test` and the guard against a hung process.
// The serial group of these tests holds an invented file and SERIAL, so that
// the rules hold also when SERIAL is empty again.
const SERIAL_GROUP: Readonly<Record<string, string>> = {
    'apps/site/src/s.spec.ts': 'an invented file that needs the machine for itself',
    ...SERIAL
}
const SERIAL_FILES = Object.keys(SERIAL_GROUP).sort()
const [SERIAL_FILE = ''] = SERIAL_FILES
const FILES = [
    'apps/plugin/src/a.spec.ts',
    'apps/plugin/src/b.spec.ts',
    'apps/site/src/c.spec.ts',
    'packages/resolver/src/d.spec.ts',
    'scripts/e.spec.ts',
    ...SERIAL_FILES
].sort()

function run(args: string[], environment = {}): ReturnType<typeof parseArguments> {
    return parseArguments(args, environment, 8)
}

describe('the arguments of the runner', () => {
    test('runs the CPU cores, at most 8 workers by default, more when asked', () => {
        expect(run([]).jobs).toBe(8)
        expect(parseArguments([], {}, 4).jobs).toBe(4)
        expect(parseArguments([], {}, 24).jobs).toBe(MAXIMUM_JOBS)
        expect(parseArguments(['--jobs', '24'], {}, 24).jobs).toBe(24)
        expect(run(['--jobs=1']).jobs).toBe(1)
    })

    test('a part comes from the flag or from TEST_SHARD', () => {
        expect(run(['--shard', '2/4']).shard).toEqual({ part: 2, parts: 4 })
        expect(run([], { TEST_SHARD: '3/4' }).shard).toEqual({ part: 3, parts: 4 })
        expect(run(['--shard=1/4'], { TEST_SHARD: '3/4' }).shard).toEqual({ part: 1, parts: 4 })
    })

    test('a flag of bun test keeps its value, in both forms; --bail takes one only with =', () => {
        const parsed = run(['./scripts', '-t', 'name', '--timeout=9000', '--bail', 'apps'])
        expect(parsed.flags).toEqual(['-t', 'name', '--timeout=9000', '--bail'])
        expect(parsed.patterns).toEqual(['./scripts', 'apps'])
        expect(run(['--bail=3']).flags).toEqual(['--bail=3'])
    })

    test('a flag that the runner does not know never makes its value a path', () => {
        expect(() => splitArguments(['--unknown-flag', 'value'])).toThrow('not a flag')
        expect(() => splitArguments(['--changed', 'main'])).toThrow('not a flag')
        expect(() => splitArguments(['--dots=1'])).toThrow('not a flag')
    })

    test.each([
        [['--jobs', '0']],
        [['--jobs', 'many']],
        [['--jobs']],
        [['--shard', '5/4']],
        [['--shard', '0/4']],
        [['--shard', 'half']],
        [['--parallel=3']],
        [['--timings=other.json']],
        [['--update-timings']],
        [['--path-ignore-patterns=x']]
    ])('refuses %p', (args) => {
        expect(() => run(args)).toThrow()
    })

    test('--record-durations needs the whole suite: no path, no part', () => {
        expect(run(['--record-durations']).record).toBe(true)
        expect(() => run(['--record-durations', 'scripts'])).toThrow('whole suite')
        expect(() => run(['--record-durations', '--shard', '1/4'])).toThrow('whole suite')
        expect(() => run(['--record-durations'], { TEST_SHARD: '2/4' })).toThrow('whole suite')
    })
})

describe('the files of a run', () => {
    test('a path is relative to the root, with forward slashes, also an absolute Windows path', () => {
        expect(normalizedPattern('.\\apps\\site\\', 'C:\\repo')).toBe('apps/site')
        expect(normalizedPattern('C:\\repo\\apps\\site\\src\\c.spec.ts', 'C:\\repo')).toBe(
            'apps/site/src/c.spec.ts'
        )
        expect(normalizedPattern('c:/repo/scripts/', 'C:\\repo\\')).toBe('scripts')
    })

    test('the serial files run after the workers, and never in them', () => {
        expect(planRun(run([]), FILES, new Map(), { serial: SERIAL_GROUP })).toEqual({
            workers: FILES.filter((file) => !(file in SERIAL_GROUP)),
            serial: SERIAL_FILES
        })
    })

    test('a path that names only a serial file runs it, also as an absolute Windows path', () => {
        expect(
            planRun(run([`./${SERIAL_FILE}`]), FILES, new Map(), { serial: SERIAL_GROUP })
        ).toEqual({
            workers: [],
            serial: [SERIAL_FILE]
        })
        const absolute = `C:\\repo\\${SERIAL_FILE.replaceAll('/', '\\')}`
        expect(
            planRun(run([absolute]), FILES, new Map(), { root: 'C:\\repo', serial: SERIAL_GROUP })
        ).toEqual({
            workers: [],
            serial: [SERIAL_FILE]
        })
    })

    test('the git specs of the queue run alone, after the workers, also when a run names them', () => {
        const queueGit = 'apps/plugin/src/publishing/queue-git.spec.ts'
        expect(SERIAL).toHaveProperty([queueGit])
        const files = [...new Set([...FILES, queueGit])].sort()
        expect(planRun(run([`./${queueGit}`]), files, new Map())).toEqual({
            workers: [],
            serial: [queueGit]
        })
        expect(planRun(run(['apps/plugin']), files, new Map()).serial).toContain(queueGit)
    })

    test('a path that selects no file fails the run', () => {
        expect(() => planRun(run(['no-such-folder']), FILES, new Map())).toThrow('no spec file')
    })
})

describe('the parts of the suite', () => {
    const durations = new Map(FILES.map((file, at) => [file, (at + 1) * 1000]))

    test.each([1, 2, 3, 4, 9])('in %p parts, each file runs in exactly one part', (parts) => {
        const seen: string[] = []
        for (let part = 1; part <= parts; part += 1) {
            const mine = planRun(
                run(['--shard', `${String(part)}/${String(parts)}`]),
                FILES,
                durations,
                { serial: SERIAL_GROUP }
            )
            seen.push(...mine.workers, ...mine.serial)
            for (const file of mine.serial) expect(SERIAL_GROUP).toHaveProperty([file])
        }
        expect(seen.sort()).toEqual(FILES)
    })

    test('a part with no file is empty, not a failure', () => {
        const parts = shardFiles(['a.spec.ts'], [], { part: 2, parts: 3 }, new Map())
        expect(parts).toEqual({ workers: [], serial: [] })
    })

    test('the serial files go first, into different parts', () => {
        const first = shardFiles(['x.spec.ts'], ['s1', 's2'], { part: 1, parts: 2 }, new Map())
        const second = shardFiles(['x.spec.ts'], ['s1', 's2'], { part: 2, parts: 2 }, new Map())
        expect([first.serial.length, second.serial.length]).toEqual([1, 1])
    })
})

describe('the commands of bun test', () => {
    test('the workers run in parallel, with the durations of both files', () => {
        expect(bunTest(run([]), ['a.spec.ts'], true, 'bun')).toEqual([
            'bun',
            'test',
            '--parallel=8',
            `--timings=${LOCAL_DURATIONS}`,
            `--timings=${COMMITTED_DURATIONS}`,
            '--update-timings',
            `--timeout=${String(TEST_LIMIT_MS)}`,
            './a.spec.ts'
        ])
    })

    test('the serial group and one job run the files one after the other', () => {
        expect(bunTest(run(['--bail']), ['s.spec.ts'], false, 'bun').slice(2)).toEqual([
            '--isolate',
            `--timings=${LOCAL_DURATIONS}`,
            `--timings=${COMMITTED_DURATIONS}`,
            '--update-timings',
            `--timeout=${String(TEST_LIMIT_MS)}`,
            '--bail',
            './s.spec.ts'
        ])
        expect(bunTest(run(['--jobs', '1']), ['a.spec.ts'], true, 'bun')[2]).toBe('--isolate')
    })

    // Issue 282: the tests that start git passed the 5 s of bun test on a busy runner.
    test('a test has the limit of the runner, far above 5 s, unless the run gives one', () => {
        expect(TEST_LIMIT_MS).toBeGreaterThanOrEqual(30_000)
        for (const flags of [['--timeout', '900'], ['--timeout=900']]) {
            const command = bunTest(run(flags), ['a.spec.ts'], true, 'bun')
            expect(command.filter((arg) => arg.startsWith('--timeout'))).toEqual([flags[0] ?? ''])
            expect(command.slice(-1 - flags.length, -1)).toEqual(flags)
        }
    })

    test('--record-durations writes the committed file only', () => {
        const command = bunTest(run(['--record-durations']), ['a.spec.ts'], true, 'bun')
        expect(command.filter((arg) => arg.startsWith('--timings'))).toEqual([
            `--timings=${COMMITTED_DURATIONS}`
        ])
    })
})

describe('the guard of the runner', () => {
    let folder = ''

    beforeAll(async () => {
        const cache = fileURLToPath(new URL('../.cache', import.meta.url))
        await mkdir(cache, { recursive: true })
        folder = await mkdtemp(join(cache, 'test-runner-spec-'))
    })

    afterAll(async () => {
        if (folder !== '') await rm(folder, { recursive: true, force: true })
    })

    test('stops a hung command and the process that it started, and says so', async () => {
        const pidFile = join(folder, 'grandchild.pid')
        const hang = 'setInterval(() => {}, 1000)'
        const script = [
            `const child = Bun.spawn([process.execPath, '-e', ${JSON.stringify(hang)}])`,
            `await Bun.write(${JSON.stringify(pidFile)}, String(child.pid))`,
            hang
        ].join('\n')
        const result = await runLimited([process.execPath, '-e', script], {
            limitMs: 2000,
            quiet: true
        })
        expect(result).toEqual({ code: 124, stopped: true })
        const grandchild = Number(await readFile(pidFile, 'utf8'))
        let ended = processEnded(grandchild)
        for (let tries = 0; !ended && tries < 20; tries += 1) {
            await Bun.sleep(100)
            ended = processEnded(grandchild)
        }
        expect(ended).toBe(true)
    }, 20_000)

    test('lets a command that ends in time give its own exit code', async () => {
        const result = await runLimited([process.execPath, '-e', 'process.exit(3)'], {
            limitMs: 10_000,
            quiet: true
        })
        expect(result).toEqual({ code: 3, stopped: false })
    }, 20_000)

    test('a process that cannot be signalled (EPERM) lives: its cache stays', () => {
        const failing = (code: string) => (): never => {
            throw Object.assign(new Error(code), { code })
        }
        expect(processEnded(1, failing('EPERM'))).toBe(false)
        expect(processEnded(1, failing('ESRCH'))).toBe(true)
        expect(processEnded(1, () => true)).toBe(false)
    })
})
