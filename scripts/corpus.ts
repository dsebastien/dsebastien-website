// The generator of an invented corpus of full size (issue 18).
//
// It makes a vault of the size and the shape of the public notes of the
// author, from invented words only. Prototypes and budget tests run on it
// without any real note. The same seed gives the same corpus, byte for byte:
// nothing here reads the clock or a random source of the system.
//
// The numbers come from `documentation/research/2026-11-17-current-state.md`
// (sections 1.3, 1.4 and 1.4b). They are public counts, not content.

/** What the caller chooses. */
export interface CorpusOptions {
    /** The same seed gives the same corpus. */
    seed: number
    /** The number of notes. The default is the size of the public notes. */
    notes?: number
    /**
     * The shape of the text of the notes (issue 275): without it, the text
     * has the shape of the research. With it, the length of each note and the
     * spread of its words copy the profile of a full-text index.
     */
    text?: TextShape
}

/**
 * The shape of the text of the notes: the numbers of the profile of a
 * full-text index (`search-profile.ts`) that the text copies.
 */
export interface TextShape {
    /** The pages of the index: the shares of the pages below count from it. */
    readonly pages: number
    /** The words of the index. */
    readonly words: number
    /** The words of a page, at each share of `PROFILE_SHARES`. */
    readonly wordsPerPage: readonly number[]
    /** The headings of a page with an id (the anchors of its fragment), at each share. */
    readonly anchorsPerPage: readonly number[]
    /**
     * The most frequent words: their pages, their occurrences in a page that
     * has them, and 1 for a word of 4 letters or more.
     */
    readonly frequentWords: readonly (readonly [number, number, number])[]
    /** The pages of the word of some ranks after them, up to the last word. */
    readonly wordSpread: readonly (readonly [number, number])[]
}

/** One file of the corpus. */
export interface CorpusFile {
    /** Relative to the root of the vault, with `/` as the separator. */
    path: string
    bytes: Uint8Array
}

/** The shares of the quantiles of a text shape and of a search profile (`search-profile.ts`). */
export const PROFILE_SHARES = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 1] as const

/** The number of public notes that the research counted. */
export const DEFAULT_NOTES = 20_735

/** A note type: its tag, its folder and its share of the corpus. */
interface NoteType {
    tag: string
    folder: string
    weight: number
    media: boolean
}

// The shares follow the main type tags of the research. The folders are
// invented, and some hold a dot, as most folders of the public notes do.
const NOTE_TYPES: readonly NoteType[] = [
    { tag: 'movie', folder: '20 Library/20.01 Films', weight: 4890, media: true },
    { tag: 'note', folder: '10 Notes/10.01 Ideas', weight: 3839, media: false },
    { tag: 'quote', folder: '20 Library/20.05 Quotes', weight: 2475, media: false },
    { tag: 'board-game', folder: '20 Library/20.02 Board games', weight: 2375, media: true },
    { tag: 'video-game', folder: '20 Library/20.03 Video games', weight: 2029, media: true },
    { tag: 'person', folder: '30 People', weight: 1024, media: false },
    { tag: 'tv-show', folder: '20 Library/20.04 Shows', weight: 716, media: true },
    { tag: 'article', folder: '40 Writing/40.01 Articles', weight: 351, media: false },
    { tag: 'book', folder: '20 Library/20.06 Books', weight: 273, media: true },
    { tag: 'map', folder: '10 Notes/10.02 Maps', weight: 271, media: false },
    { tag: 'newsletter', folder: '40 Writing/40.02 Newsletters', weight: 231, media: false },
    { tag: 'song', folder: '20 Library/20.07 Songs', weight: 191, media: false }
]

/** The name patterns of research 1.4b, with the share of the notes that have each. */
const NAME_PATTERNS = [
    { name: 'dot', share: 1488 / 20735 },
    { name: 'extension', share: 13 / 20735 },
    { name: 'apostrophe', share: 1501 / 20735 },
    { name: 'non-ascii', share: 1221 / 20735 },
    { name: 'ampersand', share: 175 / 20735 },
    { name: 'plus', share: 14 / 20735 },
    { name: 'percent', share: 9 / 20735 }
] as const

type NamePattern = (typeof NAME_PATTERNS)[number]['name']

// No `z`: with it, the syllables spell a word that nobody wants in a title.
const CONSONANTS = ['b', 'd', 'f', 'g', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v']
const VOWELS = ['a', 'e', 'i', 'o', 'u']
const ACCENTS: Record<string, string> = { a: 'à', e: 'é', i: 'ï', o: 'ø', u: 'ü' }
const EXTENSIONS = ['js', 'ts', 'io', 'net', 'ai']
const TOPICS = [
    'soil',
    'water',
    'light',
    'seeds',
    'tools',
    'frost',
    'bees',
    'paths',
    'walls',
    'time'
]

/** A small random generator with a seed (mulberry32). The same seed gives the same numbers. */
class Random {
    private state: number

    constructor(seed: number) {
        if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
            throw new Error('the seed must be a whole number from 0 to 4294967295')
        }
        this.state = seed
    }

    /** A number from 0 (included) to 1 (excluded). */
    next(): number {
        this.state = (this.state + 0x6d2b79f5) >>> 0
        let value = this.state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }

    /** A whole number from `min` to `max`, both included. */
    between(min: number, max: number): number {
        return min + Math.floor(this.next() * (max - min + 1))
    }

    chance(share: number): boolean {
        return this.next() < share
    }

    pick<T>(items: readonly T[]): T {
        const item = items[Math.floor(this.next() * items.length)]
        if (item === undefined) {
            throw new Error('cannot pick from an empty list')
        }
        return item
    }
}

function word(random: Random): string {
    let text = ''
    for (let syllable = random.between(2, 3); syllable > 0; syllable -= 1) {
        text += random.pick(CONSONANTS) + random.pick(VOWELS)
    }
    return text
}

/** A word of syllables only, of `count` syllables. */
function syllables(random: Random, count: number): string {
    let text = ''
    for (let syllable = count; syllable > 0; syllable -= 1) {
        text += random.pick(CONSONANTS) + random.pick(VOWELS)
    }
    return text
}

function capital(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1)
}

function words(random: Random, count: number): string {
    return Array.from({ length: count }, () => word(random)).join(' ')
}

function sentence(random: Random): string {
    return `${capital(words(random, random.between(12, 30)))}.`
}

/** A date and a time without a time zone, from a number of minutes after the start of 2024. */
function dateTime(minutes: number): string {
    return new Date(Date.UTC(2024, 0, 1) + minutes * 60_000).toISOString().slice(0, 16)
}

/** A note before its text is written: what the other notes need to link to it. */
interface Outline {
    type: NoteType
    name: string
    path: string
    aliases: string[]
    heading: string
    /** A media note without a text of the author. It has no heading of its own. */
    stub: boolean
}

function pickType(random: Random): NoteType {
    const total = NOTE_TYPES.reduce((sum, type) => sum + type.weight, 0)
    let rest = random.next() * total
    for (const type of NOTE_TYPES) {
        rest -= type.weight
        if (rest < 0) {
            return type
        }
    }
    return random.pick(NOTE_TYPES)
}

/** Writes a name in one of the patterns that are hard in a URL or in a file system. */
function patterned(random: Random, pattern: NamePattern, base: string): string {
    switch (pattern) {
        case 'dot':
            return `${base} v${String(random.between(1, 9))}.${String(random.between(0, 9))}`
        case 'extension':
            return `${capital(word(random))}.${random.pick(EXTENSIONS)}`
        case 'apostrophe':
            return `${capital(word(random))}'s ${base.toLowerCase()}`
        case 'non-ascii':
            return base.replace(/[aeiou]/, (vowel) => ACCENTS[vowel] ?? vowel)
        case 'ampersand':
            return `${base} & ${word(random)}`
        case 'plus':
            return `${base} + ${word(random)}`
        case 'percent':
            return `${String(random.between(1, 100))}% ${base.toLowerCase()}`
    }
}

function makeOutlines(random: Random, count: number): Outline[] {
    const outlines: Outline[] = []
    // No two notes share a file name, also when letter case is ignored: the
    // public notes have none, and Windows cannot hold two such files.
    const taken = new Set<string>()
    const sharedAliases: string[] = []

    for (let index = 0; index < count; index += 1) {
        const type = pickType(random)
        // The first notes get one pattern each, so that a small corpus has
        // them all. The others get a pattern by its share.
        const forced = NAME_PATTERNS[index]?.name
        const pattern =
            forced ?? NAME_PATTERNS.find((candidate) => random.chance(candidate.share))?.name

        let name: string
        do {
            const base = capital(words(random, random.between(1, 4)))
            name = pattern === undefined ? base : patterned(random, pattern, base)
            if (type.tag === 'movie' && pattern !== 'extension') {
                name += ` (${String(random.between(1950, 2030))})`
            }
        } while (taken.has(name.toLowerCase()))
        taken.add(name.toLowerCase())

        // About one note in four has aliases (research 1.4).
        const aliases: string[] = []
        if (index === 7 || random.chance(0.26)) {
            aliases.push(capital(words(random, random.between(2, 3))))
        }
        // An alias that more than one note carries.
        if (index === 8 || index === 9) {
            aliases.push('Shared alias')
        } else if (sharedAliases.length > 0 && random.chance(0.007)) {
            aliases.push(random.pick(sharedAliases))
        } else if (aliases.length > 0 && random.chance(0.02)) {
            sharedAliases.push(aliases[0] ?? '')
        }
        // An alias that is the file name of another note.
        const earlier = outlines[random.between(0, Math.max(0, index - 1))]
        if (earlier !== undefined && (index === 10 || random.chance(0.001))) {
            aliases.push(earlier.name)
        }

        outlines.push({
            type,
            name,
            path: `${type.folder}/${name}.md`,
            aliases: aliases.filter((alias) => alias !== ''),
            heading: capital(word(random)),
            // Four media notes in ten are stubs.
            stub: type.media && random.chance(0.4)
        })
    }
    return outlines
}

/** A link to another note, in one of the forms that the public notes use. */
function link(random: Random, target: Outline): string {
    const form = random.next()
    if (form < 0.85) {
        return `[[${target.name}]]`
    }
    if (form < 0.95) {
        return `[[${target.name}|${word(random)}]]`
    }
    // About one note in a hundred links to a heading (research 1.4). A stub
    // has no heading to link to.
    if (form < 0.9518 && !target.stub) {
        return `[[${target.name}#${target.heading}]]`
    }
    return `[[${target.path.replace(/\.md$/, '')}]]`
}

/** The Adler-32 checksum of the zlib format. */
function adler32(data: Uint8Array): number {
    let low = 1
    let high = 0
    for (const byte of data) {
        low = (low + byte) % 65_521
        high = (high + low) % 65_521
    }
    return ((high << 16) | low) >>> 0
}

/**
 * The bytes in the zlib format, stored and not compressed. The compressed
 * bytes of a library can change with its version. These cannot.
 */
function zlibStored(data: Uint8Array): Uint8Array {
    const out = new Uint8Array(2 + 5 + data.length + 4)
    const view = new DataView(out.buffer)
    out.set([0x78, 0x01, 0x01])
    view.setUint16(3, data.length, true)
    view.setUint16(5, ~data.length & 0xffff, true)
    out.set(data, 7)
    view.setUint32(7 + data.length, adler32(data))
    return out
}

/** A valid PNG image of 8 by 8 pixels in one color. Each color gives other bytes. */
function png(red: number, green: number, blue: number): Uint8Array {
    const size = 8
    const row = [0, ...Array.from({ length: size }, () => [red, green, blue]).flat()]
    const pixels = Uint8Array.from(Array.from({ length: size }, () => row).flat())

    const chunk = (type: string, data: Uint8Array): Uint8Array => {
        const body = new Uint8Array(4 + data.length)
        body.set(new TextEncoder().encode(type))
        body.set(data, 4)
        const out = new Uint8Array(12 + data.length)
        const view = new DataView(out.buffer)
        view.setUint32(0, data.length)
        out.set(body, 4)
        view.setUint32(8 + data.length, Bun.hash.crc32(body))
        return out
    }

    const header = new Uint8Array(13)
    const headerView = new DataView(header.buffer)
    headerView.setUint32(0, size)
    headerView.setUint32(4, size)
    header.set([8, 2, 0, 0, 0], 8)

    const parts = [
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', zlibStored(pixels)),
        chunk('IEND', new Uint8Array(0))
    ]
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) {
        out.set(part, offset)
        offset += part.length
    }
    return out
}

function properties(random: Random, outline: Outline, cover: string | undefined): string[] {
    const created = random.between(0, 900_000)
    const lines = ['---', 'tags:', `  - type/${outline.type.tag}`]
    if (random.chance(0.4)) {
        lines.push(`  - topic/${random.pick(TOPICS)}`)
    }
    if (outline.aliases.length > 0) {
        lines.push('aliases:', ...outline.aliases.map((alias) => `  - ${alias}`))
    }
    if (random.chance(0.13)) {
        lines.push(`description: ${sentence(random)}`)
    }
    if (outline.type.media) {
        const rated = random.chance(0.6)
        lines.push(`status: ${rated ? 'Done' : 'To do'}`)
        lines.push(rated ? `rating: ${String(random.between(1, 5))}` : 'rating:')
        lines.push(`release_date: ${dateTime(random.between(-30_000_000, 0)).slice(0, 10)}`)
        if (cover !== undefined) {
            lines.push(`cover: "[[${cover}]]"`)
        }
        // A media note of the public notes carries about 60 properties, most
        // of them empty (research 1.4).
        for (let field = 1; field <= 45; field += 1) {
            lines.push(`${word(random)}_${String(field).padStart(2, '0')}:`)
        }
    }
    if (outline.type.tag === 'person') {
        lines.push(
            `date_of_birth: ${dateTime(random.between(-50_000_000, -10_000_000)).slice(0, 10)}`
        )
        lines.push(`location: ${capital(word(random))}`)
    }
    lines.push(`created: ${dateTime(created)}`)
    lines.push(`updated: ${dateTime(created + random.between(0, 200_000))}`)
    lines.push('---')
    return lines
}

function body(
    random: Random,
    outline: Outline,
    outlines: readonly Outline[],
    image: string | undefined
): string[] {
    const lines = ['', `# ${outline.name}`, '']
    // Half of the public notes hold a Meta Bind button (research 1.4).
    if (random.chance(0.5)) {
        lines.push('`BUTTON[edit-note]`', '')
    }
    if (image !== undefined) {
        lines.push(`![[${image}|300]]`, '')
    }
    // A stub has no text of the author.
    if (outline.stub) {
        lines.push('## Notes', '')
        return lines
    }

    // The length of the text and the number of links are tuned to the totals
    // of the research: about 71 MB of notes and about 155,000 links.
    const others = outlines.length > 1
    for (let paragraph = random.between(3, 9); paragraph > 0; paragraph -= 1) {
        const sentences = Array.from({ length: random.between(2, 6) }, () => sentence(random))
        if (others && random.chance(0.6)) {
            sentences.push(`${capital(word(random))} ${link(random, random.pick(outlines))}.`)
        }
        lines.push(sentences.join(' '), '')
    }

    lines.push(`## ${outline.heading}`, '', sentence(random), '')
    if (others) {
        for (let item = random.between(2, 8); item > 0; item -= 1) {
            lines.push(`- ${link(random, random.pick(outlines))}`)
        }
        lines.push('')
    }
    // The shares below are a little above the shares of the research,
    // because the stubs have none of these.
    if (random.chance(0.17)) {
        lines.push('| Name | Value |', '| ---- | ----- |')
        for (let row = random.between(2, 5); row > 0; row -= 1) {
            lines.push(`| ${word(random)} | ${String(random.between(1, 999))} |`)
        }
        lines.push('')
    }
    if (others && random.chance(0.17)) {
        const query = `LIST FROM #topic/${random.pick(TOPICS)} SORT file.name ASC`
        lines.push(`<!-- QueryToSerialize: ${query} -->`, `<!-- SerializedQuery: ${query} -->`)
        for (let row = random.between(2, 8); row > 0; row -= 1) {
            lines.push(`- [[${random.pick(outlines).name}]]`)
        }
        lines.push('<!-- SerializedQuery END -->', '')
    }
    if (random.chance(0.04)) {
        lines.push('```text', words(random, 6), '```', '')
    }
    if (random.chance(0.003)) {
        lines.push(`> [!note] ${capital(word(random))}`, `> ${sentence(random)}`, '')
    }
    if (random.chance(0.001)) {
        lines.push(`%% ${sentence(random)} %%`, '')
    }
    return lines
}

/**
 * The value of a spread of quantiles (at `PROFILE_SHARES`) at a share: between
 * its two points, on the scale of the logarithm of 1 + the value.
 */
function quantileAt(values: readonly number[], share: number): number {
    for (let point = 1; point < PROFILE_SHARES.length; point += 1) {
        const low = PROFILE_SHARES[point - 1] ?? 0
        const high = PROFILE_SHARES[point] ?? 1
        if (share <= high) {
            const from = Math.log(1 + (values[point - 1] ?? 0))
            const to = Math.log(1 + (values[point] ?? 0))
            return Math.exp(from + ((to - from) * (share - low)) / (high - low)) - 1
        }
    }
    return values.at(-1) ?? 0
}

/**
 * The spread of the density of a frequent word between the pages that have
 * it: a Pareto law of this index. A few pages hold the word often and rank
 * first for it, as on the live site, where the first hits of a frequent word
 * are heavier than most fragments (issue 275).
 */
const DENSITY_INDEX = 1.5
const DENSITY_MEAN = 1 - 1 / DENSITY_INDEX
/** The largest share of a page that one frequent word takes. */
const DENSEST = 0.05

/** The lengths of the pages that the draw chances of the words are computed on. */
const SAMPLED_PAGES = 64
/** The draw chances of the grid that the draw chance of each word is taken from. */
const CHANCE_STEPS = 600

/** The words of a text of a shape, and how a note draws them. */
class TextModel {
    /** The words by rank: the frequent words first, then the others. */
    private readonly vocabulary: string[] = []
    /** The draws of the other words: the sum of their weights up to each. */
    private readonly upTo: Float64Array
    /** The words of a page on average. */
    private readonly meanLength: number

    constructor(
        private readonly shape: TextShape,
        random: Random
    ) {
        if (
            shape.wordsPerPage.length !== PROFILE_SHARES.length ||
            shape.anchorsPerPage.length !== PROFILE_SHARES.length
        ) {
            throw new Error(
                'the words and the anchors per page of a text shape need one value per share'
            )
        }
        const taken = new Set<string>()
        const fresh = (make: () => string): string => {
            let text = make()
            while (taken.has(text)) text = make()
            taken.add(text)
            return text
        }
        // A frequent word of 4 letters or more has 2 or 3 syllables; a short
        // one has 1, as the short words of a text, which a first search skips.
        for (const [, , long] of shape.frequentWords) {
            this.vocabulary.push(
                fresh(() => syllables(random, long === 1 ? random.between(2, 3) : 1))
            )
        }
        let sum = 0
        const steps = 10_000
        for (let step = 0; step < steps; step += 1) {
            sum += quantileAt(shape.wordsPerPage, (step + 0.5) / steps)
        }
        this.meanLength = sum / steps
        const first = shape.frequentWords.length
        const last = Math.max(first + 1, shape.words)
        const lastFrequent = shape.frequentWords.at(-1)?.[0] ?? 1
        // The pages of the other words, between the points of the spread in log space.
        const points: (readonly [number, number])[] = [
            [Math.max(1, first), lastFrequent],
            ...shape.wordSpread.filter(([rank]) => rank > first && rank < last),
            [last, 1]
        ].map(([rank, pages]) => [Math.log(rank), Math.log(Math.max(1, pages))])
        // A page of n other words holds a word of draw chance q with the chance
        // 1 - e^(-q n). The draw chance of each word is the one that puts it in
        // its share of the pages, over the lengths of the pages of the shape.
        const others = Array.from({ length: SAMPLED_PAGES }, (_, page) => {
            const length = quantileAt(shape.wordsPerPage, (page + 0.5) / SAMPLED_PAGES)
            return Math.max(0, length - this.frequentTokens(length))
        })
        const grid = Array.from({ length: CHANCE_STEPS + 1 }, (_, step) => {
            const chance = Math.pow(10, -10 + (10 * step) / CHANCE_STEPS)
            const share =
                others.reduce((total, count) => total + 1 - Math.exp(-chance * count), 0) /
                SAMPLED_PAGES
            return [chance, share] as const
        })
        this.upTo = new Float64Array(last - first)
        let total = 0
        let segment = 0
        let step = 0
        for (let rank = first + 1; rank <= last; rank += 1) {
            this.vocabulary.push(fresh(() => syllables(random, random.between(2, 4))))
            const place = Math.log(rank)
            while (segment < points.length - 2 && place > (points[segment + 1]?.[0] ?? place)) {
                segment += 1
            }
            const [fromRank, fromPages] = points[segment] ?? [place, 0]
            const [toRank, toPages] = points[segment + 1] ?? [place, 0]
            const along = toRank === fromRank ? 0 : (place - fromRank) / (toRank - fromRank)
            const share = Math.exp(fromPages + (toPages - fromPages) * along) / shape.pages
            // The shares fall with the rank, so the search on the grid goes back only.
            while (step > 0 && (grid[step - 1]?.[1] ?? 0) >= share) step -= 1
            while (step < CHANCE_STEPS && (grid[step]?.[1] ?? 1) < share) step += 1
            total += grid[step]?.[0] ?? 0
            this.upTo[rank - first - 1] = total
        }
    }

    /** The occurrences of the frequent words in a page of `length` words, on average. */
    private frequentTokens(length: number): number {
        return this.shape.frequentWords.reduce(
            (total, [pages, occurrences]) =>
                total + this.occurrences(occurrences, length) * (pages / this.shape.pages),
            0
        )
    }

    /** The occurrences of a frequent word in a page of `length` words that has it, on average. */
    private occurrences(occurrences: number, length: number): number {
        return 1 + (Math.max(0, occurrences - 1) * length) / this.meanLength
    }

    /** A number of occurrences of the mean `mean`, as a whole number. */
    private count(random: Random, mean: number): number {
        const whole = Math.floor(mean)
        return whole + (random.chance(mean - whole) ? 1 : 0)
    }

    /**
     * One of the words after the frequent ones: a new draw by the draw chances,
     * or, for the part of the words that the draw chances leave, a word that
     * the page has already.
     */
    private other(random: Random, page: readonly string[]): string {
        const total = this.upTo[this.upTo.length - 1] ?? 0
        const repeat = page[Math.floor(random.next() * page.length)]
        if (repeat !== undefined && !random.chance(total)) return repeat
        const target = random.next() * total
        let low = 0
        let high = this.upTo.length - 1
        while (low < high) {
            const middle = (low + high) >> 1
            if ((this.upTo[middle] ?? 0) < target) low = middle + 1
            else high = middle
        }
        return this.vocabulary[this.shape.frequentWords.length + low] ?? 'ba'
    }

    /**
     * The words of a page of `length` words, in sentences: each frequent word
     * in its share of the pages, more often in a long page, and the other
     * words drawn by their pages.
     */
    text(random: Random, length: number, headings: number): string[] {
        const tokens: string[] = []
        for (const [rank, [pages, occurrences]] of this.shape.frequentWords.entries()) {
            if (!random.chance(pages / this.shape.pages)) continue
            const text = this.vocabulary[rank] ?? 'ba'
            // The density of the word in this page: a Pareto law of mean 1.
            const density = Math.pow(1 - random.next(), -1 / DENSITY_INDEX) * DENSITY_MEAN
            // A word is never more than a share of its page.
            const extra = Math.min(
                (this.occurrences(occurrences, length) - 1) * density,
                Math.max(0, length) * DENSEST
            )
            const count = 1 + this.count(random, extra)
            for (let left = count; left > 0; left -= 1) tokens.push(text)
        }
        const others: string[] = []
        while (tokens.length + others.length < length) others.push(this.other(random, others))
        tokens.push(...others)
        for (let index = tokens.length - 1; index > 0; index -= 1) {
            const other = random.between(0, index)
            const kept = tokens[index] ?? ''
            tokens[index] = tokens[other] ?? ''
            tokens[other] = kept
        }
        const paragraphs: string[] = []
        let sentences: string[] = []
        for (let start = 0; start < tokens.length;) {
            const end = Math.min(tokens.length, start + random.between(8, 20))
            sentences.push(`${capital(tokens.slice(start, end).join(' '))}.`)
            start = end
            if (sentences.length >= random.between(3, 6) || start >= tokens.length) {
                paragraphs.push(sentences.join(' '))
                sentences = []
            }
        }
        // The headings go between the paragraphs, at even steps; the headings
        // that have no paragraph after them go at the end.
        const lines: string[] = []
        const every = Math.max(1, paragraphs.length / Math.max(1, headings))
        let next = 0
        for (const [index, paragraph] of paragraphs.entries()) {
            while (next < headings && index >= Math.floor(next * every)) {
                lines.push(`## ${this.heading(random)}`, '')
                next += 1
            }
            lines.push(paragraph, '')
        }
        for (; next < headings; next += 1) lines.push(`## ${this.heading(random)}`, '')
        return lines
    }

    /** A heading: one to three of the other words. */
    private heading(random: Random): string {
        const words = Array.from({ length: random.between(1, 3) }, () => this.other(random, []))
        return capital(words.join(' '))
    }

    /** The words of a page, drawn from the spread of the shape. */
    length(random: Random): number {
        return Math.max(1, Math.round(quantileAt(this.shape.wordsPerPage, random.next())))
    }

    /** The headings of a page, drawn from the spread of the shape. */
    headings(random: Random): number {
        return Math.round(quantileAt(this.shape.anchorsPerPage, random.next()))
    }
}

/**
 * The text of a note of a text shape: its embed, then the words and the
 * headings of the shape. The title is the heading of the page, so the text
 * has no heading of its own for it.
 */
function shapedBody(
    random: Random,
    outline: Outline,
    model: TextModel,
    image: string | undefined
): string[] {
    // The page holds the title and the label of its type too, and the words of the headings (2 on
    // average).
    const others = outline.name.split(/\s+/u).length + 2
    const headings = model.headings(random)
    const embed = image === undefined ? [] : [`![[${image}|300]]`, '']
    const length = model.length(random) - others - 2 * headings
    return ['', ...embed, ...model.text(random, length, headings)]
}

/**
 * Generates the files of an invented vault: the notes, and one small image for
 * each note that embeds a cover.
 *
 * The same options give the same files in the same order, byte for byte.
 */
export function* generateCorpus(options: CorpusOptions): Generator<CorpusFile> {
    const count = options.notes ?? DEFAULT_NOTES
    if (!Number.isSafeInteger(count) || count < 1) {
        throw new Error('the number of notes must be a whole number above zero')
    }
    const random = new Random(options.seed)
    const outlines = makeOutlines(random, count)
    // The text of a shape draws from a generator of its own, so that the rest
    // of the corpus stays the same.
    const textRandom = new Random((options.seed + 0x9e3779b9) >>> 0)
    const model = options.text === undefined ? undefined : new TextModel(options.text, textRandom)
    const encoder = new TextEncoder()

    for (const [index, outline] of outlines.entries()) {
        // More than half of the public notes embed an image (research 1.4):
        // every media note has a cover, and a few other notes have a picture.
        const prefix = outline.type.media ? 'cover' : 'image'
        const image =
            outline.type.media || random.chance(0.04)
                ? `${prefix}-${String(index).padStart(6, '0')}.png`
                : undefined
        if (image !== undefined) {
            yield {
                path: `Attachments/${image}`,
                bytes: png(random.between(0, 255), random.between(0, 255), random.between(0, 255))
            }
        }
        const cover = outline.type.media ? image : undefined
        const lines = [
            ...properties(random, outline, cover),
            // The text of a shape replaces the text of the research, which still
            // draws its numbers, so that the rest of the corpus stays the same.
            ...((plain) =>
                model === undefined ? plain : shapedBody(textRandom, outline, model, image))(
                body(random, outline, outlines, image)
            )
        ]
        yield { path: outline.path, bytes: encoder.encode(`${lines.join('\n').trimEnd()}\n`) }
    }
}
