import { describe, expect, test } from 'bun:test'
import { chmod, mkdir, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import {
    copyFixtureVault,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    rejectionOf
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import type { Device } from '../ports.ts'
import {
    gitEnvironment as toolGitEnvironment,
    isStaleEmptyLock,
    lockHolderOf,
    nodeDevice,
    processRuns,
    pullContentStore,
    THIS_LOAD
} from './device.ts'
import { plan } from '../tool.ts'

// The pull of the copy of the content store (decision R67): the view of the
// plugin offers it when another device published first. It runs exactly
// `git pull --ff-only origin main` in the copy, on a click of the author.

async function git(...args: string[]): Promise<string> {
    const child = Bun.spawn(['git', ...args], { env: gitEnvironment(), stdout: 'pipe' })
    const out = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed`)
    }
    return out.trim()
}

// A lock that a run left empty: the run stopped between the create of the file
// and the write of its text, so no run holds it. Every face removes it once it
// is older than the limit. The shared cases are the list `emptyLocks` of
// `fixtures/canonical/cases.json`, which the Rust tests read too.
describe('a lock that a run left empty', () => {
    const CASES = new URL('../../../../../fixtures/canonical/cases.json', import.meta.url)

    test('is stale only when it is empty and older than the limit', async () => {
        const { emptyLocks } = (await Bun.file(CASES).json()) as {
            emptyLocks: { name: string; text: string; ageSeconds: number; stale: boolean }[]
        }
        expect(emptyLocks.length).toBeGreaterThan(5)
        for (const { name, text, ageSeconds, stale } of emptyLocks) {
            expect([name, isStaleEmptyLock(text, ageSeconds * 1000)]).toEqual([name, stale])
        }
    })

    test('an old empty lock is taken, a new one is not', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        const lock = join(copy, '.git', 'vault-publish', 'lock')
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(lock, '')

        expect((await device.local.lock({ command: 'plan' })).taken).toBe(false)
        expect(await device.local.readLock()).toBe('')

        const old = new Date(Date.now() - 120_000)
        await utimes(lock, old, old)
        expect(await device.local.readLock()).toBeUndefined()
        const taken = await device.local.lock({ command: 'plan' })
        expect(taken.taken).toBe(true)
        expect(await Bun.file(lock).text()).toBe(taken.text)
        await device.local.release(taken.text)
    })
})

/** Another device pushes a commit to the content store. */
async function pushFromAnotherDevice(
    stores: { contentStore: string },
    copy: string
): Promise<void> {
    const other = `${copy}-other`
    await git('clone', '--quiet', stores.contentStore, other)
    await git('-C', other, 'config', 'user.name', 'Another device')
    await git('-C', other, 'config', 'user.email', 'another@example.invalid')
    await writeFile(join(other, 'renames.json'), '{}\n')
    await git('-C', other, 'add', 'renames.json')
    await git('-C', other, 'commit', '--quiet', '--message', 'Publish from another device')
    await git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')
}

describe('the pull of the copy', () => {
    test('brings the commits of another device, so the copy is no longer behind', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        await pushFromAnotherDevice(stores, copy)
        expect((await device.store.verify('must')).behind).toBe(1)

        await pullContentStore({ contentStore: copy })

        expect((await device.store.verify('must')).behind).toBe(0)
        expect(await Bun.file(join(copy, 'renames.json')).text()).toBe('{}\n')
    }, 60_000)

    test('refuses to run while a run of the tool holds the lock of the device', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        await pushFromAnotherDevice(stores, copy)
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'lock'), '{}\n')

        expect(await rejectionOf(pullContentStore({ contentStore: copy }))).toContain(
            'a run of the tool holds the lock'
        )
        expect(await Bun.file(join(copy, 'renames.json')).exists()).toBe(false)
    }, 60_000)

    test('uses the git program of the device settings', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)

        expect(
            await rejectionOf(pullContentStore({ contentStore: copy, git: join(copy, 'no-git') }))
        ).toContain('no-git')
    }, 60_000)
})

describe('the pull of the copy, after a run that stopped halfway', () => {
    test('refuses to run while the run journal of a stopped publication is there', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        await pushFromAnotherDevice(stores, copy)
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'journal.json'), '{"step":"write"}\n')

        expect(await rejectionOf(pullContentStore({ contentStore: copy }))).toContain(
            'a publication stopped halfway on this device'
        )
        expect(await Bun.file(join(copy, 'renames.json')).exists()).toBe(false)
    }, 60_000)

    test('runs after a publication that stopped after its push: the copy is clean then', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        await pushFromAnotherDevice(stores, copy)
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'journal.json'), '{"step":"correct"}\n')

        await pullContentStore({ contentStore: copy })

        expect(await Bun.file(join(copy, 'renames.json')).text()).toBe('{}\n')
    }, 60_000)

    test('takes the lock of the device while it runs, and gives it back', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        await pushFromAnotherDevice(stores, copy)
        // A git program that refuses to run when the lock of the device is not there.
        const program = join(stores.root, 'git-with-lock')
        await writeFile(
            program,
            `#!/bin/sh\n[ -f "${join(copy, '.git', 'vault-publish', 'lock')}" ] || exit 3\nexec git "$@"\n`
        )
        await chmod(program, 0o755)

        await pullContentStore({ contentStore: copy, git: program })

        expect(await Bun.file(join(copy, 'renames.json')).text()).toBe('{}\n')
        expect(await Bun.file(join(copy, '.git', 'vault-publish', 'lock')).exists()).toBe(false)
    }, 60_000)
})

describe('the run that holds the lock, for the confirmation of its removal (issue 106)', () => {
    test('the lock names its command and its process', () => {
        expect(lockHolderOf('{"command":"publish","process":41,"token":"x"}\n')).toEqual({
            command: 'publish',
            process: 41
        })
        expect(lockHolderOf('{"command":"plan"}\n')).toEqual({ command: 'plan' })
        expect(lockHolderOf('{"process":"41"}')).toEqual({})
        expect(lockHolderOf('not a lock')).toEqual({})
    })

    test('a process that runs, and a process that ended', async () => {
        const child = Bun.spawn(['git', '--version'], { stdout: 'ignore' })
        await child.exited

        expect(processRuns(process.pid)).toBe(true)
        expect(processRuns(child.pid)).toBe(false)
    })
})

/** The number of a process that ran and ended: no process has it now. */
async function endedProcess(): Promise<number> {
    const child = Bun.spawn(['git', '--version'], { stdout: 'ignore' })
    await child.exited
    return child.pid
}

// R46 as the author amended it on 2026-11-26 (R81): a lock of a check or a
// pull whose process no longer runs on this computer goes away by itself.
describe('the lock of a check or a pull whose process ended (R81)', () => {
    const SYSTEM =
        { win32: 'windows', darwin: 'macos' }[process.platform as string] ?? process.platform
    const here = `"host":${JSON.stringify(hostname())},"system":${JSON.stringify(SYSTEM)}`

    async function setUpLock(stores: TestStores): Promise<{ copy: string; device: Device }> {
        const copy = await makeContentStoreCopy(stores)
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
        return { copy, device }
    }
    const lockOf = (copy: string): string => join(copy, '.git', 'vault-publish', 'lock')

    test('a lock names the computer and the system of its run', async () => {
        await using stores = await makeTestStores()
        const { device } = await setUpLock(stores)

        const lock = await device.local.lock({ command: 'plan' })

        expect(lockHolderOf(lock.text)).toEqual({
            command: 'plan',
            process: process.pid,
            host: hostname(),
            system: SYSTEM,
            // The program and the load of the plugin, apart from the face (issue 107).
            program: 'obsidian-plugin',
            load: THIS_LOAD
        })
        await device.local.release(lock.text)
    }, 60_000)

    test('the lock of a plan that puts the copy back names its run (issue 107)', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUpLock(stores)
        const head = await git('-C', copy, 'rev-parse', 'HEAD')
        await writeFile(
            join(copy, '.git', 'vault-publish', 'journal.json'),
            `${JSON.stringify({ correctionOwed: false, head, paths: [], plan: '0123456789abcdef', step: 'write' })}\n`
        )
        const taken: string[] = []
        const watched: Device = {
            ...device,
            local: {
                ...device.local,
                lock: async (holder) => {
                    const lock = await device.local.lock(holder)
                    taken.push(lock.text)
                    return lock
                }
            }
        }
        const run = {
            time: '2031-04-01T08:00:00Z',
            device: 'garden-shed',
            face: 'mcp-server'
        } as const

        await plan(watched, { include: [] }, run).catch(() => undefined)

        expect(taken.map((text) => JSON.parse(text) as unknown)).toEqual([
            expect.objectContaining({ command: 'plan', ...run, program: 'obsidian-plugin' })
        ])
    }, 60_000)

    test('goes away by itself, also for a pull', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUpLock(stores)
        for (const command of ['check', 'pull']) {
            await writeFile(
                lockOf(copy),
                `{"command":"${command}",${here},"process":${String(await endedProcess())},"token":"x"}\n`
            )

            const lock = await device.local.lock({ command: 'plan' })

            expect(lock.taken, command).toBe(true)
            await device.local.release(lock.text)
        }
    }, 60_000)

    // A git that was stopped in the middle leaves its own lock files: the lock
    // of the device then waits for the author too.
    test('stays while git left a lock file in the copy', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUpLock(stores)
        for (const file of [
            join('.git', 'index.lock'),
            join('.git', 'refs', 'remotes', 'origin', 'main.lock')
        ]) {
            await mkdir(join(copy, file, '..'), { recursive: true })
            await writeFile(join(copy, file), '')
            const text = `{"command":"pull",${here},"process":${String(await endedProcess())},"token":"x"}\n`
            await writeFile(lockOf(copy), text)

            expect((await device.local.lock({ command: 'plan' })).taken, file).toBe(false)
            expect(await Bun.file(lockOf(copy)).text()).toBe(text)
            await rm(join(copy, file))
        }
    }, 60_000)

    test('stays while its process runs, on another computer or system, with no computer, and for a publication', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUpLock(stores)
        const ended = String(await endedProcess())
        for (const text of [
            `{"command":"check",${here},"process":${String(process.pid)},"token":"x"}\n`,
            `{"command":"check","host":"another-computer","system":${JSON.stringify(SYSTEM)},"process":${ended},"token":"x"}\n`,
            `{"command":"check","host":${JSON.stringify(hostname())},"system":"another-system","process":${ended},"token":"x"}\n`,
            `{"command":"check","process":${ended},"token":"x"}\n`,
            `{"command":"publish","device":"d","face":"plugin",${here},"process":${ended},"time":"2031-04-01T08:00:00Z","token":"x"}\n`
        ]) {
            await writeFile(lockOf(copy), text)

            expect((await device.local.lock({ command: 'plan' })).taken, text).toBe(false)
            expect(await Bun.file(lockOf(copy)).text()).toBe(text)
        }
    }, 60_000)
})

// Issue 79: the tool follows no link in the copy of the content store. A link
// or a junction in a parent folder of a file that the tool writes or removes
// stops the run, and a link in the last commit stops the check of the copy.
// The vault of one run keeps the kind of each folder of a path that it
// checked (issue 151): a check reads 20,000 notes, and a file operation costs
// about 0.5 ms in Obsidian. Never across runs: a folder renamed, or replaced
// by a link, between two runs must be seen.
describe('the folders of a path in the vault of a run', () => {
    async function vaultWith(stores: TestStores): Promise<string> {
        const vault = await copyFixtureVault(stores)
        await mkdir(join(vault, 'Shelf', 'Box'), { recursive: true })
        for (let index = 0; index < 40; index += 1) {
            await writeFile(
                join(vault, 'Shelf', 'Box', `Note ${String(index)}.md`),
                `${String(index)}\n`
            )
        }
        return vault
    }

    test('the notes of one folder read side by side all have their texts', async () => {
        await using stores = await makeTestStores()
        const vault = await vaultWith(stores)
        const run = nodeDevice({
            vault,
            contentStore: stores.contentStore,
            attachmentStorage: stores.attachmentStorage
        }).vault.forRun()

        const texts = await Promise.all(
            Array.from({ length: 40 }, (_, index) => run.read(`Shelf/Box/Note ${String(index)}.md`))
        )

        expect(texts).toEqual(Array.from({ length: 40 }, (_, index) => `${String(index)}\n`))
        expect(await run.hasFolder('Shelf/Box')).toBe(true)
        expect(await run.read('Shelf/Box/Note 0.md/x')).toBeUndefined()
    })

    // A write checks every folder of its path again (issue 151): a folder
    // that became a link during the run would lead the write out of the vault.
    test('a write of a run refuses a folder that became a link after a read of the same run', async () => {
        await using stores = await makeTestStores()
        const vault = await vaultWith(stores)
        const run = nodeDevice({
            vault,
            contentStore: stores.contentStore,
            attachmentStorage: stores.attachmentStorage
        }).vault.forRun()
        expect(await run.read('Shelf/Box/Note 3.md')).toBe('3\n')

        const outside = join(stores.root, 'outside-box')
        await rename(join(vault, 'Shelf', 'Box'), outside)
        await symlink(outside, join(vault, 'Shelf', 'Box'), 'junction')

        expect(await run.write('Shelf/Box/Note 3.md', 'changed\n', '3\n')).toBe(false)
        expect(await Bun.file(join(outside, 'Note 3.md')).text()).toBe('3\n')
    })

    test('a folder renamed between two runs is seen by the second run', async () => {
        await using stores = await makeTestStores()
        const vault = await vaultWith(stores)
        const device = nodeDevice({
            vault,
            contentStore: stores.contentStore,
            attachmentStorage: stores.attachmentStorage
        })
        expect(await device.vault.forRun().read('Shelf/Box/Note 1.md')).toBe('1\n')

        await rename(join(vault, 'Shelf', 'Box'), join(vault, 'Shelf', 'Crate'))
        const second = device.vault.forRun()

        expect(await second.read('Shelf/Box/Note 1.md')).toBeUndefined()
        expect(await second.hasFolder('Shelf/Box')).toBe(false)
        expect(await second.read('Shelf/Crate/Note 1.md')).toBe('1\n')
    })

    test('a folder replaced by a link between two runs is no folder for the second run', async () => {
        await using stores = await makeTestStores()
        const vault = await vaultWith(stores)
        const device = nodeDevice({
            vault,
            contentStore: stores.contentStore,
            attachmentStorage: stores.attachmentStorage
        })
        expect(await device.vault.forRun().read('Shelf/Box/Note 2.md')).toBe('2\n')

        const outside = join(stores.root, 'outside-box')
        await rename(join(vault, 'Shelf', 'Box'), outside)
        await symlink(outside, join(vault, 'Shelf', 'Box'), 'junction')

        expect(await device.vault.forRun().read('Shelf/Box/Note 2.md')).toBeUndefined()
    })
})

// Every wait of a run has an end (issue 151): a content store that never
// answers (a network that hangs, a question for a password that nobody sees)
// stops the fetch after its limit.
describe('a fetch that does not end', () => {
    /**
     * Gives the copy a remote that answers nothing until `end()`. It gives up
     * after 40 s, far above the limit of a test, and then says so. `end()`
     * removes the copy: on Windows that works only once every program of the
     * remote is gone, and the folder of the test can be removed then too.
     */
    async function silentRemote(
        stores: TestStores,
        copy: string
    ): Promise<{ gaveUp(): Promise<boolean>; end(): Promise<void> }> {
        const folder = join(stores.root, 'silent-remote')
        await mkdir(folder)
        const script = join(folder, 'remote.ts')
        await writeFile(
            script,
            `import { existsSync, rmSync, writeFileSync } from 'node:fs'
            const at = (name: string): string => ${JSON.stringify(folder.replaceAll('\\', '/'))} + '/' + name
            const running = 'running-' + String(process.pid)
            writeFileSync(at(running), '')
            for (let tries = 0; !existsSync(at('end')); tries += 1) {
                if (tries === 800) {
                    writeFileSync(at('gave-up'), '')
                    break
                }
                await Bun.sleep(50)
            }
            rmSync(at(running))`
        )
        await git('-C', copy, 'config', 'protocol.ext.allow', 'always')
        await git(
            ...['-C', copy, 'remote', 'set-url', 'origin'],
            `ext::bun ${script.replaceAll('\\', '/').replaceAll(' ', '% ')}`
        )
        return {
            gaveUp: () => Bun.file(join(folder, 'gave-up')).exists(),
            async end() {
                await writeFile(join(folder, 'end'), '')
                for (let tries = 0; ; tries += 1) {
                    try {
                        if ((await readdir(folder)).some((name) => name.startsWith('running-'))) {
                            throw new Error('a program of the silent remote still runs')
                        }
                        await rm(copy, { recursive: true, force: true })
                        return
                    } catch (error) {
                        if (tries === 400) throw error
                        await Bun.sleep(50)
                    }
                }
            }
        }
    }

    test('a check uses the last fetch, and a publication stops with the cause', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        const remote = await silentRemote(stores, copy)
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            fetchLimit: 300
        })

        try {
            expect((await device.store.verify('try')).reached).toBe(false)
            // The limit ended the fetch, not the remote: no clock of the test
            // says so, which a slow machine could fail (issue 308).
            expect(await remote.gaveUp()).toBe(false)
            const message = await rejectionOf(device.store.verify('must'))

            expect(message).toContain('the content store cannot be reached')
            expect(message).toContain('did not end within')
            expect(await remote.gaveUp()).toBe(false)
        } finally {
            await remote.end()
        }
    }, 120_000)

    test('a pull that does not end stops with its time limit, and gives the lock back', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        const remote = await silentRemote(stores, copy)

        try {
            const message = await rejectionOf(pullContentStore({ contentStore: copy, limit: 300 }))

            expect(message).toContain('did not end within')
            expect(await remote.gaveUp()).toBe(false)
            expect(await Bun.file(join(copy, '.git', 'vault-publish', 'lock')).exists()).toBe(false)
        } finally {
            await remote.end()
        }
    }, 120_000)

    // A question for a password that nobody sees would wait with no end.
    test('git never asks a question in a terminal', () => {
        expect(toolGitEnvironment()['GIT_TERMINAL_PROMPT']).toBe('0')
        expect(toolGitEnvironment()['GCM_INTERACTIVE']).toBe('never')
    })

    // A fetch that git stopped can leave the lock file of origin/main: every
    // later fetch then fails. The message names it; the tool never removes it.
    test('a fetch that fails names a lock file of git that a stopped fetch left', async () => {
        await using stores = await makeTestStores()
        const copy = await makeContentStoreCopy(stores)
        await git('-C', copy, 'remote', 'set-url', 'origin', join(stores.root, 'no-such-store'))
        const left = join(copy, '.git', 'refs', 'remotes', 'origin', 'main.lock')
        await mkdir(join(copy, '.git', 'refs', 'remotes', 'origin'), { recursive: true })
        await writeFile(left, '')
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })

        const message = await rejectionOf(device.store.verify('must'))

        expect(message).toContain('the content store cannot be reached')
        expect(message).toContain('main.lock')
        expect(await Bun.file(left).exists()).toBe(true)
    }, 60_000)
})

describe('links in the copy of the content store', () => {
    /** A copy whose `notes/Linked` is a link (a junction on Windows) to a folder outside the copy. */
    async function linkedCopy(stores: TestStores): Promise<{ copy: string; outside: string }> {
        const copy = await makeContentStoreCopy(stores)
        const outside = join(stores.root, 'outside')
        await mkdir(outside)
        await writeFile(join(outside, 'Kept.md'), 'Kept\n')
        await mkdir(join(copy, 'notes'))
        await symlink(outside, join(copy, 'notes', 'Linked'), 'junction')
        return { copy, outside }
    }

    test('a removal through a link in a parent folder stops, and the file outside the copy stays', async () => {
        await using stores = await makeTestStores()
        const { copy, outside } = await linkedCopy(stores)
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })

        expect(await rejectionOf(device.store.remove('notes/Linked/Kept.md'))).toContain(
            'notes/Linked of the content store is a symbolic link'
        )
        expect(await Bun.file(join(outside, 'Kept.md')).text()).toBe('Kept\n')
    })

    test('a write through a link in a parent folder stops, and writes nothing outside the copy', async () => {
        await using stores = await makeTestStores()
        const { copy, outside } = await linkedCopy(stores)
        const device = nodeDevice({
            vault: await copyFixtureVault(stores),
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })

        expect(await rejectionOf(device.store.write('notes/Linked/New.md', 'New\n'))).toContain(
            'notes/Linked of the content store is a symbolic link'
        )
        expect(await Bun.file(join(outside, 'New.md')).exists()).toBe(false)
    })

    // Git writes a link of a commit as a link on macOS and Linux, and as a
    // small text file where it cannot make links: the check refuses both.
    test.each(['notes/Linked', 'manifest/linked.json'])(
        'a link that the last commit holds at %s stops the check of the copy',
        async (path) => {
            await using stores = await makeTestStores()
            const copy = await makeContentStoreCopy(stores)
            const blob = await gitIn(copy, ['hash-object', '-w', '--stdin'], '../elsewhere')
            await git('-C', copy, 'update-index', '--add', '--cacheinfo', `120000,${blob},${path}`)
            await git('-C', copy, 'commit', '--quiet', '--message', 'A change of another device')
            await git('-C', copy, 'checkout', 'HEAD', '--', path)
            await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
            const device = nodeDevice({
                vault: await copyFixtureVault(stores),
                contentStore: copy,
                attachmentStorage: stores.attachmentStorage
            })

            expect(await rejectionOf(device.store.verify('must'))).toContain(
                `${path} of the last commit of the content store is a symbolic link`
            )
        },
        60_000
    )
})

/** Runs git in a folder with this standard input, and gives its output. */
async function gitIn(folder: string, args: string[], input: string): Promise<string> {
    const child = Bun.spawn(['git', '-C', folder, ...args], {
        env: gitEnvironment(),
        stdin: new TextEncoder().encode(input),
        stdout: 'pipe'
    })
    const out = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed`)
    }
    return out.trim()
}

describe('the timing of the git steps of a write (issue 231)', () => {
    test('the device tells the length of each git command that it runs, by its name', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const steps: string[] = []
        const device = nodeDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            timing: (step, ms) => {
                expect(ms).toBeGreaterThanOrEqual(0)
                steps.push(step)
            }
        })

        await device.store.verify('must')
        await device.store.head()

        // A content store that did not move is asked with ls-remote, not fetched (issue 232).
        expect(steps).toContain('ls-remote')
        expect(steps).not.toContain('fetch')
        expect(steps).toContain('rev-parse')
    }, 60_000)
})

describe('the fetch of a check (issue 232, item 4b)', () => {
    test('a content store whose branch moved is fetched, and one that did not move is not', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const steps: string[] = []
        const device = nodeDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            timing: (step) => {
                steps.push(step)
            }
        })
        // Another device pushes a commit: the branch of the content store moves.
        const other = join(stores.root, 'other')
        await gitIn(stores.root, ['clone', '--quiet', stores.contentStore, other], '')
        await gitIn(other, ['config', 'user.name', 'Another device'], '')
        await gitIn(other, ['config', 'user.email', 'another@example.invalid'], '')
        await writeFile(join(other, 'renames.json'), '{}\n')
        await gitIn(other, ['add', 'renames.json'], '')
        await gitIn(other, ['commit', '--quiet', '--message', 'Publish'], '')
        await gitIn(other, ['push', '--quiet', 'origin', 'HEAD:main'], '')

        const moved = await device.store.verify('try')

        expect(steps.filter((step) => step === 'fetch')).toHaveLength(1)
        expect(moved.behind).toBe(1)
        steps.length = 0
        const still = await device.store.verify('try')
        expect(steps).toContain('ls-remote')
        expect(steps).not.toContain('fetch')
        expect(still.behind).toBe(1)
    }, 60_000)
})
