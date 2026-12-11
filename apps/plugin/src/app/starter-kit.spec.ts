import { describe, expect, test } from 'bun:test'
import { rejectionOf } from '@dsebastien-website/testing'
import { noteTypesOf, noteTypesReady } from '../publishing/queue.ts'
import {
    busyNoteOf,
    isBusyAnswer,
    NOTE_TYPES_LIMIT,
    NOTE_TYPES_RETRY_BOUND,
    STARTER_KIT_ID,
    starterKitNoteTypes,
    StarterKitProblem,
    starterKitProblemOf
} from './starter-kit.ts'
import type { PluginHost, RetryClock } from './starter-kit.ts'

// The face of the Starter Kit in Obsidian (decision R61). A fake `app` stands
// for Obsidian: the real plugin is checked by hand inside Obsidian.

const ANSWER = {
    noteTypes: [{ name: 'quotes', displayName: 'Quotes', prefix: '', suffix: ' (Quote)' }],
    notes: [
        { path: 'A.md', noteType: 'quotes' },
        { path: 'B.md', noteType: null }
    ]
}

function host(plugin: unknown): PluginHost {
    return { plugins: { plugins: plugin === undefined ? {} : { [STARTER_KIT_ID]: plugin } } }
}

describe('the Starter Kit in Obsidian', () => {
    test('asks the API of the plugin with the paths, and gives its data', async () => {
        const asked: unknown[] = []
        const api = {
            prefix: 'kept',
            recognizeNoteTypes(this: { prefix: string }, paths: string[]) {
                // The API is called as a method of its object.
                asked.push(this.prefix, paths)
                return Promise.resolve({ success: true, data: ANSWER })
            }
        }
        const types = await noteTypesOf(starterKitNoteTypes(host({ api })), ['A.md', 'B.md'])
        expect(asked).toEqual(['kept', ['A.md', 'B.md']])
        expect(Object.fromEntries(types)).toEqual({
            'A.md': { displayName: 'Quotes', name: 'quotes', suffix: ' (Quote)' }
        })
    })

    // Every wait of a run has an end (issue 151): a Starter Kit that never
    // answers stops the run with a message, not with a wait with no end.
    test('stops when the plugin does not answer within the limit', async () => {
        const api = { recognizeNoteTypes: () => new Promise(() => undefined) }

        const message = await rejectionOf(
            noteTypesOf(starterKitNoteTypes(host({ api }), 30), ['A.md'])
        )

        expect(message).toContain('did not answer within')
        expect(message).toContain('Nothing can be planned or published without it')
    })

    test('stops when the plugin is not enabled', async () => {
        expect(await rejectionOf(noteTypesOf(starterKitNoteTypes(host(undefined)), []))).toContain(
            'the Obsidian Starter Kit plugin is not enabled in this vault'
        )
    })

    test('stops when the plugin is too old for the batch API', async () => {
        const old = { api: { recognizeNoteType: () => Promise.resolve(null) } }
        expect(await rejectionOf(noteTypesOf(starterKitNoteTypes(host(old)), []))).toContain(
            'it needs a newer version'
        )
    })

    // A check tests the plugin before it reads the vault (issue 149).
    test('is ready when the plugin has the batch API, and asks it nothing then', async () => {
        const asked: unknown[] = []
        const api = {
            recognizeNoteTypes: (paths: string[]) => {
                asked.push(paths)
                return Promise.resolve({ success: true, data: ANSWER })
            }
        }
        await noteTypesReady(starterKitNoteTypes(host({ api })))
        expect(asked).toEqual([])
    })

    test('is not ready when the plugin is not enabled or too old, with the message of a question', async () => {
        expect(await rejectionOf(noteTypesReady(starterKitNoteTypes(host(undefined))))).toBe(
            'the Obsidian Starter Kit cannot give the note types: the Obsidian Starter Kit plugin is not enabled in this vault. Nothing can be planned or published without it'
        )
        const old = { api: { recognizeNoteType: () => Promise.resolve(null) } }
        expect(await rejectionOf(noteTypesReady(starterKitNoteTypes(host(old))))).toContain(
            'it needs a newer version'
        )
    })

    test('stops with the error of the plugin', async () => {
        const failing = {
            api: {
                recognizeNoteTypes: () =>
                    Promise.resolve({ success: false, error: 'not a note: C.txt' })
            }
        }
        const message = await rejectionOf(noteTypesOf(starterKitNoteTypes(host(failing)), ['A.md']))
        expect(message).toContain('the Obsidian Starter Kit cannot give the note types')
        expect(message).toContain('not a note: C.txt')
    })
})

// Obsidian can still index a note that a check asks about (issue 219): the
// Starter Kit then says so, and a later question can succeed. The check asks
// again in the background, with a growing wait, for a bounded time.
describe('the Starter Kit while Obsidian indexes the notes', () => {
    const BUSY =
        'Obsidian has not indexed the note yet: "A.md" (no metadata after 10 s). Try again once Obsidian has indexed the vault'

    /** A clock that goes forward only when the logic waits: no test sleeps. */
    function fakeClock(): RetryClock & { readonly waits: number[] } {
        let time = 0
        const waits: number[] = []
        return {
            waits,
            now: () => time,
            wait: (ms) => {
                waits.push(ms)
                time += ms
                return Promise.resolve()
            }
        }
    }

    /** A Starter Kit that gives these answers in turn, then the last one again. */
    function answering(...answers: unknown[]): { api: unknown; asked: () => number } {
        let count = 0
        const api = {
            recognizeNoteTypes: () => {
                const answer = answers[Math.min(count, answers.length - 1)]
                count += 1
                return Promise.resolve(answer)
            }
        }
        return { api, asked: () => count }
    }

    test('knows the answer that says that Obsidian has not indexed a note yet, and its note', () => {
        expect(isBusyAnswer(BUSY)).toBe(true)
        expect(busyNoteOf(BUSY)).toBe('A.md')
        expect(busyNoteOf('Obsidian has not indexed the note yet')).toBeUndefined()
        expect(isBusyAnswer('not a note: C.txt')).toBe(false)
        expect(isBusyAnswer('')).toBe(false)
    })

    test('asks again after a busy answer, and gives the good answer with no error', async () => {
        const clock = fakeClock()
        const kit = answering(
            { success: false, error: BUSY },
            { success: false, error: BUSY },
            { success: true, data: ANSWER }
        )

        const types = await noteTypesOf(
            starterKitNoteTypes(host({ api: kit.api }), NOTE_TYPES_LIMIT, clock),
            ['A.md', 'B.md']
        )

        expect(kit.asked()).toBe(3)
        expect(clock.waits).toEqual([1000, 2000])
        expect([...types.keys()]).toEqual(['A.md'])
    })

    test('stops after the bound of the retries, with one error that says that the notes are not indexed', async () => {
        const clock = fakeClock()
        const kit = answering({ success: false, error: BUSY })

        const error = await noteTypesOf(
            starterKitNoteTypes(host({ api: kit.api }), NOTE_TYPES_LIMIT, clock),
            ['A.md']
        ).catch((caught: unknown) => caught)

        // 1 + 2 + 4 + 8 + 16 s: the next wait of 32 s goes past the bound.
        expect(clock.waits).toEqual([1000, 2000, 4000, 8000, 16000])
        expect(kit.asked()).toBe(6)
        expect(clock.waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(
            NOTE_TYPES_RETRY_BOUND
        )
        expect(starterKitProblemOf(error)).toBe('busy')
        expect(error instanceof Error ? error.message : '').toContain(BUSY)
        expect(
            error instanceof Error && error.cause instanceof StarterKitProblem
                ? error.cause.note
                : ''
        ).toBe('A.md')
    })

    test('counts the time of the questions in the bound', async () => {
        const clock = fakeClock()
        const slow = {
            api: {
                recognizeNoteTypes: async () => {
                    // Each question takes 10 s, as the wait of the Starter Kit.
                    await clock.wait(10_000)
                    return { success: false, error: BUSY }
                }
            }
        }

        await noteTypesOf(starterKitNoteTypes(host(slow), NOTE_TYPES_LIMIT, clock), ['A.md']).catch(
            () => undefined
        )

        expect(clock.waits).toEqual([10_000, 1000, 10_000, 2000, 10_000, 4000, 10_000])
    })

    test('does not ask again after an error that a retry cannot fix', async () => {
        const clock = fakeClock()
        const kit = answering({ success: false, error: 'not a note: C.txt' })

        const error = await noteTypesOf(
            starterKitNoteTypes(host({ api: kit.api }), NOTE_TYPES_LIMIT, clock),
            ['A.md']
        ).catch((caught: unknown) => caught)

        expect(kit.asked()).toBe(1)
        expect(clock.waits).toEqual([])
        expect(starterKitProblemOf(error)).toBe('failed')
    })

    test('does not ask again when the plugin is not enabled or too old', async () => {
        const clock = fakeClock()
        const missing = await noteTypesOf(
            starterKitNoteTypes(host(undefined), NOTE_TYPES_LIMIT, clock),
            ['A.md']
        ).catch((caught: unknown) => caught)
        const old = await noteTypesOf(
            starterKitNoteTypes(
                host({ api: { recognizeNoteType: () => Promise.resolve(null) } }),
                NOTE_TYPES_LIMIT,
                clock
            ),
            ['A.md']
        ).catch((caught: unknown) => caught)

        expect(clock.waits).toEqual([])
        expect(starterKitProblemOf(missing)).toBe('not enabled')
        expect(starterKitProblemOf(old)).toBe('too old')
    })
})

describe('the matching rules of the Starter Kit in Obsidian (issue 232, item 4b)', () => {
    const TYPES = [{ name: 'quotes', mappings: [{ type: 'folder', value: 'Quotes' }] }]

    /** A plugin of this version whose API lists these note types. */
    function plugin(version: string, types: unknown): unknown {
        return {
            manifest: { version },
            api: {
                recognizeNoteTypes: () => Promise.resolve({ success: true, data: ANSWER }),
                listNoteTypes: () => ({ success: true, data: types })
            }
        }
    }

    test('are the note types of the plugin with its version: the same rules give the same text', async () => {
        const one = await starterKitNoteTypes(host(plugin('2.0.0', TYPES))).matchingRules?.()
        const two = await starterKitNoteTypes(
            host(plugin('2.0.0', structuredClone(TYPES)))
        ).matchingRules?.()

        expect(one).toBeString()
        expect(two).toBe(one)
    })

    test('change with a mapping, and with the version of the plugin', async () => {
        const rules = await starterKitNoteTypes(host(plugin('2.0.0', TYPES))).matchingRules?.()
        const mapped = [{ name: 'quotes', mappings: [{ type: 'folder', value: 'Sayings' }] }]

        expect(await starterKitNoteTypes(host(plugin('2.0.0', mapped))).matchingRules?.()).not.toBe(
            rules
        )
        expect(await starterKitNoteTypes(host(plugin('2.1.0', TYPES))).matchingRules?.()).not.toBe(
            rules
        )
    })

    test('are none when the plugin cannot list its note types: every note is asked', async () => {
        const failing = {
            manifest: { version: '2.0.0' },
            api: {
                recognizeNoteTypes: () => Promise.resolve({ success: true, data: ANSWER }),
                listNoteTypes: () => {
                    throw new Error('broken')
                }
            }
        }
        const refused = {
            api: { ...(failing.api as object), listNoteTypes: () => ({ success: false }) }
        }
        const without = { api: { recognizeNoteTypes: failing.api.recognizeNoteTypes } }

        expect(await starterKitNoteTypes(host(failing)).matchingRules?.()).toBeUndefined()
        expect(await starterKitNoteTypes(host(refused)).matchingRules?.()).toBeUndefined()
        expect(await starterKitNoteTypes(host(without)).matchingRules?.()).toBeUndefined()
        expect(await starterKitNoteTypes(host(undefined)).matchingRules?.()).toBeUndefined()
    })
})
