import { describe, expect, jest, spyOn, test } from 'bun:test'
import { SERIALIZER_ID, serializerLists } from './serializer.ts'
import type { PluginHost } from './starter-kit.ts'

// The face of the Dataview Serializer in Obsidian (PUB-35, R71). A fake `app`
// stands for Obsidian: the real plugin is checked by hand inside Obsidian.

/** The adapter with a `normalizePath` that changes nothing, as for a plain path. */
function listsOf(app: PluginHost, limit?: number): ReturnType<typeof serializerLists> {
    return serializerLists(app, (path) => path, limit)
}

function host(plugin: unknown): PluginHost {
    return { plugins: { plugins: plugin === undefined ? {} : { [SERIALIZER_ID]: plugin } } }
}

function note(
    path: string,
    outcome: string,
    more: {
        errors?: { query: string; message: string }[]
        skipped?: { query: string; reason: string }[]
    } = {}
): unknown {
    return {
        path,
        resolvedPath: outcome === 'not-found' || outcome === 'not-run' ? null : path,
        writes: outcome === 'updated' ? 1 : 0,
        outcome,
        errors: more.errors ?? [],
        skipped: more.skipped ?? []
    }
}

function serializer(answer: (paths: string[]) => unknown, asked: unknown[] = []): unknown {
    return {
        manifest: { version: '3.10.0' },
        api: {
            name: 'kept',
            refreshNotes(this: { name: string }, paths: string[]) {
                // The API is called as a method of its object.
                asked.push(this.name, paths)
                return Promise.resolve(answer(paths))
            }
        }
    }
}

/**
 * A clock that the test moves, for a wait of an exact length: a slow machine
 * cannot make it longer (issue 308). The real clock is back at the end of the
 * test. The time limit of the test stands still too: check that a promise
 * ended before you wait for it, or a wrong wait never ends.
 */
function testClock(): Disposable & { pass(milliseconds: number): Promise<void> } {
    jest.useFakeTimers()
    /** Lets the promises settle, and what follows them start its timers. */
    const settle = async (): Promise<void> => {
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    }
    return {
        async pass(milliseconds) {
            await settle()
            for (let passed = 0; passed < milliseconds; passed += 1) {
                jest.advanceTimersByTime(1)
                await settle()
            }
        },
        [Symbol.dispose]() {
            jest.useRealTimers()
        }
    }
}

/** True once the promise settled. */
function endOf(promise: Promise<unknown>): () => boolean {
    let ended = false
    void promise.finally(() => {
        ended = true
    })
    return () => ended
}

describe('the Dataview Serializer in Obsidian', () => {
    test('asks the API with the paths, and counts the notes that it refreshed', async () => {
        const asked: unknown[] = []
        const lists = listsOf(
            host(
                serializer(
                    () => ({
                        state: 'ready',
                        notes: [
                            note('A.md', 'updated'),
                            note('B.md', 'unchanged'),
                            note('C.md', 'no-queries')
                        ]
                    }),
                    asked
                )
            )
        )

        const result = await lists.refresh(['A.md', 'B.md', 'C.md'])

        expect(asked).toEqual(['kept', ['A.md', 'B.md', 'C.md']])
        // A note in which the serializer finds no query to run is not refreshed.
        expect([...result.refreshed].sort()).toEqual(['A.md', 'B.md'])
        expect([...result.written]).toEqual([['A.md', 1]])
        expect(result.wrote).toBe(true)
        expect(result.problems).toEqual([
            {
                path: 'C.md',
                message: 'the Dataview Serializer found no list to update in this note'
            }
        ])
    })

    test('a note that the serializer found at another path is not refreshed', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [{ ...(note('A.md', 'updated') as object), resolvedPath: 'B.md' }]
                }))
            )
        )

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        expect(result.wrote).toBe(true)
        expect(result.problems[0]?.message).toContain('another file')
    })

    test('an answer without resolvedPath cannot be read', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [
                        {
                            path: 'A.md',
                            resolvedPath: 'A.md',
                            outcome: 'updated',
                            errors: [],
                            skipped: []
                        }
                    ]
                }))
            )
        )

        expect((await lists.refresh(['A.md'])).problems[0]?.message).toContain('answer')
    })

    test('an update with no write of its own makes the plan be computed again', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [{ ...(note('A.md', 'updated') as object), writes: 0 }]
                }))
            )
        )

        const result = await lists.refresh(['A.md'])

        expect(result.wrote).toBe(true)
        expect(result.written.size).toBe(0)
        expect([...result.refreshed]).toEqual(['A.md'])
    })

    test('a note written in two passes counts two writes', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [{ ...(note('A.md', 'updated') as object), writes: 2 }]
                }))
            )
        )

        expect([...(await lists.refresh(['A.md'])).written]).toEqual([['A.md', 2]])
    })

    // The hash of the text of the last write (issue 111) is no longer used:
    // the publication center publishes the text at the click (issue 223).
    test('reads an answer that gives the hash of the text that the serializer wrote', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [
                        { ...(note('A.md', 'updated') as object), textHash: 'abc' },
                        note('B.md', 'updated')
                    ]
                }))
            )
        )

        const result = await lists.refresh(['A.md', 'B.md'])

        expect([...result.refreshed]).toEqual(['A.md', 'B.md'])
        expect(result.problems).toEqual([])
    })

    test('a note that a pass wrote before a later pass failed is a write', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [
                        {
                            ...(note('A.md', 'failed', {
                                errors: [{ query: 'LIST', message: 'boom' }]
                            }) as object),
                            writes: 1
                        }
                    ]
                }))
            )
        )

        const result = await lists.refresh(['A.md'])

        expect(result.wrote).toBe(true)
        expect([...result.written]).toEqual([['A.md', 1]])
        expect(result.refreshed.size).toBe(0)
    })

    test.each([[-1], [1.5], ['1'], [undefined]])(
        'an answer whose writes is %p cannot be read',
        async (writes) => {
            const lists = listsOf(
                host(
                    serializer(() => ({
                        state: 'ready',
                        notes: [{ ...(note('A.md', 'updated') as object), writes }]
                    }))
                )
            )

            expect((await lists.refresh(['A.md'])).problems[0]?.message).toContain('answer')
        }
    )

    test('a conflict counts as a write: the plan is computed again', async () => {
        const lists = listsOf(
            host(serializer(() => ({ state: 'ready', notes: [note('A.md', 'conflict')] })))
        )

        const result = await lists.refresh(['A.md'])

        expect(result.wrote).toBe(true)
        expect(result.written.size).toBe(0)
        expect(result.refreshed.size).toBe(0)
    })

    test('a path that Obsidian changes is not asked (issue 110)', async () => {
        const asked: unknown[] = []
        const lists = listsOf(
            host(
                serializer(
                    (paths) => ({
                        state: 'ready',
                        notes: paths.map((path) => note(path, 'unchanged'))
                    }),
                    asked
                )
            )
        )

        const result = await lists.refresh(['a\u00a0b.md', 'c\u202fd.md', 'e\u0301.md', 'A.md'])

        expect(asked).toEqual(['kept', ['A.md']])
        expect([...result.refreshed]).toEqual(['A.md'])
        expect(result.problems.map((problem) => problem.path)).toEqual([
            'a\u00a0b.md',
            'c\u202fd.md',
            'e\u0301.md'
        ])
    })

    test('a path that the normalizePath of Obsidian changes is not asked', async () => {
        const asked: unknown[] = []
        const lists = serializerLists(
            host(
                serializer(
                    (paths) => ({
                        state: 'ready',
                        notes: paths.map((path) => note(path, 'unchanged'))
                    }),
                    asked
                )
            ),
            (path) => path.replaceAll('\\', '/')
        )

        const result = await lists.refresh(['a\\b.md', 'A.md'])

        expect(asked).toEqual(['kept', ['A.md']])
        expect(result.problems.map((problem) => problem.path)).toEqual(['a\\b.md'])
    })

    test('a refresh waits for an earlier call that is still running, within the limit', async () => {
        let calls = 0
        const lists = listsOf(
            host(
                serializer(() => {
                    calls += 1
                    return new Promise(() => undefined)
                })
            ),
            20
        )

        await lists.refresh(['A.md'])
        const second = await lists.refresh(['A.md'])

        expect(calls).toBe(1)
        expect(second.wrote).toBe(true)
        expect(second.problems[0]?.message).toContain('still runs an earlier refresh')
    })

    // A dry run once waited 20 minutes with no work (issue 151): the wait for
    // an earlier call that ends just before the limit, then a new call that
    // never answers, each had a limit of its own. One refresh waits at most
    // the limit in all.
    test('the wait for an earlier call and the new call share one limit', async () => {
        using clock = testClock()
        let calls = 0
        let endFirst = (): void => undefined
        const lists = listsOf(
            host(
                serializer(() => {
                    calls += 1
                    return calls === 1
                        ? new Promise((resolve) => {
                              endFirst = () => {
                                  resolve({ state: 'ready', notes: [note('A.md', 'unchanged')] })
                              }
                          })
                        : new Promise(() => undefined)
                })
            ),
            200
        )
        const firstEnded = endOf(lists.refresh(['A.md']))
        // The limit, then the wait for an answer to the stop: 200 ms each.
        await clock.pass(400)
        expect(firstEnded()).toBe(true)

        const second = lists.refresh(['A.md'])
        const ended = endOf(second)
        await clock.pass(150)
        expect(calls).toBe(1)
        endFirst()

        // The wait for the earlier call (150 ms) and the new call share one
        // limit of 200 ms without progress, then the stop waits 200 ms for an
        // answer. With a limit of its own, the new call would end at 550 ms.
        await clock.pass(249)
        expect(calls).toBe(2)
        expect(ended()).toBe(false)
        await clock.pass(1)
        expect(ended()).toBe(true)
        const result = await second
        expect(result.refreshed.size).toBe(0)
        expect(result.problems[0]?.message).toContain('made no progress')
    })

    test('a serializer that does not answer in time refreshes no note', async () => {
        const lists = listsOf(host(serializer(() => new Promise(() => undefined))), 20)

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        expect(result.wrote).toBe(true)
        expect(result.problems[0]?.message).toContain('made no progress')
    })

    test.each([['toString'], ['constructor'], ['__proto__']])(
        'the name %s of an object is no state and no outcome',
        async (name) => {
            const asState = listsOf(
                host(serializer(() => ({ state: name, notes: [note('A.md', 'updated')] })))
            )
            const asOutcome = listsOf(
                host(serializer(() => ({ state: 'ready', notes: [note('A.md', name)] })))
            )

            for (const lists of [asState, asOutcome]) {
                const result = await lists.refresh(['A.md'])
                expect(result.refreshed.size).toBe(0)
                expect(result.problems[0]?.message).toContain('answer')
            }
        }
    )

    test('an answer with a list of another length cannot be read', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [note('A.md', 'updated'), note('A.md', 'updated')]
                }))
            )
        )

        expect((await lists.refresh(['A.md'])).problems[0]?.message).toContain('answer')
    })

    test('a refresh with no update wrote nothing', async () => {
        const lists = listsOf(
            host(serializer(() => ({ state: 'ready', notes: [note('A.md', 'unchanged')] })))
        )

        expect((await lists.refresh(['A.md'])).wrote).toBe(false)
    })

    test.each([
        ['ignored', 'ignore property of the Dataview Serializer'],
        ['not-found', 'no note at this path'],
        ['conflict', 'changed during the refresh'],
        ['not-run', 'did not run']
    ])('a note with the outcome %s is not refreshed', async (outcome, says) => {
        const lists = listsOf(
            host(serializer(() => ({ state: 'ready', notes: [note('A.md', outcome)] })))
        )

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        expect(result.problems).toHaveLength(1)
        expect(result.problems[0]?.path).toBe('A.md')
        expect(result.problems[0]?.message).toContain(says)
    })

    test('a failed note says it in plain words, and the errors go to the console', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [
                        note('A.md', 'failed', {
                            errors: [{ query: 'LIST FROM #a', message: 'Parsing failed' }]
                        })
                    ]
                }))
            )
        )

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        // The author reads one plain line; the detail goes to the console (rule 23).
        expect(result.problems).toEqual([
            {
                path: 'A.md',
                message:
                    'a list of this note could not be updated: its lists are published as saved'
            }
        ])
        expect(warn.mock.calls.flat().join(' ')).toContain('LIST FROM #a: Parsing failed')
        warn.mockRestore()
    })

    test('a note with a skipped query is not refreshed, also when it was written', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [
                        note('A.md', 'updated', {
                            skipped: [
                                {
                                    query: 'LIST FROM [[Gone]]',
                                    reason: 'The previous output was kept.'
                                }
                            ]
                        })
                    ]
                }))
            )
        )

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        expect(result.wrote).toBe(true)
        expect(result.problems[0]?.message).toBe(
            'a list of this note kept its old content: its lists are published as saved'
        )
    })

    test.each([
        ['disabled-on-device', 'turned off on this device'],
        ['dataview-not-loaded', 'Dataview is not loaded'],
        ['dataview-index-not-ready', 'index of Dataview is not ready'],
        ['dataview-index-busy', 'still indexing recent edits']
    ])('the state %s refreshes no note', async (state, says) => {
        const lists = listsOf(host(serializer(() => ({ state, notes: [note('A.md', 'not-run')] }))))

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        expect(result.wrote).toBe(false)
        expect(result.problems).toEqual([
            { path: 'A.md', message: expect.stringContaining(says) as string }
        ])
    })

    test('a busy index names the notes that Dataview has not indexed yet', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'dataview-index-busy',
                    stalePaths: ['B.md'],
                    notes: [note('A.md', 'not-run')]
                }))
            )
        )

        expect((await lists.refresh(['A.md'])).problems[0]?.message).toContain(
            'not indexed yet: "B.md"'
        )
    })

    test('a plugin that is not enabled refreshes no note', async () => {
        const result = await listsOf(host(undefined)).refresh(['A.md', 'B.md'])

        expect(result.refreshed.size).toBe(0)
        expect(result.problems.map((problem) => problem.path)).toEqual(['A.md', 'B.md'])
        expect(result.problems[0]?.message).toContain('not enabled')
    })

    // Issue 231: no fallback; one plain line that asks for an update.
    test.each([
        ['has no refreshNotes', { manifest: { version: '3.10.0' }, api: {} }],
        [
            'is version 3.9.1',
            { ...(serializer(() => undefined) as object), manifest: { version: '3.9.1' } }
        ],
        ['shows no version', { api: { refreshNotes: () => Promise.resolve({}) } }]
    ])('a plugin that %s needs an update, and nothing is asked', async (_name, plugin) => {
        const result = await listsOf(host(plugin)).refresh(['A.md', 'B.md'], 'after-run')

        expect(result.refreshed.size).toBe(0)
        expect(result.wrote).toBe(false)
        expect(result.problems).toEqual(
            ['A.md', 'B.md'].map((path) => ({
                path,
                message:
                    'the Dataview Serializer plugin needs an update: update it in the community plugins of Obsidian, then publish again. The lists stay as they are'
            }))
        )
    })

    test.each(['3.10.0', '3.10.2', '3.11.0', '4.0.0', '10.0.0'])(
        'version %s of the plugin is new enough',
        async (version) => {
            const lists = listsOf(
                host({
                    ...(serializer((paths) => ({
                        state: 'ready',
                        notes: paths.map((path) => note(path, 'unchanged'))
                    })) as object),
                    manifest: { version }
                })
            )

            expect([...(await lists.refresh(['A.md'])).refreshed]).toEqual(['A.md'])
        }
    )

    test('an API that throws refreshes no note, and the plan is computed again', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        const lists = listsOf(
            host(
                serializer(() => {
                    throw new Error('boom')
                })
            )
        )

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        // A note can have been written before the error.
        expect(result.wrote).toBe(true)
        expect(result.problems[0]?.message).toBe(
            'the Dataview Serializer failed: the lists are published as saved'
        )
        expect(warn.mock.calls.flat().join(' ')).toContain('boom')
        warn.mockRestore()
    })

    test.each([
        ['no object', null],
        ['no state', { notes: [] }],
        ['an unknown state', { state: 'busy', notes: [] }],
        ['no notes', { state: 'ready' }],
        ['a note of another path', { state: 'ready', notes: [note('B.md', 'updated')] }],
        ['an unknown outcome', { state: 'ready', notes: [note('A.md', 'refreshed')] }],
        [
            'errors that are no list',
            {
                state: 'ready',
                notes: [{ path: 'A.md', outcome: 'updated', errors: 'x', skipped: [] }]
            }
        ]
    ])('an answer with %s refreshes no note', async (_name, answer) => {
        const lists = listsOf(host(serializer(() => answer)))

        const result = await lists.refresh(['A.md'])

        expect(result.refreshed.size).toBe(0)
        expect(result.wrote).toBe(true)
        expect(result.problems[0]?.message).toContain('answer')
    })
})

describe('the notes for which the serializer answered (R131)', () => {
    test('a ready answer counts every note, whatever its outcome, and a path that is not asked', async () => {
        const lists = serializerLists(
            host(
                serializer(() => ({
                    state: 'ready',
                    notes: [
                        note('A.md', 'updated'),
                        note('B.md', 'failed', {
                            errors: [{ query: 'LIST FROM', message: 'syntax error' }]
                        }),
                        note('C.md', 'unchanged', {
                            skipped: [{ query: 'LIST', reason: 'a stale result block follows' }]
                        }),
                        note('D.md', 'ignored')
                    ]
                }))
            ),
            (path) => path
        )

        const result = await lists.refresh(['A.md', 'B.md', 'C.md', 'D.md', 'E F.md'], 'after-run')

        expect([...(result.answered ?? [])].sort()).toEqual([
            'A.md',
            'B.md',
            'C.md',
            'D.md',
            'E F.md'
        ])
    })

    test('no note is answered when the index is busy, the call is late, throws or is not there', async () => {
        const answers: (() => unknown)[] = [
            () => ({ state: 'dataview-index-busy', notes: [note('A.md', 'not-run')] }),
            () => new Promise(() => undefined),
            () => Promise.reject(new Error('it broke')),
            () => ({ state: 'ready', notes: [] })
        ]
        for (const answer of answers) {
            const result = await listsOf(host(serializer(answer)), 20).refresh(
                ['A.md'],
                'after-run'
            )
            expect(result.answered?.size ?? 0).toBe(0)
        }
        const missing = await listsOf(host(undefined)).refresh(['A.md'], 'after-run')
        expect(missing.answered?.size ?? 0).toBe(0)
    })
})

describe('the words of the refresh after a run (R84)', () => {
    test('a problem after a run says that the lists stay as they are, not that they are published', async () => {
        const lists = listsOf(
            host(
                serializer(() => ({
                    state: 'dataview-index-not-ready',
                    notes: [note('A.md', 'not-run')]
                }))
            )
        )

        const result = await lists.refresh(['A.md', 'B b.md'], 'after-run')

        const messages = result.problems.map((one) => one.message)
        expect(messages).toHaveLength(2)
        for (const message of messages) {
            expect(message).not.toContain('published as saved')
            expect(message).not.toContain('Make the plan again')
            expect(message).toContain('stay as they are')
        }
        expect(messages[0]).toContain('run the Dataview Serializer on the note later')
    })

    test('a plugin that is not enabled says the same after a run', async () => {
        const lists = listsOf(host(undefined))

        const result = await lists.refresh(['A.md'], 'after-run')

        expect(result.problems).toEqual([
            {
                path: 'A.md',
                message:
                    'the Dataview Serializer plugin is not enabled in this vault: the lists stay as they are'
            }
        ])
    })
})

// Issue 231: progress, a limit of no progress, and stop, with the API of
// version 3.10.0 (`refreshNotes(paths, { onProgress, signal })`).
describe('the progress and the stop of a refresh (issue 231)', () => {
    type Options = {
        onProgress: (progress: { done: number; total: number; pass: number; notes: number }) => void
        signal: AbortSignal
    }

    function plugin(run: (paths: string[], options: Options) => Promise<unknown>): unknown {
        return {
            manifest: { version: '3.10.0' },
            api: { refreshNotes: (paths: string[], options: Options) => run(paths, options) }
        }
    }

    /** Resolves when the signal aborts. */
    function aborted(signal: AbortSignal): Promise<void> {
        return new Promise((resolve) => {
            if (signal.aborted) {
                resolve()
            }
            signal.addEventListener(
                'abort',
                () => {
                    resolve()
                },
                { once: true }
            )
        })
    }

    function stoppedAnswer(paths: string[], done: number): unknown {
        return {
            state: 'ready',
            notes: paths.map((path, index) => note(path, index < done ? 'unchanged' : 'stopped'))
        }
    }

    test('gives the progress of the serializer to the caller', async () => {
        const seen: unknown[] = []
        const lists = listsOf(
            host(
                plugin((paths, options) => {
                    options.onProgress({ done: 1, total: 2, pass: 1, notes: 2 })
                    options.onProgress({ done: 2, total: 2, pass: 1, notes: 2 })
                    return Promise.resolve({
                        state: 'ready',
                        notes: paths.map((path) => note(path, 'unchanged'))
                    })
                })
            )
        )

        await lists.refresh(['A.md', 'B.md'], 'after-run', {
            onProgress: (progress) => seen.push(progress)
        })

        expect(seen).toEqual([
            { done: 1, total: 2, pass: 1, notes: 2 },
            { done: 2, total: 2, pass: 1, notes: 2 }
        ])
    })

    test('a throw of the progress listener does not stop the refresh', async () => {
        const lists = listsOf(
            host(
                plugin((paths, options) => {
                    options.onProgress({ done: 1, total: 1, pass: 1, notes: 1 })
                    return Promise.resolve({
                        state: 'ready',
                        notes: paths.map((path) => note(path, 'unchanged'))
                    })
                })
            )
        )

        const result = await lists.refresh(['A.md'], 'after-run', {
            onProgress: () => {
                throw new Error('listener')
            }
        })

        expect([...result.refreshed]).toEqual(['A.md'])
    })

    test('a refresh that moves is never cut, even when it lasts longer than the limit', async () => {
        using clock = testClock()
        const lists = listsOf(
            host(
                plugin(async (paths, options) => {
                    for (let done = 1; done <= 6; done += 1) {
                        await Bun.sleep(25)
                        options.onProgress({ done, total: 6, pass: 1, notes: 6 })
                    }
                    return { state: 'ready', notes: paths.map((path) => note(path, 'unchanged')) }
                })
            ),
            60
        )

        const refreshing = lists.refresh(['A.md'], 'after-run')
        const ended = endOf(refreshing)
        // Six steps of 25 ms: more than twice the limit of 60 ms.
        await clock.pass(149)
        expect(ended()).toBe(false)
        await clock.pass(1)
        expect(ended()).toBe(true)

        expect([...(await refreshing).refreshed]).toEqual(['A.md'])
    })

    test('a refresh with no progress for the limit is stopped through its signal, and its rest stays owed', async () => {
        const lists = listsOf(
            host(
                plugin(async (paths, options) => {
                    options.onProgress({ done: 1, total: 3, pass: 1, notes: 3 })
                    await aborted(options.signal)
                    return stoppedAnswer(paths, 1)
                })
            ),
            40
        )

        const result = await lists.refresh(['A.md', 'B.md', 'C.md'], 'after-run')

        expect([...(result.answered ?? [])]).toEqual(['A.md'])
        expect(result.problems.map((problem) => problem.path)).toEqual(['B.md', 'C.md'])
        expect(result.problems[0]?.message).toBe(
            'the Dataview Serializer made no progress for 1 s, so the update was stopped before this note: it goes on at the next publication'
        )
    })

    test('the signal of the caller stops the refresh, and the notes not reached are not answered', async () => {
        const stop = new AbortController()
        const lists = listsOf(
            host(
                plugin(async (paths, options) => {
                    options.onProgress({ done: 2, total: 4, pass: 1, notes: 4 })
                    await aborted(options.signal)
                    return stoppedAnswer(paths, 2)
                })
            )
        )

        const refreshing = lists.refresh(['A.md', 'B.md', 'C.md', 'D.md'], 'after-run', {
            signal: stop.signal,
            onProgress: () => {
                stop.abort()
            }
        })
        const result = await refreshing

        expect([...(result.answered ?? [])]).toEqual(['A.md', 'B.md'])
        expect(result.problems.map((problem) => problem.message)).toEqual([
            'the update of the lists was stopped before this note: it goes on at the next publication',
            'the update of the lists was stopped before this note: it goes on at the next publication'
        ])
    })

    test('a signal that is already aborted asks nothing, and refreshes nothing', async () => {
        const stop = new AbortController()
        stop.abort()
        let calls = 0
        const lists = listsOf(
            host(
                plugin((paths) => {
                    calls += 1
                    return Promise.resolve(stoppedAnswer(paths, paths.length))
                })
            )
        )

        const result = await lists.refresh(['A.md'], 'after-run', { signal: stop.signal })

        expect(calls).toBe(0)
        expect(result.answered?.size).toBe(0)
        expect(result.refreshed.size).toBe(0)
    })

    test('a serializer that does not answer after the stop gives no answer: every note stays owed', async () => {
        const lists = listsOf(host(plugin(() => new Promise(() => undefined))), 30)

        const result = await lists.refresh(['A.md', 'B.md'], 'after-run')

        expect(result.answered?.size).toBe(0)
        expect(result.wrote).toBe(true)
        expect(result.problems.map((problem) => problem.path)).toEqual(['A.md', 'B.md'])
    })

    // Review of issue 231: the time limit fired after the Stop of the author
    // and the line then said that the serializer made no progress.
    test('a refresh that the author stopped never says that it made no progress', async () => {
        const stop = new AbortController()
        const lists = listsOf(
            host(
                plugin(async (paths, options) => {
                    await aborted(options.signal)
                    // The answer comes after the time limit, within the wait of a stop.
                    await Bun.sleep(150)
                    return stoppedAnswer(paths, 0)
                })
            ),
            200
        )
        setTimeout(() => {
            stop.abort()
        }, 100)

        const result = await lists.refresh(['A.md'], 'after-run', { signal: stop.signal })

        expect(result.problems.map((problem) => problem.message)).toEqual([
            'the update of the lists was stopped before this note: it goes on at the next publication'
        ])
    })

    // Review of issue 231: the wait for an earlier call ignored the Stop.
    test('a stop during the wait for an earlier call ends the refresh at once, and asks nothing', async () => {
        using clock = testClock()
        let calls = 0
        const lists = listsOf(
            host(
                plugin(() => {
                    calls += 1
                    return new Promise(() => undefined)
                })
            ),
            400
        )
        const first = new AbortController()
        setTimeout(() => {
            first.abort()
        }, 5)
        // The first call never answers: it still runs after its own stop.
        const firstEnded = endOf(lists.refresh(['A.md'], 'after-run', { signal: first.signal }))
        await clock.pass(405)
        expect(firstEnded()).toBe(true)
        const stop = new AbortController()
        setTimeout(() => {
            stop.abort()
        }, 20)

        const refreshing = lists.refresh(['A.md', 'B.md'], 'after-run', { signal: stop.signal })
        const ended = endOf(refreshing)
        await clock.pass(19)
        expect(ended()).toBe(false)
        await clock.pass(1)
        expect(ended()).toBe(true)
        const result = await refreshing

        expect(calls).toBe(1)
        expect(result.answered?.size ?? 0).toBe(0)
        expect(result.problems.map((problem) => problem.message)).toEqual([
            'the update of the lists was stopped before this note: it goes on at the next publication',
            'the update of the lists was stopped before this note: it goes on at the next publication'
        ])
    })

    test('a note that did not settle after a stop is owed too, with a plain line', async () => {
        const stop = new AbortController()
        const lists = listsOf(
            host(
                plugin((paths) =>
                    Promise.resolve({
                        state: 'ready',
                        unsettledPaths: ['A.md'],
                        notes: [
                            note('A.md', 'updated', {
                                errors: [
                                    { query: '', message: 'Not settled: it may list an older note' }
                                ]
                            }),
                            note('B.md', 'unchanged')
                        ].slice(0, paths.length)
                    })
                )
            )
        )

        const result = await lists.refresh(['A.md', 'B.md'], 'after-run', { signal: stop.signal })

        expect([...(result.answered ?? [])]).toEqual(['B.md'])
        expect(result.refreshed.has('A.md')).toBe(false)
        expect(result.problems).toEqual([
            {
                path: 'A.md',
                message:
                    'the update of the lists was stopped, and the lists of this note may not show the last change of another note yet: it goes on at the next publication'
            }
        ])
    })

    // Rule 23: no internal term in a line that the center can show.
    test('no line of the refresh has an internal term', async () => {
        const INTERNAL =
            /refreshNotes|outcome|unsettled|stalePaths|resolvedPath|not-run|issue \d|\bR\d|quer(y|ies)|\bapi\b|signal|abort|undefined|\bnull\b|dataview-|Error:|\.md/iu
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        const lines: string[] = []
        const collect = (result: { problems: readonly { message: string }[] }): void => {
            lines.push(...result.problems.map((problem) => problem.message))
        }
        const states = [
            'disabled-on-device',
            'dataview-not-loaded',
            'dataview-index-not-ready',
            'dataview-index-busy'
        ]
        for (const state of states) {
            collect(
                await listsOf(
                    host(
                        serializer(() => ({
                            state,
                            stalePaths: ['X.md'],
                            notes: [note('A.md', 'not-run')]
                        }))
                    )
                ).refresh(['A.md'], 'after-run')
            )
        }
        for (const outcome of [
            'no-queries',
            'ignored',
            'not-found',
            'conflict',
            'failed',
            'not-run'
        ]) {
            collect(
                await listsOf(
                    host(serializer(() => ({ state: 'ready', notes: [note('A.md', outcome)] })))
                ).refresh(['A.md'], 'after-run')
            )
        }
        collect(
            await listsOf(
                host(
                    serializer(() => ({
                        state: 'ready',
                        notes: [
                            note('A.md', 'failed', { errors: [{ query: 'LIST', message: 'bad' }] })
                        ]
                    }))
                )
            ).refresh(['A.md'], 'after-run')
        )
        collect(
            await listsOf(
                host(
                    serializer(() => ({
                        state: 'ready',
                        notes: [
                            note('A.md', 'updated', {
                                skipped: [{ query: 'LIST', reason: 'kept' }]
                            })
                        ]
                    }))
                )
            ).refresh(['A.md'], 'after-run')
        )
        collect(await listsOf(host(undefined)).refresh(['A.md'], 'after-run'))
        collect(await listsOf(host({ api: {} })).refresh(['A.md'], 'after-run'))
        collect(
            await listsOf(
                host(
                    serializer(() => {
                        throw new Error('boom')
                    })
                )
            ).refresh(['A.md'], 'after-run')
        )
        collect(await listsOf(host(serializer(() => null))).refresh(['A.md'], 'after-run'))
        collect(
            await listsOf(host(serializer(() => new Promise(() => undefined))), 20).refresh(
                ['A.md'],
                'after-run'
            )
        )
        collect(
            await serializerLists(host(serializer(() => undefined)), (path) =>
                path.toUpperCase()
            ).refresh(['a.md'], 'after-run')
        )
        collect(
            await listsOf(host(serializer(() => stoppedAnswer(['A.md'], 0)))).refresh(
                ['A.md'],
                'after-run'
            )
        )
        warn.mockRestore()

        expect(lines.length).toBeGreaterThan(15)
        for (const line of lines) {
            expect(line.replaceAll(/"[^"]*"/gu, '')).not.toMatch(INTERNAL)
        }
    })
})
