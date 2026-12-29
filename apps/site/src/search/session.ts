import { textQuery, type FullTextHit, type FullTextResults, type Search } from './engine.ts'
import type { TitleMatch } from './titles.ts'

// What the search page does for each query, without the page (issue 51,
// R63). The titles answer at each key. The full text loads only when it is
// wanted (issue 275, R194): the reader asks for it (`searchText()`, or a
// submit), or no title matches when the reader stops typing for a short
// time. It leaves out the notes that the titles show. The status line counts
// the notes that the full text can still show: the full text gives the
// address of a result with its excerpt only, so a note of the titles leaves
// the count when a step loads it, and a step that changes the count shows the
// whole line again and says only "Now N notes…" (issue 100). A late answer
// of an older query is dropped. A new query goes back to the titles only. The
// reader can ask for the full text when the titles have answered or failed, so
// it never comes before a title that matches; a failure of the full text
// clears its results and offers it again. A submit reads the titles that
// failed again. "More results" adds one step at a time, also when the reader
// taps it twice.

/** What the session shows on the page. */
export interface SearchView {
    showTitles(matches: readonly TitleMatch[]): void
    /** The full-text results: in place of the shown ones, or added to them; `more` when more can load. */
    showText(hits: readonly FullTextHit[], options: { append: boolean; more: boolean }): void
    clearText(): void
    /** True while the reader can ask for the full text of the query: it has no results yet. */
    offerText(offered: boolean): void
    /** True while the full text loads. */
    textPending(pending: boolean): void
    /**
     * The status line, and what the live region says: the line itself, or a
     * shorter `announcement` when only a part of the line changed.
     */
    say(message: string, announcement?: string): void
    /** The answer to the query is complete: the number of titles and notes that it found. */
    answered?(count: number): void
    /** Writes the query into the address of the page. */
    setQuery(query: string): void
}

/** The clock of the session. */
export interface Timer {
    set(callback: () => void, wait: number): unknown
    clear(handle: unknown): void
}

/**
 * The time without a key before the line says how many titles match, or the
 * full text starts when none does.
 */
export const PAUSE = 250
/** The full-text results per step of "More results". */
export const STEP = 10
/** The fewest characters that the search answers. */
export const SHORTEST_QUERY = 2

/** What the line says while the full text loads. */
const SEARCHING = 'Searching the text of the notes…'

// After a new publication, an open page can ask for files that are gone: a reload gets the new ones.
const FAILED = 'The search could not load. Check the connection, then reload the page.'
const FAILED_MORE = 'The next results could not load. Check the connection, then try again.'

/** The clock of the browser. */
export const clock: Timer = {
    set: (callback, wait) => setTimeout(callback, wait),
    clear: (handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>)
    }
}

/** The most characters and words of a query: each word can load a part of the full-text index. */
const LONGEST_QUERY = 100
const MOST_WORDS = 8

/** The query that the session searches for: its first 8 words, cut to 100 characters. */
export function limited(query: string): string {
    const words = query.trim().split(/\s+/u).slice(0, MOST_WORDS).join(' ')
    return Array.from(words).slice(0, LONGEST_QUERY).join('')
}

function counted(value: number, one: string, many: string): string {
    return `${value.toLocaleString('en')} ${value === 1 ? one : many}`
}

/** The search session of one page. */
export function createSession(
    search: Search,
    view: SearchView,
    timer: Timer = clock
): {
    /** A key of the reader: the titles of the query. */
    type(query: string): void
    /** The reader asked for a search: the titles and the full text of the query. */
    submit(query: string): void
    /** The full text of the query of the field. */
    searchText(): void
    more(): Promise<void>
} {
    /** The number of the newest query: an answer of an older one is dropped. */
    let turn = 0
    let pause: unknown
    /** The query of the newest turn, as searched. */
    let query = ''
    /** The answer of the titles of that query. */
    let titles: Promise<void> = Promise.resolve()
    let titlesAre: 'pending' | 'shown' | 'failed' = 'pending'
    /** True from the start of the full text of the query, until it fails. */
    let started = false
    /** True from the start of the full text of the query, also when it fails: the pause has nothing to do. */
    let asked = false
    /** What the status line says. */
    let line = ''
    let titleCount = 0
    let titlePaths = new Set<string>()
    let text:
        | {
              turn: number
              results: FullTextResults
              /** The first result that no step asked for yet. */
              next: number
              /** The hits that a step asked for and did not show yet. */
              kept: FullTextHit[]
              /** The notes of the titles that the loaded results hold: the text does not show them. */
              left: Set<string>
              busy: boolean
          }
        | undefined

    const say = (message: string, announcement?: string): void => {
        line = message
        view.say(message, announcement)
    }

    /** Offers the full text of the query, when the titles have answered or failed. */
    const offer = (): void => {
        view.offerText(titlesAre !== 'pending' && textQuery(query) !== '')
    }

    const failed = (mine: number): void => {
        if (mine !== turn) return
        text = undefined
        started = false
        view.clearText()
        view.textPending(false)
        offer()
        say(FAILED)
    }

    /** Shows the next step of the full text, without the notes that the titles show. */
    const step = async (append: boolean): Promise<void> => {
        const current = text
        if (current === undefined || current.busy) return
        current.busy = true
        // A step that fails leaves the list as it was, so a new tap tries the same results again.
        const before = { next: current.next, kept: [...current.kept] }
        try {
            const added: FullTextHit[] = []
            while (added.length < STEP) {
                if (current.kept.length === 0) {
                    if (current.next >= current.results.total) break
                    // The range is taken before the wait, so no other step asks for it.
                    const from = current.next
                    current.next += STEP
                    const hits = await current.results.hits(from, STEP)
                    if (current.turn !== turn) return
                    current.kept = hits.filter((hit) => {
                        if (!titlePaths.has(hit.path)) return true
                        current.left.add(hit.path)
                        return false
                    })
                    continue
                }
                added.push(...current.kept.splice(0, STEP - added.length))
            }
            view.showText(added, {
                append,
                more: current.kept.length > 0 || current.next < current.results.total
            })
        } catch (error) {
            current.next = before.next
            current.kept = before.kept
            throw error
        } finally {
            current.busy = false
        }
    }

    /** The number of notes that the full text shows or can still show. */
    const textCount = (): number =>
        text === undefined ? 0 : Math.max(0, text.results.total - text.left.size)

    const summary = (announcement?: string): void => {
        const total = textCount()
        if (titleCount === 0 && total === 0) {
            // With no answer of the titles, nothing says that no note matches.
            if (titlesAre !== 'failed') view.answered?.(0)
            say(titlesAre === 'failed' ? FAILED : 'No note matches.')
            return
        }
        view.answered?.(titleCount + total)
        const parts = []
        if (titleCount > 0) parts.push(counted(titleCount, 'title', 'titles'))
        // With no full text, the line counts no note: none was asked for, or the
        // query holds very frequent words only (R192).
        if (text !== undefined && text.results.titlesOnly !== true) {
            parts.push(`${counted(total, 'note', 'notes')} with these words in the text`)
        }
        say(parts.join(', '), announcement)
    }

    const fullText = async (mine: number): Promise<void> => {
        const results = await search.fullText(query)
        // The titles answer first, so the full text leaves out the notes that they show.
        await titles
        if (mine !== turn) return
        text = { turn: mine, results, next: 0, kept: [], left: new Set(), busy: false }
        await step(false)
        if (mine !== turn) return
        view.textPending(false)
        view.offerText(false)
        summary()
    }

    const searchable = (): boolean => Array.from(query).length >= SHORTEST_QUERY

    /** Starts the full text of the query, one time. */
    const start = (): void => {
        if (started || !searchable()) return
        started = true
        asked = true
        timer.clear(pause)
        const mine = turn
        view.textPending(true)
        say(SEARCHING)
        fullText(mine).catch(() => {
            failed(mine)
        })
    }

    /** The titles of the query: the answer, or none when they failed. */
    const showTitles = (matches: readonly TitleMatch[], are: 'shown' | 'failed'): void => {
        titlesAre = are
        titleCount = matches.length
        titlePaths = new Set(matches.map((match) => match.path))
        view.showTitles(matches)
        offer()
    }

    const run = (typed: string, submitted = false): void => {
        view.setQuery(typed)
        const next = limited(typed)
        // A space more is the same query: its results stay. A submit reads the
        // titles that failed again.
        if (next === query && !(submitted && titlesAre === 'failed')) return
        query = next
        turn += 1
        const mine = turn
        timer.clear(pause)
        text = undefined
        started = false
        asked = false
        titlesAre = 'pending'
        view.clearText()
        view.textPending(false)
        view.offerText(false)
        if (line === SEARCHING) say('')
        if (!searchable()) {
            titleCount = 0
            titlePaths = new Set()
            view.showTitles([])
            say(query === '' ? '' : 'Type two letters or more.')
            return
        }
        titles = search.titles(query).then(
            (matches) => {
                if (mine === turn) showTitles(matches, 'shown')
            },
            () => {
                // The full text can still answer.
                if (mine === turn) showTitles([], 'failed')
            }
        )
        pause = timer.set(() => {
            void titles.then(() => {
                if (mine !== turn || asked) return
                if (titleCount > 0) summary()
                else start()
            })
        }, PAUSE)
    }

    return {
        type: run,
        submit: (typed) => {
            run(typed, true)
            start()
        },
        searchText: start,
        more: async () => {
            const mine = turn
            const before = textCount()
            try {
                await step(true)
                // A step that found a note of the titles changes the count: the
                // line stays whole, and the live region says only the new count,
                // as the focus moves to the new results.
                const after = textCount()
                if (mine === turn && after !== before) {
                    summary(`Now ${counted(after, 'note', 'notes')} with these words in the text`)
                }
            } catch {
                // The shown results stay, and so does the button.
                if (mine === turn) say(FAILED_MORE)
            }
        }
    }
}
