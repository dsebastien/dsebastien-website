import { describe, expect, test } from 'bun:test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkSeal, sealOf } from '../../../apps/plugin/src/publishing/seal.ts'
import type { Sealer } from '../../../apps/plugin/src/publishing/ports.ts'
import { crashingStore } from './crash.ts'
import { blobId, makeMemoryStores, memoryGit, testDevice, testPull } from './memory-store.ts'
import {
    anotherDevicePushesFirst,
    makeContentStoreCopy,
    refusePushes,
    sealHead,
    setNetwork,
    testSealKey,
    type Network
} from './publication-setup.ts'
import { gitEnvironment, makeTestStores, type TestStores } from './test-stores.ts'

// The contract of the content store in memory (issue 247): each scenario
// runs on the real git device and on the fake, and both must give the same
// results. The commit ids differ (git puts a time in each commit), so they
// are named by their order of appearance; the object ids of the files are
// the ids of git. The paths of the folder of the test are named `<root>`.

const KEY = Uint8Array.from(Buffer.from(testSealKey(), 'hex'))
const seal: Sealer = (parents, files) => sealOf(KEY, parents, files)

/** One run of a scenario: on git or in memory. */
interface World {
    readonly stores: TestStores
    readonly copy: string
    readonly device: ReturnType<typeof testDevice>
    /** The git steps that the device ran, by name. */
    readonly steps: string[]
    /** What the scenario saw, in order. */
    readonly seen: unknown[]
    /** A git command of a test, on git or on the fake. */
    git(...args: string[]): Promise<string>
    /** Writes a file of the copy. */
    write(path: string, text: string): Promise<void>
}

async function realGit(args: readonly string[]): Promise<string> {
    const child = Bun.spawn(['git', ...args], {
        env: gitEnvironment(),
        stdout: 'pipe',
        stderr: 'pipe'
    })
    const [out, errors] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ])
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
    return out
}

/** The error of a promise as a value: its class and its message. */
async function outcome(promise: Promise<unknown>): Promise<unknown> {
    try {
        return { value: await promise }
    } catch (error) {
        return error instanceof Error
            ? { error: error.constructor.name, message: error.message }
            : { error: String(error) }
    }
}

/**
 * The results of a scenario, with each commit id named by its order of
 * appearance and the folder of the test named `<root>`. A message of git
 * itself (after `failed:` or `failed in`) is cut: its words are git's.
 */
function normalized(world: World): unknown {
    const ids = new Map<string, string>()
    const blobs = new Set<string>()
    const text = JSON.stringify(world.seen, (key, value: unknown) => {
        if (key === 'object' && typeof value === 'string') {
            blobs.add(value)
        }
        return value
    })
    const root = world.stores.root
    const named = text
        .replaceAll(JSON.stringify(root).slice(1, -1), '<root>')
        .replaceAll(root.replaceAll('\\', '/'), '<root>')
        .replace(/\b[0-9a-f]{40}\b/gu, (id) => {
            if (blobs.has(id)) {
                return id
            }
            const label = ids.get(id) ?? `<commit ${String(ids.size + 1)}>`
            ids.set(id, label)
            return label
        })
        // A seal holds the commit ids: `checkSeal` of each look says whether it is valid.
        .replace(/\b[0-9a-f]{64}\b/gu, '<seal>')
        // What git itself says after a command that failed.
        .replace(/(failed(?: in <root>[^:]*)?:)[^"]*/gu, '$1 <git>')
    return JSON.parse(named) as unknown
}

async function world(kind: 'git' | 'memory'): Promise<World> {
    const stores = kind === 'git' ? await makeTestStores() : await makeMemoryStores()
    const copy = await makeContentStoreCopy(stores)
    const steps: string[] = []
    const device = testDevice({
        vault: join(stores.root, 'vault'),
        contentStore: copy,
        attachmentStorage: stores.attachmentStorage,
        timing: (step) => {
            steps.push(step)
        }
    })
    return {
        stores,
        copy,
        device,
        steps,
        seen: [],
        git: async (...args) => ((await memoryGit(args)) ?? (await realGit(args))).trim(),
        async write(path, text) {
            await mkdir(join(copy, path, '..'), { recursive: true })
            await writeFile(join(copy, path), text)
        }
    }
}

/** Runs a scenario on git and in memory, and gives both results. */
async function both(
    scenario: (world: World) => Promise<void>
): Promise<{ git: unknown; memory: unknown }> {
    const results: Record<string, unknown> = {}
    for (const kind of ['git', 'memory'] as const) {
        const one = await world(kind)
        try {
            await scenario(one)
            results[kind] = normalized(one)
        } finally {
            await one.stores.remove()
        }
    }
    return { git: results['git'], memory: results['memory'] }
}

/** What a check of the copy and the history give now. */
async function look(world: World, fetch: 'none' | 'try' | 'must' = 'try'): Promise<void> {
    const { store } = world.device
    const verified = await outcome(store.verify(fetch))
    const head = await store.head()
    const commits = await store.sealed.commits(100)
    const files = head === undefined ? [] : await store.sealed.files(head)
    const texts = await store.sealed.objects(files.map((file) => file.object))
    world.seen.push({
        verified:
            typeof verified === 'object' && verified !== null && 'value' in verified
                ? {
                      ...(verified.value as object),
                      manifestBlobs: [
                          ...((verified.value as { manifestBlobs?: Map<string, string> })
                              .manifestBlobs ?? [])
                      ]
                  }
                : verified,
        head,
        commits,
        files,
        texts: [...texts],
        mark: await store.sealed.mark(),
        fetched: await store.fetchedSealed?.commits(100),
        seal: await checkSeal(store.sealed, KEY)
    })
}

/** The files of the work tree of the copy, as text, or `undefined`. */
async function workFile(world: World, path: string): Promise<string | undefined> {
    return await readFile(join(world.copy, path), 'utf8').catch(() => undefined)
}

describe('the content store in memory agrees with git (issue 247)', () => {
    test('the object id of a file is the id of git', async () => {
        await using stores = await makeTestStores()
        const file = join(stores.root, 'a file.md')
        const text = 'A line\r\nAnd ünicode\n'
        await writeFile(file, text)
        const id = (await realGit(['hash-object', '--no-filters', file])).trim()
        expect(blobId(new TextEncoder().encode(text))).toBe(id)
    }, 60_000)

    test('a new copy: its check, its history, its seal and the git commands of the tests', async () => {
        const { git, memory } = await both(async (world) => {
            await look(world, 'none')
            await look(world, 'must')
            const store = world.stores.contentStore
            world.seen.push(
                await world.git('-C', world.copy, 'rev-parse', 'HEAD'),
                await world.git('-C', world.copy, 'log', '-1', '--format=%B'),
                await world.git('--git-dir', store, 'rev-parse', 'main'),
                await world.git('--git-dir', store, 'ls-tree', '-r', '--name-only', 'main'),
                await world.git('--git-dir', store, 'show', 'main:configuration.json'),
                await outcome(world.git('--git-dir', store, 'rev-parse', 'main^')),
                world.steps.filter((step) => step === 'fetch').length
            )
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('a publication, a removal and a confirmation: the commits, the seal, the mark and the push', async () => {
        const { git, memory } = await both(async (world) => {
            const { store } = world.device
            await world.write('notes/A note.md', 'A note\n')
            await world.write('manifest/00.json', '{"a":1}\n')
            world.seen.push(
                await outcome(
                    store.commitAndPush(
                        'Publish\n\nPlan: plan-1\n',
                        ['manifest/00.json', 'notes/A note.md'],
                        seal
                    )
                )
            )
            await look(world)
            await rm(join(world.copy, 'notes', 'A note.md'))
            world.seen.push(
                await outcome(store.commitAndPush('Unpublish  \n\n\n', ['notes/A note.md']))
            )
            await look(world)
            world.seen.push(await outcome(store.commitAndPush('Confirm the state', [], seal)))
            await look(world)
            const main = world.stores.contentStore
            world.seen.push(
                await world.git('--git-dir', main, 'rev-parse', 'main'),
                await world.git('--git-dir', main, 'rev-parse', 'main^'),
                await world.git('--git-dir', main, 'show', 'main:manifest/00.json'),
                await outcome(world.git('--git-dir', main, 'show', 'main:notes/A note.md')),
                await outcome(
                    world.git(
                        '--git-dir',
                        main,
                        'merge-base',
                        '--is-ancestor',
                        await world.git('--git-dir', main, 'rev-parse', 'main^'),
                        'main'
                    )
                ),
                world.steps.filter((step) => step === 'fetch').length
            )
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('a commit with a path that did not change, or with no such path, fails and leaves the copy', async () => {
        const { git, memory } = await both(async (world) => {
            const { store } = world.device
            await world.write('notes/B.md', 'B\n')
            world.seen.push(
                await outcome(store.commitAndPush('Two', ['configuration.json', 'notes/B.md'])),
                await outcome(store.commitAndPush('None', ['notes/No such note.md']))
            )
            await rm(join(world.copy, 'notes', 'B.md'))
            await look(world)
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('a refused push takes the commit back and leaves the files of the copy', async () => {
        const { git, memory } = await both(async (world) => {
            await refusePushes(world.stores.contentStore)
            await world.write('notes/C.md', 'C\n')
            world.seen.push(
                await outcome(world.device.store.commitAndPush('Publish', ['notes/C.md'], seal)),
                await workFile(world, 'notes/C.md')
            )
            await rm(join(world.copy, 'notes', 'C.md'))
            await look(world)
        })
        expect(memory).toEqual(git)
    }, 120_000)

    for (const sealed of [true, false]) {
        test(`another device that pushes first (${sealed ? 'sealed' : 'not sealed'}): the push moves nothing, the copy is behind, then it moves to their commit`, async () => {
            const { git, memory } = await both(async (world) => {
                const { store } = world.device
                const theirs = await anotherDevicePushesFirst(world.stores, world.copy, sealed)
                world.seen.push(theirs)
                await world.write('notes/D.md', 'D\n')
                world.seen.push(await outcome(store.commitAndPush('Publish', ['notes/D.md'], seal)))
                await look(world, 'none')
                const fetched = store.fetchedSealed
                world.seen.push(
                    fetched === undefined ? 'none' : await checkSeal(fetched, KEY),
                    await outcome(testPull({ contentStore: world.copy, to: theirs })),
                    await workFile(world, 'notes/Elsewhere.md')
                )
                await look(world)
                // The hook pushes their commit again: the content store has it.
                world.seen.push(await outcome(store.commitAndPush('Again', ['notes/D.md'], seal)))
                await look(world)
                // Their push is no fast-forward now, so the hook fails, and the push too.
                await world.write('notes/E.md', 'E\n')
                world.seen.push(await outcome(store.commitAndPush('Later', ['notes/E.md'], seal)))
                await rm(join(world.copy, 'notes', 'E.md'))
                await look(world)
            })
            expect(memory).toEqual(git)
        }, 120_000)
    }

    test('a copy that is behind: the git commands of another device, the fetch, the pull', async () => {
        const { git, memory } = await both(async (world) => {
            const other = `${world.copy}-other`
            await world.git('clone', '--quiet', world.stores.contentStore, other)
            await world.git('-C', other, 'config', 'user.name', 'Another device')
            await world.git('-C', other, 'config', 'user.email', 'another@example.invalid')
            await writeFile(join(other, 'renames.json'), '{}\n')
            await world.git('-C', other, 'add', 'renames.json')
            await world.git('-C', other, 'commit', '--quiet', '--message', 'Publish')
            await sealHead(other)
            await world.git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')
            const fetchHead = join(world.copy, '.git', 'FETCH_HEAD')
            await look(world, 'none')
            world.seen.push(await Bun.file(fetchHead).exists())
            await look(world, 'try')
            world.seen.push(await Bun.file(fetchHead).exists())
            world.seen.push(world.steps.filter((step) => step === 'fetch').length)
            await look(world, 'try')
            world.seen.push(world.steps.filter((step) => step === 'fetch').length)
            world.seen.push(await outcome(testPull({ contentStore: world.copy })))
            world.seen.push(await workFile(world, 'renames.json'))
            await look(world, 'none')
            world.seen.push(await world.git('-C', world.copy, 'log', '-1', '--format=%B'))
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('a commit of the copy that the content store does not have, and a pull that is no fast-forward', async () => {
        const { git, memory } = await both(async (world) => {
            await world.write('configuration.json', '{"denyList": ["Somewhere"]}\n')
            await world.git('-C', world.copy, 'commit', '--quiet', '--all', '--message', 'Mine')
            await look(world, 'none')
            await anotherDevicePushesFirst(world.stores, world.copy)
            await rm(join(world.copy, '.git', 'hooks', 'pre-push'))
            await world.write('notes/F.md', 'F\n')
            await world.git('-C', world.copy, 'add', 'notes/F.md')
            await world.git('-C', world.copy, 'commit', '--quiet', '--message', 'Mine too')
            await look(world, 'try')
            world.seen.push(await outcome(testPull({ contentStore: world.copy })))
            world.seen.push(
                await outcome(testPull({ contentStore: world.copy, to: '0'.repeat(40) }))
            )
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('files of the copy that are not the files of its last commit stop the check, with the ways out', async () => {
        const { git, memory } = await both(async (world) => {
            const { store } = world.device
            await world.write('notes/G.md', 'G\n')
            await world.write('notes/H.md', 'H\n')
            await world.write('manifest/00.json', '{}\n')
            await store.commitAndPush('Publish', ['manifest/00.json', 'notes/G.md', 'notes/H.md'])
            await world.write('configuration.json', '{"denyList": []}\n')
            await world.write('manifest/01.json', '{}\n')
            await world.write('edits.json', '[]\n')
            await rm(join(world.copy, 'notes', 'G.md'))
            await world.write('notes/H.md', 'Another H\n')
            await world.write('notes/Untracked.md', 'Not compared\n')
            await look(world, 'none')
        })
        expect(memory).toEqual(git)
    }, 120_000)

    const lost: readonly [string, Network][] = [
        ['arrives, the fetch answers', { push: 'arrives', fetch: 'answers' }],
        ['arrives, the fetch fails', { push: 'arrives', fetch: 'fails after the push' }],
        ['drops, the fetch answers', { push: 'drops', fetch: 'answers' }],
        ['drops, the fetch fails', { push: 'drops', fetch: 'fails after the push' }]
    ]
    for (const [name, network] of lost) {
        test(`a push whose answer is lost (${name}), then the recovery of the run`, async () => {
            const { git, memory } = await both(async (world) => {
                const { store } = world.device
                const before = await store.head()
                await setNetwork(world.stores, world.copy, network)
                await world.write('notes/I.md', 'I\n')
                world.seen.push(
                    await outcome(
                        store.commitAndPush('Publish\n\nPlan: plan-2', ['notes/I.md'], seal)
                    )
                )
                world.seen.push(await workFile(world, 'notes/I.md'))
                await look(world, 'none')
                world.seen.push(
                    await outcome(store.recover(before, ['notes/I.md'], 'plan-2', async () => {}))
                )
                await setNetwork(world.stores, world.copy, { push: 'answers', fetch: 'answers' })
                world.seen.push(
                    await outcome(store.recover(before, ['notes/I.md'], 'plan-2', async () => {})),
                    await workFile(world, 'notes/I.md')
                )
                await look(world, 'try')
            })
            expect(memory).toEqual(git)
        }, 120_000)
    }

    test('a confirmation whose push is lost is taken back, known or not', async () => {
        const { git, memory } = await both(async (world) => {
            const { store } = world.device
            for (const network of [
                { push: 'drops', fetch: 'answers' },
                { push: 'drops', fetch: 'fails after the push' },
                { push: 'arrives', fetch: 'answers' }
            ] as const) {
                await setNetwork(world.stores, world.copy, network)
                world.seen.push(await outcome(store.commitAndPush('Confirm', [], seal)))
                await setNetwork(world.stores, world.copy, { push: 'answers', fetch: 'answers' })
                await look(world, 'none')
            }
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('the recovery of a run that stopped before its commit, and of a commit that is not of the run', async () => {
        const { git, memory } = await both(async (world) => {
            const { store } = world.device
            const before = await store.head()
            await world.write('notes/J.md', 'J\n')
            await world.write('configuration.json', '{"denyList": ["Elsewhere"]}\n')
            const paths = ['configuration.json', 'notes/J.md']
            world.seen.push(
                await outcome(store.recover(before, paths, 'plan-3', async () => {})),
                await workFile(world, 'notes/J.md'),
                await workFile(world, 'configuration.json')
            )
            await world.write('notes/K.md', 'K\n')
            await store.commitAndPush('Another run', ['notes/K.md'], seal)
            await world.write('notes/K.md', 'Half written\n')
            world.seen.push(
                await outcome(store.recover(before, ['notes/K.md'], 'plan-3', async () => {})),
                await workFile(world, 'notes/K.md')
            )
            world.seen.push(
                await outcome(
                    store.recover('0'.repeat(40), ['notes/K.md'], 'plan-3', async () => {})
                )
            )
            await look(world, 'none')
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('the git commands of the tests on a copy: add, rm, commit, status, counts, subject, changed paths, checkout and pull', async () => {
        const { git, memory } = await both(async (world) => {
            const { copy } = world
            const status = async (): Promise<void> => {
                world.seen.push(await world.git('-C', copy, 'status', '--porcelain'))
            }
            await world.git('-C', copy, 'config', 'core.autocrlf', 'false')
            await status()
            await world.write('notes/A.md', 'A\n')
            await world.write('notes/Deep/B c.md', 'B\n')
            await world.write('manifest/00.json', '{}\n')
            await status()
            await world.git('-C', copy, 'add', '--all')
            await world.git('-C', copy, 'commit', '--quiet', '--message', 'First line\n\nBody')
            await status()
            await world.write('notes/A.md', 'Another A\n')
            await world.write('notes/Deep/D.md', 'D\n')
            await world.write('renames.json', '{}\n')
            await rm(join(copy, 'manifest', '00.json'))
            await status()
            await world.git('-C', copy, 'checkout', '--', 'notes', 'manifest')
            world.seen.push(await workFile(world, 'notes/A.md'))
            await status()
            await world.git('-C', copy, 'rm', '--quiet', 'notes/A.md')
            await world.git('-C', copy, 'commit', '--quiet', '--message', 'Two\nlines')
            world.seen.push(
                await workFile(world, 'notes/A.md'),
                await world.git('-C', copy, 'log', '-1', '--format=%s'),
                await world.git('-C', copy, 'show', '--name-only', '--format=', 'HEAD'),
                await world.git('-C', copy, 'rev-list', '--count', 'HEAD'),
                await world.git('-C', copy, 'rev-list', '--count', 'HEAD^..HEAD'),
                await world.git('-C', copy, 'rev-parse', 'refs/remotes/origin/main'),
                await outcome(world.git('-C', copy, 'rm', '--quiet', 'notes/No such note.md'))
            )
            await world.git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
            world.seen.push(await world.git('-C', copy, 'rev-parse', 'origin/main'))
            // Another device pushes, and the copy pulls its commit.
            await anotherDevicePushesFirst(world.stores, world.copy)
            const other = join(world.stores.root, 'other-device')
            await world.git('-C', other, 'push', '--quiet', 'origin', 'HEAD:main')
            await world.git('-C', copy, 'pull', '--quiet', '--ff-only', 'origin', 'main')
            world.seen.push(
                await workFile(world, 'notes/Elsewhere.md'),
                await world.git('-C', copy, 'rev-list', '--count', 'HEAD')
            )
            await status()
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('the git commands of the tests on the content store: changed paths, names, a commit with its changes, older commits', async () => {
        const { git, memory } = await both(async (world) => {
            const { copy } = world
            const store = world.stores.contentStore
            await world.write('notes/A b.md', 'A\n')
            await world.write('manifest/00.json', '{}\n')
            await world.write('renames.json', '{"renames": []}\n')
            await world.git('-C', copy, '-c', 'core.autocrlf=false', 'add', '--', 'notes/A b.md')
            await world.git('-C', copy, 'add', '--force', '--', 'manifest/00.json', 'renames.json')
            await world.git('-C', copy, 'commit', '--quiet', '--message', 'Publish\n\nPlan: p')
            // A removal and a change, and no new file: git finds no rename.
            await world.write('notes/A b.md', 'Another A\n')
            await rm(join(copy, 'manifest', '00.json'))
            await world.git('-C', copy, 'add', '--all')
            await world.git('-C', copy, 'commit', '--quiet', '--message', 'Second')
            await world.git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
            const show = ['show', '--name-status', '--format=%B', '--no-renames']
            world.seen.push(
                await world.git('--git-dir', store, 'diff', '--name-only', '-z', 'main~1', 'main'),
                await world.git('--git-dir', store, 'diff', '--name-only', '-z', 'main~2', 'main'),
                await world.git('--git-dir', store, 'ls-tree', '-r', '--name-only', '-z', 'main'),
                await world.git('--git-dir', store, 'ls-tree', '-r', '--name-only', 'main~1'),
                await world.git('--git-dir', store, ...show, 'main'),
                await world.git('--git-dir', store, ...show, 'main^'),
                await world.git('--git-dir', store, 'rev-parse', 'main~2'),
                await world.git('-C', copy, 'rev-parse', 'HEAD~2'),
                await world.git('--git-dir', store, 'rev-list', '--count', 'main~1')
            )
        })
        expect(memory).toEqual(git)
    }, 120_000)

    test('a copy whose origin is a folder that is not the content store: no fetch and no push reach it, until it is set back', async () => {
        const { git, memory } = await both(async (world) => {
            const { store } = world.device
            const address = await world.git('-C', world.copy, 'remote', 'get-url', 'origin')
            const away = join(world.stores.root, 'unreachable')
            await world.git('-C', world.copy, 'remote', 'set-url', 'origin', away)
            world.seen.push(await world.git('-C', world.copy, 'remote', 'get-url', 'origin'))
            await look(world, 'try')
            await look(world, 'must')
            const before = await store.head()
            await world.write('notes/L.md', 'L\n')
            world.seen.push(
                await outcome(store.commitAndPush('Publish\n\nPlan: plan-4', ['notes/L.md'], seal)),
                await outcome(store.recover(before, ['notes/L.md'], 'plan-4', async () => {}))
            )
            await world.git('-C', world.copy, 'remote', 'set-url', 'origin', address)
            world.seen.push(
                await outcome(store.recover(before, ['notes/L.md'], 'plan-4', async () => {})),
                await workFile(world, 'notes/L.md')
            )
            await look(world, 'must')
        })
        expect(memory).toEqual(git)
    }, 120_000)

    for (const at of ['commit', 'push'] as const) {
        test(`a run that halts after its ${at} (crashingStore), then the recovery of the run`, async () => {
            const { git, memory } = await both(async (world) => {
                const { store } = world.device
                const before = await store.head()
                await world.write('notes/M.md', 'M\n')
                await world.write('manifest/00.json', '{}\n')
                const paths = ['manifest/00.json', 'notes/M.md']
                const stopped = crashingStore(store, world.copy, at)
                void stopped.store.commitAndPush('Publish\n\nPlan: plan-5\n', paths, seal)
                await stopped.reached
                await look(world, 'none')
                world.seen.push(
                    await outcome(store.recover(before, paths, 'plan-5', async () => {})),
                    await workFile(world, 'notes/M.md')
                )
                await look(world, 'try')
            })
            expect(memory).toEqual(git)
        }, 120_000)
    }

    test('a pull refuses while a run holds the lock, or while a run journal is there', async () => {
        const { git, memory } = await both(async (world) => {
            const local = join(world.copy, '.git', 'vault-publish')
            await mkdir(local, { recursive: true })
            await writeFile(join(local, 'lock'), '{"command":"plan"}\n')
            world.seen.push(await outcome(testPull({ contentStore: world.copy })))
            await rm(join(local, 'lock'))
            await writeFile(join(local, 'journal.json'), '{"step":"write"}\n')
            world.seen.push(await outcome(testPull({ contentStore: world.copy })))
            await writeFile(join(local, 'journal.json'), '{"step":"correct"}\n')
            world.seen.push(await outcome(testPull({ contentStore: world.copy })))
        })
        expect(memory).toEqual(git)
    }, 120_000)
})
