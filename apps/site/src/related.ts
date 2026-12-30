import { compareEachCodePoint as compareCodePoints } from '../../plugin/src/publishing/order.ts'
import { PART_OF_ON_PAGE } from './note-lead.ts'

// The related notes of a note page (PAGE-10, D26, issue 13, R116): the
// published notes that a reader of a note may want to read next, each with
// the reason why it is there. Computed at the build for every published note,
// from the link index and the tags of the build.
//
// The signals, each a sum of weights:
// - direct links: a note that links here, or that the note links to, counts
//   the direct weight for each direction;
// - shared tags: each tag that both notes carry counts by its rarity,
//   ln(N / notes of the tag), so a tag on almost every note counts almost
//   nothing;
// - co-citation: two notes that the same note links to; each such note counts
//   by its rarity too, ln(N / notes that it links to), so a map of content
//   with hundreds of links counts little;
// - its mirror: two notes that link to the same note, each such note counted
//   by ln(N / notes that link to it).
// A tag or a note shared by more than `SHARED_LIMIT` notes counts nothing: its
// weight is small, and its pairs would cost a pass over almost every pair of
// notes. N is the number of published notes, and the direct weight is
// 1 + ln(N), more than any one shared tag or note can weigh.
//
// A direct link gives the label of a note, else its strongest signal; a tag
// names the label only when both notes write it (a parent level keeps its
// weight, and gives the label "Similar tags"). The list keeps a floor: the
// best note of each label that has one gets a place, then the highest totals
// fill the rest. A stub (fewer than
// `STUB_WORDS` words of its own text) is never a related note, nor is the note
// itself or a note that is not published. Ties go by the vault paths in the
// order of their code points, so two builds give the same list.
//
// "Read next" (issue 299, R213) is the strongest of all the notes that may be
// next, with a place in the list or not. Two notes as strong as each other give
// none: the order of their paths is no reason to read one of them. The list of
// the page then leaves it out, with the maps of content that "Part of" names,
// and the next notes by their totals fill the free places. The next note of a
// collection (`collections.ts`, issue 304, R214) comes before the strongest
// one: then the strongest note is a note of the list as the others are.
//
// The indexes (the links of each note, the notes that link to it, the notes
// of each tag) are made one time; the list of a note visits only the notes
// that share something with it, with the sums in arrays by the number of a
// note, so a build of 20,000 notes makes no pass over every pair.

/** How many related notes a note page shows, at most. */
export const RELATED_ON_PAGE = 6

/** The notes that a page leaves out of the list, at most: "Read next" and the maps of "Part of". */
const LEFT_OUT = 1 + PART_OF_ON_PAGE

/**
 * Two totals as close as this, in proportion to them, are one total: a sum of
 * the same weights in another order can differ in its last bits.
 */
const SAME_TOTAL = 1e-9

/** A note with fewer words of its own text is a stub: it is never a related note. */
export const STUB_WORDS = 5

/** A tag or a note that more notes share than this counts nothing. */
export const SHARED_LIMIT = 1_000

/** A published note, as the related notes read it. */
export interface RelatedSource {
    readonly vaultPath: string
    /** The vault paths of the notes that it links to. */
    readonly links: readonly string[]
    /**
     * Its tags with their parent levels: the folded form of each, with the
     * form that the note writes.
     */
    readonly tags: ReadonlyMap<string, string>
    /** The folded forms of the tags that the note writes itself, without the parent levels. */
    readonly writtenTags: ReadonlySet<string>
    /** The number of words of its own text (R116), at least up to `STUB_WORDS`. */
    readonly words: number
    /** False for a note that "Read next" never names: a map of content, a folder note (R213). */
    readonly mayBeNext: boolean
}

/** The signals, by their labels, in the order of the floor. */
const SIGNALS = [
    'both-ways',
    'links-here',
    'linked-from-here',
    'linked-from-same',
    'links-to-same',
    'same-tag',
    'similar-tags'
] as const

/** Why a note is a related note: the signal of its label. */
export type RelatedSignal = (typeof SIGNALS)[number]

/** A related note of a note page. */
export interface RelatedNote {
    readonly vaultPath: string
    readonly signal: RelatedSignal
    /** The short label of the reason, as the page shows it. */
    readonly why: string
}

/** The note of "Read next": the strongest related note (R213), or the next one of a collection (R214). */
export interface NextNote extends Omit<RelatedNote, 'signal'> {
    readonly signal: RelatedSignal | 'collection'
}

/** The related notes as a note page shows them (R213). */
export interface RelatedOfPage {
    /** "Read next": none when no note may be next, or when two are the strongest and the note has no collection. */
    readonly next?: NextNote
    /** The list under it, strongest first. */
    readonly related: readonly RelatedNote[]
}

/** The families of weights, in the order of a tie of the label. */
const FAMILIES = ['direct', 'cited', 'citing', 'tags'] as const
type Family = (typeof FAMILIES)[number]

/** A note that may get a place, by its number: the order of its vault path. */
interface Scored {
    readonly id: number
    readonly total: number
    readonly signal: RelatedSignal
}

/** The order of the list: the highest total first, then the vault paths. */
function order(one: Scored, two: Scored): number {
    return two.total - one.total || one.id - two.id
}

/** The related notes of a note, with the notes that can take a free place of the list. */
interface Ranked {
    readonly next: RelatedNote | undefined
    readonly list: readonly RankedNote[]
    /** The strongest notes after the list: enough for `LEFT_OUT` free places. */
    readonly spare: readonly RankedNote[]
}

/** A related note with its rank among the notes of one list. */
interface RankedNote {
    readonly rank: number
    readonly note: RelatedNote
}

const NONE: readonly number[] = []
const NO_TAGS: ReadonlyMap<string, string> = new Map()
const NO_WRITTEN: ReadonlySet<string> = new Set()
const LINKS_HERE = 1
const LINKED_FROM_HERE = 2

/** The related notes of the published notes of a build. */
export class RelatedNotes {
    /** The vault paths in the order of their code points: a note is its number in this list. */
    readonly #paths: readonly string[]
    readonly #ids = new Map<string, number>()
    readonly #tagsOf: ReadonlyMap<string, string>[] = []
    readonly #writtenOf: ReadonlySet<string>[] = []
    readonly #stub: Uint8Array
    readonly #mayBeNext: Uint8Array
    readonly #out: (readonly number[])[] = []
    readonly #in: number[][]
    readonly #byTag = new Map<string, number[]>()
    readonly #direct: number
    readonly #known = new Map<string, Ranked>()
    // The sums of the note being computed, by the number of each note: only
    // the notes that it touched are reset after it.
    readonly #weights: Record<Family, Float64Array>
    readonly #links: Uint8Array
    readonly #tagWeight: Float64Array
    readonly #tag: string[]
    readonly #touched: number[] = []

    constructor(sources: Iterable<RelatedSource>) {
        const byPath = new Map<string, RelatedSource>()
        for (const source of sources) {
            byPath.set(source.vaultPath, source)
        }
        this.#paths = [...byPath.keys()].sort(compareCodePoints)
        this.#paths.forEach((vaultPath, id) => this.#ids.set(vaultPath, id))
        const count = this.#paths.length
        this.#direct = 1 + Math.log(Math.max(count, 1))
        this.#stub = new Uint8Array(count)
        this.#mayBeNext = new Uint8Array(count)
        this.#in = Array.from({ length: count }, (): number[] => [])
        this.#paths.forEach((vaultPath, id) => {
            const source = byPath.get(vaultPath)
            this.#stub[id] = (source?.words ?? 0) < STUB_WORDS ? 1 : 0
            this.#mayBeNext[id] = source?.mayBeNext === true ? 1 : 0
            const tags = source?.tags ?? NO_TAGS
            this.#tagsOf.push(tags)
            this.#writtenOf.push(source?.writtenTags ?? NO_WRITTEN)
            const links = new Set<number>()
            for (const target of source?.links ?? []) {
                const other = this.#ids.get(target)
                if (other !== undefined && other !== id) links.add(other)
            }
            this.#out.push([...links].sort((one, two) => one - two))
            for (const tag of tags.keys()) {
                const list = this.#byTag.get(tag)
                if (list === undefined) this.#byTag.set(tag, [id])
                else list.push(id)
            }
        })
        // In the order of the notes, so each list of the notes that link to a note is in order.
        this.#out.forEach((links, id) => {
            for (const target of links) this.#in[target]?.push(id)
        })
        this.#weights = {
            direct: new Float64Array(count),
            cited: new Float64Array(count),
            citing: new Float64Array(count),
            tags: new Float64Array(count)
        }
        this.#links = new Uint8Array(count)
        this.#tagWeight = new Float64Array(count)
        this.#tag = Array.from({ length: count }, () => '')
    }

    /** The related notes of a published note, `RELATED_ON_PAGE` at most, strongest first. */
    of(vaultPath: string): readonly RelatedNote[] {
        return this.#rankedOf(vaultPath).list.map(({ note }) => note)
    }

    /**
     * "Read next" and the related notes of the page of a published note
     * (R213): the one strongest note that may be next, then the list without
     * it and without the notes of `leftOut`, with the next strongest notes in
     * the free places.
     *
     * @param leftOut the notes that the page names already: the maps of "Part of", `PART_OF_ON_PAGE` at most
     * @param collected the next note of the collection of the note, which is "Read next" in place of the strongest (R214)
     */
    forPage(
        vaultPath: string,
        leftOut: readonly string[] = [],
        collected?: NextNote
    ): RelatedOfPage {
        const { next: strongest, list, spare } = this.#rankedOf(vaultPath)
        const next = collected ?? strongest
        const out = new Set([...leftOut, ...(next === undefined ? [] : [next.vaultPath])])
        const related = [...list, ...spare]
            .filter(({ note }) => !out.has(note.vaultPath))
            .slice(0, RELATED_ON_PAGE)
            .sort((one, two) => one.rank - two.rank)
            .map(({ note }) => note)
        return { ...(next === undefined ? {} : { next }), related }
    }

    #rankedOf(vaultPath: string): Ranked {
        const known = this.#known.get(vaultPath)
        if (known !== undefined) return known
        const id = this.#ids.get(vaultPath)
        if (id === undefined) {
            throw new Error(`the note "${vaultPath}" is not published`)
        }
        const related = this.#compute(id)
        this.#known.set(vaultPath, related)
        return related
    }

    /** The weight of a tag or a note that `shared` notes share. */
    #weight(shared: number): number {
        return shared < 2 || shared > SHARED_LIMIT ? 0 : Math.log(this.#paths.length / shared)
    }

    /** Adds a weight of a family to a note, unless it is the note itself or a stub. */
    #addWeight(self: number, id: number, family: Family, weight: number): boolean {
        if (id === self || this.#stub[id] === 1) return false
        if (this.#totalOf(id) === 0) this.#touched.push(id)
        const weights = this.#weights[family]
        weights[id] = (weights[id] ?? 0) + weight
        return true
    }

    #compute(self: number): Ranked {
        const out = this.#out[self] ?? NONE
        const linking = this.#in[self] ?? NONE
        for (const target of out) {
            if (this.#addWeight(self, target, 'direct', this.#direct)) {
                this.#links[target] = (this.#links[target] ?? 0) | LINKED_FROM_HERE
            }
        }
        for (const from of linking) {
            if (this.#addWeight(self, from, 'direct', this.#direct)) {
                this.#links[from] = (this.#links[from] ?? 0) | LINKS_HERE
            }
        }
        // Co-citation: the other notes that each note that links here links to.
        for (const from of linking) {
            const targets = this.#out[from] ?? NONE
            const weight = this.#weight(targets.length)
            if (weight === 0) continue
            for (const target of targets) this.#addWeight(self, target, 'cited', weight)
        }
        // Its mirror: the other notes that link to each note that the note links to.
        for (const target of out) {
            const froms = this.#in[target] ?? NONE
            const weight = this.#weight(froms.length)
            if (weight === 0) continue
            for (const from of froms) this.#addWeight(self, from, 'citing', weight)
        }
        const tags = this.#tagsOf[self] ?? NO_TAGS
        for (const tag of [...tags.keys()].sort(compareCodePoints)) {
            const tagged = this.#byTag.get(tag) ?? NONE
            const weight = this.#weight(tagged.length)
            if (weight === 0) continue
            const written = tags.get(tag) ?? tag
            // Only a tag that both notes write can name the label: a parent
            // level counts with its weight, but the page may never write it.
            const named = (this.#writtenOf[self] ?? NO_WRITTEN).has(tag)
            for (const other of tagged) {
                if (
                    this.#addWeight(self, other, 'tags', weight) &&
                    named &&
                    (this.#writtenOf[other] ?? NO_WRITTEN).has(tag) &&
                    weight > (this.#tagWeight[other] ?? 0)
                ) {
                    this.#tag[other] = written
                    this.#tagWeight[other] = weight
                }
            }
        }
        const { next, list, spare } = this.#choose()
        const ranked = new Map(
            [...list, ...spare]
                .sort(order)
                .map((entry, rank) => [entry, { rank, note: this.#noteOf(entry) }])
        )
        const rankedOf = (entries: readonly Scored[]): RankedNote[] =>
            entries.flatMap((entry) => ranked.get(entry) ?? [])
        const related = {
            next: next === undefined ? undefined : this.#noteOf(next),
            list: rankedOf(list),
            spare: rankedOf(spare)
        }
        this.#reset()
        return related
    }

    /**
     * The notes of the list: the best note of each label (the floor), then
     * the highest totals. Only the first notes by total and the best note of
     * each label can get a place, so one pass finds them, with no sort of
     * every touched note. The strongest notes with no place come after them,
     * for the places that a page frees. The same pass finds the strongest note
     * that may be next, and the total of the one after it, for a tie.
     */
    #choose(): { next: Scored | undefined; list: Scored[]; spare: Scored[] } {
        const best = new Map<RelatedSignal, Scored>()
        const top: Scored[] = []
        const kept = RELATED_ON_PAGE + LEFT_OUT
        let next: Scored | undefined
        let second = 0
        for (const id of this.#touched) {
            const total = this.#totalOf(id)
            if (total <= 0) continue
            const entry: Scored = { id, total, signal: this.#signalOf(id) }
            if (this.#mayBeNext[id] === 1) {
                if (next === undefined || order(entry, next) < 0) {
                    second = next?.total ?? 0
                    next = entry
                } else second = Math.max(second, total)
            }
            const known = best.get(entry.signal)
            if (known === undefined || order(entry, known) < 0) best.set(entry.signal, entry)
            const last = top[kept - 1]
            if (last === undefined || order(entry, last) < 0) {
                top.push(entry)
                top.sort(order)
                top.length = Math.min(top.length, kept)
            }
        }
        const chosen = new Set<Scored>()
        for (const signal of SIGNALS) {
            const first = best.get(signal)
            if (first !== undefined && chosen.size < RELATED_ON_PAGE) chosen.add(first)
        }
        for (const entry of top) {
            if (chosen.size < RELATED_ON_PAGE) chosen.add(entry)
        }
        const tied = next !== undefined && next.total - second <= next.total * SAME_TOTAL
        return {
            next: tied ? undefined : next,
            list: [...chosen].sort(order),
            spare: top.filter((entry) => !chosen.has(entry))
        }
    }

    #totalOf(id: number): number {
        const weights = this.#weights
        return (
            (weights.direct[id] ?? 0) +
            (weights.cited[id] ?? 0) +
            (weights.citing[id] ?? 0) +
            (weights.tags[id] ?? 0)
        )
    }

    /**
     * The signal of the label of a note: a direct link, as it is the plainest
     * reason, else the strongest family; a tie goes to the earlier family.
     */
    #signalOf(id: number): RelatedSignal {
        if ((this.#weights.direct[id] ?? 0) > 0) {
            const links = this.#links[id] ?? 0
            if (links === (LINKS_HERE | LINKED_FROM_HERE)) return 'both-ways'
            return links === LINKS_HERE ? 'links-here' : 'linked-from-here'
        }
        let best: Family = FAMILIES[0]
        for (const family of FAMILIES) {
            if ((this.#weights[family][id] ?? 0) > (this.#weights[best][id] ?? 0)) best = family
        }
        if (best === 'cited') return 'linked-from-same'
        if (best === 'citing') return 'links-to-same'
        return (this.#tag[id] ?? '') === '' ? 'similar-tags' : 'same-tag'
    }

    #noteOf({ id, signal }: Scored): RelatedNote {
        return { vaultPath: this.#paths[id] ?? '', signal, why: this.#whyOf(id, signal) }
    }

    #whyOf(id: number, signal: RelatedSignal): string {
        switch (signal) {
            case 'both-ways':
                return 'Linked both ways'
            case 'links-here':
                return 'Links here'
            case 'linked-from-here':
                return 'Linked from here'
            case 'linked-from-same':
                return 'Linked from the same notes'
            case 'links-to-same':
                return 'Links to the same notes'
            case 'same-tag':
                return 'Same tag #' + (this.#tag[id] ?? '')
            case 'similar-tags':
                return 'Similar tags'
        }
    }

    #reset(): void {
        for (const id of this.#touched) {
            for (const family of FAMILIES) this.#weights[family][id] = 0
            this.#links[id] = 0
            this.#tagWeight[id] = 0
            this.#tag[id] = ''
        }
        this.#touched.length = 0
    }
}
