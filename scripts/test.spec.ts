import { describe, expect, test } from 'bun:test'
import {
    COMMITTED_DURATIONS,
    LOCAL_DURATIONS,
    MAXIMUM_JOBS,
    SERIAL,
    parseArguments,
    serialCommand,
    testCommand
} from './test.ts'

// The runner of `bun run test`: its arguments and the commands of `bun test`.
const [SERIAL_FILE = ''] = Object.keys(SERIAL)

function workers(args: string[], environment = {}): string[] {
    return testCommand(parseArguments(args, environment, 8), 'bun') ?? []
}

describe('the runner of the tests', () => {
    test('runs as many workers as the machine has cores, with the durations of both files', () => {
        const run = parseArguments([], {}, 8)
        expect(run).toEqual({ jobs: 8, shard: undefined, record: false, flags: [], patterns: [] })
        expect(testCommand(run, 'bun')?.slice(0, 6)).toEqual([
            'bun',
            'test',
            '--parallel=8',
            `--timings=${LOCAL_DURATIONS}`,
            `--timings=${COMMITTED_DURATIONS}`,
            '--update-timings'
        ])
    })

    test('runs 8 workers at most by default, more when asked', () => {
        expect(parseArguments([], {}, 24).jobs).toBe(MAXIMUM_JOBS)
        expect(parseArguments(['--jobs', '24'], {}, 24).jobs).toBe(24)
    })

    test('one job runs the files one after the other, each in a fresh global', () => {
        for (const args of [['--jobs', '1'], ['--jobs=1']]) {
            expect(workers(args)[2]).toBe('--isolate')
        }
    })

    test('a part of the suite, from the flag or from TEST_SHARD', () => {
        expect(workers(['--shard', '2/4'])).toContain('--shard=2/4')
        expect(parseArguments([], { TEST_SHARD: '3/4' }, 4).shard).toBe('3/4')
        expect(parseArguments(['--shard=1/4'], { TEST_SHARD: '3/4' }, 4).shard).toBe('1/4')
    })

    test('the flags of bun test keep their values, the paths come last', () => {
        const run = parseArguments(['./scripts', '--jobs', '2', '-t', 'name', '--bail'], {}, 8)
        expect(run.jobs).toBe(2)
        expect(run.patterns).toEqual(['./scripts'])
        expect(testCommand(run, 'bun')?.slice(-4)).toEqual(['-t', 'name', '--bail', './scripts'])
    })

    test('--record-durations writes the committed file only', () => {
        const command = workers(['--record-durations'])
        expect(command.filter((arg) => arg.startsWith('--timings'))).toEqual([
            `--timings=${COMMITTED_DURATIONS}`
        ])
        expect(command).toContain('--update-timings')
    })

    test.each([
        [['--jobs', '0']],
        [['--jobs', 'many']],
        [['--jobs']],
        [['--shard', '5/4']],
        [['--shard', '0/4']],
        [['--shard', 'half']],
        [['--parallel=3']],
        [['--timings=other.json']]
    ])('refuses %p', (args) => {
        expect(() => parseArguments(args, {}, 8)).toThrow()
    })
})

describe('the serial group', () => {
    test('has a reason for each file', () => {
        for (const reason of Object.values(SERIAL)) expect(reason).not.toBe('')
    })

    test('the workers never run its files', () => {
        for (const file of Object.keys(SERIAL)) {
            expect(workers([])).toContain(`--path-ignore-patterns=${file}`)
        }
    })

    test('runs after the workers, one file after the other', () => {
        const command = serialCommand(parseArguments(['--shard', '1/4', '--bail'], {}, 8), 'bun')
        expect(command?.slice(0, 3)).toEqual(['bun', 'test', '--isolate'])
        expect(command).toContain('--update-timings')
        expect(command).toContain('--shard=1/4')
        const files = Object.keys(SERIAL).map((file) => `./${file}`)
        expect(command?.slice(-files.length - 1)).toEqual(['--bail', ...files])
    })

    test('runs when a path of the run holds its file, and alone when the run names only it', () => {
        expect(serialCommand(parseArguments(['./scripts'], {}, 8), 'bun')).toBeUndefined()
        const folder = SERIAL_FILE.slice(0, SERIAL_FILE.lastIndexOf('/'))
        expect(serialCommand(parseArguments([folder], {}, 8), 'bun')).toBeDefined()
        expect(workers([folder])).not.toEqual([])
        expect(testCommand(parseArguments([`./${SERIAL_FILE}`], {}, 8), 'bun')).toBeUndefined()
    })
})
