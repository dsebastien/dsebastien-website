import { compareCodePoints } from '../../plugin/src/publishing/order.ts'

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
// A direct link gives the label of a note, else its strongest signal. The
// list keeps a floor: the best note of each kind of label that has one gets a
// place, then the highest totals fill the rest. A stub (fewer than
// `STUB_WORDS` words of its own text) is never a related note, nor is the note
// itself or a note that is not published. Ties go by the vault paths in the
// order of their code points, so two builds give the same list.
//
// The indexes (the links of each note, the notes that link to it, the notes
// of each tag) are made one time; the list of a note visits only the notes
// that share something with it, with the sums in arrays by the number of a
// note, so a build of 20,000 notes makes no pass over every pair.

/** How many related notes a note page shows, at most. */
export const RELATED_ON_PAGE = 6

/** A note with fewer words of its own text is a stub: it is never a related note. */
export const STUB_WORDS = 5

/** A tag or a note that more notes share than this counts nothing. */
export const SHARED_LIMIT = 1_000

/** A published note, as the related notes read it. */
export interface RelatedSource {
    readonly vaultPath: string
    /** The vault paths of the notes that it links to. */
    readonly links: readonly string[]
    /** Its tags: the folded form of each tag, with the form that the note writes. */
    readonly tags: ReadonlyMap<string, string>
    /** The number of words of its own text: the body without its headings and its embeds. */
    readonly words: number
}

/** Why a note is a related note: its strongest signal. */
export type RelatedSignal =
    | 'links-here'
    | 'linked-from-here'
    | 'both-ways'
    | 'same-tag'
    | 'linked-from-same'
    | 'links-to-same'

/** A related note of a note page. */
export interface RelatedNote {
    readonly vaultPath: string
    readonly signal: RelatedSignal
    /** The short label of the reason, as the page shows it. */
    readonly why: string
}

/** The families of signals, in the order of the floor and of a tie of the label. */
const FAMILIES = ['direct', 'cited', 'citing', 'tags'] as const
type Family = (typeof FAMILIES)[number]

/** A note that may get a place, by its number: the order of its vault path. */
interface Scored {
    readonly id: number
    readonly total: number
    readonly family: Family
}

/** The order of the list: the highest total first, then the vault paths. */
function order(one: Scored, two: Scored): number {
    return two.total - one.total || one.id - two.id
}

const NONE: readonly number[] = []
const NO_TAGS: ReadonlyMap<string, string> = new Map()
const LINKS_HERE = 1
const LINKED_FROM_HERE = 2

/** The related notes of the published notes of a build. */
export class RelatedNotes {
    /** The vault paths in the order of their code points: a note is its number in this list. */
    readonly #paths: readonly string[]
    readonly #ids = new Map<string, number>()
    readonly #tagsOf: ReadonlyMap<string, string>[] = []
    readonly #stub: Uint8Array
    readonly #out: (readonly number[])[] = []
    readonly #in: number[][]
    readonly #byTag = new Map<string, number[]>()
    readonly #direct: number
    readonly #known = new Map<string, readonly RelatedNote[]>()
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
        this.#in = Array.from({ length: count }, (): number[] => [])
        this.#paths.forEach((vaultPath, id) => {
            const source = byPath.get(vaultPath)
            this.#stub[id] = (source?.words ?? 0) < STUB_WORDS ? 1 : 0
            const tags = source?.tags ?? NO_TAGS
            this.#tagsOf.push(tags)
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
    #add(self: number, id: number, family: Family, weight: number): boolean {
        if (id === self || this.#stub[id] === 1) return false
        if (this.#totalOf(id) === 0) this.#touched.push(id)
        const weights = this.#weights[family]
        weights[id] = (weights[id] ?? 0) + weight
        return true
    }

    #compute(self: number): readonly RelatedNote[] {
        const out = this.#out[self] ?? NONE
        const linking = this.#in[self] ?? NONE
        for (const target of out) {
            if (this.#add(self, target, 'direct', this.#direct)) {
                this.#links[target] = (this.#links[target] ?? 0) | LINKED_FROM_HERE
            }
        }
        for (const from of linking) {
            if (this.#add(self, from, 'direct', this.#direct)) {
                this.#links[from] = (this.#links[from] ?? 0) | LINKS_HERE
            }
        }
        // Co-citation: the other notes that each note that links here links to.
        for (const from of linking) {
            const targets = this.#out[from] ?? NONE
            const weight = this.#weight(targets.length)
            if (weight === 0) continue
            for (const target of targets) this.#add(self, target, 'cited', weight)
        }
        // Its mirror: the other notes that link to each note that the note links to.
        for (const target of out) {
            const froms = this.#in[target] ?? NONE
            const weight = this.#weight(froms.length)
            if (weight === 0) continue
            for (const from of froms) this.#add(self, from, 'citing', weight)
        }
        const tags = this.#tagsOf[self] ?? NO_TAGS
        for (const tag of [...tags.keys()].sort(compareCodePoints)) {
            const tagged = this.#byTag.get(tag) ?? NONE
            const weight = this.#weight(tagged.length)
            if (weight === 0) continue
            const written = tags.get(tag) ?? tag
            for (const other of tagged) {
                if (
                    this.#add(self, other, 'tags', weight) &&
                    weight > (this.#tagWeight[other] ?? 0)
                ) {
                    this.#tag[other] = written
                    this.#tagWeight[other] = weight
                }
            }
        }
        const related = this.#choose().map((entry) => this.#noteOf(entry))
        this.#reset()
        return related
    }

    /**
     * The notes of the list: the best note of each family (the floor), then
     * the highest totals. Only the first notes by total and the best note of
     * each family can get a place, so one pass finds them, with no sort of
     * every touched note.
     */
    #choose(): Scored[] {
        const best = new Map<Family, Scored>()
        const top: Scored[] = []
        for (const id of this.#touched) {
            const entry: Scored = { id, total: this.#totalOf(id), family: this.#familyOf(id) }
            if (entry.total <= 0) continue
            const known = best.get(entry.family)
            if (known === undefined || order(entry, known) < 0) best.set(entry.family, entry)
            const last = top[RELATED_ON_PAGE - 1]
            if (last === undefined || order(entry, last) < 0) {
                top.push(entry)
                top.sort(order)
                top.length = Math.min(top.length, RELATED_ON_PAGE)
            }
        }
        const chosen = new Set<Scored>()
        for (const family of FAMILIES) {
            const first = best.get(family)
            if (first !== undefined && chosen.size < RELATED_ON_PAGE) chosen.add(first)
        }
        for (const entry of top) {
            if (chosen.size < RELATED_ON_PAGE) chosen.add(entry)
        }
        return [...chosen].sort(order)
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
     * The family of the label of a note: a direct link, as it is the plainest
     * reason, else the strongest family; a tie goes to the earlier family.
     */
    #familyOf(id: number): Family {
        let best: Family = FAMILIES[0]
        if ((this.#weights.direct[id] ?? 0) > 0) return best
        for (const family of FAMILIES) {
            if ((this.#weights[family][id] ?? 0) > (this.#weights[best][id] ?? 0)) best = family
        }
        return best
    }

    #noteOf({ id, family }: Scored): RelatedNote {
        const vaultPath = this.#paths[id] ?? ''
        switch (family) {
            case 'direct': {
                const links = this.#links[id] ?? 0
                if (links === (LINKS_HERE | LINKED_FROM_HERE)) {
                    return { vaultPath, signal: 'both-ways', why: 'Linked both ways' }
                }
                return links === LINKS_HERE
                    ? { vaultPath, signal: 'links-here', why: 'Links here' }
                    : { vaultPath, signal: 'linked-from-here', why: 'Linked from here' }
            }
            case 'cited':
                return { vaultPath, signal: 'linked-from-same', why: 'Linked from the same notes' }
            case 'citing':
                return { vaultPath, signal: 'links-to-same', why: 'Links to the same notes' }
            case 'tags':
                return { vaultPath, signal: 'same-tag', why: `Same tag #${this.#tag[id] ?? ''}` }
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
