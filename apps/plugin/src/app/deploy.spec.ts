import { describe, expect, test } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { gitEnvironment, makeTestStores, rejectionOf } from '@dsebastien-website/testing'
import { childEnvironment, childProcess, deploySettingsOf, deployFiles } from './deploy.ts'

// The port that starts the deploy as a child process (issue 32): a real
// program here, the bun of the tests, never the deploy of the site.

describe('the child process of the deploy', () => {
    test('runs the program with its arguments in the folder, and keeps the whole output', async () => {
        await using stores = await makeTestStores()
        const script = [
            "console.log('to the output')",
            "console.error('to the errors')",
            "console.log('DEPLOY-RESULT ' + JSON.stringify([process.cwd(), process.argv.slice(2)]))",
            'process.exit(3)'
        ].join(';')

        const file = join(stores.root, 'child.ts')
        await writeFile(file, script)

        const run = await childProcess().run({
            program: process.execPath,
            args: [file, 'one argument', "it's"],
            folder: stores.root,
            timeoutMinutes: 1
        })

        expect(run.code).toBe(3)
        const lines = run.stdout.trimEnd().split('\n')
        expect(lines[0]).toBe('to the output')
        expect(lines.at(-1)).toBe(
            `DEPLOY-RESULT ${JSON.stringify([stores.root, ['one argument', "it's"]])}`
        )
        expect(run.stdout).not.toContain('to the errors')
        expect(run.output).toContain('to the output')
        expect(run.output).toContain('to the errors')
    })

    test('gives the seal key of the vault to the deploy, and none that is not valid (R104)', async () => {
        await using stores = await makeTestStores()
        const file = join(stores.root, 'child.ts')
        await writeFile(file, "console.log(process.env['VAULT_PUBLISH_SEAL_KEY'] ?? 'none')")
        const command = {
            program: process.execPath,
            args: [file],
            folder: stores.root,
            timeoutMinutes: 1
        }
        const source = (text: string) => ({
            environment: () => undefined,
            envFile: () => Promise.resolve(text)
        })

        const given = await childProcess({
            seal: source(`VAULT_PUBLISH_SEAL_KEY=${'AB'.repeat(32)}\n`)
        }).run(command)
        const refused = await childProcess({ seal: source('VAULT_PUBLISH_SEAL_KEY=abc\n') }).run(
            command
        )

        expect(given.stdout.trim()).toBe('ab'.repeat(32))
        // The environment of the tests has the key of the tests: a key that
        // is not valid leaves the environment as it is.
        expect(refused.stdout.trim()).toBe(process.env['VAULT_PUBLISH_SEAL_KEY'] ?? 'none')
    })

    test('gives the number of the child when it started', async () => {
        await using stores = await makeTestStores()
        const pids: number[] = []

        const run = await childProcess().run(
            {
                program: process.execPath,
                args: ['--version'],
                folder: stores.root,
                timeoutMinutes: 1
            },
            undefined,
            (pid) => pids.push(pid)
        )

        expect(run.code).toBe(0)
        expect(pids).toHaveLength(1)
        expect(pids[0]).not.toBe(process.pid)
    })

    test('refuses a folder that does not exist, and names it', async () => {
        await using stores = await makeTestStores()
        const folder = join(stores.root, 'missing')

        const message = await rejectionOf(
            childProcess().run({
                program: process.execPath,
                args: ['--version'],
                folder,
                timeoutMinutes: 1
            })
        )

        expect(message).toBe(`the folder of the site code is not a folder: ${folder}`)
    })

    test('refuses a program that does not exist', async () => {
        await using stores = await makeTestStores()

        const message = await rejectionOf(
            childProcess().run({
                program: join(stores.root, 'no-bun'),
                args: [],
                folder: stores.root,
                timeoutMinutes: 1
            })
        )

        expect(message).toContain('no-bun')
    })
})

/** True while the process runs. */
function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

/** A child that starts a grandchild, writes its process id, and waits for it. */
async function waitingChild(folder: string): Promise<{ file: string; pids: string }> {
    const file = join(folder, 'waiting.ts')
    const pids = join(folder, 'pids')
    await writeFile(
        file,
        [
            "import { spawn } from 'node:child_process'",
            "import { writeFileSync } from 'node:fs'",
            "const grandchild = spawn('sleep', ['30'], { stdio: 'ignore' })",
            "writeFileSync(process.argv[2] ?? '', String(grandchild.pid))",
            "console.log('started')",
            'setInterval(() => undefined, 1000)'
        ].join('\n')
    )
    return { file, pids }
}

/** The process id of the grandchild; an error when the deploy ended before it wrote it. */
async function grandchildOf(pids: string, running: Promise<unknown>): Promise<number> {
    const run = { ended: false }
    const end = (): void => {
        run.ended = true
    }
    void running.then(end, end)
    for (;;) {
        const over = run.ended
        const text = await readFile(pids, 'utf8').catch(() => '')
        if (text !== '') {
            return Number(text)
        }
        if (over) throw new Error('the deploy ended before it started its program')
        await Bun.sleep(10)
    }
}

describe.skipIf(process.platform === 'win32')('the stop of the deploy (issue 32)', () => {
    test('stops the deploy and the programs that it started after its time limit', async () => {
        await using stores = await makeTestStores()
        const { file, pids } = await waitingChild(stores.root)

        // The limit counts from the start of the child, which runs below the
        // normal priority: next to busy workers it can start its program after
        // the limit (issue 256), so this file is in SERIAL of `scripts/test.ts`.
        const running = childProcess({ minuteMs: 300, graceMs: 200 }).run({
            program: process.execPath,
            args: [file, pids],
            folder: stores.root,
            timeoutMinutes: 1
        })
        const grandchild = await grandchildOf(pids, running)
        const run = await running
        await Bun.sleep(100)

        expect(run.stopped).toBe('time')
        expect(run.output).toContain('started')
        expect(alive(grandchild)).toBe(false)
    }, 20_000)

    test('stops the deploy when the author stops it', async () => {
        await using stores = await makeTestStores()
        const { file, pids } = await waitingChild(stores.root)
        const stop = new AbortController()

        const running = childProcess({ graceMs: 200 }).run(
            {
                program: process.execPath,
                args: [file, pids],
                folder: stores.root,
                timeoutMinutes: 30
            },
            stop.signal
        )
        const grandchild = await grandchildOf(pids, running)
        stop.abort()
        const run = await running
        await Bun.sleep(100)

        expect(run.stopped).toBe('author')
        expect(alive(grandchild)).toBe(false)
    }, 20_000)

    // A deploy that ends with the exit code 0 is read by its result, also
    // when the stop came first (issue 126).
    test('counts no stop when the deploy ends with the exit code 0', async () => {
        await using stores = await makeTestStores()
        const file = join(stores.root, 'ends-well.ts')
        const ready = join(stores.root, 'ready')
        await writeFile(
            file,
            [
                "import { writeFileSync } from 'node:fs'",
                "process.on('SIGTERM', () => process.exit(0))",
                `writeFileSync(${JSON.stringify(ready)}, 'ready')`,
                'setInterval(() => undefined, 1000)'
            ].join('\n')
        )
        const stop = new AbortController()

        const running = childProcess({ graceMs: 5_000 }).run(
            { program: process.execPath, args: [file], folder: stores.root, timeoutMinutes: 30 },
            stop.signal
        )
        while (!(await Bun.file(ready).exists())) {
            await Bun.sleep(20)
        }
        stop.abort()
        const run = await running

        expect(run.code).toBe(0)
        expect(run.stopped).toBeUndefined()
    }, 20_000)
})

describe('the environment of the deploy', () => {
    test('has no GIT_ variable, and the folders of the programs of the settings first in its PATH', () => {
        expect(
            childEnvironment({ PATH: '/usr/bin', GIT_DIR: '/elsewhere/.git', HOME: '/home/me' }, [
                '/opt/git/bin/git',
                '/opt/bun/bin/bun',
                ''
            ])
        ).toEqual({
            PATH: `/opt/git/bin${delimiter}/opt/bun/bin${delimiter}/usr/bin`,
            HOME: '/home/me'
        })
        expect(childEnvironment({ Path: 'C:\\Windows' }, [])).toEqual({ Path: 'C:\\Windows' })
    })

    test('reaches the child', async () => {
        await using stores = await makeTestStores()
        const file = join(stores.root, 'environment.ts')
        await writeFile(
            file,
            "console.log('DEPLOY-RESULT ' + JSON.stringify([process.env['GIT_DIR'] ?? null, (process.env['PATH'] ?? '').split(require('node:path').delimiter)[0]]))"
        )
        process.env['GIT_DIR'] = join(stores.root, 'other.git')
        try {
            const run = await childProcess({ programs: [join(stores.root, 'tools', 'git')] }).run({
                program: process.execPath,
                args: [file],
                folder: stores.root,
                timeoutMinutes: 1
            })

            expect(run.stdout.trim()).toBe(
                `DEPLOY-RESULT ${JSON.stringify([null, join(stores.root, 'tools')])}`
            )
        } finally {
            delete process.env['GIT_DIR']
        }
    })
})

describe('the deploy settings of a device', () => {
    test('take the folders of the device and trim every path', () => {
        expect(
            deploySettingsOf({
                contentStore: ' /data/copy ',
                attachmentStorage: '/data/files',
                git: '',
                siteCode: ' /work/site ',
                deployTarget: '/private/target.json',
                deployEnvFile: '',
                bun: ' /opt/bun ',
                deployTimeout: '',
                logGroups: ''
            })
        ).toEqual({
            siteCode: '/work/site',
            target: '/private/target.json',
            envFile: '',
            bun: '/opt/bun',
            contentStore: '/data/copy',
            attachments: '/data/files'
        })
    })

    test('read the time limit in whole minutes, and give a wrong one to the deploy, which refuses it', () => {
        const settings = {
            contentStore: '/data/copy',
            attachmentStorage: '/data/files',
            git: '',
            siteCode: '/work/site',
            deployTarget: '/private/target.json',
            deployEnvFile: '',
            bun: '',
            logGroups: ''
        }

        expect(deploySettingsOf({ ...settings, deployTimeout: ' 45 ' }).timeoutMinutes).toBe(45)
        expect(deploySettingsOf({ ...settings, deployTimeout: 'soon' }).timeoutMinutes).toBeNaN()
        expect('timeoutMinutes' in deploySettingsOf({ ...settings, deployTimeout: '' })).toBe(false)
    })
})

describe('the files of the deploy (issue 32)', () => {
    test('say whether a deploy runs, and keep the last report', async () => {
        await using stores = await makeTestStores()
        const files = deployFiles(stores.root)

        const before = [await files.running(), await files.last()]
        // The record names the child of the deploy: here, this process.
        await files.started(process.pid)
        const during = await files.running()
        await files.saveLast('{"deployment": {}}')
        await files.ended(process.pid)

        expect(before).toEqual([false, undefined])
        expect(during).toBe(true)
        expect(await files.running()).toBe(false)
        expect(await files.last()).toBe('{"deployment": {}}')
    })

    test('keep one record of a running deploy per child: a record of a child that ended counts for nothing', async () => {
        await using stores = await makeTestStores()
        const files = deployFiles(stores.root)
        const runs = join(stores.root, '.git', 'vault-publish', 'deploy-running')
        await mkdir(runs, { recursive: true })
        // A child that ended (Obsidian reloaded during its deploy), and the
        // child of a deploy of the other face of this machine.
        await writeFile(join(runs, '999999999'), 'ended\n')

        const before = await files.running()
        await files.started(process.pid)
        await files.ended(process.pid)
        await writeFile(join(runs, String(process.ppid)), 'the other face\n')

        expect(before).toBe(false)
        expect(await files.running()).toBe(true)
    })

    test('keep one file per takedown, by its commit, until it is removed', async () => {
        await using stores = await makeTestStores()
        const marker = deployFiles(stores.root)

        const first = await marker.add({ above: null })
        const second = await marker.add({ above: 'a'.repeat(40) })
        await marker.replace(first, { commit: 'b'.repeat(40) })
        const both = await marker.entries()
        await marker.remove(first)

        expect(both.map((one) => one.entry)).toEqual([
            { commit: 'b'.repeat(40) },
            { above: 'a'.repeat(40) }
        ])
        expect(await marker.entries()).toEqual([{ id: second, entry: { above: 'a'.repeat(40) } }])
        expect(
            await readFile(
                join(stores.root, '.git', 'vault-publish', 'takedowns', `${second}.json`),
                'utf8'
            )
        ).toBe(`{\n  "above": "${'a'.repeat(40)}"\n}\n`)
    })

    test('know which commit of the copy comes before another one', async () => {
        await using stores = await makeTestStores()
        const copy = join(stores.root, 'copy')
        const git = async (...args: string[]): Promise<string> => {
            const child = Bun.spawn(['git', '-C', copy, ...args], {
                env: gitEnvironment(),
                stdout: 'pipe'
            })
            const out = await new Response(child.stdout).text()
            await child.exited
            return out.trim()
        }
        await mkdir(copy)
        await git('init', '--quiet')
        // CI has no identity of its own: without one, git refuses the commits.
        await git('config', 'user.name', 'Test')
        await git('config', 'user.email', 'test@example.invalid')
        await git('commit', '--allow-empty', '--quiet', '-m', 'one')
        const one = await git('rev-parse', 'HEAD')
        await git('commit', '--allow-empty', '--quiet', '-m', 'two')
        const two = await git('rev-parse', 'HEAD')
        const marker = deployFiles(copy)

        expect(await marker.isAncestor(one, two)).toBe(true)
        expect(await marker.isAncestor(two, one)).toBe(false)
        expect(await marker.isAncestor('c'.repeat(40), two)).toBeUndefined()
    })

    test('are never set for a copy that is not set', async () => {
        const marker = deployFiles('')
        await marker.add({ above: null })

        expect(await marker.entries()).toEqual([])
    })
})

describe('the deploy below normal priority (issue 231)', () => {
    test('the child runs below normal priority, and a program that it starts too', async () => {
        await using stores = await makeTestStores()
        const file = join(stores.root, 'child.ts')
        // The priority of the child itself, after a moment, and of a program that it starts.
        await writeFile(
            file,
            [
                "import { getPriority } from 'node:os'",
                'await Bun.sleep(300)',
                "const grand = Bun.spawn([process.execPath, '-e', \"console.log(require('node:os').getPriority())\"], { stdout: 'pipe' })",
                'const inner = await new Response(grand.stdout).text()',
                "console.log('own ' + String(getPriority()) + ' inner ' + inner.trim())"
            ].join('\n')
        )
        const run = await childProcess().run({
            program: process.execPath,
            args: [file],
            folder: stores.root,
            timeoutMinutes: 1
        })
        const { priority } = (await import('node:os')).constants
        const [own, inner] =
            [...run.stdout.matchAll(/own (-?\d+) inner (-?\d+)/gu)][0]?.slice(1) ?? []
        expect(Number(own)).toBeGreaterThan(priority.PRIORITY_NORMAL)
        expect(Number(inner)).toBeGreaterThan(priority.PRIORITY_NORMAL)
    })

    test('the progress file of the device goes to the deploy by its environment', async () => {
        await using stores = await makeTestStores()
        const file = join(stores.root, 'child.ts')
        await writeFile(file, "console.log(process.env['DEPLOY_PROGRESS_FILE'] ?? 'none')")
        const run = await childProcess({
            progressFile: join(stores.root, 'p', 'deploy-progress.jsonl')
        }).run({
            program: process.execPath,
            args: [file],
            folder: stores.root,
            timeoutMinutes: 1
        })
        expect(run.stdout.trim()).toBe(join(stores.root, 'p', 'deploy-progress.jsonl'))
    })
})

describe('the files of the progress of a deploy (issue 231)', () => {
    test('the progress file, the history and the stop request are in the folder of the deploy record', async () => {
        await using stores = await makeTestStores()
        const files = deployFiles(stores.root)
        expect(await files.progressText?.()).toBeUndefined()
        const folder = join(stores.root, '.git', 'vault-publish')
        await mkdir(folder, { recursive: true })
        await writeFile(join(folder, 'deploy-progress.jsonl'), 'line\n')
        await writeFile(join(folder, 'deploy-history.json'), '{"deploys":[]}')

        expect(await files.progressText?.()).toBe('line\n')
        expect(await files.historyText?.()).toBe('{"deploys":[]}')
        await files.requestStop?.()
        expect(await readFile(join(folder, 'deploy-stop'), 'utf8')).not.toBe('')
        expect(files.progressFile).toBe(join(folder, 'deploy-progress.jsonl'))
    })

    test('a new deploy starts with no progress and no stop request of an earlier one', async () => {
        await using stores = await makeTestStores()
        const files = deployFiles(stores.root)
        const folder = join(stores.root, '.git', 'vault-publish')
        await mkdir(folder, { recursive: true })
        // A deploy that was killed: its progress has no end, and its stop stays.
        await writeFile(join(folder, 'deploy-progress.jsonl'), '{"kind":"begin"}\n')
        await files.requestStop?.()

        await files.clearProgress?.()

        expect(await files.progressText?.()).toBe('')
        expect(await Bun.file(join(folder, 'deploy-stop')).exists()).toBe(false)
    })
})

describe('the record of a deploy that runs, against a number used again (issue 231)', () => {
    /** The processes of the machine that the test drives: their numbers, their starts and the stops. */
    function machine(starts: Map<number, string>, bootMs = 0) {
        const stopped: number[] = []
        return {
            stopped,
            processes: {
                isAlive: (pid: number) => starts.has(pid),
                startOf: (pid: number) => Promise.resolve(starts.get(pid)),
                bootMs: () => bootMs,
                stop: (pid: number) => {
                    stopped.push(pid)
                }
            }
        }
    }

    test('a deploy that runs is followed and stopped by its number', async () => {
        await using stores = await makeTestStores()
        const starts = new Map([[4242, 'start of the deploy']])
        const { stopped, processes } = machine(starts)
        const files = deployFiles(stores.root, 'git', processes)

        await files.started(4242)

        expect(await files.running()).toBe(true)
        await files.killRunning?.()
        expect(stopped).toEqual([4242])
    })

    test('a record whose number now names another program is stale: removed, never followed, never stopped', async () => {
        await using stores = await makeTestStores()
        const starts = new Map([[4242, 'start of the deploy']])
        const { stopped, processes } = machine(starts)
        const files = deployFiles(stores.root, 'git', processes)
        await files.started(4242)
        // The deploy ended with Obsidian; another program got its number.
        starts.set(4242, 'start of another program')

        await files.killRunning?.()
        const running = await files.running()

        expect(running).toBe(false)
        expect(stopped).toEqual([])
        const runs = join(stores.root, '.git', 'vault-publish', 'deploy-running')
        expect(await Bun.file(join(runs, '4242')).exists()).toBe(false)
    })

    test('a record with no start, written before the machine started, is stale', async () => {
        await using stores = await makeTestStores()
        const runs = join(stores.root, '.git', 'vault-publish', 'deploy-running')
        await mkdir(runs, { recursive: true })
        // A record of an earlier version of the plugin, before a restart of the machine.
        await writeFile(join(runs, '4242'), 'A deploy of the plugin runs since 2020-01-01.\n')
        const { stopped, processes } = machine(
            new Map([[4242, 'another program']]),
            Date.now() + 60_000
        )
        const files = deployFiles(stores.root, 'git', processes)

        expect(await files.running()).toBe(false)
        await files.killRunning?.()
        expect(stopped).toEqual([])
    })
})
