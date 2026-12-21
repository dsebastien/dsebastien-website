import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { SearchProfile } from '../apps/site/src/budgets.ts'
import { PROFILE_SHARES } from './corpus.ts'

// The profile of a built full-text index (issue 275): the numbers that the
// bytes of a first search depend on, so that the invented data of
// `bun run budgets:search` can copy them (`LIVE_SEARCH_PROFILE`). A first
// search loads the metadata of Pagefind, the chunk of the index of each word
// of the query and the fragments of the first hits. So the profile gives the
// words and the anchors of a page (the weight of the fragments, and the
// pages that rank first), the pages and the occurrences of the most frequent words (the
// chunks that they load), the spread of the other words (the size of the
// index, so its number of chunks and the size of its metadata), and, to
// compare, the bytes of these files. Numbers only: never a word, a title or
// a path.
//
//   bun scripts/search-profile.ts <folder>
//
// The folder is the Pagefind folder, or the search folder of a built site
// that holds it (`apps/site/dist/-/search`). The files are read only.

/** The most frequent words that the profile describes one by one. */
const FREQUENT_WORDS = 40

/** The words of 4 letters or more whose chunks the profile gives: the words of a first search. */
const SEARCHED_WORDS = 12

/** The ranks of the other words whose pages the profile gives. */
const WORD_RANKS = [
    50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000, 200_000
]

/** What a Pagefind file holds after gzip: this signature, then its data. */
const SIGNATURE = 'pagefind_dcd'

/** A word of the index: its pages, its occurrences, its letters, and the bytes of its chunk. */
interface IndexWord {
    pages: number
    occurrences: number
    long: boolean
    chunkBytes: number
}

/** Decodes the subset of CBOR that Pagefind writes: numbers, texts, bytes, arrays, maps. */
function decodeCbor(bytes: Uint8Array): unknown {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let at = 0
    const size = (info: number): number => {
        if (info < 24) return info
        const width = info - 24
        at += [1, 2, 4, 8][width] ?? 0
        if (width === 0) return view.getUint8(at - 1)
        if (width === 1) return view.getUint16(at - 2)
        if (width === 2) return view.getUint32(at - 4)
        if (width === 3) return Number(view.getBigUint64(at - 8))
        throw new Error('the full-text index holds a CBOR length that it cannot read')
    }
    const item = (): unknown => {
        const head = view.getUint8(at)
        at += 1
        const info = head & 31
        switch (head >> 5) {
            case 0:
                return size(info)
            case 1:
                return -1 - size(info)
            case 2:
            case 3: {
                const length = size(info)
                at += length
                const data = bytes.subarray(at - length, at)
                return head >> 5 === 2 ? data : new TextDecoder().decode(data)
            }
            case 4:
                return Array.from({ length: size(info) }, item)
            case 5: {
                const map = new Map<unknown, unknown>()
                for (let left = size(info); left > 0; left -= 1) map.set(item(), item())
                return map
            }
            case 6:
                size(info)
                return item()
            default:
                if (info === 20 || info === 21) return info === 21
                if (info === 22) return null
                throw new Error('the full-text index holds a CBOR value that it cannot read')
        }
    }
    return item()
}

/** The data of a Pagefind file: gzip, then the signature. */
async function dataOf(file: string): Promise<Uint8Array> {
    const data = gunzipSync(await readFile(file))
    if (new TextDecoder().decode(data.subarray(0, SIGNATURE.length)) !== SIGNATURE) {
        throw new Error('a file of the full-text index has no Pagefind signature')
    }
    return data.subarray(SIGNATURE.length)
}

function arrayAt(value: unknown, position: number): unknown[] {
    const item: unknown = Array.isArray(value) ? value[position] : undefined
    if (!Array.isArray(item)) throw new Error('the full-text index has another form')
    return item
}

function numberAt(value: unknown, position: number): number {
    const item: unknown = Array.isArray(value) ? value[position] : undefined
    if (typeof item !== 'number') throw new Error('the full-text index has another form')
    return item
}

/** The value at each share of `PROFILE_SHARES`, from the smallest to the largest. */
function quantiles(values: readonly number[]): number[] {
    const sorted = [...values].sort((one, two) => one - two)
    return PROFILE_SHARES.map((share) => sorted[Math.round(share * (sorted.length - 1))] ?? 0)
}

/** The Pagefind folder: the folder itself, or its `pagefind` folder. */
async function pagefindFolder(folder: string): Promise<string> {
    for (const candidate of [folder, join(folder, 'pagefind')]) {
        const entries = await readdir(candidate).catch((): string[] => [])
        if (entries.includes('pagefind-entry.json')) return candidate
    }
    throw new Error('the folder holds no full-text index')
}

/** The words of the chunks of the index, each with the bytes of its chunk. */
async function wordsOf(folder: string): Promise<{ words: IndexWord[]; chunks: number[] }> {
    const words: IndexWord[] = []
    const chunks: number[] = []
    for (const name of (await readdir(join(folder, 'index'))).sort()) {
        const file = join(folder, 'index', name)
        const chunkBytes = (await stat(file)).size
        chunks.push(chunkBytes)
        // A chunk: [words], a word: [text, pages, …], a page: [number, locations, …].
        for (const word of arrayAt(decodeCbor(await dataOf(file)), 0)) {
            const text: unknown = Array.isArray(word) ? word[0] : undefined
            const pages = arrayAt(word, 1)
            // A negative location marks the weight of the next ones: it is no occurrence.
            const occurrences = pages
                .map((page) => arrayAt(page, 1).filter((place) => Number(place) >= 0).length)
                .reduce((sum, count) => sum + count, 0)
            words.push({
                pages: pages.length,
                occurrences,
                long: typeof text === 'string' && /^\p{L}{4,}$/u.test(text),
                chunkBytes
            })
        }
    }
    return { words, chunks }
}

/** The profile of the full-text index in a folder: numbers only. */
export async function searchProfileOf(folder: string): Promise<SearchProfile> {
    const pagefind = await pagefindFolder(folder)
    const files = await readdir(pagefind)
    const metaName = files.find((name) => name.endsWith('.pf_meta'))
    if (metaName === undefined) throw new Error('the full-text index has no metadata')
    const metaFile = join(pagefind, metaName)
    // The metadata: [version, pages, chunks, …], a page: [hash, its words, …].
    const pages = arrayAt(decodeCbor(await dataOf(metaFile)), 1)
    const { words, chunks } = await wordsOf(pagefind)
    words.sort((one, two) => two.pages - one.pages || two.occurrences - one.occurrences)
    const fragments = await readdir(join(pagefind, 'fragment'))
    const fragmentBytes: number[] = []
    const anchors: number[] = []
    for (const name of fragments) {
        const file = join(pagefind, 'fragment', name)
        fragmentBytes.push((await stat(file)).size)
        // A fragment: the JSON of the result of a page, with the anchors of its headings.
        const fragment: unknown = JSON.parse(new TextDecoder().decode(await dataOf(file)))
        const list: unknown =
            typeof fragment === 'object' && fragment !== null
                ? Reflect.get(fragment, 'anchors')
                : undefined
        anchors.push(Array.isArray(list) ? list.length : 0)
    }
    return {
        pages: pages.length,
        words: words.length,
        wordsPerPage: quantiles(pages.map((page) => numberAt(page, 1))),
        anchorsPerPage: quantiles(anchors),
        frequentWords: words
            .slice(0, FREQUENT_WORDS)
            .map((word) => [
                word.pages,
                Math.round((word.occurrences / word.pages) * 10) / 10,
                word.long ? 1 : 0
            ]),
        wordSpread: [
            ...WORD_RANKS.filter((rank) => rank < words.length),
            ...(words.length > 0 ? [words.length] : [])
        ].map((rank) => [rank, words[rank - 1]?.pages ?? 0]),
        metaBytes: (await stat(metaFile)).size,
        chunks: chunks.length,
        chunkBytes: chunks.reduce((sum, size) => sum + size, 0),
        frequentChunkBytes: words
            .filter((word) => word.long)
            .slice(0, SEARCHED_WORDS)
            .map((word) => word.chunkBytes),
        fragmentBytes: quantiles(fragmentBytes)
    }
}

if (import.meta.main) {
    const folder = Bun.argv[2]
    if (folder === undefined) throw new Error('usage: bun scripts/search-profile.ts <folder>')
    process.stdout.write(`${JSON.stringify(await searchProfileOf(folder))}\n`)
}
