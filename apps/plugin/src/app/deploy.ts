import { execFile, spawn } from 'node:child_process'
import { constants, setPriority, uptime } from 'node:os'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import type {
    ChildRun,
    DeployCommand,
    DeployProcess,
    DeployRecord,
    DeploySettings,
    TakedownEntry,
    TakedownMarker
} from '../publishing/deploy.ts'
import { takedownEntryOf, takedownEntryText } from '../publishing/deploy.ts'
import type { SealSource } from '../publishing/ports.ts'
import {
    HISTORY_FILE,
    PROGRESS_FILE,
    PROGRESS_VARIABLE,
    STOP_FILE
} from '@dsebastien-website/deploy-progress'
import { SEAL_KEY_VARIABLE, sealKeyOf } from '../publishing/seal.ts'
import type { DeviceSettings } from './settings.ts'

// The child process of the deploy (issue 32, BUILD-02, R76): the port
// `DeployProcess` of `publishing/deploy.ts` in the plugin. It runs the program
// with a list of arguments, with no shell, in the folder of the site code,
// and keeps the whole output for the author. The output can name the address
// of a removed note: it stays in the view, and goes nowhere else.

/** The options of the child: the length of a minute and the grace before a hard stop (a test makes them short), and the programs of the settings. */
export interface ChildTimes {
    readonly minuteMs?: number
    readonly graceMs?: number
    /**
     * The programs of the settings (git, bun), absolute: their folders come
     * first in the `PATH` of the child, so that the deploy finds the git of
     * the settings.
     */
    readonly programs?: readonly string[]
    /**
     * The source of the seal key of the vault (R104): a valid key goes to
     * the environment of the deploy, which checks the seal of the state that
     * it builds. Never logged.
     */
    readonly seal?: SealSource
    /**
     * The progress file of the device (issue 231): its path goes to the deploy
     * in its environment, which writes its events there itself.
     */
    readonly progressFile?: string
}

/** The environment of the deploy with the seal key of the vault, when it has a valid one. */
async function withSealKey(
    environment: NodeJS.ProcessEnv,
    seal: SealSource | undefined
): Promise<NodeJS.ProcessEnv> {
    if (seal === undefined) {
        return environment
    }
    const key = sealKeyOf(seal.environment(), await seal.envFile().catch(() => undefined))
    return 'key' in key
        ? { ...environment, [SEAL_KEY_VARIABLE]: Buffer.from(key.key).toString('hex') }
        : environment
}

/**
 * The environment of the child: the one of Obsidian, with no `GIT_*`
 * variable (inside a git hook they point git to another repository) and the
 * folders of the programs first in its `PATH`.
 */
export function childEnvironment(
    environment: NodeJS.ProcessEnv,
    programs: readonly string[]
): NodeJS.ProcessEnv {
    const kept = Object.fromEntries(
        Object.entries(environment).filter(([name]) => !name.startsWith('GIT_'))
    )
    const folders = [
        ...new Set(programs.filter((one) => isAbsolute(one)).map((one) => dirname(one)))
    ]
    if (folders.length === 0) {
        return kept
    }
    // On Windows the name of the variable can be Path.
    const name = Object.keys(kept).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
    const before = kept[name]
    return {
        ...kept,
        [name]: [...folders, ...(before === undefined || before === '' ? [] : [before])].join(
            delimiter
        )
    }
}

/**
 * Stops the deploy with the programs that it started: on Unix its process
 * group (the child leads a group of its own), first with SIGTERM, then with
 * SIGKILL after the grace; on Windows its tree, with `taskkill`.
 */
export function stopTree(pid: number, graceMs: number): void {
    if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true
        })
        return
    }
    const signal = (name: NodeJS.Signals): void => {
        try {
            process.kill(-pid, name)
        } catch {
            // The group ended already.
        }
    }
    signal('SIGTERM')
    setTimeout(() => {
        signal('SIGKILL')
    }, graceMs).unref()
}

/** The port that starts the deploy as a child process of Obsidian. */
export function childProcess(times: ChildTimes = {}): DeployProcess {
    const minuteMs = times.minuteMs ?? 60_000
    const graceMs = times.graceMs ?? 5_000
    return {
        run: async (
            command: DeployCommand,
            signal?: AbortSignal,
            onStart?: (pid: number) => void
        ): Promise<ChildRun> => {
            const folder = await stat(command.folder).catch(() => undefined)
            if (folder?.isDirectory() !== true) {
                throw new Error(`the folder of the site code is not a folder: ${command.folder}`)
            }
            const env = await withSealKey(
                {
                    ...childEnvironment(process.env, times.programs ?? []),
                    ...(times.progressFile === undefined
                        ? {}
                        : { [PROGRESS_VARIABLE]: times.progressFile })
                },
                times.seal
            )
            return await new Promise<ChildRun>((resolve, reject) => {
                const child = spawn(command.program, command.args, {
                    cwd: command.folder,
                    env,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    windowsHide: true,
                    // A group of its own on Unix, so that a stop reaches
                    // the programs that the deploy started.
                    detached: process.platform !== 'win32'
                })
                if (child.pid !== undefined) {
                    // Below normal priority (issue 231): the programs that the
                    // deploy starts later inherit it, so Obsidian stays fluid.
                    try {
                        setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
                    } catch {
                        // A deploy at the normal priority is still a deploy.
                    }
                    onStart?.(child.pid)
                }
                const stdout: Buffer[] = []
                // The standard output and the errors in the order they came.
                const output: Buffer[] = []
                let stopped: ChildRun['stopped']
                const stop = (why: 'time' | 'author'): void => {
                    if (stopped === undefined && child.pid !== undefined) {
                        stopped = why
                        stopTree(child.pid, graceMs)
                    }
                }
                const timer = setTimeout(() => {
                    stop('time')
                }, command.timeoutMinutes * minuteMs)
                const onAbort = (): void => {
                    stop('author')
                }
                signal?.addEventListener('abort', onAbort, { once: true })
                if (signal?.aborted === true) {
                    onAbort()
                }
                child.stdout.on('data', (chunk: Buffer) => {
                    stdout.push(chunk)
                    output.push(chunk)
                })
                child.stderr.on('data', (chunk: Buffer) => {
                    output.push(chunk)
                })
                child.on('error', (error) => {
                    clearTimeout(timer)
                    signal?.removeEventListener('abort', onAbort)
                    reject(error)
                })
                child.on('close', (code) => {
                    clearTimeout(timer)
                    signal?.removeEventListener('abort', onAbort)
                    resolve({
                        code,
                        stdout: Buffer.concat(stdout).toString('utf8'),
                        output: Buffer.concat(output).toString('utf8'),
                        // A deploy that ended with 0 before the stop reached
                        // it is read by its result (issue 126).
                        ...(stopped === undefined || code === 0 ? {} : { stopped })
                    })
                })
            })
        }
    }
}

/** The time limit of the setting: none when it is empty, `NaN` when it is no whole number, which the deploy refuses. */
function timeoutOf(text: string): { readonly timeoutMinutes?: number } {
    const minutes = text.trim()
    if (minutes === '') {
        return {}
    }
    return { timeoutMinutes: /^[0-9]+$/u.test(minutes) ? Number(minutes) : Number.NaN }
}

/** The deploy settings of this device, with the folders of its publication. */
export function deploySettingsOf(settings: DeviceSettings): DeploySettings {
    return {
        siteCode: settings.siteCode.trim(),
        target: settings.deployTarget.trim(),
        envFile: settings.deployEnvFile.trim(),
        bun: settings.bun.trim(),
        contentStore: settings.contentStore.trim(),
        attachments: settings.attachmentStorage.trim(),
        ...timeoutOf(settings.deployTimeout)
    }
}

/** True when a process runs, by its number. A process of another user runs too. */
function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return error instanceof Error && 'code' in error && error.code === 'EPERM'
    }
}

/**
 * The processes of this machine, as the record of the deploys sees them
 * (issue 231). A test gives its own.
 */
export interface MachineProcesses {
    /** True when a process runs with this number. */
    isAlive(pid: number): boolean
    /**
     * A text that names the start of the process with this number: the same
     * at each read while it runs, another one for a later process that gets
     * its number. `undefined` when it cannot be read.
     */
    startOf(pid: number): Promise<string | undefined>
    /** When this machine started, in milliseconds. */
    bootMs(): number
    /** Stops the process with the programs that it started. */
    stop(pid: number): void
}

/** The start of a process by its number: from PowerShell on Windows, from `ps` elsewhere. */
function startOfProcess(pid: number): Promise<string | undefined> {
    const [program, args] =
        process.platform === 'win32'
            ? [
                  'powershell.exe',
                  [
                      '-NoProfile',
                      '-NonInteractive',
                      '-Command',
                      `(Get-Process -Id ${String(pid)} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`
                  ]
              ]
            : ['ps', ['-o', 'lstart=', '-p', String(pid)]]
    return new Promise((resolve) => {
        execFile(
            program,
            args,
            { windowsHide: true, timeout: 15_000, env: childEnvironment(process.env, []) },
            (error, stdout) => {
                const text = stdout.trim()
                resolve(error === null && text !== '' ? text : undefined)
            }
        )
    })
}

/** The processes of this machine. */
export const systemProcesses: MachineProcesses = {
    isAlive,
    startOf: startOfProcess,
    bootMs: () => Date.now() - uptime() * 1000,
    stop: (pid) => {
        stopTree(pid, 5_000)
    }
}

/** The text of the record of a deploy that runs: its number, and the start of its process when it is known. */
interface RunRecord {
    readonly start?: string
}

function runRecordOf(text: string): RunRecord {
    try {
        const value: unknown = JSON.parse(text)
        if (typeof value === 'object' && value !== null && 'start' in value) {
            const { start } = value
            return typeof start === 'string' ? { start } : {}
        }
    } catch {
        // A record of an earlier version: a line of text.
    }
    return {}
}

/** The records of this load whose process was found to be the deploy: its number, with its start. */
const confirmed = new Map<number, string>()

function isMissing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** The number of writes of this process: each entry of a takedown gets a name of its own. */
let entries = 0

/**
 * The files of the deploy of this device, in `.git/vault-publish/` of the
 * copy, beside the lock and the run journal, so every face of this device
 * sees them: the marker of the takedowns (`takedowns/<id>.json`, one file
 * per takedown), the deploys that run (`deploy-running/<process>`, one file
 * per process: `running` is true while a process of one of them runs) and
 * the last deploy report (`deploy-report.json`). A copy that is not set has
 * none.
 *
 * @param git the git program of the settings, or `git` of the path
 */
export function deployFiles(
    contentStore: string,
    git = 'git',
    processes: MachineProcesses = systemProcesses
): TakedownMarker & DeployRecord {
    const folder = contentStore.trim()
    if (!isAbsolute(folder)) {
        return {
            entries: () => Promise.resolve([]),
            add: () => Promise.resolve(''),
            replace: () => Promise.resolve(),
            remove: () => Promise.resolve(),
            isAncestor: () => Promise.resolve(undefined),
            started: () => Promise.resolve(),
            ended: () => Promise.resolve(),
            running: () => Promise.resolve(false),
            saveLast: () => Promise.resolve(),
            last: () => Promise.resolve(undefined),
            progressText: () => Promise.resolve(undefined),
            historyText: () => Promise.resolve(undefined),
            requestStop: () => Promise.resolve(),
            killRunning: () => Promise.resolve(),
            clearProgress: () => Promise.resolve()
        }
    }
    const local = join(folder, '.git', 'vault-publish')
    const takedowns = join(local, 'takedowns')
    const runs = join(local, 'deploy-running')
    const write = async (file: string, text: string): Promise<void> => {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, text)
    }
    /**
     * The numbers of the deploys that run (issue 231). A record names a
     * deploy only while its number names the same process: the start that
     * the record holds must be the start of the process now. Else, after a
     * crash or a restart of the machine, the number can name another
     * program: the record is stale and goes, so that the center never
     * follows that program and Stop never stops it. A record with no start
     * (an earlier version, or a start that could not be read) holds only
     * when it was written after the machine started. A process found to be
     * the deploy is not asked again at each read of the progress, only
     * before a stop (`fresh`).
     */
    const live = async (fresh = false): Promise<number[]> => {
        const names = await readdir(runs).catch(() => [])
        const found: number[] = []
        for (const name of names.filter((one) => /^[0-9]+$/u.test(one))) {
            const pid = Number(name)
            const file = join(runs, name)
            if (!processes.isAlive(pid)) {
                confirmed.delete(pid)
                continue
            }
            const text = await readFile(file, 'utf8').catch(() => undefined)
            if (text === undefined) {
                continue
            }
            const { start } = runRecordOf(text)
            let same: boolean
            if (start === undefined) {
                const written = await stat(file).catch(() => undefined)
                same = written !== undefined && written.mtimeMs >= processes.bootMs()
            } else {
                same =
                    (!fresh && confirmed.get(pid) === start) ||
                    (await processes.startOf(pid)) === start
            }
            if (same) {
                if (start !== undefined) {
                    confirmed.set(pid, start)
                }
                found.push(pid)
            } else {
                confirmed.delete(pid)
                await rm(file, { force: true }).catch(() => undefined)
            }
        }
        return found
    }
    return {
        entries: async () => {
            let names: string[]
            try {
                names = await readdir(takedowns)
            } catch (error) {
                if (isMissing(error)) {
                    return []
                }
                throw error
            }
            const found: { id: string; entry: TakedownEntry }[] = []
            for (const name of names.filter((one) => one.endsWith('.json')).sort()) {
                const text = await readFile(join(takedowns, name), 'utf8').catch(
                    (error: unknown) => {
                        if (isMissing(error)) {
                            return undefined
                        }
                        throw error
                    }
                )
                if (text !== undefined) {
                    found.push({ id: name.slice(0, -'.json'.length), entry: takedownEntryOf(text) })
                }
            }
            return found
        },
        add: async (entry) => {
            entries += 1
            const id = `${String(Date.now())}-${String(process.pid)}-${String(entries)}`
            await write(join(takedowns, `${id}.json`), takedownEntryText(entry))
            return id
        },
        replace: (id, entry) => write(join(takedowns, `${id}.json`), takedownEntryText(entry)),
        remove: (id) => rm(join(takedowns, `${id}.json`), { force: true }),
        isAncestor: (ancestor, revision) =>
            new Promise((resolve) => {
                execFile(
                    git,
                    ['-C', folder, 'merge-base', '--is-ancestor', ancestor, revision],
                    { env: childEnvironment(process.env, []) },
                    (error) => {
                        if (error === null) {
                            resolve(true)
                        } else {
                            // 1: not an ancestor; another code: a commit that the copy does not know.
                            resolve('code' in error && error.code === 1 ? false : undefined)
                        }
                    }
                )
            }),
        started: async (pid) => {
            // At once, then with the start of the process, which takes a moment to read.
            const file = join(runs, String(pid))
            const since = new Date().toISOString()
            confirmed.delete(pid)
            await write(file, `${JSON.stringify({ since })}\n`)
            const start = await processes.startOf(pid)
            if (start !== undefined && processes.isAlive(pid)) {
                await write(file, `${JSON.stringify({ since, start })}\n`)
            }
        },
        ended: async (pid) => {
            confirmed.delete(pid)
            await rm(join(runs, String(pid)), { force: true })
        },
        running: async () => (await live()).length > 0,
        saveLast: (text) => write(join(local, 'deploy-report.json'), text),
        last: async () =>
            await readFile(join(local, 'deploy-report.json'), 'utf8').catch(() => undefined),
        progressFile: join(local, PROGRESS_FILE),
        progressText: async () =>
            await readFile(join(local, PROGRESS_FILE), 'utf8').catch(() => undefined),
        historyText: async () =>
            await readFile(join(local, HISTORY_FILE), 'utf8').catch(() => undefined),
        requestStop: () => write(join(local, STOP_FILE), 'The author asked the deploy to stop.'),
        killRunning: async () => {
            for (const pid of await live(true)) {
                processes.stop(pid)
            }
        },
        // A new deploy starts with no events and no stop request of an
        // earlier one (a deploy that was killed leaves both).
        clearProgress: async () => {
            await rm(join(local, STOP_FILE), { force: true })
            await write(join(local, PROGRESS_FILE), '')
        }
    }
}
