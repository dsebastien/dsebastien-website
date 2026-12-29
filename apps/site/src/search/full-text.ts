import { excerptParts, unescaped, type FullTextEngine, type FullTextHit } from './engine.ts'

// The full text of the search with Pagefind (SRCH-04, decision R63). Only
// this module knows the library: the build writes its index of the note
// pages into `/-/search/pagefind/` (`search-index.ts`), and the page loads
// `pagefind.js` from there at the first full-text search (R57).

/** What the search reads of the module of Pagefind. */
interface PagefindModule {
    options(options: { basePath: string; baseUrl: string }): Promise<void>
    search(query: string): Promise<{ results: readonly { data(): Promise<unknown> }[] }>
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
}

function isPagefind(value: unknown): value is PagefindModule {
    return (
        isRecord(value) &&
        typeof value['options'] === 'function' &&
        typeof value['search'] === 'function'
    )
}

/** The words of an excerpt (the default length of Pagefind). */
const EXCERPT_WORDS = 30

/** A text with no space and no case, to compare a title with the words of a note. */
function folded(text: string): string {
    return unescaped(text)
        .replace(/[\s\u200B]+/gu, '')
        .toLowerCase()
}

/**
 * The places of the words that say the title again (issue 277): a sentence of
 * its own that is the title, in any case. The text of a note starts with the
 * title of the page, and often repeats it as a heading. A title inside a
 * sentence stays, and so does a title of one word after the start: there it
 * can be an item of a list.
 */
function titlePlaces(words: readonly string[], title: string): ReadonlySet<number> {
    const places = new Set<number>()
    const name = folded(title)
    if (name === '') return places
    const phrase = /\s/u.test(title.trim())
    for (let start = 0; start < words.length; start += 1) {
        const again = start === 0 || places.has(start - 1)
        if (!again && !(phrase && /[.?!]$/u.test(words[start - 1] ?? ''))) continue
        let text = ''
        let end = start
        while (end < words.length && text.length < name.length) {
            text += folded(words[end] ?? '')
            end += 1
        }
        // Pagefind ends a heading with a full stop, but not after a mark or an emoji.
        const alone = text === `${name}.` || (text === name && /[^\p{L}\p{N})\]"'”’]$/u.test(name))
        if (!alone) continue
        for (let place = start; place < end; place += 1) places.add(place)
        start = end - 1
    }
    return places
}

/**
 * The excerpt of a result: the words around the place that holds the most
 * words found, else the start of the note, with no sentence that only says the
 * title again (the result shows it). It comes from the text of the fragment,
 * not from the excerpt of Pagefind: that one can start in the middle of the
 * title, and for a word past the text of a long note, which is cut (issue 275,
 * R189), it shows the end of that text.
 */
function excerptOf(data: Record<string, unknown>, excerpt: string, title: string): string {
    const text = data['raw_content']
    const locations = data['locations']
    if (typeof text !== 'string' || !Array.isArray(locations)) return excerpt
    const spaced = !text.includes('\u200B')
    const words = spaced ? text.split(/[^\S\uFEFF]+/u) : text.split('\u200B')
    const left = titlePlaces(words, title)
    const found = new Set<unknown>(locations)
    const kept: string[] = []
    const marks: number[] = []
    words.forEach((word, place) => {
        if (left.has(place)) return
        if (found.has(place)) marks.push(kept.length)
        kept.push(found.has(place) ? `<mark>${word}</mark>` : word)
    })
    const half = EXCERPT_WORDS / 2
    let most = 0
    let first = 0
    marks.forEach((place, at) => {
        let next = at
        while ((marks[next] ?? Infinity) < place + half) next += 1
        if (next - at > most) {
            most = next - at
            first = place - half
        }
    })
    const start = Math.max(0, Math.min(first, kept.length - EXCERPT_WORDS))
    return kept
        .slice(start, start + EXCERPT_WORDS)
        .join(spaced ? ' ' : '')
        .trim()
}

/** A result of Pagefind as a hit of the search; `undefined` when it lacks a part. */
function hitOf(data: unknown): FullTextHit | undefined {
    if (!isRecord(data) || typeof data['url'] !== 'string' || typeof data['excerpt'] !== 'string') {
        return undefined
    }
    const meta = isRecord(data['meta']) ? data['meta'] : {}
    const title = typeof meta['title'] === 'string' ? meta['title'] : data['url']
    const type = typeof meta['type'] === 'string' && meta['type'] !== '' ? meta['type'] : undefined
    return {
        path: data['url'],
        title,
        ...(type === undefined ? {} : { type }),
        excerpt: excerptParts(excerptOf(data, data['excerpt'], title))
    }
}

/**
 * The loader of the full text: it loads Pagefind from `base` (the folder of
 * its files, with a slash at the end) at its first call.
 */
export function pagefindEngine(base: string): () => Promise<FullTextEngine> {
    return async () => {
        const loaded: unknown = await import(/* @vite-ignore */ `${base}pagefind.js`)
        if (!isPagefind(loaded)) {
            throw new Error('the full-text index did not load')
        }
        // The build gives each page its canonical path: no folder goes in front of it.
        await loaded.options({ basePath: base, baseUrl: '/' })
        return {
            async search(query) {
                const { results } = await loaded.search(query)
                return {
                    total: results.length,
                    async hits(from, count) {
                        const data = await Promise.all(
                            results.slice(from, from + count).map((result) => result.data())
                        )
                        return data.map(hitOf).filter((hit) => hit !== undefined)
                    }
                }
            }
        }
    }
}
