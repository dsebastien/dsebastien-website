import { describe, expect, test } from 'bun:test'
import { rejectionOf } from '@dsebastien-website/testing'
import {
    createSearch,
    excerptParts,
    textQuery,
    type FullTextEngine,
    type SearchSources
} from './engine.ts'
import { pagefindEngine } from './full-text.ts'
import { titleIndexOf, type TitleEntry } from './titles.ts'

// The search behind its interface (SRCH-02, SRCH-04): the page asks it for
// titles and for the full text, and never sees the library or the files.

const ENTRIES: TitleEntry[] = [
    { path: '/Compost', title: 'Compost', aliases: ['Brown matter'], type: 'Concept' },
    { path: '/Compost+tea', title: 'Compost tea', aliases: [], type: '' },
    { path: '/Tomato', title: 'Tomato', aliases: [], type: 'Plant' }
]

/** Sources that answer from an index in memory and record what was loaded. */
function sources(engine: FullTextEngine = { search: () => Promise.resolve(empty) }): {
    sources: SearchSources
    loaded: string[]
} {
    const index = titleIndexOf(ENTRIES)
    const loaded: string[] = []
    return {
        loaded,
        sources: {
            keys: () => {
                loaded.push('keys')
                return Promise.resolve(index.keys)
            },
            part: (key) => {
                loaded.push(`part ${key}`)
                return Promise.resolve(index.parts.get(key) ?? [])
            },
            fullText: () => {
                loaded.push('full text')
                return Promise.resolve(engine)
            }
        }
    }
}

const empty = { total: 0, hits: () => Promise.resolve([]) }

describe('the very frequent words of a query (issue 275, R192)', () => {
    test('leave a query that has another word', () => {
        expect(textQuery('the compost of a garden')).toBe('compost garden')
        expect(textQuery('What is (the) Compost?')).toBe('Compost?')
        expect(textQuery('theory android')).toBe('theory android')
    })

    test('stay in an exact phrase', () => {
        expect(textQuery('"the compost of"')).toBe('"the compost of"')
    })

    test('alone run no full text and load nothing of it', async () => {
        const asked: string[] = []
        const { sources: from, loaded } = sources({
            search: (query) => {
                asked.push(query)
                return Promise.resolve(empty)
            }
        })
        const search = createSearch(from)
        expect(await search.fullText('to be')).toMatchObject({ total: 0, titlesOnly: true })
        expect(loaded).toEqual([])
        await search.fullText('to compost')
        expect(asked).toEqual(['compost'])
    })
})

describe('the titles of the search', () => {
    test('stop at the limit that the caller gives (issue 218)', async () => {
        const search = createSearch(sources().sources)
        expect(await search.titles('comp', 1)).toHaveLength(1)
        expect(await search.titles('comp', 20)).toHaveLength(2)
    })

    test('answer without the full text', async () => {
        const { sources: from, loaded } = sources()
        const search = createSearch(from)
        expect((await search.titles('comp')).map((match) => match.text)).toEqual([
            'Compost',
            'Compost tea'
        ])
        expect(loaded).toEqual(['keys', 'part co'])
    })

    test('load the keys and each part one time', async () => {
        const { sources: from, loaded } = sources()
        const search = createSearch(from)
        await Promise.all([search.titles('co'), search.titles('com')])
        await search.titles('compost')
        await search.titles('tomato')
        expect(loaded).toEqual(['keys', 'part co', 'part to'])
    })

    test('load no part when no title can answer', async () => {
        const { sources: from, loaded } = sources()
        const search = createSearch(from)
        expect(await search.titles('zebra')).toEqual([])
        expect(await search.titles('c')).toEqual([])
        expect(loaded).toEqual(['keys'])
    })

    test('give an alias with the title of its note', async () => {
        const search = createSearch(sources().sources)
        expect(await search.titles('brown')).toEqual([
            { text: 'Brown matter', path: '/Compost', type: 'Concept', aliasOf: 'Compost' }
        ])
    })

    test('can load again after a failed load', async () => {
        const { sources: from } = sources()
        let fail = true
        const search = createSearch({
            ...from,
            keys: () => {
                if (fail) {
                    fail = false
                    return Promise.reject(new Error('offline'))
                }
                return from.keys()
            }
        })
        expect(await rejectionOf(search.titles('comp'))).toContain('offline')
        expect(await search.titles('comp')).toHaveLength(2)
    })
})

// Issue 100, point 8: an open page keeps the keys of its build. After a new
// publication its parts are gone (their names hold a hash), so a part that is
// gone means that the keys are old: the search reads them again, one time.
describe('the titles of the search after a new publication', () => {
    const OLD = titleIndexOf(ENTRIES)
    // A new build where "co" is split: the old keys would stop at its best rows.
    const NEW = titleIndexOf(
        [
            ...ENTRIES,
            ...Array.from({ length: 30 }, (_, index) => ({
                path: `/Cover+${String(index)}`,
                title: `Cover crop ${String(index)}`,
                aliases: [],
                type: ''
            }))
        ],
        { partBytes: 600, rowsOfSplitPart: 3 }
    )

    /** Sources whose build changes after the first read of the keys. */
    function republished(gone: (key: string) => boolean = () => true): {
        sources: SearchSources
        loaded: string[]
    } {
        const loaded: string[] = []
        let index = OLD
        let reads = 0
        return {
            loaded,
            sources: {
                keys: () => {
                    loaded.push('keys')
                    reads += 1
                    const read = index.keys
                    // The publication comes right after the first read.
                    if (reads === 1) index = NEW
                    return Promise.resolve(read)
                },
                part: (key) => {
                    loaded.push(`part ${key}`)
                    if (reads === 1 || gone(key)) return Promise.resolve(undefined)
                    return Promise.resolve(index.parts.get(key) ?? [])
                },
                fullText: () => Promise.resolve({ search: () => Promise.resolve(empty) })
            }
        }
    }

    test('read the keys again after a part that is gone, and answer from the new build', async () => {
        expect(NEW.keys['co']).toBe(false)
        expect(NEW.keys['com']).toBe(true)
        const { sources: from, loaded } = republished(() => false)
        const search = createSearch(from)
        const matches = await search.titles('comp')
        expect(matches.map((match) => match.text)).toEqual(['Compost', 'Compost tea'])
        expect(loaded).toEqual(['keys', 'part co', 'keys', 'part com'])
        // The new keys stay: the next query reads no keys.
        await search.titles('tomato')
        expect(loaded).toEqual(['keys', 'part co', 'keys', 'part com', 'part to'])
    })

    test('read the keys again one time only when the new part is gone too', async () => {
        const { sources: from, loaded } = republished()
        const search = createSearch(from)
        expect(await rejectionOf(search.titles('comp'))).toContain('title index')
        expect(loaded).toEqual(['keys', 'part co', 'keys', 'part com'])
    })

    test('share one new read of the keys between the queries that wait', async () => {
        const { sources: from, loaded } = republished(() => false)
        const search = createSearch(from)
        const [one, two] = await Promise.all([search.titles('comp'), search.titles('tomato')])
        expect(one).toHaveLength(2)
        expect(two.map((match) => match.text)).toEqual(['Tomato'])
        expect(loaded.filter((item) => item === 'keys')).toHaveLength(2)
    })
})

describe('the full text of the search', () => {
    test('loads at the first full-text search, one time', async () => {
        const asked: string[] = []
        const { sources: from, loaded } = sources({
            search: (query) => {
                asked.push(query)
                return Promise.resolve({
                    total: 1,
                    hits: () =>
                        Promise.resolve([
                            { path: '/Tomato', title: 'Tomato', type: 'Plant', excerpt: [] }
                        ])
                })
            }
        })
        const search = createSearch(from)
        await search.titles('tom')
        expect(loaded).not.toContain('full text')
        const results = await search.fullText('tomato')
        expect(results.total).toBe(1)
        expect(await results.hits(0, 10)).toEqual([
            { path: '/Tomato', title: 'Tomato', type: 'Plant', excerpt: [] }
        ])
        await search.fullText('basil')
        expect(loaded.filter((item) => item === 'full text')).toHaveLength(1)
        expect(asked).toEqual(['tomato', 'basil'])
    })

    test('gives nothing for an empty query, and loads nothing for it', async () => {
        const { sources: from, loaded } = sources()
        const results = await createSearch(from).fullText('   ')
        expect(results.total).toBe(0)
        expect(await results.hits(0, 10)).toEqual([])
        expect(loaded).toEqual([])
    })
})

describe('the excerpt of a full-text result', () => {
    test('is text with the words of the query marked', () => {
        expect(excerptParts('Plant the <mark>tomato</mark> near basil.')).toEqual([
            { text: 'Plant the ', marked: false },
            { text: 'tomato', marked: true },
            { text: ' near basil.', marked: false }
        ])
    })

    test('reads the two characters that the engine escapes, and keeps any other markup as text', () => {
        // Pagefind writes `<` and `>` as entities and leaves `&` as it is.
        expect(excerptParts('A & B &amp; &lt;b&gt; <mark>&lt;i&gt;x</mark> & <b>c</b>')).toEqual([
            { text: 'A & B &amp; <b> ', marked: false },
            { text: '<i>x', marked: true },
            { text: ' & <b>c</b>', marked: false }
        ])
    })

    /** The excerpt of a note with this text, for a query that finds these words of it. */
    async function excerptOf(title: string, text: string, found: string[]): Promise<string> {
        const words = text.split(/\s+/u)
        const data = {
            url: '/note',
            meta: { title },
            excerpt: 'the excerpt of the library',
            raw_content: text,
            locations: words.flatMap((word, place) =>
                found.includes(word.toLowerCase().replace(/[.,]$/u, '')) ? [place] : []
            )
        }
        const library = `data:text/javascript,${encodeURIComponent(
            `export const options = async () => {}
            export const search = async () => ({ results: [{ data: async () => (${JSON.stringify(data)}) }] })
            //`
        )}`
        const results = await (await pagefindEngine(library)()).search('any')
        const [hit] = await results.hits(0, 1)
        if (hit === undefined) throw new Error('no hit')
        return hit.excerpt.map((part) => (part.marked ? `[${part.text}]` : part.text)).join('')
    }

    test('does not say the title again, in any case, and keeps its marks (issue 277)', async () => {
        const text =
            'Better compost tea. BETTER COMPOST TEA. better compost tea. Steep the compost for two days.'
        expect(await excerptOf('Better compost tea', text, ['compost'])).toBe(
            'Steep the [compost] for two days.'
        )
        // A value of a property stands between the title and the heading that repeats it.
        expect(
            await excerptOf('Compost tea', 'Compost tea. Published. COMPOST TEA. Steep it.', [
                'tea'
            ])
        ).toBe('Published. Steep it.')
        // The title has its own mark at its end, or characters that the library escapes.
        expect(await excerptOf('Why compost?', 'Why compost? WHY COMPOST? It feeds.', [])).toBe(
            'It feeds.'
        )
        expect(await excerptOf('A <b> bed', 'A &lt;b&gt; bed. A &lt;B&gt; BED. Dig.', [])).toBe(
            'Dig.'
        )
    })

    test('leaves out a title that ends with an emoji, and keeps a title of one word in a list', async () => {
        expect(await excerptOf('Party 🎉', 'Party 🎉 PARTY 🎉 Dig the bed.', [])).toBe(
            'Dig the bed.'
        )
        expect(await excerptOf('Mint', 'Mint. MINT. Basil. Mint. Sage.', ['mint'])).toBe(
            'Basil. [Mint.] Sage.'
        )
    })

    test('keeps the title in a sentence (issue 277)', async () => {
        const text = 'Steep it. Compost tea feeds the roots, and we like compost tea.'
        expect(await excerptOf('Compost tea', text, ['tea'])).toBe(
            'Steep it. Compost [tea] feeds the roots, and we like compost [tea.]'
        )
    })

    test('is empty for a note that says its title only', async () => {
        expect(await excerptOf('Compost', 'Compost. COMPOST.', ['compost'])).toBe('')
    })

    test('shows the place with the most words found', async () => {
        const filler = Array.from({ length: 60 }, (_, at) => `word${String(at)}`).join(' ')
        const shown = await excerptOf(
            'Garden',
            `Garden. One compost here. ${filler} Hot compost tea wins. ${filler}`,
            ['compost', 'tea']
        )
        expect(shown).toContain('Hot [compost] [tea] wins.')
        expect(shown.split(' ')).toHaveLength(30)
    })
})
