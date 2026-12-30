import { hasVariants, VARIANT_WIDTHS } from '@dsebastien-website/resolver'
import type { Element, Root, RootContent } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { toText } from 'hast-util-to-text'
import { readdir, readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { brotliCompress, brotliCompressSync, constants } from 'node:zlib'
import { init as initLexer, parse as parseModule } from 'es-module-lexer'
import type { AnalyticsSettings } from './analytics/analytics.ts'
import type { TitleEntry } from './search/titles.ts'

// The budgets of the default note page (PERF-20 to PERF-25, R57,
// `documentation/research/2026-11-20-note-page-budgets.md`). A KB of the
// budgets is 1,000 bytes. Text is counted with Brotli at quality 11, as the
// host sends it.
//
// The bytes and the requests give the same result at each run: they block at
// once. The times of Lighthouse vary with the machine: a time above its budget
// gets a second median of five runs, and blocks only when it fails again. A
// layout shift always blocks (R57).

/** The byte and request budgets of the default note page. */
export const PAGE_BUDGET = {
    /** The HTML of the page, with Brotli. */
    htmlBrotli: 30_000,
    /** The backlinks in the HTML (elements marked `data-backlink`); the rest are on their own page. */
    backlinks: 50,
    /** The style sheet files of the page. */
    stylesheets: 1,
    /** The CSS of the page, files and style elements, with Brotli (20,000 since R139; 12,350 by R133, issue 165). */
    cssBrotli: 20_000,
    /**
     * The script files that load with the page, with Brotli, but the shared
     * script file: the modules with their static imports, and the script of
     * the analytics (R141, issue 232; before R141 it counted every script of
     * the page, inline and in files).
     */
    scriptBrotli: 10_000,
    /** The inline scripts of the page, together, with Brotli: the scripts of the first paint (R141). */
    inlineScriptBrotli: 1_500,
    /**
     * The shared script file of the pages (`page-script.ts`, the script with
     * `data-parts`), with Brotli: counted once, as the browser keeps it
     * between pages (R141). 7,000 since R185 (issue 229): the file is
     * `defer`, so it does not block the first paint, and it was at 5,426 of
     * 5,500.
     */
    sharedScriptBrotli: 7_000,
    /** The bytes of the one preloaded font file (WOFF2 is compressed already). */
    fontBytes: 40_000,
    /** The requests before the page shows: the page, its style sheet, its font. */
    requests: 3
} as const

/**
 * The size with Brotli of the script of the analytics (`script.manual.js` of
 * the proxy, AN-01), measured on 2026-11-26: 989 bytes, with a margin. The check
 * counts it in the script of a page that loads it, as the test cannot read a
 * file of another host. Measure it again when the script of the proxy changes.
 */
export const ANALYTICS_SCRIPT_BROTLI = 1_100

/**
 * The budget of the first search of a reader (R57, PERF-21): what the title
 * index and the full-text index load for one query, with Brotli where the
 * host compresses a file. A page loads nothing of the search before it.
 * 350 KB until R189: Pagefind alone loads about 228 KB before any word at
 * the live size (its metadata, engine and script).
 */
export const FIRST_SEARCH_BROTLI = 450_000

/**
 * The size of the search data of the live site (issue 275), counted from its
 * public files on 2026-12-20: the pages of the full-text index, the notes
 * that say noindex and the length of their paths. Only numbers: the check of
 * the first search (`bun run budgets:search`) invents the names.
 */
export const LIVE_SEARCH_SIZE = {
    /** The pages of the full-text index, and the rows of the title index without its aliases. */
    entries: 21_701,
    /** The notes that say noindex. */
    noindex: 10_516,
    /** The characters of the path of a noindex note, on average. */
    noindexPathLength: 73,
    /** The notes with a description that the title results show (issue 300), counted on 2026-12-30, and its length on average. */
    described: 3_617,
    descriptionLength: 82,
    /** The parts of the title index (the keys of its keys file). */
    titleKeys: 1_811
} as const

/**
 * The profile of a built full-text index (issue 275, `bun scripts/search-profile.ts`):
 * what the bytes of a first search depend on. Numbers only. The shares of the
 * quantiles are `PROFILE_SHARES` of `scripts/corpus.ts`.
 */
export interface SearchProfile {
    /** The pages of the index. */
    readonly pages: number
    /** The words of the index, after the stemming of Pagefind. */
    readonly words: number
    /** The words of a page, at each share. */
    readonly wordsPerPage: readonly number[]
    /** The anchors (the headings with an id) of a page, at each share. */
    readonly anchorsPerPage: readonly number[]
    /**
     * The most frequent words: their pages, their occurrences in a page that
     * has them, and 1 for a word of 4 letters or more.
     */
    readonly frequentWords: readonly (readonly [pages: number, occurrences: number, long: number])[]
    /** The pages of the word of some ranks after them, up to the last word. */
    readonly wordSpread: readonly (readonly [rank: number, pages: number])[]
    /** The bytes of the metadata of Pagefind, which each search loads. */
    readonly metaBytes: number
    /** The chunks of the index, and their bytes. */
    readonly chunks: number
    readonly chunkBytes: number
    /** The bytes of the chunk of each of the 12 most frequent words of 4 letters or more. */
    readonly frequentChunkBytes: readonly number[]
    /** The bytes of a fragment (the result of one page), at each share. */
    readonly fragmentBytes: readonly number[]
}

/**
 * The profile of the full-text index of the live site (issue 275), from its
 * built files (site 79a3373e, content of 2026-12-20). The invented notes of
 * `bun run budgets:search` copy its words per page and the spread of its
 * words; the other numbers are there to compare. To update it, run
 * `bun scripts/search-profile.ts <the -/search folder of a build of the live
 * content>` and paste its output here.
 */
export const LIVE_SEARCH_PROFILE: SearchProfile = {
    pages: 21_721,
    words: 319_543,
    wordsPerPage: [2, 32, 40, 74, 168, 555, 3_376, 56_580],
    anchorsPerPage: [0, 0, 2, 6, 6, 8, 22, 250],
    frequentWords: [
        [16_948, 3.7, 1],
        [16_208, 1.2, 1],
        [15_867, 1.2, 1],
        [15_853, 8, 0],
        [15_484, 3.3, 1],
        [14_140, 2.8, 0],
        [13_961, 18.2, 0],
        [13_253, 1, 0],
        [12_730, 2.2, 0],
        [12_447, 0.4, 0],
        [12_266, 1, 1],
        [12_141, 1.1, 1],
        [12_064, 1.1, 1],
        [11_880, 1.2, 0],
        [11_736, 1.2, 0],
        [11_656, 1.4, 1],
        [11_510, 2.1, 0],
        [11_462, 1.1, 1],
        [11_320, 1, 0],
        [11_307, 1, 0],
        [11_275, 0.8, 1],
        [10_964, 8, 0],
        [10_957, 12.9, 0],
        [10_468, 1, 1],
        [10_130, 1, 0],
        [9_839, 12, 0],
        [9_623, 1.2, 1],
        [9_154, 7.1, 0],
        [9_076, 1.1, 0],
        [8_671, 1, 0],
        [8_563, 7.8, 0],
        [8_171, 7.1, 0],
        [8_126, 1.8, 0],
        [7_748, 10.6, 0],
        [6_947, 5.5, 1],
        [6_568, 1.2, 1],
        [6_442, 6.1, 0],
        [6_425, 1.4, 1],
        [6_349, 11.4, 0],
        [6_347, 1.3, 1]
    ],
    wordSpread: [
        [50, 5_459],
        [100, 3_275],
        [200, 2_046],
        [500, 1_113],
        [1_000, 606],
        [2_000, 231],
        [5_000, 59],
        [10_000, 20],
        [20_000, 7],
        [50_000, 2],
        [100_000, 1],
        [200_000, 1],
        [319_543, 0]
    ],
    metaBytes: 152_181,
    chunks: 546,
    chunkBytes: 21_247_311,
    frequentChunkBytes: [
        94_286, 37_648, 38_573, 91_673, 25_300, 31_691, 20_728, 53_115, 39_309, 36_400, 35_609,
        17_772
    ],
    fragmentBytes: [152, 308, 495, 644, 1_014, 2_078, 8_962, 91_038]
}

/** The size of the search data that `inventedSearchData()` makes. */
export interface SearchDataSize {
    readonly entries: number
    readonly noindex: number
    readonly noindexPathLength: number
    readonly described: number
    readonly descriptionLength: number
}

/** The search data of an invented site: the rows of the title index and the noindex paths. */
export interface InventedSearchData {
    readonly titles: TitleEntry[]
    readonly noindexPaths: string[]
}

/** A generator of numbers in [0, 1) that gives the same numbers for the same seed. */
function seeded(seed: number): () => number {
    let state = seed | 0
    return () => {
        state = (state + 0x6d2b79f5) | 0
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
    }
}

/** The words of the vocabulary of the invented titles, and the share of its draws (Zipf's law). */
const VOCABULARY_WORDS = 250_000
const VOCABULARY_EXPONENT = 0.9
const CONSONANTS = 'tnsrhdlcmfpgwybvkjxqz'
const CONSONANT_WEIGHTS = [
    9, 8, 8, 7, 6, 4, 4, 3, 3, 2.5, 2.5, 2, 2, 2, 1.5, 1, 0.8, 0.2, 0.2, 0.1, 0.1
]
/** The phrases that the noindex paths draw from, and the folders among them. */
const NOINDEX_PHRASES = 250
const NOINDEX_FOLDERS = 40
const VOWELS = 'eaoiu'
const VOWEL_WEIGHTS = [5, 4, 4, 4, 2]

/**
 * Invented search data of a size (issue 275): titles of invented words whose
 * first letters are spread as the live title index spreads them (about the
 * same number of parts and of split parts, `LIVE_SEARCH_SIZE.titleKeys`), a
 * path for each, an alias for most, a description for some, and the paths of the noindex notes. The
 * same seed gives the same data. No word is a real one: the live names stay
 * out of this repository.
 */
export function inventedSearchData(size: SearchDataSize, seed = 1): InventedSearchData {
    const chance = seeded(seed)
    const pick = (weights: readonly number[]): number => {
        let left = chance() * weights.reduce((sum, weight) => sum + weight, 0)
        for (const [index, weight] of weights.entries()) {
            left -= weight
            if (left < 0) return index
        }
        return 0
    }
    const words: string[] = []
    for (let index = 0; index < VOCABULARY_WORDS; index += 1) {
        const length = 3 + Math.floor(chance() * chance() * 8)
        let word = ''
        for (let letter = 0; letter < length; letter += 1) {
            word +=
                chance() < 0.4
                    ? (VOWELS[pick(VOWEL_WEIGHTS)] ?? 'e')
                    : (CONSONANTS[pick(CONSONANT_WEIGHTS)] ?? 't')
        }
        words.push(word)
    }
    const upTo: number[] = []
    let total = 0
    for (let index = 0; index < VOCABULARY_WORDS; index += 1) {
        total += 1 / Math.pow(index + 1, VOCABULARY_EXPONENT)
        upTo.push(total)
    }
    const word = (): string => {
        const target = chance() * total
        let low = 0
        let high = VOCABULARY_WORDS - 1
        while (low < high) {
            const middle = (low + high) >> 1
            if ((upTo[middle] ?? 0) < target) low = middle + 1
            else high = middle
        }
        return words[low] ?? 'a'
    }
    const phrase = (count: number): string => Array.from({ length: count }, word).join(' ')
    const titles: TitleEntry[] = []
    for (let index = 0; index < size.entries; index += 1) {
        const count = 2 + Math.floor(chance() * 6) + (chance() < 0.3 ? 1 : 0)
        const title = phrase(count)
        titles.push({
            path: `/${word()}/${title.replaceAll(' ', '-')}-${String(index)}`,
            title,
            aliases: chance() < 0.7 ? [phrase(count)] : [],
            type: 'Note'
        })
    }
    // The paths of the noindex notes share their folders and long runs of words, as the
    // live ones do (73 characters on average, a tenth of them in Brotli): a folder, a few
    // phrases of a small set, then a number that sets the notes apart.
    const phrases = Array.from({ length: NOINDEX_PHRASES }, () =>
        Array.from({ length: 2 + Math.floor(chance() * 3) }, word).join('-')
    )
    const noindexPaths: string[] = []
    for (let index = 0; index < size.noindex; index += 1) {
        const length = Math.round(size.noindexPathLength * (0.55 + 0.9 * chance()))
        const number = `-${String(index)}`
        let path = `/${phrases[Math.floor(chance() * chance() * NOINDEX_FOLDERS)] ?? 'a'}`
        while (path.length < length - number.length) {
            path += `/${phrases[Math.floor(NOINDEX_PHRASES * chance() ** 3)] ?? 'a'}`
        }
        noindexPaths.push(`${path.slice(0, length - number.length)}${number}`)
    }
    // The descriptions come last, spread over the notes, so they move no other invented data.
    const step = size.entries / size.described
    const written = Array.from({ length: size.described }, (_item, index) => {
        const length = size.descriptionLength * (0.55 + 0.9 * chance())
        let text = word()
        while (text.length < length) text += ` ${word()}`
        return [Math.floor(index * step), text] as const
    })
    for (const [at, description] of written) {
        const title = titles[at]
        if (title !== undefined) titles[at] = { ...title, description }
    }
    return { titles, noindexPaths: noindexPaths.sort() }
}

/** Why a first search is over its budget (R57), or `undefined` when it is not. */
export function firstSearchFailure(bytes: number): string | undefined {
    return bytes > FIRST_SEARCH_BROTLI
        ? `a first search loads ${String(bytes)} bytes, the budget is ${String(FIRST_SEARCH_BROTLI)} (R57)`
        : undefined
}

/**
 * The budget of the first opening of the command palette (issue 122, R93, R137):
 * its code and its style, with Brotli. A page loads only its loader before;
 * the title index and the full text come after, in the budget of the first
 * search.
 */
export const FIRST_PALETTE_BROTLI = 12_500

/**
 * The budget of the first opening of the folder tree (issue 211, R138): the
 * folder list with its counts, and the code of the drawer, with Brotli. The
 * notes of a folder load when the reader opens it, outside this budget.
 */
export const FIRST_FOLDERS_BROTLI = 30_000

/**
 * The HTML budgets of the parents of the lists (issue 236), with Brotli, each
 * from its size on the fixture site with the budget sample (measured on
 * 2026-12-10) and a margin of about 15 percent, the ones of the types, the tag
 * index and the recent lists raised for the footer of every page (issue 201,
 * R149: about 280 to 350 bytes of room); every other budget of a page
 * (`PAGE_BUDGET`) holds for them too. The page of the tag index is measured
 * on a letter of 450 invented tags (`page-budgets.spec.ts`), about the
 * busiest letter of the 2,940 tags of the real site; it stays within the HTML
 * budget of a page (decision 2). The hub of the canvases has the budgets of a
 * type hub: the ones of a page. The one of the recent lists is 100 bytes
 * higher since R193: its compressed size moves with the hashes of its script
 * names.
 */
export const LIST_PARENT_BUDGET = {
    /** `/-/types`: every note type with its count, and the footer (issue 201, R149); 4,920 bytes measured. */
    typesHtmlBrotli: 5_200,
    /** A page of the tag index: the bar of the letters and the tags of one letter, and the footer (issue 201, R149); 8,252 bytes for the letter S of the tag sample. */
    tagsHtmlBrotli: 8_600,
    /** `/-/recent`: the 10 newest notes of each recent list, and the footer (issue 201, R149); 5,039 bytes measured. */
    recentHtmlBrotli: 5_400
} as const

/**
 * The budget of the music of a note page (R57, PERF-21, issue 53), loaded
 * after the page shows and only on a page with a music block (REN-07): the
 * diagram part of the library (its code and its style sheet), with Brotli;
 * the tab part on top of it (alphaTab and the tab code of the library), with
 * Brotli; and the music font, a WOFF2 file that only a tab or a score loads
 * (R105: the budget of 2026-11-20 counted the scripts only). The font is the
 * subset of the library since R208, 37,772 bytes in place of 313,348: the tab
 * part and the font together are 361 KB, and were 607 KB. The sounds come at
 * the first Play, apart from these.
 */
export const MUSIC_BUDGET = {
    diagramsBrotli: 160_000,
    /** About 323,100 bytes measured with version 0.31.1 of the library (R208). */
    tabsBrotli: 340_000,
    musicFontBytes: 40_000
} as const

/**
 * The budgets of the graph (R57, PERF-21, issue 52): its code, which the graph
 * page and an open local graph load after the page shows, and the data file
 * of the global graph, both with Brotli. `bun scripts/graph-budget.ts`
 * measures the data file at full size, and `page-budgets.spec.ts` the code.
 */
export const GRAPH_BUDGET = {
    libraryBrotli: 60_000,
    dataBrotli: 600_000
} as const

/**
 * The budget of the board of a canvas (R134, issue 167; 6,000 bytes since
 * issue 176, 5,000 before): the zoom and the pan, and the lit neighborhood of
 * a selected card, which load at the first use of a board and never with the
 * page, with every file that the module imports, with Brotli.
 * `page-budgets.spec.ts` checks it on the built fixture site.
 */
export const CANVAS_BUDGET = {
    boardBrotli: 6_000,
    /**
     * The pictures of a canvas (issue 170, a reading of D29 point 6): the script
     * that copies and downloads the picture, with every file that it imports,
     * loaded at the first press of its button and never with the page.
     */
    exportBrotli: 6_000
} as const

/**
 * The budgets of the motion of the site (issue 153, R127): the late style
 * sheet (`styles/motion.css`) and the script of the motion
 * (`motion/motion-bundle.ts`), both with Brotli. The loader of every page
 * imports the script at `load`, and the script links the style sheet, so
 * neither counts in the budgets of the page (R57): no request before the page
 * shows, no byte of the style sheet of the page. `page-budgets.spec.ts`
 * checks them on the built fixture site.
 */
export const MOTION_BUDGET = {
    cssBrotli: 2_000,
    scriptBrotli: 2_500
} as const

/** A budget of the times of Lighthouse, for one preset. */
export interface TimeBudget {
    /** Largest Contentful Paint, in milliseconds. */
    lcp: number
    /** Total Blocking Time, in milliseconds. */
    tbt: number
    /** Cumulative Layout Shift. */
    cls: number
}

/** The time budgets of the default note page, for the median of five Lighthouse runs. */
export const TIME_BUDGET = {
    mobile: { lcp: 1_200, tbt: 100, cls: 0.02 },
    /**
     * A media note: its cover is the largest paint. 2.2 s (R190): with the
     * variants of the cover in WebP (PERF-25, R92) its LCP takes only two
     * values, about 1.95 s or 2.10 s, by chance of the simulation, so 2.0 s
     * failed one run in two with no change of the site.
     */
    mobileMedia: { lcp: 2_200, tbt: 100, cls: 0.02 },
    /**
     * A note with music blocks: the drawing of a chord chart in the library
     * blocks the main thread for 38 to 121 ms from one run to the next. 150 ms
     * (R105, decision of the author, 2026-11-28) until the library draws faster.
     */
    mobileMusic: { lcp: 1_200, tbt: 150, cls: 0.02 },
    desktop: { lcp: 800, tbt: 50, cls: 0.02 }
} as const satisfies Record<string, TimeBudget>

/** What the check measured on a page. */
export interface PageMeasure {
    /** The bytes of the HTML with Brotli. */
    html: number
    backlinks: number
    stylesheets: number
    /** The bytes of the CSS with Brotli. */
    css: number
    /** The bytes of the script files with Brotli, but the shared script file (R141). */
    script: number
    /** The bytes of the inline scripts, together, with Brotli (R141). */
    inlineScript: number
    /** The bytes of the shared script file with Brotli, counted once (R141). */
    sharedScript: number
    /**
     * The script files that count, in the order of the page: the files of the
     * script elements and of the `modulepreload` links, then the static
     * imports of each module, followed (issue 89). The shared script file is
     * apart, in `sharedScriptFiles`.
     */
    scriptFiles: string[]
    /** The shared script files of the page (the script elements with `data-parts`): one on a page with scripts. */
    sharedScriptFiles: string[]
    /** The preloaded font files. */
    fonts: { href: string; bytes: number }[]
    /**
     * The font files that the text of the page needs (issue 89, R113): each
     * `@font-face` of the CSS of the page, of the family of the preloaded font,
     * whose `unicode-range` holds a character of the text of the body. A file
     * that is not preloaded loads after the page shows and can move the text:
     * it is a measure, never a failure. `missing`: the build has no such file.
     */
    textFonts: { href: string; bytes: number; preloaded: boolean; missing?: true }[]
    /** The requests before the page shows, in the order of the page. */
    requests: string[]
    /** The images of the page, and the address of the first. */
    images: { count: number; first?: string }
}

/** The result of the check of a page. */
export interface PageCheck {
    measure: PageMeasure
    /** One line per budget that the page breaks. Empty when the page passes. */
    failures: string[]
}

/**
 * The sizes that `brotliSize()` remembers for the process, by the SHA-256 of
 * the bytes: the check of the note pages measures the same style sheets and
 * scripts on every page, and the same bytes have the same size.
 */
const rememberedBrotliSizes = new Map<string, number>()

/** The size of these bytes with Brotli at quality 11, remembered for the process. */
export function brotliSize(bytes: Uint8Array): number {
    const key = createHash('sha256').update(bytes).digest('base64')
    const known = rememberedBrotliSizes.get(key)
    if (known !== undefined) return known
    const size = brotliCompressSync(bytes, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 }
    }).byteLength
    rememberedBrotliSizes.set(key, size)
    return size
}

/** The hash of a chunk name: 8 characters between the name and `.js` or `.css`. */
const CHUNK_NAME = /([\w.-]+)\.([\w-]{8})\.(js|css)(?![\w.-])/gu

/**
 * A built file as the budget of the first opening of the palette measures it
 * (R93): each name of a chunk of the build that it holds (`chunks`, the files
 * of `_astro`) with its hash set to a text fixed per name of the chunk: the
 * first 8 characters of the SHA-256 of the name in base64url, the alphabet of
 * the hashes of the bundler. A hash changes on a change of any other script,
 * and 8 random characters compress differently in each build, so the Brotli
 * size moved by a few bytes; the fixed text never changes between builds and
 * compresses as a real hash does, so the measure stays within a few bytes of
 * the real transfer. Only a name that is a chunk of the build changes, and the
 * file itself does not.
 */
export function withFixedHashes(
    text: string,
    chunks: ReadonlySet<string>
): { text: string; replaced: string[] } {
    const replaced: string[] = []
    const fixed = text.replace(CHUNK_NAME, (whole, name: string, _hash: string, kind: string) => {
        if (!chunks.has(whole)) return whole
        replaced.push(whole)
        const hash = createHash('sha256').update(name).digest('base64url').slice(0, 8)
        return `${name}.${hash}.${kind}`
    })
    return { text: fixed, replaced }
}

const encoder = new TextEncoder()

/**
 * Checks a built note page against its byte and request budgets, and its
 * images against PERF-25. `read` gives the bytes of a file of the page by its
 * address (a style sheet, a script, a font).
 */
export async function checkNotePage(
    html: string,
    read: (address: string) => Promise<Uint8Array>,
    options: { readonly analytics?: AnalyticsSettings } = {}
): Promise<PageCheck> {
    const elements = elementsOf(fromHtml(html))
    const failures: string[] = []
    // The script of the analytics is the one file of another host that a page
    // may load (the proxy of the author, AN-01): it counts with its measured size.
    const analyticsScript = options.analytics?.script
    const allowed = (address: string): boolean => onHost(address) || address === analyticsScript
    // A file of another host is not read: it fails on its own (see below).
    const readFile = (address: string): Promise<Uint8Array> =>
        onHost(address) ? read(withoutQuery(address)) : Promise.resolve(new Uint8Array(0))

    const sheets = elements.filter((element) => relOf(element).includes('stylesheet'))
    const styleTexts = elements
        .filter((element) => element.tagName === 'style')
        .map((element) => toText(element))
    const sheetBytes = await Promise.all(sheets.map((sheet) => readFile(hrefOf(sheet))))
    const sheetTexts = sheetBytes.map((bytes) => new TextDecoder().decode(bytes))
    const css =
        sheetBytes.reduce((total, bytes) => total + brotliSize(bytes), 0) +
        (styleTexts.length === 0 ? 0 : brotliSize(encoder.encode(styleTexts.join('\n'))))

    // Only a script that runs counts: data in a script element (structured
    // data) is part of the HTML.
    const scripts = elements.filter(
        (element) => element.tagName === 'script' && RUNS.test(typeOf(element).trim())
    )
    const inline = scripts
        .filter((script) => typeof script.properties['src'] !== 'string')
        .map((script) => toText(script))
    // The shared script of the pages (R141, issue 232): a classic script file
    // with `data-parts`, which imports nothing. It has its own budget.
    const shared = scripts.filter(
        (script) =>
            typeof script.properties['src'] === 'string' &&
            script.properties['dataParts'] !== undefined
    )
    const sharedFiles = [
        ...new Set(shared.map((script) => withoutFragment(String(script.properties['src']))))
    ]
    const sharedScript = (
        await Promise.all(sharedFiles.map(async (address) => brotliSize(await readFile(address))))
    ).reduce((total, bytes) => total + bytes, 0)
    // A module script loads its static imports with it, and each of them its
    // own (issue 89): every file counts once, with the files of the
    // `modulepreload` links. A dynamic `import()` loads later and does not count.
    await initLexer()
    const scriptFiles = new Map<string, Uint8Array>()
    const followed = new Set<string>()
    const scriptFailures: string[] = []
    const follow = async (text: string, base: string, name: string): Promise<void> => {
        const specifiers = staticImportsOf(text)
        if (specifiers === undefined) {
            scriptFailures.push(`script: ${name} is not a module that the check can read`)
            return
        }
        for (const specifier of specifiers) {
            // An inline module resolves from the address of the page, which the check does not know.
            if (base === '' && /^\.{1,2}\//u.test(specifier)) {
                scriptFailures.push(
                    `script: an inline module script imports ${specifier} by a relative address`
                )
                continue
            }
            const target = addressOf(specifier, base === '' ? '/' : base)
            if (target !== undefined) await visit(target, true)
        }
    }
    const visit = async (src: string, module: boolean): Promise<void> => {
        const address = withoutFragment(src)
        if (!scriptFiles.has(address)) {
            // A file of another host is not read: it fails on its own (see below).
            const local = address !== analyticsScript && onHost(address)
            scriptFiles.set(address, local ? await read(withoutQuery(address)) : new Uint8Array(0))
            if (!local) return
        } else if (!onHost(address) || address === analyticsScript) {
            return
        }
        if (!module || followed.has(address)) return
        followed.add(address)
        const bytes = scriptFiles.get(address) ?? new Uint8Array(0)
        await follow(new TextDecoder().decode(bytes), address, address)
    }
    for (const element of elements) {
        const src = element.properties['src']
        const isModule = typeOf(element).trim().toLowerCase() === 'module'
        if (shared.includes(element)) {
            continue
        } else if (scripts.includes(element) && typeof src === 'string') {
            await visit(src, isModule)
        } else if (scripts.includes(element) && isModule) {
            await follow(toText(element), '', 'an inline module script')
        } else if (relOf(element).includes('modulepreload')) {
            await visit(hrefOf(element), true)
        }
    }
    const inlineScript = inline.length === 0 ? 0 : brotliSize(encoder.encode(inline.join('\n')))
    const script =
        [...scriptFiles]
            .filter(([address]) => address !== analyticsScript)
            .reduce((total, [, bytes]) => total + brotliSize(bytes), 0) +
        (scriptFiles.has(analyticsScript ?? '') ? ANALYTICS_SCRIPT_BROTLI : 0)

    const fontLinks = elements.filter(
        (element) => relOf(element).includes('preload') && element.properties['as'] === 'font'
    )
    const fonts = await Promise.all(
        fontLinks.map(async (link) => ({
            href: hrefOf(link),
            bytes: (await readFile(hrefOf(link))).byteLength,
            // An anonymous request, as the style sheet makes it for a font.
            crossOrigin:
                typeof link.properties['crossOrigin'] === 'string' &&
                ANONYMOUS.test(link.properties['crossOrigin'])
        }))
    )

    // Before the page shows: the page, each preload, each style sheet, and each
    // script file that the browser runs before it goes on (no `async`, no
    // `defer`, not a module).
    const blocking = elements.filter(
        (element) =>
            relOf(element).includes('preload') ||
            relOf(element).includes('stylesheet') ||
            (element.tagName === 'script' &&
                typeof element.properties['src'] === 'string' &&
                element.properties['async'] === undefined &&
                element.properties['defer'] === undefined &&
                element.properties['type'] !== 'module')
    )
    const requests = [
        'the page',
        ...blocking.map((element) =>
            element.tagName === 'script' ? String(element.properties['src']) : hrefOf(element)
        )
    ]

    // The font files that the text needs (issue 89, R113): a measure, never a failure.
    const body = elements.find((element) => element.tagName === 'body')
    const faces = [
        ...sheets.flatMap((sheet, index) => fontFacesOf(sheetTexts[index] ?? '', hrefOf(sheet))),
        ...styleTexts.flatMap((text) => fontFacesOf(text, '/'))
    ]
    const textFonts = await Promise.all(
        neededFaces(faces, body === undefined ? '' : toText(body), fonts).map(async ({ href }) => {
            const preloaded = fonts.find((font) => withoutQuery(font.href) === withoutQuery(href))
            if (preloaded !== undefined) return { href, bytes: preloaded.bytes, preloaded: true }
            // A measure: a file that the build lacks is marked, and the check goes on.
            try {
                return { href, bytes: (await readFile(href)).byteLength, preloaded: false }
            } catch {
                return { href, bytes: 0, preloaded: false, missing: true as const }
            }
        })
    )

    const measure: PageMeasure = {
        // Off the main thread, as each page is new: the checks of many pages run at once.
        html: await brotliSizeAt(encoder.encode(html), 11),
        backlinks: elements.filter((element) => element.properties['dataBacklink'] !== undefined)
            .length,
        stylesheets: sheets.length,
        css,
        script,
        inlineScript,
        sharedScript,
        scriptFiles: [...scriptFiles.keys()],
        sharedScriptFiles: sharedFiles,
        fonts: fonts.map(({ href, bytes }) => ({ href, bytes })),
        textFonts,
        requests,
        images: imagesOf(elements)
    }

    if (measure.html > PAGE_BUDGET.htmlBrotli) {
        failures.push(
            `HTML: ${String(measure.html)} bytes with Brotli, the budget is ${String(PAGE_BUDGET.htmlBrotli)}`
        )
    }
    if (measure.backlinks > PAGE_BUDGET.backlinks) {
        failures.push(
            `backlinks: ${String(measure.backlinks)} in the HTML, the budget is ${String(PAGE_BUDGET.backlinks)}`
        )
    }
    if (measure.stylesheets > PAGE_BUDGET.stylesheets) {
        failures.push(
            `CSS: ${String(measure.stylesheets)} files, the budget is ${String(PAGE_BUDGET.stylesheets)}`
        )
    }
    if (measure.css > PAGE_BUDGET.cssBrotli) {
        failures.push(
            `CSS: ${String(measure.css)} bytes with Brotli, the budget is ${String(PAGE_BUDGET.cssBrotli)}`
        )
    }
    if (measure.inlineScript > PAGE_BUDGET.inlineScriptBrotli) {
        failures.push(
            `inline script: ${String(measure.inlineScript)} bytes with Brotli, the budget is ${String(PAGE_BUDGET.inlineScriptBrotli)}`
        )
    }
    if (measure.sharedScript > PAGE_BUDGET.sharedScriptBrotli) {
        failures.push(
            `shared script: ${String(measure.sharedScript)} bytes with Brotli, the budget is ${String(PAGE_BUDGET.sharedScriptBrotli)}`
        )
    }
    if (measure.script > PAGE_BUDGET.scriptBrotli) {
        failures.push(
            `script: ${String(measure.script)} bytes with Brotli, the budget is ${String(PAGE_BUDGET.scriptBrotli)}`
        )
    }
    if (fonts.length !== 1) {
        failures.push(
            `fonts: ${String(fonts.length)} preloaded font files, the budget is exactly 1`
        )
    }
    sheets.forEach((sheet, index) => {
        if (/@import\b/iu.test(sheetTexts[index] ?? '')) {
            failures.push(
                `CSS: ${hrefOf(sheet)} imports another file, a request before the page shows`
            )
        }
    })
    if (styleTexts.some((text) => /@import\b/iu.test(text))) {
        failures.push('CSS: a style element imports another file, a request before the page shows')
    }
    const cssTexts = [...sheetTexts, ...styleTexts]
    for (const font of fonts) {
        // Without crossorigin, or when the style sheet uses another file, the
        // browser downloads the font a second time.
        if (!font.crossOrigin) {
            failures.push(`fonts: the preload of ${font.href} has no crossorigin`)
        }
        if (onHost(font.href) && !cssTexts.some((text) => text.includes(withoutQuery(font.href)))) {
            failures.push(`fonts: the style sheet does not use the preloaded font ${font.href}`)
        }
        if (font.bytes > PAGE_BUDGET.fontBytes) {
            failures.push(
                `fonts: ${font.href} has ${String(font.bytes)} bytes, the budget is ${String(PAGE_BUDGET.fontBytes)}`
            )
        }
    }
    if (requests.length > PAGE_BUDGET.requests) {
        failures.push(
            `requests before the page shows: ${String(requests.length)} (${requests.join(', ')}), the budget is ${String(PAGE_BUDGET.requests)}`
        )
    }
    // Every file of the page is on the host of the notes, also one that does
    // not stop the page: a file of another host is not measured.
    const addresses = new Set([
        ...sheets.map(hrefOf),
        ...fontLinks.map(hrefOf),
        ...elements.filter((element) => relOf(element).includes('preload')).map(hrefOf),
        ...scriptFiles.keys()
    ])
    for (const address of addresses) {
        if (!allowed(address)) {
            failures.push(`files: ${address} is not on the host of the notes`)
        }
    }
    failures.push(...scriptFailures)
    failures.push(...imageFailures(elements.filter((element) => element.tagName === 'img')))
    return { measure, failures }
}

/**
 * The types of a script element that the browser runs (the JavaScript MIME
 * types of the HTML standard, and `module`). Any other type is a data block.
 */
const RUNS =
    /^(?:|module|(?:application|text)\/(?:x-)?(?:ecmascript|javascript)|text\/javascript1\.[0-5]|text\/(?:jscript|livescript))$/iu

/** The value of `crossorigin` of an anonymous request. */
const ANONYMOUS = /^(?:|anonymous)$/iu

/** The address without its query and its fragment. */
function withoutQuery(address: string): string {
    return address.replace(/[?#].*$/su, '')
}

/** True when the address is a path of the host of the notes. */
function onHost(address: string): boolean {
    return address.startsWith('/') && !address.startsWith('//')
}

/** A `@font-face` of a style sheet: its family, its first file, its code points. */
interface FontFace {
    family: string
    href: string
    /** The ranges of `unicode-range`, each from its first to its last code point. */
    ranges: [number, number][]
}

/** Every code point, for a face with no `unicode-range`. */
const ALL_CODE_POINTS: [number, number][] = [[0, 0x10ffff]]

/** The `@font-face` rules of a style sheet, with their file from the address of the sheet. */
function fontFacesOf(css: string, base: string): FontFace[] {
    const faces: FontFace[] = []
    for (const [, rule = ''] of css.matchAll(/@font-face\s*\{([^}]*)\}/giu)) {
        const src = /url\(\s*(["']?)([^"')]+)\1\s*\)/iu.exec(rule)?.[2]
        if (src === undefined) continue
        const url = new URL(src.trim(), new URL(base, PAGE_ORIGIN))
        const range = /unicode-range\s*:\s*([^;]+)/iu.exec(rule)?.[1]
        faces.push({
            family: (/font-family\s*:\s*([^;]+)/iu.exec(rule)?.[1] ?? '')
                .trim()
                .replace(/^(["'])(.*)\1$/su, '$2')
                // A family name matches in any case.
                .toLowerCase(),
            href: url.origin === PAGE_ORIGIN ? `${url.pathname}${url.search}` : url.href,
            ranges: range === undefined ? ALL_CODE_POINTS : rangesOf(range)
        })
    }
    return faces
}

/**
 * The ranges of a `unicode-range`: `U+0131`, `U+0000-00FF`, `U+4??`. An empty
 * or invalid value makes the descriptor invalid, so the face keeps its
 * default: every code point.
 */
function rangesOf(value: string): [number, number][] {
    const matches = value
        .split(',')
        .map((part) => /^u\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?$/iu.exec(part.trim()))
    if (matches.some((match) => match === null)) return ALL_CODE_POINTS
    return matches
        .filter((match) => match !== null)
        .map(([, first = '', last]): [number, number] =>
            last === undefined
                ? [
                      Number.parseInt(first.replaceAll('?', '0'), 16),
                      Number.parseInt(first.replaceAll('?', 'f'), 16)
                  ]
                : [Number.parseInt(first, 16), Number.parseInt(last, 16)]
        )
}

/**
 * The faces whose file the text needs, once per file, in the order of the
 * CSS: the faces of the family of a preloaded font with a code point of the
 * text in their range. With no face of a preloaded font (a failure already),
 * none.
 */
function neededFaces(
    faces: readonly FontFace[],
    text: string,
    preloaded: readonly { href: string }[]
): FontFace[] {
    const isPreloaded = (face: FontFace): boolean =>
        preloaded.some((font) => withoutQuery(font.href) === withoutQuery(face.href))
    const families = new Set(faces.filter(isPreloaded).map((face) => face.family))
    // Code points, not letters as a reader sees them: a range holds code points.
    const unique = new Set<number>()
    for (const letter of text) unique.add(letter.codePointAt(0) ?? 0)
    const codePoints = [...unique]
    const needed = new Map<string, FontFace>()
    for (const face of faces) {
        if (!families.has(face.family)) continue
        if (needed.has(withoutQuery(face.href))) continue
        const used = codePoints.some((point) =>
            face.ranges.some(([first, last]) => point >= first && point <= last)
        )
        if (used) needed.set(withoutQuery(face.href), face)
    }
    return [...needed.values()]
}

/**
 * The specifiers of the static imports of a module, read by the lexer of
 * JavaScript (`import ... from`, `import "..."`, `export ... from`), not in a
 * comment or a string. A dynamic `import()` loads later and is left. No list
 * when the text is not a module that the lexer reads.
 */
function staticImportsOf(text: string): string[] | undefined {
    try {
        return parseModule(text)[0].flatMap((found) =>
            found.type === 'static' || found.type === 'reexport-star' ? [found.specifier] : []
        )
    } catch {
        return undefined
    }
}

/**
 * The address of a specifier, from the address of its module. A bare name (no
 * path, no URL) has no address on the page and is left.
 */
function addressOf(specifier: string, base: string): string | undefined {
    if (!/^(?:\.{0,2}\/|[a-z][a-z\d+.-]*:)/iu.test(specifier)) return undefined
    const url = new URL(specifier, new URL(base, PAGE_ORIGIN))
    return url.origin === PAGE_ORIGIN ? `${url.pathname}${url.search}` : url.href
}

/** The address without its fragment: the browser asks for one file. */
function withoutFragment(address: string): string {
    return address.replace(/#.*$/su, '')
}

/** An origin that stands for the host of the notes, to resolve an address. */
const PAGE_ORIGIN = 'https://notes.invalid'

/** The type attribute of an element, or an empty text. */
function typeOf(element: Element): string {
    const type = element.properties['type']
    return typeof type === 'string' ? type : ''
}

function imagesOf(elements: readonly Element[]): PageMeasure['images'] {
    const images = elements.filter((element) => element.tagName === 'img')
    const first = images[0]?.properties['src']
    return typeof first === 'string' ? { count: images.length, first } : { count: images.length }
}

/** The first image loads at once with a high priority, the others lazily, and each has its size (PERF-25). */
function imageFailures(images: readonly Element[]): string[] {
    const failures: string[] = []
    images.forEach((image, index) => {
        const lazy = image.properties['loading'] === 'lazy'
        if (index === 0) {
            if (lazy) failures.push('images: the first image is lazy')
            if (image.properties['fetchPriority'] !== 'high') {
                failures.push('images: the first image has no high priority')
            }
        } else if (!lazy) {
            failures.push(`images: image ${String(index + 1)} is not lazy`)
        }
        if (image.properties['width'] === undefined || image.properties['height'] === undefined) {
            failures.push(`images: image ${String(index + 1)} has no width and height`)
        }
        failures.push(...variantFailures(image, index + 1))
    })
    return failures
}

/**
 * An image of a note that is wider than the smallest variant comes with its
 * variants in `srcset` and its size on the page in `sizes`, each a WebP of
 * the host of the notes (issue 87, PERF-25).
 */
function variantFailures(image: Element, number: number): string[] {
    const failures: string[] = []
    const src = image.properties['src']
    const srcset = image.properties['srcSet']
    const candidates = (
        Array.isArray(srcset) ? srcset.join(', ') : typeof srcset === 'string' ? srcset : ''
    )
        .split(',')
        .map((candidate) => candidate.trim().split(/\s+/u)[0] ?? '')
        .filter((address) => address !== '')
    if (candidates.length === 0) {
        const width = Number(image.properties['width'])
        if (
            typeof src === 'string' &&
            src.startsWith('/-/attachments/') &&
            hasVariants(withoutQuery(src)) &&
            width > VARIANT_WIDTHS[0]
        ) {
            failures.push(`images: image ${String(number)} has no variants in srcset`)
        }
        return failures
    }
    if (image.properties['sizes'] === undefined) {
        failures.push(`images: image ${String(number)} has a srcset and no sizes`)
    }
    for (const address of candidates) {
        if (!onHost(address)) {
            failures.push(
                `images: image ${String(number)} has a variant on another host: ${address}`
            )
        } else if (!withoutQuery(address).toLowerCase().endsWith('.webp')) {
            failures.push(
                `images: image ${String(number)} has a variant that is not a WebP: ${address}`
            )
        }
    }
    return failures
}

/** Every element of the tree, in the order of the document, outside templates. */
function elementsOf(tree: Root): Element[] {
    const found: Element[] = []
    const visit = (nodes: readonly RootContent[]): void => {
        for (const node of nodes) {
            if (node.type !== 'element') continue
            found.push(node)
            visit(node.children)
        }
    }
    visit(tree.children)
    return found
}

function relOf(element: Element): string[] {
    const rel = element.properties['rel']
    return element.tagName === 'link' && Array.isArray(rel) ? rel.map(String) : []
}

function hrefOf(element: Element): string {
    const href = element.properties['href']
    return typeof href === 'string' ? href : ''
}

/** A note page of a build above the HTML budget. */
export interface OversizedPage {
    /** The canonical URL of the page, or the name of its file when it has none. */
    page: string
    /** The bytes of its HTML with Brotli. */
    bytes: number
}

/**
 * The cheap bound of the check of the note pages (issue 202): a page whose
 * HTML has at most `skipAtMost` bytes with Brotli at `quality` (about 100
 * times faster than quality 11) is under the budget, and gets no quality 11.
 * Brotli does not promise that quality 11 is smaller than a lower quality: on
 * hexadecimal text (hashes) it is up to about 8 % larger than quality 5. So the
 * bound keeps a margin of 25 %: a page is skipped only when its size at
 * quality 5 is at most 80 % of the budget. `budgets.spec.ts` checks the margin
 * on invented pages of several kinds of text.
 */
export const PAGE_SIZE_BOUND = {
    quality: 5,
    skipAtMost: (PAGE_BUDGET.htmlBrotli * 4) / 5
} as const

/** The measure of the note pages of a build against the HTML budget (R57). */
export interface PageBudgetReport {
    /** The pages above the budget, in the order of their file names. */
    oversized: OversizedPage[]
    /** The note pages of the build. */
    notePages: number
    /** The pages that the cheap bound could not settle: measured with Brotli at quality 11. */
    measured: number
}

/**
 * The size of these bytes with Brotli at a quality, off the main thread. Not
 * `brotliSize()`: the report of the HTML budget and the check of a note page
 * compress many pages at once on the thread pool, each page once, so nothing
 * to remember.
 */
function brotliSizeAt(bytes: Uint8Array, quality: number): Promise<number> {
    return new Promise((resolve, reject) => {
        brotliCompress(
            bytes,
            { params: { [constants.BROTLI_PARAM_QUALITY]: quality } },
            (error, out) => {
                if (error === null) resolve(out.byteLength)
                else reject(error)
            }
        )
    })
}

/**
 * The note pages of a build whose HTML is above its budget with Brotli (R57),
 * with the numbers of `brotliSize()`. A real note can be larger than the
 * budget: `bun run budgets:pages` names it in a warning and does not fail.
 * Only a page of more raw bytes than the budget is compressed, first at the
 * quality of the cheap bound (`PAGE_SIZE_BOUND`), then at quality 11 when the
 * bound cannot settle it. The pages are compressed on every core: the
 * asynchronous compression of Bun and Node runs on their thread pool.
 */
export async function pageBudgetReport(dist: string): Promise<PageBudgetReport> {
    const folder = join(dist, '-', 'note')
    let names: string[]
    try {
        names = await readdir(folder)
    } catch {
        return { oversized: [], notePages: 0, measured: 0 }
    }
    const files = names.filter((file) => file.endsWith('.html')).sort()
    const found: (OversizedPage | undefined)[] = []
    let measured = 0
    let next = 0
    const work = async (): Promise<void> => {
        while (next < files.length) {
            const index = next
            next += 1
            const name = files[index] ?? ''
            const bytes = new Uint8Array(await readFile(join(folder, name)))
            if (bytes.byteLength <= PAGE_BUDGET.htmlBrotli) continue
            if ((await brotliSizeAt(bytes, PAGE_SIZE_BOUND.quality)) <= PAGE_SIZE_BOUND.skipAtMost)
                continue
            measured += 1
            const size = await brotliSizeAt(bytes, 11)
            if (size <= PAGE_BUDGET.htmlBrotli) continue
            const canonical = /<link rel="canonical" href="([^"]+)"/u.exec(
                new TextDecoder().decode(bytes)
            )?.[1]
            found[index] = { page: canonical ?? name, bytes: size }
        }
    }
    await Promise.all(Array.from({ length: Math.max(1, availableParallelism()) }, work))
    return {
        oversized: found.filter((page) => page !== undefined),
        notePages: files.length,
        measured
    }
}

/** The note pages of a build whose HTML is above its budget with Brotli (`pageBudgetReport()`). */
export async function oversizedPages(dist: string): Promise<OversizedPage[]> {
    return (await pageBudgetReport(dist)).oversized
}

/** The warning of a note page above the HTML budget (R57). */
export function pageBudgetWarning(page: OversizedPage): string {
    return `the note page ${page.page} has ${String(page.bytes)} bytes of HTML with Brotli, above the budget of ${String(PAGE_BUDGET.htmlBrotli)} (R57)`
}

/** One run of Lighthouse, as the budgets read it. */
export interface TimeRun {
    /** Largest Contentful Paint, in milliseconds. */
    lcp: number
    /** Total Blocking Time, in milliseconds. */
    tbt: number
    /** Cumulative Layout Shift. */
    cls: number
}

/** The verdict on the times of a page. */
export interface TimeVerdict {
    /** `again`: a time is above its budget, run five more and judge their median. */
    verdict: 'pass' | 'again' | 'fail'
    failures: string[]
}

/**
 * Judges the times of a page (R57): the median of the first runs, and of the
 * second runs when the first median of a time failed. A layout shift above
 * its budget fails at once.
 */
export function judgeTimes(
    budget: TimeBudget,
    first: readonly TimeRun[],
    second?: readonly TimeRun[]
): TimeVerdict {
    if (first.length === 0 || second?.length === 0) {
        throw new Error('the times of a page cannot be judged with no run')
    }
    const cls = median(first.map((run) => run.cls))
    if (cls > budget.cls) {
        return {
            verdict: 'fail',
            failures: [`CLS: median ${String(cls)}, the budget is ${String(budget.cls)}`]
        }
    }
    const times = (runs: readonly TimeRun[]): string[] => {
        const failures: string[] = []
        const lcp = median(runs.map((run) => run.lcp))
        const tbt = median(runs.map((run) => run.tbt))
        if (lcp > budget.lcp) {
            failures.push(
                `LCP: median ${String(Math.round(lcp))} ms, the budget is ${String(budget.lcp)} ms`
            )
        }
        if (tbt > budget.tbt) {
            failures.push(
                `TBT: median ${String(Math.round(tbt))} ms, the budget is ${String(budget.tbt)} ms`
            )
        }
        return failures
    }
    const firstFailures = times(first)
    if (firstFailures.length === 0) {
        return { verdict: 'pass', failures: [] }
    }
    if (second === undefined) {
        return { verdict: 'again', failures: firstFailures }
    }
    const secondCls = median(second.map((run) => run.cls))
    const secondFailures = [
        ...(secondCls > budget.cls
            ? [`CLS: median ${String(secondCls)}, the budget is ${String(budget.cls)}`]
            : []),
        ...times(second)
    ]
    return secondFailures.length === 0
        ? { verdict: 'pass', failures: [] }
        : { verdict: 'fail', failures: secondFailures }
}

/** The median of the values. */
function median(values: readonly number[]): number {
    const sorted = [...values].sort((one, two) => one - two)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 === 1
        ? (sorted[middle] ?? Number.NaN)
        : ((sorted[middle - 1] ?? Number.NaN) + (sorted[middle] ?? Number.NaN)) / 2
}

/**
 * The budget of the first request of a new instance of the Worker of the host
 * (issue 121, PERF-29, decision of the author R94): the resolver map adds at
 * most `added` milliseconds at the 95th percentile to the time to the first
 * byte of the first request of a new instance, against a Worker with no map
 * (the floor) measured in the same run, from the same client, with a new
 * connection per request. The host and the network are in both times, so the
 * difference is what the map costs. Fewer first requests than `requests` on
 * either side give no verdict.
 */
export const FIRST_REQUEST_BUDGET = { percentile: 95, added: 60, requests: 20 } as const

/** The times of the first requests of one side, in milliseconds (nearest rank). */
export interface FirstRequestTimes {
    count: number
    p50: number
    p95: number
    max: number
}

/** The verdict on the first requests of new instances of a host, against the floor. */
export interface FirstRequestVerdict {
    /** `too few`: fewer first requests than the budget needs on one side. */
    verdict: 'pass' | 'fail' | 'too few'
    host: FirstRequestTimes
    floor: FirstRequestTimes
    /** What the map adds at the 95th percentile, in milliseconds: the host less the floor. */
    added: number
    failures: string[]
}

/** The value at a percentile of sorted values, by the nearest rank. */
export function percentileOf(sorted: readonly number[], percentile: number): number {
    const rank = Math.max(1, Math.ceil((percentile / 100) * sorted.length))
    return sorted[rank - 1] ?? Number.NaN
}

/** The times of some first requests, in milliseconds. */
export function firstRequestTimes(times: readonly number[]): FirstRequestTimes {
    const sorted = [...times].sort((one, two) => one - two)
    return {
        count: sorted.length,
        p50: percentileOf(sorted, 50),
        p95: percentileOf(sorted, FIRST_REQUEST_BUDGET.percentile),
        max: sorted.at(-1) ?? Number.NaN
    }
}

/**
 * Judges the times to the first byte of first requests of new instances of a
 * host against those of the floor, in milliseconds (`FIRST_REQUEST_BUDGET`).
 */
export function judgeFirstRequests(
    host: readonly number[],
    floor: readonly number[]
): FirstRequestVerdict {
    const facts = { host: firstRequestTimes(host), floor: firstRequestTimes(floor) }
    const added = Math.round((facts.host.p95 - facts.floor.p95) * 1000) / 1000
    const few = (
        [
            ['the host', facts.host.count],
            ['the floor', facts.floor.count]
        ] as const
    ).filter(([, count]) => count < FIRST_REQUEST_BUDGET.requests)
    if (few.length > 0) {
        return {
            verdict: 'too few',
            ...facts,
            added,
            failures: few.map(
                ([side, count]) =>
                    `${String(count)} first requests of an instance on ${side}, the budget needs ${String(FIRST_REQUEST_BUDGET.requests)}`
            )
        }
    }
    const round = (value: number): string => String(Math.round(value))
    return added > FIRST_REQUEST_BUDGET.added
        ? {
              verdict: 'fail',
              ...facts,
              added,
              failures: [
                  `first request of an instance: the map adds ${round(added)} ms at p95 (${round(facts.host.p95)} ms against ${round(facts.floor.p95)} ms with no map), the budget is ${String(FIRST_REQUEST_BUDGET.added)} ms`
              ]
          }
        : { verdict: 'pass', ...facts, added, failures: [] }
}
