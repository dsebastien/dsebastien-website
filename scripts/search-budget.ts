import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve as resolvePath, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { canonicalPath } from '@dsebastien-website/resolver'
import * as pagefind from 'pagefind'
import { generateCorpus } from './corpus.ts'
import { searchProfileOf } from './search-profile.ts'
import { sourceOf } from '../apps/plugin/src/publishing/clean.ts'
import { aliasesOf, textProperty } from '../apps/plugin/src/publishing/frontmatter.ts'
import {
    brotliSize,
    FIRST_SEARCH_BROTLI,
    firstSearchFailure,
    inventedSearchData,
    LIVE_SEARCH_PROFILE,
    LIVE_SEARCH_SIZE,
    type SearchProfile
} from '../apps/site/src/budgets.ts'
import { listedDescriptionOf } from '../apps/site/src/note-lead.ts'
import { createSearch } from '../apps/site/src/search/engine.ts'
import { capFragments } from '../apps/site/src/search/fragment-cap.ts'
import { indexedHtml } from '../apps/site/src/search/index-text.ts'
import { pagefindEngine } from '../apps/site/src/search/full-text.ts'
import { createSession, SHORTEST_QUERY, type SearchView } from '../apps/site/src/search/session.ts'
import { noindexFileOf, titleFilesOf } from '../apps/site/src/search/title-files.ts'
import {
    foldedWords,
    partFileName,
    titleIndexOf,
    type TitleEntry,
    type PartRow
} from '../apps/site/src/search/titles.ts'

/** The file of the keys of the title index. */
interface TitleKeys {
    keys: Record<string, boolean>
    parts: Record<string, string>
}

// The budget of the first search at full size (issue 51, R57, PERF-21): the
// title index and the full-text index of a vault, as if every note of it were
// published, and the bytes that a first search loads for the most frequent
// words of the vault and for pairs of them. The measure runs the code of the
// search page (`createSearch`, `createSession`) over the files of the indexes
// and counts what it reads. One search (the budget, as the author decided in
// R63): the reader types the query, the titles answer at each key, and the
// reader asks for the full text of the query (issue 275). A search that ends
// on a title (reported, not a gate): the titles only, for words of titles. A
// typing session (reported, not a gate): the reader asks for the text of each
// prefix. Each measure runs in a process of its own, as a reader who searches for
// the first time.
//
//   bun run budgets:search [--vault <folder>]
//
// Without a vault, the data is invented and of the size of the live site
// (issue 275, `LIVE_SEARCH_SIZE`): its notes for the full text, whose text
// copies the profile of its full-text index (`LIVE_SEARCH_PROFILE`: the words
// and the headings of a page, the spread of the words, see
// `search-profile.ts`), titles of invented words with about its parts, and
// its noindex list, which the random note reads from a file of its own that
// no search loads. The full text indexes each note as the part of a note page
// that the build marks (`pageOf()`), then cuts the long fragments as the
// build does (`capFragments()`, R189), and the output gives the profile of
// what it indexed next to the live one, the share of cut fragments and the
// time of the cut. With a vault
// (the export of the published notes of the author, `.cache/published/vault`)
// the titles are the ones of its notes. The script prints numbers only, never
// a word or a name of a note, so its numbers can stay out of this repository.
// It stops with an error when one search is above the budget.

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** The most frequent words that the measure searches for, then pairs of them. */
const WORDS = 12

/** The bytes of a file on the wire: as it is when it is compressed already, else with Brotli. */
function wireSize(bytes: Uint8Array): number {
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b
    return gzip ? bytes.byteLength : brotliSize(bytes)
}

/** A promise and the function that settles it. */
function signal(): { done: Promise<void>; fire(): void } {
    let fire: () => void = () => undefined
    const done = new Promise<void>((resolveSignal) => {
        fire = resolveSignal
    })
    return { done, fire }
}

/**
 * The searches of the measure: the reader asks for the text of the query
 * (`one`, the budget), or of each prefix of it (`typing`), or ends on a title
 * and loads no full text (`title`).
 */
type Kind = 'one' | 'typing' | 'title'

/**
 * The bytes that the search page loads for a query, in a process of its own:
 * the reader types it letter by letter.
 */
async function measureQuery(folder: string, query: string, kind: Kind): Promise<number> {
    let bytes = 0
    const fetchFile = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const answer = await fetchFile(input, init)
        // The size first, then the sum: Pagefind loads files at the same time, and
        // `bytes += await …` would add to the sum of before the wait and lose the others.
        const size = wireSize(new Uint8Array(await answer.clone().arrayBuffer()))
        bytes += size
        return answer
    }) as typeof fetch
    const read = async (file: string): Promise<unknown> => {
        const data = await readFile(file)
        bytes += brotliSize(data)
        return JSON.parse(new TextDecoder().decode(data)) as unknown
    }
    const fullText = join(folder, 'pagefind')
    // The page reads the keys file one time, for the keys and the names of the parts.
    let keysFile: Promise<TitleKeys> | undefined
    const keysOf = (): Promise<TitleKeys> =>
        (keysFile ??= read(join(folder, 'titles.json')) as Promise<TitleKeys>)
    const search = createSearch({
        keys: async () => (await keysOf()).keys,
        part: async (key) => {
            const hash = (await keysOf()).parts[key]
            return hash === undefined
                ? undefined
                : ((await read(
                      join(folder, 'titles', `${partFileName(key, hash)}.json`)
                  )) as PartRow[])
        },
        fullText: async () => {
            bytes += wireSize(await readFile(join(fullText, 'pagefind.js')))
            return pagefindEngine(`${pathToFileURL(fullText).href}/`)()
        }
    })
    let titles = signal()
    let answered = signal()
    let message = ''
    let found = 0
    const view: SearchView = {
        showTitles: (matches) => {
            found = matches.length
            titles.fire()
        },
        showText: () => undefined,
        clearText: () => undefined,
        offerText: () => undefined,
        textPending: (pending) => {
            if (!pending) answered.fire()
        },
        say: (text) => {
            message = text
        },
        setQuery: () => undefined
    }
    // The pause never ends here: the reader of the measure asks for the text.
    const session = createSession(search, view, { set: () => 1, clear: () => undefined })
    /** Asks for the full text of the typed query, and waits for its answer. */
    const answer = async (): Promise<void> => {
        answered = signal()
        session.searchText()
        await answered.done
        if (message.startsWith('The search could not load')) {
            throw new Error('the search failed')
        }
    }
    const letters = Array.from(query)
    for (let size = 1; size <= letters.length; size += 1) {
        const typed = letters.slice(0, size).join('')
        // A space more is the same query: the session asks for nothing.
        if (typed.trim() !== typed) {
            session.type(typed)
            continue
        }
        titles = signal()
        session.type(typed)
        // One letter is no query: the titles of the session answer from two on.
        await titles.done
        if (kind === 'typing' && size >= SHORTEST_QUERY) await answer()
    }
    if (kind === 'one') await answer()
    if (kind === 'title' && found === 0) throw new Error('a query of the titles matched none')
    return bytes
}

/** A note of the data of the measure: its path in a vault and its source. */
interface MeasuredNote {
    path: string
    source: string
}

/** The notes of a vault folder, or the invented notes of the size of the live site. */
async function* measuredNotes(vault: string | undefined): AsyncGenerator<MeasuredNote> {
    if (vault === undefined) {
        const corpus = generateCorpus({
            seed: 1,
            notes: LIVE_SEARCH_SIZE.entries,
            text: LIVE_SEARCH_PROFILE
        })
        for (const file of corpus) {
            if (file.path.endsWith('.md')) {
                yield { path: file.path, source: new TextDecoder().decode(file.bytes) }
            }
        }
        return
    }
    for (const path of await notePaths(vault)) {
        yield { path, source: await readFile(join(vault, path), 'utf8') }
    }
}

async function notePaths(vault: string): Promise<string[]> {
    const entries = await readdir(vault, { recursive: true, withFileTypes: true })
    return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => relative(vault, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .filter((path) => !path.split('/').some((part) => part.startsWith('.')))
}

/** The text of a note without its properties. */
function bodyOf(source: string): string {
    return source.startsWith('---\n') ? source.slice(source.indexOf('\n---', 4) + 4) : source
}

function escaped(text: string): string {
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
}

/**
 * The part of a note page that the full-text index reads, as the build marks
 * it: the title, the label of the type, then the text, where a heading has an
 * id (an anchor of the fragment) and an embed is an image (the image of the
 * fragment). The Markdown of a line stays as it is.
 */
function pageOf(title: string, body: string): string {
    const parts = [`<h1>${escaped(title)}</h1>`, '<p data-pagefind-meta="type">Permanent note</p>']
    for (const line of body.split('\n')) {
        const heading = /^(#{1,6})\s+(.+)$/u.exec(line)
        const embed = /^!\[\[([^|\]]+)/u.exec(line)
        if (heading !== null) {
            const level = Math.max(2, heading[1]?.length ?? 2)
            const text = heading[2] ?? ''
            const id = text.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, '-')
            parts.push(
                `<h${String(level)} id="${escaped(id)}">${escaped(text)}</h${String(level)}>`
            )
        } else if (embed !== null) {
            parts.push(
                `<img src="/-/attachments/${escaped(embed[1] ?? '')}" alt="${escaped(title)}">`
            )
        } else if (line.trim() !== '') {
            parts.push(`<p>${escaped(line)}</p>`)
        }
    }
    return `<html lang="en"><body><main data-pagefind-body>${parts.join('')}</main></body></html>`
}

/** The numbers of a profile that the bytes of a first search follow most. */
function weightOf(profile: SearchProfile): Record<string, number | readonly number[]> {
    return {
        metaBytes: profile.metaBytes,
        chunks: profile.chunks,
        frequentChunkBytes: profile.frequentChunkBytes,
        fragmentBytes: profile.fragmentBytes,
        wordsPerPage: profile.wordsPerPage,
        anchorsPerPage: profile.anchorsPerPage
    }
}

async function main(): Promise<void> {
    const { values } = parseArgs({
        args: Bun.argv.slice(2),
        options: {
            vault: { type: 'string' },
            folder: { type: 'string' },
            query: { type: 'string' },
            kind: { type: 'string', default: 'one' }
        },
        strict: true
    })
    if (values.folder !== undefined && values.query !== undefined) {
        process.stdout.write(
            `${String(await measureQuery(values.folder, values.query, values.kind as Kind))}\n`
        )
        return
    }
    const vault = values.vault === undefined ? undefined : resolvePath(values.vault)
    const output = join(ROOT, '.cache', 'search-budget')
    await rm(output, { recursive: true, force: true })
    await mkdir(output, { recursive: true })
    const entries: TitleEntry[] = []
    const counts = new Map<string, number>()
    const { index } = await pagefind.createIndex({ forceLanguage: 'en' })
    if (index === undefined) {
        throw new Error('Pagefind did not start')
    }
    const invented = inventedSearchData(LIVE_SEARCH_SIZE)
    let position = 0
    for await (const note of measuredNotes(vault)) {
        const source = sourceOf(note.source)
        const path = note.path
        const title = path.slice(path.lastIndexOf('/') + 1, -'.md'.length)
        const url = canonicalPath(path)
        // The titles of the invented data have the spread of the live ones; a vault keeps its own.
        const row = vault === undefined ? invented.titles[position] : undefined
        position += 1
        entries.push(
            row ?? {
                path: url,
                title,
                aliases: aliasesOf(source).aliases,
                type: 'Note',
                description: listedDescriptionOf(
                    { description: textProperty(source, 'description') },
                    title
                )
            }
        )
        const body = bodyOf(source)
        for (const word of new Set(foldedWords(body))) {
            if (/^\p{L}{4,}$/u.test(word)) counts.set(word, (counts.get(word) ?? 0) + 1)
        }
        const content = indexedHtml(pageOf(title, body))
        const added = await index.addHTMLFile({ url, content })
        if (added.errors.length > 0) throw new Error('Pagefind refused a page')
    }
    await index.writeFiles({ outputPath: join(output, 'pagefind') })
    await pagefind.close()
    // The cut of the long fragments, as the build does it (R189).
    const capStart = performance.now()
    const cap = await capFragments(join(output, 'pagefind'))
    const capMs = Math.round(performance.now() - capStart)
    const profile = await searchProfileOf(join(output, 'pagefind'))

    // The files of the title index, as the build writes them.
    const titles = titleFilesOf(titleIndexOf(entries))
    const keysText = titles.keys
    await writeFile(join(output, 'titles.json'), keysText)
    // The noindex list of the live size, in its own file: a search never loads it.
    const noindexText = noindexFileOf(invented.noindexPaths)
    await writeFile(join(output, 'noindex.json'), noindexText)
    await mkdir(join(output, 'titles'))
    const partSize: number[] = []
    for (const [name, text] of titles.parts) {
        await writeFile(join(output, 'titles', `${name}.json`), text)
        partSize.push(brotliSize(new TextEncoder().encode(text)))
    }
    const frequent = [...counts]
        .sort((one, two) => two[1] - one[1])
        .slice(0, WORDS)
        .map(([word]) => word)
    // Lever D (R192) drops the frequent words from a query, but a word in the same chunk
    // as a frequent word still loads it: the heaviest chunks stay the worst case.
    const queries = [
        ...frequent,
        ...frequent.slice(0, WORDS / 2).map((word, index) => `${word} ${frequent[index + 1] ?? ''}`)
    ]
    const measure = async (query: string, kind: Kind): Promise<number> => {
        const child = Bun.spawn(
            [
                'bun',
                fileURLToPath(import.meta.url),
                '--folder',
                output,
                '--query',
                query,
                '--kind',
                kind
            ],
            { stdout: 'pipe', stderr: 'inherit' }
        )
        const bytes = Number((await new Response(child.stdout).text()).trim())
        if ((await child.exited) !== 0 || !Number.isFinite(bytes)) {
            throw new Error('a measure of a query failed')
        }
        return bytes
    }
    const searches: number[] = []
    const sessions: number[] = []
    for (const query of queries) {
        searches.push(await measure(query, 'one'))
        sessions.push(await measure(query, 'typing'))
    }
    // The searches that end on a title: the first word of titles spread over the list.
    const titleSearches: number[] = []
    for (let query = 0; query < queries.length; query += 1) {
        const entry = entries[Math.floor((query * entries.length) / queries.length)]
        const word = foldedWords(entry?.title ?? '').find((one) => one.length >= SHORTEST_QUERY)
        if (word !== undefined) titleSearches.push(await measure(word, 'title'))
    }
    const ordered = (values: number[]): number[] => [...values].sort((one, two) => one - two)
    const median = (values: number[]): number => ordered(values)[Math.floor(values.length / 2)] ?? 0
    const worst = Math.max(...searches)
    process.stdout.write(
        `${JSON.stringify(
            {
                notes: entries.length,
                titleParts: titles.parts.size,
                noindexPaths: invented.noindexPaths.length,
                noindexFileBrotli: brotliSize(new TextEncoder().encode(noindexText)),
                titleKeysBrotli: brotliSize(new TextEncoder().encode(keysText)),
                largestTitlePartBrotli: Math.max(...partSize),
                queries: queries.length,
                firstSearchMedian: median(searches),
                firstSearchWorst: worst,
                budget: FIRST_SEARCH_BROTLI,
                // Reported, no gate: a search that ends on a title loads no full text.
                titleSearchMedian: median(titleSearches),
                titleSearchWorst: Math.max(...titleSearches),
                typingSessionMedian: median(sessions),
                typingSessionWorst: Math.max(...sessions),
                typingSessionsAboveBudget: sessions.filter((bytes) => bytes > FIRST_SEARCH_BROTLI)
                    .length,
                fragments: cap.fragments,
                cutFragments: cap.capped,
                cutMs: capMs,
                // What the measure read, next to the live site (`LIVE_SEARCH_PROFILE`).
                fullText: weightOf(profile),
                liveFullText: weightOf(LIVE_SEARCH_PROFILE)
            },
            null,
            2
        )}\n`
    )
    await rm(output, { recursive: true, force: true })
    const failure = firstSearchFailure(worst)
    if (failure !== undefined) throw new Error(failure)
}

await main()
