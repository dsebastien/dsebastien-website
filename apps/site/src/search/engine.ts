import { matchTitles, partOf, type TitleMatch, type TitleRow } from './titles.ts'

// The search of the site behind one interface (SRCH-04): the titles and the
// aliases answer first, from the parts of the title index (SRCH-02); the full
// text loads at the first full-text search only (R57). The page never sees
// the library of the full text or the files of the indexes, so the library
// can change without a change of the page.

/** A part of an excerpt: text, marked when it holds a word of the query. */
export interface ExcerptPart {
    readonly text: string
    readonly marked: boolean
}

/** A note that the full text finds. */
export interface FullTextHit {
    /** The canonical path of the note. */
    readonly path: string
    /** The display title of the note. */
    readonly title: string
    /** The singular label of its note type, when it has one. */
    readonly type?: string
    readonly excerpt: readonly ExcerptPart[]
}

/** The answer of the full text to one query. */
export interface FullTextResults {
    /** The number of notes found. */
    readonly total: number
    /** The notes from `from`, at most `count` of them, the best first. */
    hits(from: number, count: number): Promise<readonly FullTextHit[]>
    /** True when no full text ran: the query holds very frequent words only. */
    readonly titlesOnly?: boolean
}

/** A library of full-text search. */
export interface FullTextEngine {
    search(query: string): Promise<FullTextResults>
}

/** Where the search reads its data. */
export interface SearchSources {
    /** The keys of the parts of the title index: `true` for a complete part. */
    keys(): Promise<Readonly<Record<string, boolean>>>
    /**
     * The rows of a part of the title index, of the build of these keys (an
     * answer of `keys()`; without them, of the keys read last). `undefined`
     * when the part is gone: the keys are of an older build (issue 100,
     * point 8), and the next call of `keys()` reads the keys of the build of
     * today.
     */
    part(
        key: string,
        keys?: Readonly<Record<string, boolean>>
    ): Promise<readonly TitleRow[] | undefined>
    /** The library of the full text, loaded. */
    fullText(): Promise<FullTextEngine>
}

/** The search of the site. */
export interface Search {
    /**
     * The titles and aliases that answer a query, the best first, at most
     * `limit` (the page shows `TITLES_SHOWN`; the search for agents shows more, issue 218).
     */
    titles(query: string, limit?: number): Promise<TitleMatch[]>
    /** The notes whose text answers a query. */
    fullText(query: string): Promise<FullTextResults>
}

const NOTHING: FullTextResults = { total: 0, hits: () => Promise.resolve([]) }

/**
 * The English function words that a full-text query leaves out (issue 275,
 * R192): nearly every note holds them, and the chunk of the index of each one
 * weighs 51 KB or more on the live site, up to 263 KB.
 */
export const FREQUENT_WORDS: ReadonlySet<string> = new Set(
    'a an and as be for in is it my of on than that the to were what with you your'.split(' ')
)

/**
 * The query that the full text gets: without the very frequent words, or empty
 * when it holds only those. An exact phrase, between quotes, stays as it is.
 */
export function textQuery(query: string): string {
    if (query.includes('"')) return query
    return query
        .split(/\s+/u)
        .filter((word) => {
            const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
            return !FREQUENT_WORDS.has(bare.toLowerCase())
        })
        .join(' ')
        .trim()
}

/** A value that loads at its first use, one time; a failed load is tried again at the next use. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
    let value: Promise<T> | undefined
    return () => {
        value ??= load().catch((error: unknown) => {
            value = undefined
            throw error
        })
        return value
    }
}

/** The search over these sources. */
export function createSearch(sources: SearchSources): Search {
    // The keys and the parts of one build. A part that is gone drops them
    // both, one time for every query that read them: the queries that wait
    // share the new read, and a query reads the keys again one time at most.
    let build = {
        keys: once(() => sources.keys()),
        parts: new Map<string, Promise<readonly TitleRow[] | undefined>>()
    }
    const partOfKey = (
        of: typeof build,
        keys: Readonly<Record<string, boolean>>,
        key: string
    ): Promise<readonly TitleRow[] | undefined> => {
        let load = of.parts.get(key)
        if (load === undefined) {
            load = sources.part(key, keys).then(
                (rows) => {
                    if (rows === undefined) of.parts.delete(key)
                    return rows
                },
                (error: unknown) => {
                    of.parts.delete(key)
                    throw error
                }
            )
            of.parts.set(key, load)
        }
        return load
    }
    const engine = once(() => sources.fullText())
    return {
        async titles(query, limit) {
            if (query.trim() === '') {
                return []
            }
            for (let attempt = 0; ; attempt += 1) {
                const of = build
                const keys = await of.keys()
                const part = partOf(query, keys)
                if (part === undefined) return []
                const rows = await partOfKey(of, keys, part.key)
                if (rows !== undefined) return matchTitles(query, rows, limit)
                if (attempt > 0) {
                    throw new Error('the title index changed again during the search')
                }
                if (build === of) {
                    build = { keys: once(() => sources.keys()), parts: new Map() }
                }
            }
        },
        async fullText(query) {
            if (query.trim() === '') {
                return NOTHING
            }
            const words = textQuery(query)
            if (words === '') {
                return { ...NOTHING, titlesOnly: true }
            }
            return (await engine()).search(words)
        }
    }
}

/**
 * The text of a piece of an excerpt. The full-text library writes `<` and
 * `>` as entities and leaves `&` as it is, so only those two are read.
 */
function unescaped(text: string): string {
    return text.replaceAll('&lt;', '<').replaceAll('&gt;', '>')
}

/**
 * The parts of an excerpt of the full-text library: its text, with the words
 * of the query between `<mark>` and `</mark>`. Any other markup stays text,
 * so the page shows an excerpt with text nodes only, never as HTML.
 */
export function excerptParts(excerpt: string): ExcerptPart[] {
    const parts: ExcerptPart[] = []
    let marked = false
    for (const piece of excerpt.split(/(<mark>|<\/mark>)/u)) {
        if (piece === '<mark>' || piece === '</mark>') {
            marked = piece === '<mark>'
            continue
        }
        if (piece !== '') {
            parts.push({ text: unescaped(piece), marked })
        }
    }
    return parts
}
