import { describe, expect, test } from 'bun:test'
import type { FullTextHit, FullTextResults, Search } from './engine.ts'
import { createSession, type SearchView, type Timer } from './session.ts'
import type { TitleMatch } from './titles.ts'

// The behaviour of the search page without the page (issue 51, R63): what it
// shows for each query, in which order, and what it drops. The search and
// the clock are fakes that the test drives.

/** A promise that the test resolves or rejects when it wants. */
function later<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: Error): void } {
    let resolve: (value: T) => void = () => undefined
    let reject: (error: Error) => void = () => undefined
    const promise = new Promise<T>((yes, no) => {
        resolve = yes
        reject = no
    })
    return { promise, resolve, reject }
}

/** Lets every settled promise run its callbacks. */
async function settle(): Promise<void> {
    for (let round = 0; round < 10; round += 1) await Promise.resolve()
}

function hit(path: string): FullTextHit {
    return { path, title: path.slice(1), excerpt: [] }
}

function title(path: string): TitleMatch {
    return { text: path.slice(1), path }
}

/** Full-text results over these paths. */
function resultsOf(paths: string[], asked: [number, number][] = []): FullTextResults {
    return {
        total: paths.length,
        hits: (from, count) => {
            asked.push([from, count])
            return Promise.resolve(paths.slice(from, from + count).map(hit))
        }
    }
}

/** A view that records what the session shows. */
function recordingView(): SearchView & {
    log: string[]
    text: string[]
    titles: string[]
    offered: boolean
} {
    const view = {
        log: [] as string[],
        text: [] as string[],
        titles: [] as string[],
        offered: false,
        showTitles(matches: readonly TitleMatch[]) {
            view.titles = matches.map((match) => match.path)
            view.log.push(`titles ${view.titles.join(',')}`)
        },
        showText(hits: readonly FullTextHit[], options: { append: boolean; more: boolean }) {
            const paths = hits.map((one) => one.path)
            view.text = options.append ? [...view.text, ...paths] : paths
            view.log.push(
                `text ${paths.join(',')}${options.append ? ' (added)' : ''}${options.more ? ' +more' : ''}`
            )
        },
        clearText() {
            view.text = []
            view.log.push('text cleared')
        },
        textPending(pending: boolean) {
            view.log.push(pending ? 'text pending' : 'text current')
        },
        offerText(offered: boolean) {
            view.offered = offered
        },
        say(message: string, announcement?: string) {
            view.log.push(`say ${message}${announcement === undefined ? '' : ` | ${announcement}`}`)
        },
        setQuery(query: string) {
            view.log.push(`query ${query}`)
        }
    }
    return view
}

/** A clock that runs a timer only when the test says so. */
function manualTimer(): Timer & { run(): void; waits: number[] } {
    let next: (() => void) | undefined
    const timer = {
        waits: [] as number[],
        set(callback: () => void, wait: number) {
            timer.waits.push(wait)
            next = callback
            return 1
        },
        clear() {
            next = undefined
        },
        run() {
            const callback = next
            next = undefined
            callback?.()
        }
    }
    return timer
}

function fakeSearch(answers: {
    titles?: (query: string) => Promise<TitleMatch[]>
    fullText?: (query: string) => Promise<FullTextResults>
}): Search {
    return {
        titles: answers.titles ?? (() => Promise.resolve([])),
        fullText: answers.fullText ?? (() => Promise.resolve(resultsOf([])))
    }
}

describe('the search session of the search page', () => {
    test('counts no note of the text for a query that ran no full text (R192)', async () => {
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: () => Promise.resolve([title('/Compost')]),
                fullText: () => Promise.resolve({ ...resultsOf([]), titlesOnly: true })
            }),
            view,
            timer
        )
        session.submit('the')
        timer.run()
        await settle()
        expect(view.log.at(-1)).toBe('say 1 title')
    })

    test('shows the titles before the full text answers', async () => {
        const text = later<FullTextResults>()
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: () => Promise.resolve([title('/Compost')]),
                fullText: () => text.promise
            }),
            view,
            timer
        )
        session.type('comp')
        await settle()
        expect(view.titles).toEqual(['/Compost'])
        session.searchText()
        await settle()
        expect(view.text).toEqual([])
        text.resolve(resultsOf(['/Compost', '/Tea']))
        await settle()
        // The full text leaves out the note that the titles show.
        expect(view.text).toEqual(['/Tea'])
        expect(view.log.at(-1)).toBe('say 1 title, 1 note with these words in the text')
    })

    test('counts only the notes of the text that the second group can show (issue 100)', async () => {
        const paths = Array.from({ length: 30 }, (_, index) => `/n${String(index)}`)
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: () => Promise.resolve([...paths.slice(0, 4), '/elsewhere'].map(title)),
                fullText: () => Promise.resolve(resultsOf(paths))
            }),
            view,
            timer
        )
        session.submit('note')
        timer.run()
        await settle()
        // Four notes of the titles are in the text, the fifth is not: 26 notes stay.
        expect(view.log.at(-1)).toBe('say 5 titles, 26 notes with these words in the text')
    })

    test('says the new count when a later step finds a note of the titles (issue 100)', async () => {
        const paths = Array.from({ length: 25 }, (_, index) => `/n${String(index)}`)
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: () => Promise.resolve([title('/n15')]),
                fullText: () => Promise.resolve(resultsOf(paths))
            }),
            view,
            timer
        )
        session.submit('note')
        timer.run()
        await settle()
        // The address of a result comes with its excerpt: the first step has not seen /n15 yet.
        expect(view.log.at(-1)).toBe('say 1 title, 25 notes with these words in the text')
        await session.more()
        expect(view.text).toEqual(paths.filter((path) => path !== '/n15').slice(0, 20))
        // The line stays whole; the live region says only the number that changed.
        expect(view.log.at(-1)).toBe(
            'say 1 title, 24 notes with these words in the text | Now 24 notes with these words in the text'
        )
        const said = view.log.filter((line) => line.startsWith('say ')).length
        await session.more()
        // A step that finds no note of the titles says nothing.
        expect(view.log.filter((line) => line.startsWith('say ')).length).toBe(said)
    })

    /** A session whose titles answer the queries that start with "comp", and what the full text was asked. */
    function titlesFirst(): {
        view: ReturnType<typeof recordingView>
        timer: ReturnType<typeof manualTimer>
        asked: string[]
        session: ReturnType<typeof createSession>
    } {
        const view = recordingView()
        const timer = manualTimer()
        const asked: string[] = []
        const session = createSession(
            fakeSearch({
                titles: (query) =>
                    Promise.resolve(query.startsWith('comp') ? [title('/Compost')] : []),
                fullText: (query) => {
                    asked.push(query)
                    return Promise.resolve(resultsOf(['/Compost', '/Tea']))
                }
            }),
            view,
            timer
        )
        return { view, timer, asked, session }
    }

    test('gives the titles only while the reader types and after the pause (issue 275)', async () => {
        const { view, timer, asked, session } = titlesFirst()
        session.type('comp')
        await settle()
        session.type('compo')
        await settle()
        expect(view.log.filter((line) => line.startsWith('say '))).toEqual([])
        timer.run()
        await settle()
        expect(asked).toEqual([])
        expect(timer.waits).toEqual([250, 250])
        expect(view.offered).toBe(true)
        expect(view.log.at(-1)).toBe('say 1 title')
    })

    test('runs the full text when the reader asks for it, one time', async () => {
        const { view, timer, asked, session } = titlesFirst()
        session.type('compost')
        await settle()
        session.searchText()
        session.searchText()
        expect(view.log).toContain('say Searching the text of the notes…')
        timer.run()
        await settle()
        expect(asked).toEqual(['compost'])
        expect(view.text).toEqual(['/Tea'])
        expect(view.offered).toBe(false)
        expect(view.log.at(-1)).toBe('say 1 title, 1 note with these words in the text')
    })

    test('runs the full text at once on a submit, one time for one query', async () => {
        const { view, asked, session } = titlesFirst()
        session.type('compost')
        session.submit('compost')
        await settle()
        session.submit('compost')
        await settle()
        expect(asked).toEqual(['compost'])
        expect(view.text).toEqual(['/Tea'])
    })

    test('starts the full text by itself after the pause when no title matches', async () => {
        const { view, timer, asked, session } = titlesFirst()
        session.type('tea')
        await settle()
        expect(asked).toEqual([])
        timer.run()
        await settle()
        expect(asked).toEqual(['tea'])
        expect(view.text).toEqual(['/Compost', '/Tea'])
        expect(view.offered).toBe(false)
    })

    test('waits for the titles that answer after the pause', async () => {
        const titles = later<TitleMatch[]>()
        const asked: string[] = []
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: () => titles.promise,
                fullText: (query) => {
                    asked.push(query)
                    return Promise.resolve(resultsOf([]))
                }
            }),
            recordingView(),
            timer
        )
        session.type('compost')
        timer.run()
        await settle()
        expect(asked).toEqual([])
        titles.resolve([title('/Compost')])
        await settle()
        expect(asked).toEqual([])
    })

    test('goes back to the titles only for a new query, not for a space', async () => {
        const { view, timer, asked, session } = titlesFirst()
        session.submit('compost')
        await settle()
        session.type('compost ')
        await settle()
        expect(view.text).toEqual(['/Tea'])
        session.type('compost heap')
        expect(view.text).toEqual([])
        await settle()
        expect(view.offered).toBe(true)
        timer.run()
        await settle()
        expect(asked).toEqual(['compost'])
    })

    test('offers no full text for a short query or for very frequent words only', async () => {
        const { view, session } = titlesFirst()
        for (const [query, offered] of [
            ['c', false],
            ['the', false],
            ['the compost', true],
            ['', false]
        ] as const) {
            session.type(query)
            await settle()
            expect(view.offered).toBe(offered)
        }
    })

    test('offers the full text only when the titles have answered, or failed', async () => {
        for (const fails of [false, true]) {
            const titles = later<TitleMatch[]>()
            const view = recordingView()
            const session = createSession(
                fakeSearch({ titles: () => titles.promise }),
                view,
                manualTimer()
            )
            session.type('compost')
            await settle()
            expect(view.offered).toBe(false)
            if (fails) titles.reject(new Error('offline'))
            else titles.resolve([title('/Compost')])
            await settle()
            expect(view.offered).toBe(true)
        }
    })

    test('reads the titles that failed again on a submit of the same query, not on a space', async () => {
        for (const query of ['compost', 'the']) {
            let fail = true
            let reads = 0
            const view = recordingView()
            const timer = manualTimer()
            const session = createSession(
                fakeSearch({
                    titles: () => {
                        reads += 1
                        return fail
                            ? Promise.reject(new Error('offline'))
                            : Promise.resolve([title('/The+compost')])
                    },
                    fullText: () =>
                        Promise.resolve({ ...resultsOf([]), titlesOnly: query === 'the' })
                }),
                view,
                timer
            )
            session.type(query)
            timer.run()
            await settle()
            // Nothing says that no note matches: the titles are not known.
            expect(view.log.at(-1)).toBe(
                'say The search could not load. Check the connection, then reload the page.'
            )
            fail = false
            session.type(`${query} `)
            await settle()
            expect(reads).toBe(1)
            session.submit(query)
            await settle()
            expect(view.titles).toEqual(['/The+compost'])
            expect(view.log.at(-1)).toStartWith('say 1 title')
            session.submit(query)
            await settle()
            expect(reads).toBe(2)
        }
    })

    test('keeps the failure of the full text when the titles come after it', async () => {
        for (const matches of [[title('/Compost')], []]) {
            const titles = later<TitleMatch[]>()
            const asked: string[] = []
            const view = recordingView()
            const timer = manualTimer()
            const session = createSession(
                fakeSearch({
                    titles: () => titles.promise,
                    fullText: (query) => {
                        asked.push(query)
                        return Promise.reject(new Error('offline'))
                    }
                }),
                view,
                timer
            )
            session.type('compost')
            // The pause is over and waits for the titles.
            timer.run()
            session.submit('compost')
            await settle()
            titles.resolve(matches)
            await settle()
            expect(asked).toEqual(['compost'])
            expect(view.titles).toEqual(matches.map((match) => match.path))
            expect(view.log.filter((line) => line.startsWith('say ')).at(-1)).toBe(
                'say The search could not load. Check the connection, then reload the page.'
            )
            expect(view.offered).toBe(true)
        }
    })

    test('clears the line of the search in the text for a new query, and no other line', async () => {
        const text = later<FullTextResults>()
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: () => Promise.resolve([title('/Compost')]),
                fullText: () => text.promise
            }),
            view,
            timer
        )
        const said = (): string[] => view.log.filter((line) => line.startsWith('say '))
        session.type('comp')
        await settle()
        session.searchText()
        expect(said()).toEqual(['say Searching the text of the notes…'])
        session.type('compo')
        expect(said().at(-1)).toBe('say ')
        timer.run()
        await settle()
        expect(said().at(-1)).toBe('say 1 title')
        session.type('compos')
        expect(said().at(-1)).toBe('say 1 title')
    })

    test('drops the pause of an older query that waits for its titles', async () => {
        const old = later<TitleMatch[]>()
        const asked: string[] = []
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: (query) => (query === 'co' ? old.promise : later<TitleMatch[]>().promise),
                fullText: (query) => {
                    asked.push(query)
                    return Promise.resolve(resultsOf([]))
                }
            }),
            recordingView(),
            timer
        )
        session.type('co')
        timer.run()
        session.type('tomato')
        old.resolve([])
        await settle()
        // The pause of the new query is not over, and its titles did not answer.
        expect(asked).toEqual([])
    })

    test('drops a late answer of an older query', async () => {
        const oldTitles = later<TitleMatch[]>()
        const oldText = later<FullTextResults>()
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: (query) =>
                    query === 'co' ? oldTitles.promise : Promise.resolve([title('/Tomato')]),
                fullText: (query) =>
                    query === 'co' ? oldText.promise : Promise.resolve(resultsOf(['/Tomato']))
            }),
            view,
            timer
        )
        session.submit('co')
        timer.run()
        session.submit('tomato')
        timer.run()
        await settle()
        oldTitles.resolve([title('/Compost')])
        oldText.resolve(resultsOf(['/Compost']))
        await settle()
        expect(view.titles).toEqual(['/Tomato'])
        expect(view.text).toEqual([])
        expect(view.log.filter((line) => line.includes('Compost'))).toEqual([])
    })

    test('adds the next results once for two fast taps on "More results"', async () => {
        const paths = Array.from({ length: 35 }, (_, index) => `/n${String(index)}`)
        const asked: [number, number][] = []
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({ fullText: () => Promise.resolve(resultsOf(paths, asked)) }),
            view,
            timer
        )
        session.submit('note')
        timer.run()
        await settle()
        expect(view.text).toEqual(paths.slice(0, 10))
        const first = session.more()
        const second = session.more()
        await Promise.all([first, second])
        expect(view.text).toEqual(paths.slice(0, 20))
        expect(asked).toEqual([
            [0, 10],
            [10, 10]
        ])
        await session.more()
        await session.more()
        expect(view.text).toEqual(paths)
        expect(view.log.at(-1)).toBe(`text ${paths.slice(30).join(',')} (added)`)
    })

    test('fills a step of 10 results when the titles show some of them', async () => {
        const paths = Array.from({ length: 30 }, (_, index) => `/n${String(index)}`)
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: () => Promise.resolve(paths.slice(0, 4).map(title)),
                fullText: () => Promise.resolve(resultsOf(paths))
            }),
            view,
            timer
        )
        session.submit('note')
        timer.run()
        await settle()
        expect(view.text).toHaveLength(10)
        expect(view.text[0]).toBe('/n4')
    })

    test('is busy while the full text loads, says when it fails, offers it again, and a submit tries again', async () => {
        const view = recordingView()
        const timer = manualTimer()
        let fail = false
        const session = createSession(
            fakeSearch({
                fullText: () =>
                    fail ? Promise.reject(new Error('offline')) : Promise.resolve(resultsOf(['/A']))
            }),
            view,
            timer
        )
        session.submit('apple')
        await settle()
        expect(view.text).toEqual(['/A'])
        fail = true
        view.log.length = 0
        session.submit('apples')
        expect(view.log).toContain('text pending')
        await settle()
        expect(view.text).toEqual([])
        expect(view.offered).toBe(true)
        expect(view.log.at(-1)).toBe(
            'say The search could not load. Check the connection, then reload the page.'
        )
        fail = false
        session.submit('apples')
        await settle()
        expect(view.text).toEqual(['/A'])
    })

    test('keeps the shown results and the button when "More results" fails, and can try again', async () => {
        const paths = Array.from({ length: 25 }, (_, index) => `/n${String(index)}`)
        let fail = false
        const results: FullTextResults = {
            total: paths.length,
            hits: (from, count) =>
                fail && from > 0
                    ? Promise.reject(new Error('offline'))
                    : Promise.resolve(paths.slice(from, from + count).map(hit))
        }
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({ fullText: () => Promise.resolve(results) }),
            view,
            timer
        )
        session.submit('note')
        timer.run()
        await settle()
        fail = true
        view.log.length = 0
        await session.more()
        expect(view.text).toEqual(paths.slice(0, 10))
        expect(view.log).toEqual([
            'say The next results could not load. Check the connection, then try again.'
        ])
        fail = false
        await session.more()
        expect(view.text).toEqual(paths.slice(0, 20))
    })

    test('drops a step of "More results" that a new query overtakes', async () => {
        const paths = Array.from({ length: 25 }, (_, index) => `/n${String(index)}`)
        const second = later<FullTextHit[]>()
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                fullText: (query) =>
                    Promise.resolve(
                        query === 'note'
                            ? {
                                  total: paths.length,
                                  hits: (from: number, count: number) =>
                                      from === 0
                                          ? Promise.resolve(paths.slice(0, count).map(hit))
                                          : second.promise
                              }
                            : resultsOf(['/Tomato'])
                    )
            }),
            view,
            timer
        )
        session.submit('note')
        timer.run()
        await settle()
        const step = session.more()
        session.submit('tomato')
        timer.run()
        await settle()
        second.resolve(paths.slice(10, 20).map(hit))
        await step
        expect(view.text).toEqual(['/Tomato'])
    })

    test('asks for two letters, counted as characters, and clears the results for an empty query', () => {
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(fakeSearch({}), view, timer)
        session.type('🌱')
        expect(view.log.at(-1)).toBe('say Type two letters or more.')
        session.type('')
        expect(view.log.at(-1)).toBe('say ')
        expect(view.titles).toEqual([])
        expect(view.text).toEqual([])
        expect(timer.waits).toEqual([])
    })

    test('cuts a long query to 100 characters and 8 words before it searches', async () => {
        const asked: string[] = []
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(
            fakeSearch({
                titles: (query) => {
                    asked.push(query)
                    return Promise.resolve([])
                },
                fullText: (query) => {
                    asked.push(query)
                    return Promise.resolve(resultsOf([]))
                }
            }),
            view,
            timer
        )
        session.submit('one two three four five six seven eight nine ten')
        timer.run()
        await settle()
        expect(asked).toEqual([
            'one two three four five six seven eight',
            'one two three four five six seven eight'
        ])
        asked.length = 0
        session.submit('x'.repeat(300))
        timer.run()
        await settle()
        expect(asked.map((query) => query.length)).toEqual([100, 100])
    })

    test('says when no note matches, and writes each query into the address', async () => {
        const view = recordingView()
        const timer = manualTimer()
        const session = createSession(fakeSearch({}), view, timer)
        session.submit('zzqx')
        timer.run()
        await settle()
        expect(view.log[0]).toBe('query zzqx')
        expect(view.log.at(-1)).toBe('say No note matches.')
    })
})
